/* ============================================================
   全局串行运行队列

   定时任务与曲库工作台批量操作共用同一个队列。这里只负责排队、
   去重、当前状态与出队，不包含具体文件操作；执行器通过 handler
   注册实际运行逻辑，避免 action/task 两个模块互相循环依赖。
   ============================================================ */

import { genId } from './storage'
import type { CurrentRun, QueueSnapshot, QueuedRun, RunTrigger } from './types'

/** 取消信号：由进度上报检查点抛出，执行器捕获后按「已取消」收尾 */
export class RunCancelledError extends Error {
  constructor() {
    super('运行已取消')
    this.name = 'RunCancelledError'
  }
}

export type QueueJobKind = 'task' | 'action'

export type QueueJob<T = unknown> = {
  queueId: string
  dedupeKey: string
  kind: QueueJobKind
  taskId: string
  label: string
  demo: boolean
  trigger: RunTrigger
  queuedAt: string
  payload: T
  actionKey?: string
}

type EnqueueInput<T> = Omit<QueueJob<T>, 'queueId' | 'queuedAt'> & {
  queueId?: string
}

export type EnqueueResult = {
  queued: boolean
  duplicate: boolean
  queueId: string
  position: number
}

let current: CurrentRun | null = null
let currentQueueId: string | null = null
let draining = false
let drainPromise: Promise<void> | null = null
const pending: QueueJob<unknown>[] = []
const queuedKeys = new Set<string>()
let handler: ((job: QueueJob<unknown>) => Promise<void>) | null = null

export function registerQueueHandler(fn: (job: QueueJob<unknown>) => Promise<void>): void {
  handler = fn
}

export function getCurrentRun(): CurrentRun | null {
  return current
}

/** 用户请求取消当前执行中的运行：只打标记，实际停止由执行器在检查点响应 */
export function requestCancelCurrentRun(): boolean {
  if (!current) return false
  current.cancelRequested = true
  return true
}

/** 执行器检查点：当前运行是否已被请求取消 */
export function isRunCancelled(runId: string): boolean {
  return current?.runId === runId && current.cancelRequested === true
}

/** 取消一个仍在排队的作业：直接出队，尚未开始执行因此无需协作停止 */
export function cancelQueuedJob(queueId: string): boolean {
  const index = pending.findIndex((job) => job.queueId === queueId)
  if (index < 0) return false
  const [job] = pending.splice(index, 1)
  queuedKeys.delete(job.dedupeKey)
  return true
}

export function setCurrentRun(run: CurrentRun | null): void {
  current = run
  if (current) current.queuePosition = 0
}

export function getQueueSnapshot(): QueueSnapshot {
  return {
    current,
    pending: pending.map((job, index) => toQueuedRun(job, index + 1)),
    running: current !== null || pending.length > 0,
  }
}

function toQueuedRun(job: QueueJob<unknown>, position: number): QueuedRun {
  return {
    queueId: job.queueId,
    taskId: job.taskId,
    dedupeKey: job.dedupeKey,
    kind: job.kind,
    label: job.label,
    demo: job.demo,
    trigger: job.trigger,
    queuedAt: job.queuedAt,
    position,
  }
}

export function isJobQueued(dedupeKey: string): boolean {
  return queuedKeys.has(dedupeKey) || currentQueueId === dedupeKey
}

export function enqueueJob<T>(input: EnqueueInput<T>): EnqueueResult {
  if (queuedKeys.has(input.dedupeKey)) {
    const index = pending.findIndex((job) => job.dedupeKey === input.dedupeKey)
    return {
      queued: false,
      duplicate: true,
      queueId: pending[index]?.queueId ?? input.queueId ?? input.dedupeKey,
      position: index >= 0 ? index + 1 : 0,
    }
  }
  const job: QueueJob<T> = {
    ...input,
    queueId: input.queueId ?? genId('queue'),
    queuedAt: new Date().toISOString(),
  }
  // 排序规则：手动操作（action）排在定时任务（task）之前、其他未完成的
  // 手动操作之后；task 保持先进先出追加到队尾。当前执行项不受影响。
  let insertAt = 0
  if (job.kind === 'action') {
    for (let i = 0; i < pending.length; i++) {
      if (pending[i].kind === 'action') insertAt = i + 1
    }
  } else {
    insertAt = pending.length
  }
  pending.splice(insertAt, 0, job as QueueJob<unknown>)
  queuedKeys.add(job.dedupeKey)
  const position = insertAt + 1
  void drainQueue()
  return { queued: true, duplicate: false, queueId: job.queueId, position }
}

async function drainQueue(): Promise<void> {
  if (draining || !handler) return
  draining = true
  drainPromise = (async () => {
    try {
      while (pending.length > 0) {
        const job = pending.shift()!
        currentQueueId = job.dedupeKey
        try {
          await handler?.(job)
        } catch (err) {
          // 正常执行器应自行记录异常；这里兜底保证队列不会因单个任务中断。
          songloft.log.error(
            `queue job ${job.queueId} failed: ${err instanceof Error ? err.message : String(err)}`,
          )
        } finally {
          queuedKeys.delete(job.dedupeKey)
          currentQueueId = null
          current = null
        }
      }
    } finally {
      draining = false
      drainPromise = null
      // 入队与 finally 之间的极窄窗口由这里补一次调度。
      if (pending.length > 0) void drainQueue()
    }
  })()
  return drainPromise
}

/** 测试/宿主卸载时使用；不清空已持久化任务，仅丢弃内存等待项。 */
export function resetQueueForTests(): void {
  pending.length = 0
  queuedKeys.clear()
  current = null
  currentQueueId = null
  draining = false
  drainPromise = null
}
