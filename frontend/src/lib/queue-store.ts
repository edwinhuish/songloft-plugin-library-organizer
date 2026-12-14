import { useSyncExternalStore } from 'react'
import { fetchQueue } from '@/lib/api'
import type { QueueSnapshot } from '@/lib/api'

const EMPTY_QUEUE: QueueSnapshot = { current: null, pending: [], running: false }
const TICK_MS = 2000

let snapshot: QueueSnapshot = EMPTY_QUEUE
let loading = true
let error: string | null = null
let requestSeq = 0
let inFlight = false
let timer: number | null = null
const listeners = new Set<() => void>()
const completionListeners = new Set<(previous: QueueSnapshot, next: QueueSnapshot) => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function setSnapshot(next: QueueSnapshot): void {
  const previous = snapshot
  snapshot = next
  if (previous.current && !next.current && !next.running) {
    for (const listener of completionListeners) listener(previous, next)
  }
  emit()
}

export async function refreshQueue(): Promise<void> {
  if (inFlight) return
  inFlight = true
  const seq = ++requestSeq
  try {
    const next = await fetchQueue()
    if (seq !== requestSeq) return
    error = null
    loading = false
    setSnapshot(next)
  } catch (err) {
    if (seq !== requestSeq) return
    loading = false
    error = err instanceof Error ? err.message : '队列状态读取失败'
    emit()
  } finally {
    if (seq === requestSeq) inFlight = false
  }
}

function ensurePolling(): void {
  if (timer !== null) return
  void refreshQueue()
  timer = window.setInterval(() => {
    void refreshQueue()
  }, TICK_MS)
}

function stopPollingIfIdle(): void {
  if (listeners.size > 0 || snapshot.running) return
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  ensurePolling()
  return () => {
    listeners.delete(listener)
    stopPollingIfIdle()
  }
}

function getSnapshot(): QueueSnapshot {
  return snapshot
}

export function useQueue(): QueueSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useQueueStatus(): { loading: boolean; error: string | null } {
  useSyncExternalStore(
    subscribe,
    () => `${loading}:${error ?? ''}`,
    () => `${loading}:${error ?? ''}`,
  )
  return { loading, error }
}

/** 队列从“有执行项”变为空闲时触发；用于刷新曲目、目录与任务列表。 */
export function onQueueComplete(
  listener: (previous: QueueSnapshot, next: QueueSnapshot) => void,
): () => void {
  completionListeners.add(listener)
  return () => completionListeners.delete(listener)
}

/** 页面挂载时主动校正一次；提交操作后也可立即调用。 */
export function pokeQueue(): void {
  void refreshQueue()
}
