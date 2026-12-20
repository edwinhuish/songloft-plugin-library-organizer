/* ============================================================
   日志聚合纯函数

   操作日志：任务/来源 group → 单次执行 run → 摘要/逐条日志
   任务日志：任务 task → 每次运行 run → 子任务日志
   不再按 action/操作类型聚合；旧日志没有 runId/taskId 时按来源兼容归组。
   ============================================================ */

import type { ActivityLogEntry, RunLogEntry, RunLogLevel, SubtaskType } from '@/data/mock-data'
import type { TaskLogRun } from '@/lib/api'

export type LogRow = {
  id: string
  time: string
  level: RunLogLevel
  origin: string
  subtask?: SubtaskType
  message: string
  detail?: string
  /** 任务运行行只显示时分秒，完整日期由所属运行头展示 */
  displayTime?: string
  runId?: string
  groupId?: string
  groupLabel?: string
  taskId?: string
  /** 操作摘要行；同一次执行有结构化 entries 时，聚合正文默认不重复显示 */
  isSummary?: boolean
}

export type LogRunGroup = {
  key: string
  title: string
  time: string
  status?: TaskLogRun['status']
  trigger?: TaskLogRun['trigger']
  demo?: boolean
  duration?: string
  finishedAt?: string
  /** 摘要级别（操作日志） */
  level?: RunLogLevel
  rows: LogRow[]
  /** 结构化逐条行数，用于判断摘要是否需要在正文中隐藏 */
  entryCount: number
  errorCount: number
  warnCount: number
}

export type LogGroup = {
  key: string
  title: string
  subtitle: string
  taskId?: string
  runs: LogRunGroup[]
  totalRows: number
  errorCount: number
  warnCount: number
}

/** 列表页的列表项：一次执行 + 所属分组（提供任务名/来源上下文） */
export type FlatLogRun = { group: LogGroup; run: LogRunGroup }

export type LogFilters = {
  query: string
  levels: RunLogLevel[]
}

const TASK_NAME_PATTERN = /任务「([^」]+)」/

function highestLevel(rows: LogRow[]): RunLogLevel {
  if (rows.some((row) => row.level === 'error')) return 'error'
  if (rows.some((row) => row.level === 'warn')) return 'warn'
  if (rows.some((row) => row.level === 'success')) return 'success'
  return 'info'
}

function countLevels(rows: LogRow[]): { errorCount: number; warnCount: number } {
  return {
    errorCount: rows.filter((row) => row.level === 'error').length,
    warnCount: rows.filter((row) => row.level === 'warn').length,
  }
}

function timeValue(time: string): number {
  const value = Date.parse(time)
  return Number.isFinite(value) ? value : 0
}

/** 新记录在前；无法解析的旧 mock/展示时间保持原相对顺序 */
function sortNewestFirst<T>(items: T[], getTime: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index, time: timeValue(getTime(item)) }))
    .sort((a, b) => (a.time === b.time ? a.index - b.index : b.time - a.time))
    .map(({ item }) => item)
}

function inferOperationGroup(entry: ActivityLogEntry): {
  id: string
  label: string
  taskId?: string
} {
  const taskName = TASK_NAME_PATTERN.exec(entry.message)?.[1]?.trim()
  if (entry.taskId) {
    return {
      id: `task:${entry.taskId}`,
      label: entry.groupLabel?.trim() || taskName || entry.source,
      taskId: entry.taskId,
    }
  }
  // 没有 taskId 的旧日志同样按 source 归组；action/groupId 与消息中的任务名均不拆组。
  return { id: `source:${entry.source}`, label: entry.source }
}

function activitySummaryRow(entry: ActivityLogEntry): LogRow {
  return {
    id: entry.id,
    time: entry.time,
    level: entry.level,
    origin: entry.source,
    message: entry.message,
    ...(entry.detail && !entry.entries?.length ? { detail: entry.detail } : {}),
    runId: entry.runId,
    groupId: entry.groupId,
    groupLabel: entry.groupLabel,
    taskId: entry.taskId,
    isSummary: true,
  }
}

function activityEntryRows(entry: ActivityLogEntry): LogRow[] {
  return (entry.entries ?? []).map((item: RunLogEntry, index) => ({
    id: `${entry.id}-entry-${index}`,
    // 摘要 time 是完整 ISO 日期，逐条 item.time 只有 HH:mm:ss。
    time: `${entry.time.slice(0, 10)} ${item.time}`.trim(),
    level: item.level,
    origin: entry.source,
    ...(item.subtask ? { subtask: item.subtask } : {}),
    message: item.message,
    runId: entry.runId,
    groupId: entry.groupId,
    groupLabel: entry.groupLabel,
    taskId: entry.taskId,
  }))
}

/** 操作日志 → 任务/来源 → 单次执行；action/groupLabel 不再决定分组。 */
export function buildOperationGroups(entries: ActivityLogEntry[]): LogGroup[] {
  const groupMap = new Map<
    string,
    {
      label: string
      taskId?: string
      runs: Map<string, { summaries: ActivityLogEntry[]; rows: LogRow[] }>
    }
  >()

  for (const entry of entries) {
    const inferred = inferOperationGroup(entry)
    let group = groupMap.get(inferred.id)
    if (!group) {
      group = { label: inferred.label, taskId: inferred.taskId, runs: new Map() }
      groupMap.set(inferred.id, group)
    }
    const runKey = entry.runId ?? `legacy:${entry.id}`
    let run = group.runs.get(runKey)
    if (!run) {
      run = { summaries: [], rows: [] }
      group.runs.set(runKey, run)
    }
    run.summaries.push(entry)
    run.rows.push(activitySummaryRow(entry), ...activityEntryRows(entry))
  }

  const groups: LogGroup[] = []
  for (const [groupId, rawGroup] of groupMap) {
    const runs: LogRunGroup[] = []
    for (const [runKey, rawRun] of rawGroup.runs) {
      const summaries = rawRun.summaries
      const latest = summaries[summaries.length - 1]
      const summaryRows = summaries.map(activitySummaryRow)
      const entryCount = summaries.reduce((sum, item) => sum + (item.entries?.length ?? 0), 0)
      // 有结构化明细时，运行标题已展示摘要；正文和异常计数不再重复计入摘要行。
      // 行序新到旧：正文与摘要都按「最新在最上面」展示（全站日志统一约定）。
      const collected = entryCount > 0 ? rawRun.rows.filter((row) => !row.isSummary) : summaryRows
      const displayRows = collected.slice().reverse()
      const counts = countLevels(displayRows)
      runs.push({
        key: runKey,
        title: latest.message,
        time: latest.time,
        level: highestLevel(summaryRows),
        rows: displayRows,
        entryCount,
        ...counts,
      })
    }
    const sortedRuns = sortNewestFirst(runs, (run) => run.time)
    const allRows = sortedRuns.flatMap((run) => run.rows)
    const counts = countLevels(allRows)
    groups.push({
      key: groupId,
      title: rawGroup.label,
      subtitle: `${sortedRuns.length} 次执行`,
      ...(rawGroup.taskId ? { taskId: rawGroup.taskId } : {}),
      runs: sortedRuns,
      totalRows: allRows.length,
      ...counts,
    })
  }

  return sortNewestFirst(groups, (group) => group.runs[0]?.time ?? '')
}

/** 定时任务运行 → 任务 → 每次运行 */
export function buildTaskGroups(runs: TaskLogRun[]): LogGroup[] {
  const taskMap = new Map<string, { title: string; runs: TaskLogRun[] }>()
  for (const run of runs) {
    const taskId = run.taskId || run.taskName
    let task = taskMap.get(taskId)
    if (!task) {
      task = { title: run.taskName, runs: [] }
      taskMap.set(taskId, task)
    }
    task.runs.push(run)
  }

  const groups: LogGroup[] = []
  for (const [taskId, task] of taskMap) {
    const runGroups = task.runs.map((run): LogRunGroup => {
      // 行序新到旧：entries 原始顺序是旧→新，反转后最新一行排在最上面。
      const rows = run.entries
        .map((entry, index): LogRow => ({
          id: `${run.id}-${index}-${entry.time}`,
          time: `${run.startedAt} ${entry.time}`,
          displayTime: entry.time,
          level: entry.level,
          origin: run.taskName,
          ...(entry.subtask ? { subtask: entry.subtask } : {}),
          message: entry.message,
          runId: run.id,
          groupId: `task:${run.taskId}`,
          groupLabel: run.taskName,
          taskId: run.taskId,
        }))
        .reverse()
      const counts = countLevels(rows)
      return {
        key: run.id,
        title: run.demo ? '演练运行' : run.trigger === 'schedule' ? '定时执行' : '手动执行',
        time: run.startedAt,
        status: run.status,
        trigger: run.trigger,
        demo: run.demo,
        duration: run.duration,
        finishedAt: run.finishedAt,
        rows,
        entryCount: rows.length,
        ...counts,
      }
    })
    const sortedRuns = sortNewestFirst(runGroups, (run) => run.time)
    const allRows = sortedRuns.flatMap((run) => run.rows)
    const counts = countLevels(allRows)
    groups.push({
      key: `task:${taskId}`,
      title: task.title,
      subtitle: `${sortedRuns.length} 次运行`,
      taskId,
      runs: sortedRuns,
      totalRows: allRows.length,
      ...counts,
    })
  }
  return sortNewestFirst(groups, (group) => group.runs[0]?.time ?? '')
}

function rowMatches(row: LogRow, query: string, context: string[]): boolean {
  if (!query) return true
  return [
    row.message,
    row.origin,
    row.time,
    row.detail ?? '',
    row.subtask ?? '',
    row.groupLabel ?? '',
    row.taskId ?? '',
    ...context,
  ]
    .join('\n')
    .toLowerCase()
    .includes(query)
}

/**
 * 筛选后仍保持两级结构。查询命中组名/运行标题时，该组所有行都保留；
 * 级别筛选只保留匹配行，因此错误筛选不会把整次成功运行的 info 行带出。
 */
export function filterLogGroups(
  groups: LogGroup[],
  filters: LogFilters,
): { groups: LogGroup[]; rows: LogRow[]; runCount: number } {
  const query = filters.query.trim().toLowerCase()
  const levels = new Set(filters.levels)
  const filtered: LogGroup[] = []
  const matchedRuns: LogRunGroup[] = []

  for (const group of groups) {
    const groupRuns: LogRunGroup[] = []
    for (const run of group.runs) {
      const contextMatches = [group.title, run.title, run.duration ?? '']
        .join('\n')
        .toLowerCase()
        .includes(query)
      const rows = run.rows.filter((row) => {
        if (levels.size > 0 && !levels.has(row.level)) return false
        return rowMatches(row, query, contextMatches ? [group.title, run.title] : [])
      })
      if (rows.length === 0) continue
      const matchedRun = {
        ...run,
        rows,
        errorCount: rows.filter((row) => row.level === 'error').length,
        warnCount: rows.filter((row) => row.level === 'warn').length,
      }
      groupRuns.push(matchedRun)
      matchedRuns.push(matchedRun)
    }
    if (groupRuns.length === 0) continue
    const allRows = groupRuns.flatMap((run) => run.rows)
    filtered.push({
      ...group,
      runs: groupRuns,
      totalRows: allRows.length,
      errorCount: allRows.filter((row) => row.level === 'error').length,
      warnCount: allRows.filter((row) => row.level === 'warn').length,
    })
  }

  // 平铺按执行批次全局新到旧排列；批次内行序也已反转（最新在最上面）。
  const rows = sortNewestFirst(matchedRuns, (run) => run.time).flatMap((run) => run.rows)
  return { groups: filtered, rows, runCount: matchedRuns.length }
}

/** 跨分组摊平所有执行，全局按时间新到旧；日志列表页用它渲染左侧列表 */
export function flattenRuns(groups: LogGroup[]): FlatLogRun[] {
  return sortNewestFirst(
    groups.flatMap((group) => group.runs.map((run) => ({ group, run }))),
    (item) => item.run.time,
  )
}
