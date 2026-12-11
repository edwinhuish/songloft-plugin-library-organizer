import type { IntervalUnit, ScheduleSpec } from '@/data/mock-data'

/** 星期标签，索引即 Date#getDay()；0 为周日 */
export const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

/** 星期短标签，用于一行排开的紧凑选择器 */
export const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'] as const

/** 间隔执行可选单位，max 为该单位下 N 的合法上限 */
export const INTERVAL_UNITS: { value: IntervalUnit; label: string; max: number }[] = [
  { value: 'minute', label: '分钟', max: 59 },
  { value: 'hour', label: '小时', max: 23 },
  { value: 'day', label: '天', max: 30 },
]

const TIME_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/

const pad = (value: number) => String(value).padStart(2, '0')

function timeToParts(time: string): { hour: number; minute: number } | null {
  const matched = TIME_PATTERN.exec(time)
  if (!matched) return null
  const hour = Number(matched[1])
  const minute = Number(matched[2])
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}

/** 起算点：秒与毫秒归零，避免预览出现 14:03:27 这类秒级噪声 */
function baseNow(from: Date): Date {
  const next = new Date(from)
  next.setMilliseconds(0)
  return next
}

/** 把周期配置翻译成一句人类可读的说明，用于任务列表展示 */
export function describeSchedule(spec: ScheduleSpec): string {
  switch (spec.kind) {
    case 'interval': {
      const unit = INTERVAL_UNITS.find((item) => item.value === spec.unit)
      return `每 ${spec.every} ${unit?.label ?? '分钟'}`
    }
    case 'daily':
      return `每天 ${spec.time}`
    case 'weekly': {
      const labels = [...spec.weekdays].sort((a, b) => a - b).map((day) => WEEKDAY_LABELS[day])
      return `每${labels.join('、')} ${spec.time}`
    }
    case 'monthly': {
      const days = [...spec.days].sort((a, b) => a - b).join('、')
      return `每月 ${days} 日 ${spec.time}`
    }
    case 'once':
      return spec.datetime ? `${spec.datetime.replace('T', ' ')} 仅一次` : '待选择时间 · 仅一次'
  }
}

/** 生成 cron 表达式；「每 N 天」与单次执行无法用 cron 精确表达，返回空串 */
export function scheduleToCron(spec: ScheduleSpec): string {
  switch (spec.kind) {
    case 'interval': {
      if (spec.unit === 'minute') return `*/${spec.every} * * * *`
      if (spec.unit === 'hour') return `0 */${spec.every} * * *`
      return ''
    }
    case 'daily': {
      const parts = timeToParts(spec.time)
      if (!parts) return ''
      return `${parts.minute} ${parts.hour} * * *`
    }
    case 'weekly': {
      const parts = timeToParts(spec.time)
      if (!parts || spec.weekdays.length === 0) return ''
      return `${parts.minute} ${parts.hour} * * ${[...spec.weekdays].sort((a, b) => a - b).join(',')}`
    }
    case 'monthly': {
      const parts = timeToParts(spec.time)
      if (!parts || spec.days.length === 0) return ''
      return `${parts.minute} ${parts.hour} ${[...spec.days].sort((a, b) => a - b).join(',')} * *`
    }
    case 'once':
      return ''
  }
}

/** 间隔类周期：按 cron 的步进语义对齐（分钟对齐到 N 的倍数、小时对齐到整点、天对齐到 0 点） */
function intervalRuns(
  spec: Extract<ScheduleSpec, { kind: 'interval' }>,
  count: number,
  from: Date,
) {
  const runs: Date[] = []
  const every = spec.every
  if (!Number.isInteger(every) || every < 1) return runs

  const cursor = baseNow(from)
  if (spec.unit === 'minute') {
    cursor.setSeconds(0, 0)
    if (cursor.getTime() <= from.getTime()) cursor.setMinutes(cursor.getMinutes() + 1)
    while (cursor.getMinutes() % every !== 0) cursor.setMinutes(cursor.getMinutes() + 1)
    while (runs.length < count) {
      runs.push(new Date(cursor))
      cursor.setMinutes(cursor.getMinutes() + every)
    }
    return runs
  }

  if (spec.unit === 'hour') {
    cursor.setMinutes(0, 0, 0)
    if (cursor.getTime() <= from.getTime()) cursor.setHours(cursor.getHours() + 1)
    while (cursor.getHours() % every !== 0) cursor.setHours(cursor.getHours() + 1)
    while (runs.length < count) {
      runs.push(new Date(cursor))
      cursor.setHours(cursor.getHours() + every)
    }
    return runs
  }

  // 「每 N 天」以 1970-01-01 为锚点取整数天序号，保证同一配置任何时候预览一致
  cursor.setHours(0, 0, 0, 0)
  cursor.setDate(cursor.getDate() + 1)
  const dayIndex = (value: Date) =>
    Math.floor(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000)
  while (dayIndex(cursor) % every !== 0) cursor.setDate(cursor.getDate() + 1)
  while (runs.length < count) {
    runs.push(new Date(cursor))
    cursor.setDate(cursor.getDate() + every)
  }
  return runs
}

/**
 * 计算接下来的执行时间。配置非法时返回空数组，调用方据此展示占位或错误。
 * `from` 可注入，便于测试与「以某个时间为基准」的预览。
 */
export function computeNextRuns(spec: ScheduleSpec, count = 3, from = new Date()): Date[] {
  if (count <= 0) return []

  switch (spec.kind) {
    case 'interval':
      return intervalRuns(spec, count, from)

    case 'daily': {
      const parts = timeToParts(spec.time)
      if (!parts) return []
      const cursor = baseNow(from)
      cursor.setHours(parts.hour, parts.minute, 0, 0)
      if (cursor.getTime() <= from.getTime()) cursor.setDate(cursor.getDate() + 1)
      const runs: Date[] = []
      while (runs.length < count) {
        runs.push(new Date(cursor))
        cursor.setDate(cursor.getDate() + 1)
      }
      return runs
    }

    case 'weekly': {
      const parts = timeToParts(spec.time)
      if (!parts || spec.weekdays.length === 0) return []
      const runs: Date[] = []
      for (let offset = 0; offset < 400 && runs.length < count; offset += 1) {
        const cursor = baseNow(from)
        cursor.setDate(cursor.getDate() + offset)
        cursor.setHours(parts.hour, parts.minute, 0, 0)
        if (cursor.getTime() <= from.getTime()) continue
        if (spec.weekdays.includes(cursor.getDay())) runs.push(cursor)
      }
      return runs
    }

    case 'monthly': {
      const parts = timeToParts(spec.time)
      if (!parts || spec.days.length === 0) return []
      const runs: Date[] = []
      // 逐月推进，遇到当月不存在该日期（如 2 月 31 日）自动跳过
      for (let offset = 0; offset < 36 && runs.length < count; offset += 1) {
        const month = from.getMonth() + offset
        for (const day of [...spec.days].sort((a, b) => a - b)) {
          const cursor = new Date(from.getFullYear(), month, day, parts.hour, parts.minute, 0, 0)
          if (cursor.getDate() !== day) continue
          if (cursor.getTime() <= from.getTime()) continue
          runs.push(cursor)
          if (runs.length === count) break
        }
      }
      return runs
    }

    case 'once': {
      const target = new Date(spec.datetime)
      if (Number.isNaN(target.getTime()) || target.getTime() <= from.getTime()) return []
      return [target]
    }
  }
}

/** 校验周期配置，返回错误文案；null 表示合法 */
export function validateSchedule(spec: ScheduleSpec, now = new Date()): string | null {
  switch (spec.kind) {
    case 'interval': {
      const unit = INTERVAL_UNITS.find((item) => item.value === spec.unit)
      if (!unit) return '请选择间隔单位'
      if (!Number.isInteger(spec.every) || spec.every < 1) return '间隔必须是大于 0 的整数'
      if (spec.every > unit.max) return `按${unit.label}执行时，间隔不能超过 ${unit.max}`
      return null
    }
    case 'daily':
      return timeToParts(spec.time) ? null : '请选择有效的执行时间'

    case 'weekly': {
      if (spec.weekdays.length === 0) return '请至少选择一个星期'
      if (spec.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
        return '星期取值不合法'
      return timeToParts(spec.time) ? null : '请选择有效的执行时间'
    }

    case 'monthly': {
      if (spec.days.length === 0) return '请至少选择一个日期'
      if (spec.days.some((day) => !Number.isInteger(day) || day < 1 || day > 31))
        return '日期必须在 1–31 之间'
      return timeToParts(spec.time) ? null : '请选择有效的执行时间'
    }

    case 'once': {
      const target = new Date(spec.datetime)
      if (!spec.datetime || Number.isNaN(target.getTime())) return '请选择完整的执行时间'
      if (target.getTime() <= now.getTime()) return '单次执行时间必须晚于当前时间'
      return null
    }
  }
}

/** 预览用时间格式：今天 / 明天 / 月-日 / 年-月-日，含秒时一并显示秒 */
export function formatRunTime(date: Date, now = new Date()): string {
  const clock =
    date.getSeconds() > 0
      ? `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
      : `${pad(date.getHours())}:${pad(date.getMinutes())}`

  const startOfDay = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000)

  if (dayDiff === 0) return `今天 ${clock}`
  if (dayDiff === 1) return `明天 ${clock}`
  if (date.getFullYear() === now.getFullYear())
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}
