/* ============================================================
   定时/手动任务执行器：作为全局队列的 task handler 运行。
   排队、去重与当前状态由 run-queue.ts 统一负责。
   ============================================================ */

import { invalidateHostSongsCache } from './host-songs'
import { appendTaskRunEntries, appendTaskRunLog, finalizeTaskRunBatch } from './logger'
import { withRunLock } from './run-lock'
import {
  RunCancelledError,
  enqueueJob,
  getCurrentRun as getQueueCurrentRun,
  isRunCancelled,
  setCurrentRun,
} from './run-queue'
import type { QueueJob } from './run-queue'
import { shouldAutoDisable } from './schedule-due'
import { appendRunSummary, genId, getTasks, updateTaskById } from './storage'
import { SUBTASK_ADAPTERS } from './subtasks'
import type { RunLogEntry, RunTrigger, ScheduleTask, TaskRunStatus } from './types'

/** 心跳窗口（scheduler 与 executor 共享）：timed 周期的触发判定窗口 */
export const HEARTBEAT_MS = 30_000

export function getCurrentRun() {
  const current = getQueueCurrentRun()
  return current && !current.actionKey ? current : null
}

export type TaskRunPayload = {
  taskId: string
  trigger: RunTrigger
  demo: boolean
}

export type EnqueueRunResult = {
  status: 'queued' | 'not-found' | 'duplicate'
  position: number
  queueId?: string
}

/** 手动/定时触发入口；同一任务执行中或排队中只保留一个实例。 */
export async function enqueueRun(
  taskId: string,
  trigger: RunTrigger,
  demo?: boolean,
): Promise<EnqueueRunResult> {
  const tasks = await getTasks()
  const task = tasks.find((t) => t.id === taskId)
  if (!task) return { status: 'not-found', position: 0 }

  const result = enqueueJob<TaskRunPayload>({
    dedupeKey: `task:${taskId}`,
    kind: 'task',
    taskId,
    label: task.name,
    demo: demo ?? task.demo,
    trigger,
    payload: { taskId, trigger, demo: demo ?? task.demo },
  })
  return {
    status: result.duplicate ? 'duplicate' : 'queued',
    position: result.position,
    queueId: result.queueId,
  }
}

function humanDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} 秒`
  return `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, '0')} 秒`
}

/** 出队后重新读取任务，避免排队期间的删除/暂停/编辑被旧快照覆盖。 */
export async function executeTaskJob(job: QueueJob<TaskRunPayload>): Promise<void> {
  const { taskId, trigger, demo } = job.payload
  const tasks = await getTasks()
  const task = tasks.find((item) => item.id === taskId)
  if (!task) return
  // 定时任务在排队期间被暂停则不再执行；手动「立即执行」仍允许运行暂停任务。
  if (trigger === 'schedule' && !task.enabled) return
  // 与批量操作共用互斥锁；队列本身串行，但锁可保护延迟删源核对等并发心跳路径。
  const result = await withRunLock('task', () => executeTask(task, trigger, demo, job.queueId))
  if (result === null) return
}

/** 执行单个任务：逐子任务推进 → 收集日志 → 写批次 → 更新 lastRunAt */
async function executeTask(
  task: ScheduleTask,
  trigger: RunTrigger,
  demo: boolean,
  queueId?: string,
): Promise<void> {
  const runId = genId('run')
  const startedAt = new Date()
  const entries: RunLogEntry[] = []
  // 启用子任务全集（整体进度的分母）；全部未启用时回退全量位次
  const subtasks = task.subtasks.length > 0 ? task.subtasks : task.subtaskOrder
  setCurrentRun({
    taskId: task.id,
    runId,
    demo,
    trigger,
    subtaskIndex: -1,
    stepCount: subtasks.length,
    subtask: null,
    processed: 0,
    total: 0,
    startedAt: startedAt.toISOString(),
    queuedAt: undefined,
    queueId,
  })

  entries.push({
    time: startedAt.toISOString().slice(11, 19),
    level: 'info',
    message: `${demo ? '演练运行' : '正式运行'}开始（触发：${trigger === 'schedule' ? '定时调度' : '手动'}）`,
  })

  // 运行开始即落批次头（status 'running'）：队列弹窗轮询 /api/tasks/:id/runs
  // 立即拿到执行中批次与首条日志，不再等运行结束一次性写入。
  try {
    await appendTaskRunLog(task.id, entries, {
      id: runId,
      taskId: task.id,
      startedAt: startedAt.toISOString(),
      duration: '—',
      status: 'running',
      trigger,
      demo,
    })
  } catch {
    // 日志写失败不影响任务执行
  }

  // 流式冲刷：1 秒节流 + 子任务边界/结束时强制；串行链保证追加顺序与 entries 一致。
  // 运行明细按「每运行一文件」布局写入（logs/runs/<taskId>/<startedMs>-<runId>.jsonl），
  // 单文件容量由 logger 的字节守卫兜底，这里不再限制条目数（全量逐首记录）。
  let flushed = entries.length
  let lastFlushAt = 0
  let flushChain: Promise<void> = Promise.resolve()
  const flush = (force = false): Promise<void> => {
    if (flushed >= entries.length) return flushChain
    if (!force && Date.now() - lastFlushAt < 1000) return flushChain
    lastFlushAt = Date.now()
    const delta = entries.slice(flushed)
    flushed = entries.length
    flushChain = flushChain.then(() => appendTaskRunEntries(task.id, runId, delta))
    return flushChain
  }
  // 适配器逐条日志回调：实时收集并节流写入，适配器无需攒到子任务结束
  const pushEntry = (logEntry: RunLogEntry) => {
    entries.push(logEntry)
    void flush()
  }

  let failed = false
  let cancelled = false
  for (let i = 0; i < subtasks.length; i++) {
    const type = subtasks[i]
    if (!task.subtasks.includes(type)) continue // 未启用项跳过（占位）
    const run = getCurrentRun()
    if (!run || run.runId !== runId) break
    // 子任务边界检查点：用户已取消则不再开始后续子任务
    if (isRunCancelled(runId)) {
      cancelled = true
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: 'warn',
        message: '已取消：停止执行后续子任务',
      })
      break
    }
    run.subtaskIndex = i
    run.subtask = type
    run.subtaskDemo = task.subtaskFlags?.[type]?.demo ?? demo
    run.processed = 0
    run.total = 0

    const adapter = SUBTASK_ADAPTERS[type]
    const settings = task.subtaskSettings?.[type] ?? {}
    // 演练与「出错停止」是每个子任务独立的开关；任务级 demo 仅用于旧数据兼容
    const flags = task.subtaskFlags?.[type]
    const subtaskDemo = flags?.demo ?? demo
    const stopOnError = flags?.stopOnError ?? true
    try {
      const result = await adapter({
        task,
        demo: subtaskDemo,
        settings,
        reportProgress: (patch) => {
          const current = getCurrentRun()
          if (current && current.runId === runId) {
            // 进度上报即检查点：适配器逐文件上报时在文件边界响应取消
            if (current.cancelRequested === true) throw new RunCancelledError()
            Object.assign(current, patch)
          }
          void flush()
        },
        log: pushEntry,
      })
      entries.push(...result.entries)
      if (result.failed) {
        failed = true
        if (stopOnError) {
          entries.push({
            time: new Date().toISOString().slice(11, 19),
            level: 'error',
            message: `子任务「${type}」失败，按「出错停止」设置停止后续子任务`,
          })
          break
        }
        entries.push({
          time: new Date().toISOString().slice(11, 19),
          level: 'warn',
          message: `子任务「${type}」失败，已关闭「出错停止」，继续执行后续子任务`,
        })
      }
    } catch (err) {
      if (err instanceof RunCancelledError) {
        cancelled = true
        entries.push({
          time: new Date().toISOString().slice(11, 19),
          level: 'warn',
          subtask: type,
          message: '已取消：当前子任务中断，停止执行后续子任务',
        })
        break
      }
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: 'error',
        subtask: type,
        message: `子任务异常：${err instanceof Error ? err.message : String(err)}`,
      })
      failed = true
      if (stopOnError) break
    }
    // 子任务边界强制冲刷：未接 log 回调的长适配器至少按子任务粒度出现在弹窗里
    await flush(true)
  }

  const finishedAt = new Date()
  const status: TaskRunStatus = cancelled ? 'cancelled' : failed ? 'failed' : 'success'
  entries.push({
    time: finishedAt.toISOString().slice(11, 19),
    level: cancelled ? 'warn' : failed ? 'error' : 'success',
    message: cancelled ? '运行结束（已取消）' : failed ? '运行结束（有失败）' : '运行结束（成功）',
  })

  setCurrentRun(null)

  // 任务可能改过磁盘/数据库：失效宿主歌曲缓存，保证紧随其后的前端刷新读到最新状态
  invalidateHostSongsCache()

  // 冲刷剩余日志 + 回填批次头 + 摘要 + 更新 lastRunAt
  const duration = humanDuration(finishedAt.getTime() - startedAt.getTime())
  try {
    await flush(true)
    await finalizeTaskRunBatch(task.id, runId, {
      finishedAt: finishedAt.toISOString(),
      duration,
      status,
    })
    await appendRunSummary({
      id: runId,
      taskId: task.id,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      duration,
      status,
      trigger,
      demo,
      entryCount: entries.length,
    })
  } catch {
    // 日志写失败不影响任务状态更新
  }

  // 只回写本任务的运行状态：严格读 + 串行链内更新，避免用旧快照覆盖期间的新增/编辑/删除
  await updateTaskById(task.id, (latest) => ({
    ...latest,
    lastRunAt: finishedAt.toISOString(),
    ...(!failed && shouldAutoDisable(latest) ? { enabled: false } : {}),
  }))
}
