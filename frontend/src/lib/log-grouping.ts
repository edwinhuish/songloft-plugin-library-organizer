/* ============================================================
   日志聚合纯函数

   操作日志：操作类型 group → 单次执行 run → 摘要/逐条日志
   任务日志：任务 task → 每次运行 run → 子任务日志
   旧日志没有 runId/groupId 时，从来源与摘要兼容推断。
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

export type LogFilters = {
  query: string
  levels: RunLogLevel[]
}

const ACTION_LABEL_PATTERN = /批量操作(?:失败|完成)：([^（(]+)/
const TASK_NAME_PATTERN = /任务「([^」]+)」/

/** 旧版日志没有结构化 action，按消息关键词归到常用操作类型 */
const LEGACY_OPERATION_CATEGORIES: { id: string; label: string; pattern: RegExp }[] = [
  { id: 'scrape', label: '元数据刮削', pattern: /刮削|检索源|封面|歌词|AcoustID|声纹/i },
  { id: 'organize', label: '文件整理与重命名', pattern: /整理|重命名|移动|归位|文本替换|文件名/ },
  { id: 'garbled', label: '乱码与简繁修复', pattern: /乱码|简繁|繁体|简体/ },
  { id: 'cue', label: 'CUE 切分', pattern: /CUE|切割|切出.*轨/i },
  { id: 'clean', label: '目录清理', pattern: /空文件夹|清理|删除.*目录/ },
  { id: 'convert', label: '格式转换', pattern: /转换|转码|FFmpeg/i },
  { id: 'loudness', label: '响度归一化', pattern: /响度|归一化|loudnorm/i },
  { id: 'duplicate', label: '重复曲目检查', pattern: /重复|冗余/ },
  { id: 'index', label: '曲库索引', pattern: /索引/ },
  { id: 'scan', label: '曲库扫描', pattern: /扫描|曲库根目录/ },
]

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

function inferOperationGroup(entry: ActivityLogEntry): { id: string; label: string } {
  if (entry.taskId) return { id: `task:${entry.taskId}`, label: entry.groupLabel ?? entry.source }
  const taskName = TASK_NAME_PATTERN.exec(entry.message)?.[1]
  if (entry.source === '刮削任务' && taskName) {
    return { id: `legacy-task:${taskName}`, label: taskName }
  }
  const actionName = ACTION_LABEL_PATTERN.exec(entry.message)?.[1]?.trim()
  if (actionName) return { id: `legacy-action:${actionName}`, label: actionName }
  for (const category of LEGACY_OPERATION_CATEGORIES) {
    if (category.pattern.test(entry.message))
      return { id: `legacy:${category.id}`, label: category.label }
  }
  if (entry.source === '系统') return { id: 'system', label: '系统事件' }
  if (entry.source === '刮削任务') return { id: 'task-events', label: '任务配置与触发' }
  return { id: 'workbench', label: '其他工作台操作' }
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

/** 操作日志 → 操作类型 → 单次执行 */
export function buildOperationGroups(entries: ActivityLogEntry[]): LogGroup[] {
  const groupMap = new Map<
    string,
    { label: string; runs: Map<string, { summaries: ActivityLogEntry[]; rows: LogRow[] }> }
  >()

  for (const entry of entries) {
    const inferred = inferOperationGroup(entry)
    const groupId = entry.groupId ?? inferred.id
    const groupLabel = entry.groupLabel ?? inferred.label
    let group = groupMap.get(groupId)
    if (!group) {
      group = { label: groupLabel, runs: new Map() }
      groupMap.set(groupId, group)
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
      const displayRows = entryCount > 0 ? rawRun.rows.filter((row) => !row.isSummary) : summaryRows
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
      const rows = run.entries.map((entry, index): LogRow => ({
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
  const flatRows: LogRow[] = []
  let runCount = 0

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
      groupRuns.push({
        ...run,
        rows,
        errorCount: rows.filter((row) => row.level === 'error').length,
        warnCount: rows.filter((row) => row.level === 'warn').length,
      })
      flatRows.push(...rows)
      runCount++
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

  return { groups: filtered, rows: flatRows, runCount }
}
