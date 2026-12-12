/* ============================================================
   调度推算（后端版）：与前端 lib/schedule.ts 同语义的实现
   前端负责「预览下次运行」，后端负责「判定是否到期」。两者的
   interval 对齐语义（cron 步进）必须一致，否则预览与实际触发对不上。
   ============================================================ */

import type { ScheduleSpec, ScheduleTask } from './types'

function timeToParts(time: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}

/** interval 语义的到期判定：与前端 computeNextRuns 的 cron 步进一致 */
function intervalDue(
  spec: Extract<ScheduleSpec, { kind: 'interval' }>,
  now: Date,
  windowMs: number,
): boolean {
  if (!Number.isInteger(spec.every) || spec.every < 1) return false
  // 槽位起点（本地时间）与窗口内偏移；定时器可能漂移几秒，不能只认 0 秒
  const slot = intervalSlotStart(spec, now)
  const within = now.getTime() - slot >= 0 && now.getTime() - slot < windowMs
  if (!within) return false
  if (spec.unit === 'minute') return now.getMinutes() % spec.every === 0
  if (spec.unit === 'hour') return now.getHours() % spec.every === 0
  // 每 N 天：1970-01-01 锚点的整数天序号，午夜触发
  const dayIndex = Math.floor(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000,
  )
  return dayIndex % spec.every === 0
}

/** 当前 interval 槽位的起点（本地时间），用于 lastRunAt 防重复 */
function intervalSlotStart(spec: Extract<ScheduleSpec, { kind: 'interval' }>, now: Date): number {
  const slot = new Date(now)
  if (spec.unit === 'minute') {
    slot.setSeconds(0, 0)
    return slot.getTime()
  }
  if (spec.unit === 'hour') {
    slot.setMinutes(0, 0, 0)
    return slot.getTime()
  }
  slot.setHours(0, 0, 0, 0)
  return slot.getTime()
}

/** timed 周期的到期判定：当前时刻命中配置的时:分（±心跳窗口内只触发一次） */
function timedDue(
  spec: Extract<ScheduleSpec, { kind: 'daily' | 'weekly' | 'monthly' }>,
  now: Date,
  windowMs: number,
): boolean {
  const parts = timeToParts(spec.time)
  if (!parts) return false
  const target = new Date(now)
  target.setHours(parts.hour, parts.minute, 0, 0)
  const diff = now.getTime() - target.getTime()
  if (diff < 0 || diff >= windowMs) return false

  if (spec.kind === 'weekly') return spec.weekdays.includes(now.getDay())
  if (spec.kind === 'monthly') return spec.days.includes(now.getDate())
  return true
}

/**
 * 判定任务此刻是否应触发。
 * - interval：分钟/小时对齐槽位即触发（配合 lastRunAt 防重复）
 * - timed：命中时:分 且距心跳窗口起点未跑过（lastRunAt 在窗口前）
 * - once：指定时刻已过且从未运行
 * 返回 true 表示 executor 应入队。
 */
export function isTaskDue(task: ScheduleTask, now: Date, heartbeatMs: number): boolean {
  if (!task.enabled) return false
  const spec = task.schedule
  const last = task.lastRunAt ? new Date(task.lastRunAt).getTime() : 0

  switch (spec.kind) {
    case 'interval': {
      if (!intervalDue(spec, now, heartbeatMs)) return false
      // 本槽位已跑过则跳过：上次运行时间不早于当前槽位起点
      const slotStart = intervalSlotStart(spec, now)
      return last < slotStart
    }
    case 'daily':
    case 'weekly':
    case 'monthly': {
      if (!timedDue(spec, now, heartbeatMs)) return false
      // 心跳窗口内防重复：本窗口起点之后没跑过才触发
      const target = new Date(now)
      const parts = timeToParts(spec.time)
      if (!parts) return false
      target.setHours(parts.hour, parts.minute, 0, 0)
      return last < target.getTime()
    }
    case 'once': {
      const target = new Date(spec.datetime)
      if (Number.isNaN(target.getTime())) return false
      // 时刻已到且从未跑过 → 触发一次；跑过后任务不再到期
      return last === 0 && now.getTime() >= target.getTime()
    }
  }
}
/** once 任务跑过之后应自动停用，避免每次心跳重复判断 */
export function shouldAutoDisable(task: ScheduleTask): boolean {
  return task.schedule.kind === 'once'
}
