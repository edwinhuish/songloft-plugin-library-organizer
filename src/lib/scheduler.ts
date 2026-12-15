/* ============================================================
   调度器：30s 心跳，检查到期任务入队执行器。
   驱逐重载后由 onInit 调 start() 重建。
   ============================================================ */

import { HEARTBEAT_MS, enqueueRun } from './executor'
import { processPendingLibrarySync } from './library-sync'
import { logActivity } from './logger'
import { isTaskDue } from './schedule-due'
import { getTasksStrict, updateTaskById } from './storage'

let timerId: ReturnType<typeof setInterval> | null = null
let syncRunning = false
let ticking = false

async function tick(): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    await runTick()
  } finally {
    ticking = false
  }
}

async function runTick(): Promise<void> {
  // 同步核对会全量读取歌曲并执行延迟删除，避免上一轮未结束时重入。
  if (!syncRunning) {
    syncRunning = true
    try {
      await processPendingLibrarySync()
    } catch (err) {
      songloft.log.warn(
        `library sync tick failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      syncRunning = false
    }
  }
  try {
    // 严格读：tick 会回写 lastRun 状态，读取失败时宁可本轮失败（心跳日志可见），
    // 也不能把空清单写回抹掉全部任务
    const tasks = await getTasksStrict()
    const now = new Date()
    for (const task of tasks) {
      if (!isTaskDue(task, now, HEARTBEAT_MS)) continue
      const result = await enqueueRun(task.id, 'schedule')
      if (result.status === 'not-found' || result.status === 'duplicate') continue
      // 入队后只回写该任务的 lastRunAt，避免把旧任务数组覆盖期间的新增/编辑/删除
      const updated = await updateTaskById(task.id, (latest) => ({
        ...latest,
        lastRunAt: now.toISOString(),
      }))
      if (!updated) continue
      await logActivity({
        level: 'info',
        source: '刮削任务',
        runId: `schedule:${task.id}:${now.toISOString()}`,
        groupId: `task:${task.id}`,
        groupLabel: updated.name,
        action: 'schedule-trigger',
        taskId: task.id,
        message: `定时触发任务「${updated.name}」`,
      })
    }
  } catch (err) {
    songloft.log.error(`scheduler tick failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 启动心跳（幂等）；VM 重载后 onInit 调用 */
export function startScheduler(): void {
  if (timerId) return
  timerId = setInterval(() => void tick(), 30_000)
}

export function stopScheduler(): void {
  if (timerId) {
    clearInterval(timerId)
    timerId = null
  }
}
