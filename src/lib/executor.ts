/* ============================================================
   定时/手动任务执行器：作为全局队列的 task handler 运行。
   排队、去重与当前状态由 run-queue.ts 统一负责。
   ============================================================ */

import { invalidateHostSongsCache } from './host-songs'
import { appendTaskRunLog } from './logger'
import { enqueueJob, getCurrentRun as getQueueCurrentRun, setCurrentRun } from './run-queue'
import type { QueueJob } from './run-queue'
import { shouldAutoDisable } from './schedule-due'
import { appendRunSummary, genId, getTasks, getTasksStrict, setTasks } from './storage'
import { SUBTASK_ADAPTERS } from './subtasks'
import type { RunLogEntry, RunTrigger, ScheduleTask } from './types'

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

/** 限制单批次日志量；错误/警告始终保留，并插入省略说明 */
function capRunLogEntries(entries: RunLogEntry[], max: number): RunLogEntry[] {
  if (entries.length <= max) return entries
  const head = entries.slice(0, 100)
  const tail = entries.slice(-200)
  const allIssues = entries.filter(
    (e, i) => (e.level === 'warn' || e.level === 'error') && i >= 100 && i < entries.length - 200,
  )
  // 警告/错误本身也可能成千上万（如逐曲失败）；保留最后 500 条，避免再次超限
  const issues = allIssues.slice(-500)
  const omitted = entries.length - head.length - tail.length - issues.length
  const marker: RunLogEntry = {
    time: new Date().toISOString().slice(11, 19),
    level: 'warn',
    message: `日志过多，省略 ${Math.max(omitted, 0)} 条信息（保留首尾及最后 500 条警告/错误）`,
  }
  return [...head, marker, ...issues, ...tail].slice(-max)
}

/** 出队后重新读取任务，避免排队期间的删除/暂停/编辑被旧快照覆盖。 */
export async function executeTaskJob(job: QueueJob<TaskRunPayload>): Promise<void> {
  const { taskId, trigger, demo } = job.payload
  const tasks = await getTasks()
  const task = tasks.find((item) => item.id === taskId)
  if (!task) return
  // 定时任务在排队期间被暂停则不再执行；手动「立即执行」仍允许运行暂停任务。
  if (trigger === 'schedule' && !task.enabled) return
  await executeTask(task, trigger, demo)
}

/** 执行单个任务：逐子任务推进 → 收集日志 → 写批次 → 更新 lastRunAt */
async function executeTask(task: ScheduleTask, trigger: RunTrigger, demo: boolean): Promise<void> {
  const runId = genId('run')
  const startedAt = new Date()
  const entries: RunLogEntry[] = []
  setCurrentRun({
    taskId: task.id,
    runId,
    demo,
    trigger,
    subtaskIndex: -1,
    subtask: null,
    processed: 0,
    total: 0,
    startedAt: startedAt.toISOString(),
    queuedAt: undefined,
  })

  entries.push({
    time: startedAt.toISOString().slice(11, 19),
    level: 'info',
    message: `${demo ? '演练运行' : '正式运行'}开始（触发：${trigger === 'schedule' ? '定时调度' : '手动'}）`,
  })

  let failed = false
  const subtasks = task.subtasks.length > 0 ? task.subtasks : task.subtaskOrder
  for (let i = 0; i < subtasks.length; i++) {
    const type = subtasks[i]
    if (!task.subtasks.includes(type)) continue // 未启用项跳过（占位）
    const run = getCurrentRun()
    if (!run || run.runId !== runId) break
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
          if (current && current.runId === runId) Object.assign(current, patch)
        },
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
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: 'error',
        subtask: type,
        message: `子任务异常：${err instanceof Error ? err.message : String(err)}`,
      })
      failed = true
      if (stopOnError) break
    }
  }

  const finishedAt = new Date()
  const status: 'success' | 'failed' = failed ? 'failed' : 'success'
  entries.push({
    time: finishedAt.toISOString().slice(11, 19),
    level: failed ? 'error' : 'success',
    message: failed ? '运行结束（有失败）' : '运行结束（成功）',
  })

  setCurrentRun(null)

  // 任务可能改过磁盘/数据库：失效宿主歌曲缓存，保证紧随其后的前端刷新读到最新状态
  invalidateHostSongsCache()

  // 写批次日志 + 摘要 + 更新 lastRunAt
  const duration = humanDuration(finishedAt.getTime() - startedAt.getTime())
  // 单次运行条目过多会触发日志轮转并裁掉本批次 header，导致整批不可读。
  // 保留首 100 行、全部 warn/error，再补尾 200 行（总量封顶 1200）。
  const cappedEntries = capRunLogEntries(entries, 1200)
  try {
    await appendTaskRunLog(task.id, cappedEntries, {
      id: runId,
      taskId: task.id,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      duration,
      status,
      trigger,
      demo,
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

  // 严格读：运行结束回写 lastRunAt 是读改写路径，storage 读取失败时
  // 抛错比把空清单写回（抹掉全部任务）安全
  const latestTasks = await getTasksStrict()
  const idx = latestTasks.findIndex((t) => t.id === task.id)
  if (idx >= 0) {
    latestTasks[idx].lastRunAt = finishedAt.toISOString()
    if (!failed && shouldAutoDisable(latestTasks[idx])) latestTasks[idx].enabled = false
    await setTasks(latestTasks)
  }
}
