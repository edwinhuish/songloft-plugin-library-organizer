/* ============================================================
   执行器：串行队列（同时只跑一个任务）+ 当前运行状态（轮询端点读）
   + 运行批次日志写入。所有推进点都是 await——VM 单线程锁在间隙放开。
   ============================================================ */

import { appendTaskRunLog } from './logger'
import { acquireRunLock, getRunOwner, releaseRunLock } from './run-lock'
import { invalidateScanCache } from './scanner'
import { shouldAutoDisable } from './schedule-due'
import { appendRunSummary, genId, getTasks, setTasks } from './storage'
import { SUBTASK_ADAPTERS } from './subtasks'
import type { CurrentRun, RunLogEntry, RunTrigger, ScheduleTask } from './types'

/** 心跳窗口（scheduler 与 executor 共享）：timed 周期的触发判定窗口 */
export const HEARTBEAT_MS = 30_000

let current: CurrentRun | null = null
let running = false
const queue: { task: ScheduleTask; trigger: RunTrigger; demo: boolean }[] = []

export function getCurrentRun(): CurrentRun | null {
  return current
}

/** 手动触发入口（路由 /api/tasks/:id/run 调用）；队列空且未运行时立即执行 */
export async function enqueueRun(
  taskId: string,
  trigger: RunTrigger,
  demo?: boolean,
): Promise<'queued' | 'not-found' | 'busy'> {
  const tasks = await getTasks()
  const task = tasks.find((t) => t.id === taskId)
  if (!task) return 'not-found'
  // 批量操作运行时不入队，避免同一批文件被两条链路同时改写
  if (getRunOwner() === 'action') return 'busy'
  queue.push({ task, trigger, demo: demo ?? task.demo })
  void drainQueue()
  return 'queued'
}

async function drainQueue(): Promise<void> {
  if (running) return
  running = true
  try {
    while (queue.length > 0) {
      const job = queue.shift()
      if (!job) continue
      // 与批量操作互斥：等待期间释放 VM，批量操作结束后继续
      while (!acquireRunLock('task')) {
        await new Promise<void>((resolve) => setTimeout(resolve, 500))
      }
      try {
        await executeTask(job.task, job.trigger, job.demo)
      } finally {
        releaseRunLock('task')
      }
    }
  } finally {
    running = false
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

/** 执行单个任务：逐子任务推进 → 收集日志 → 写批次 → 更新 lastRunAt */
async function executeTask(task: ScheduleTask, trigger: RunTrigger, demo: boolean): Promise<void> {
  const runId = genId('run')
  const startedAt = new Date()
  const entries: RunLogEntry[] = []
  current = {
    taskId: task.id,
    runId,
    demo,
    trigger,
    subtaskIndex: -1,
    subtask: null,
    processed: 0,
    total: 0,
    startedAt: startedAt.toISOString(),
  }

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
    current.subtaskIndex = i
    current.subtask = type
    current.subtaskDemo = task.subtaskFlags?.[type]?.demo ?? demo
    current.processed = 0
    current.total = 0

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

  current = null
  // 子任务可能重命名/移动/新增文件，下一次曲库请求必须重新扫描
  invalidateScanCache()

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

  const tasks = await getTasks()
  const idx = tasks.findIndex((t) => t.id === task.id)
  if (idx >= 0) {
    tasks[idx].lastRunAt = finishedAt.toISOString()
    if (!failed && shouldAutoDisable(tasks[idx])) tasks[idx].enabled = false
    await setTasks(tasks)
  }
}
