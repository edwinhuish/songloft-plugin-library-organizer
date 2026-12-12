/* ============================================================
   调度器：30s 心跳，检查到期任务入队执行器。
   驱逐重载后由 onInit 调 start() 重建。
   ============================================================ */

import { HEARTBEAT_MS, enqueueRun } from './executor'
import { logActivity } from './logger'
import { isTaskDue } from './schedule-due'
import { getTasks, setTasks } from './storage'

let timerId: ReturnType<typeof setInterval> | null = null

async function tick(): Promise<void> {
  try {
    const tasks = await getTasks()
    const now = new Date()
    for (const task of tasks) {
      if (!isTaskDue(task, now, HEARTBEAT_MS)) continue
      // lastRunAt 由 executor 在运行结束时写；此处立即入队防下一轮重复
      task.lastRunAt = now.toISOString()
      await enqueueRun(task.id, 'schedule')
      await logActivity({
        level: 'info',
        source: '刮削任务',
        message: `定时触发任务「${task.name}」`,
      })
    }
    // 有到期任务时把 lastRunAt 落盘（executor 结束时还会再写最终值）
    await setTasks(tasks)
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
