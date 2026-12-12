import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, Download, ScrollText, Search, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { LEVEL_META, LEVEL_ORDER } from '@/components/log-meta'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { activityLogs, initialTasks, subtaskLabel, taskRunLogs } from '@/data/mock-data'
import type { ActivityLogEntry, RunLogLevel, SubtaskType } from '@/data/mock-data'
import {
  apiMode,
  clearActivityLogsApi,
  clearTaskLogs,
  fetchActivityLogs,
  fetchTaskLogs,
} from '@/lib/api'
import type { TaskLogRun } from '@/lib/api'
import { cn } from '@/lib/utils'

/** 日志页的两个分区 */
type LogSection = 'operation' | 'schedule'

/** 分区统一后的日志行：操作日志与定时任务日志共用一套渲染 */
type LogRow = {
  id: string
  time: string
  level: RunLogLevel
  /** 来源模块（操作日志）或所属任务名（定时任务日志） */
  origin: string
  /** 子任务名，仅定时任务日志有 */
  subtask?: SubtaskType
  message: string
  detail?: string
}

const SECTION_META: Record<LogSection, { label: string; hint: string }> = {
  operation: { label: '操作日志', hint: '曲库工作台的人工操作与系统事件' },
  schedule: { label: '定时任务日志', hint: '刮削任务每次周期触发的执行记录' },
}

export function ActivityLogPage() {
  const [section, setSection] = useState<LogSection>('operation')
  const [query, setQuery] = useState('')
  const [levels, setLevels] = useState<RunLogLevel[]>([])
  const [cleared, setCleared] = useState(false)
  const [pendingClear, setPendingClear] = useState<LogSection | null>(null)
  /** 宿主模式下从后端拉取的操作日志；mock 模式为 null 直接用 mock 数据 */
  const [remoteLogs, setRemoteLogs] = useState<ActivityLogEntry[] | null>(null)
  /** 宿主模式下从后端拉取的定时任务日志；mock 模式为 null 直接用 mock 数据 */
  const [remoteTaskRuns, setRemoteTaskRuns] = useState<TaskLogRun[] | null>(null)

  // 换分区时清空筛选，避免上一分区的条件悄悄作用在新列表上（渲染期状态调整）
  const [renderedSection, setRenderedSection] = useState<LogSection>(section)
  if (renderedSection !== section) {
    setRenderedSection(section)
    setQuery('')
    setLevels([])
  }

  // 宿主模式：挂载时拉取后端操作日志与任务日志（await 之后的 setState，不在 effect 同步体内）
  useEffect(() => {
    if (apiMode === 'mock') return
    let cancelled = false
    fetchActivityLogs()
      .then((data) => {
        if (!cancelled) setRemoteLogs(data.logs)
      })
      .catch(() => {
        if (!cancelled) toast.error('无法连接插件后端，操作日志显示本地演示数据')
      })
    fetchTaskLogs()
      .then((runs) => {
        if (!cancelled) setRemoteTaskRuns(runs)
      })
      .catch(() => {
        if (!cancelled) toast.error('无法连接插件后端，任务日志显示本地演示数据')
      })
    return () => {
      cancelled = true
    }
  }, [])

  /** 定时任务日志：把所有任务的运行批次摊平成行，按时间倒序 */
  const scheduleRows = useMemo(() => {
    const rows: LogRow[] = []
    for (const run of remoteTaskRuns ?? mockScheduleRuns()) {
      for (const entry of run.entries) {
        rows.push({
          id: `${run.id}-${entry.time}-${entry.message}`,
          time: `${run.startedAt} ${entry.time}`,
          level: entry.level,
          origin: run.taskName,
          subtask: entry.subtask,
          message: entry.message,
        })
      }
    }
    return rows
  }, [remoteTaskRuns])

  const rows = useMemo<LogRow[]>(() => {
    if (cleared) return []
    const source: LogRow[] =
      section === 'operation'
        ? (remoteLogs ?? activityLogs).map((entry) => toRow(entry))
        : scheduleRows
    return source
  }, [section, scheduleRows, cleared, remoteLogs])

  const keyword = query.trim().toLowerCase()
  const visible = rows.filter((row) => {
    if (levels.length > 0 && !levels.includes(row.level)) return false
    if (!keyword) return true
    return (
      row.message.toLowerCase().includes(keyword) ||
      row.origin.toLowerCase().includes(keyword) ||
      row.time.toLowerCase().includes(keyword) ||
      (row.detail ?? '').toLowerCase().includes(keyword) ||
      (row.subtask ? subtaskLabel(row.subtask).toLowerCase().includes(keyword) : false)
    )
  })

  const filtering = levels.length > 0 || keyword.length > 0
  const resetFilters = () => {
    setQuery('')
    setLevels([])
  }

  const toggleLevel = (level: RunLogLevel) => {
    setLevels((prev) =>
      prev.includes(level) ? prev.filter((item) => item !== level) : [...prev, level],
    )
  }

  const exportLogs = () => {
    const lines = visible.map(
      (row) => `[${row.time}] [${LEVEL_META[row.level].label}] [${row.origin}] ${row.message}`,
    )
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${SECTION_META[section].label}-${new Date().toISOString().slice(0, 10)}.txt`
    anchor.click()
    URL.revokeObjectURL(url)
    toast.success('日志已导出', { description: `共 ${visible.length} 条，已下载为文本文件` })
  }

  const confirmClear = () => {
    if (!pendingClear) return
    setCleared(true)
    setPendingClear(null)
    resetFilters()
    if (apiMode !== 'mock') {
      if (pendingClear === 'operation') void clearActivityLogsApi()
      if (pendingClear === 'schedule') void clearTaskLogs()
    }
    toast.success('日志已清空', { description: SECTION_META[pendingClear].label })
  }

  const levelCount = (level: RunLogLevel) => rows.filter((row) => row.level === level).length

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-4 p-4 pb-16 md:p-6">
        {/* 标题 */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] leading-7 font-medium tracking-tight">日志</h1>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              曲库工作台的操作记录，与定时任务每次执行的完整日志
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportLogs}
                  disabled={visible.length === 0}
                >
                  <Download className="size-4" />
                  导出
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">把当前筛选结果下载为文本文件</TooltipContent>
            </Tooltip>
            <Button
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => setPendingClear(section)}
              disabled={rows.length === 0}
            >
              <Trash2 className="size-4" />
              清空
            </Button>
          </div>
        </div>

        {/* 分区切换 + 搜索 + 级别筛选 */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-full bg-surface-container p-1">
            {(Object.keys(SECTION_META) as LogSection[]).map((key) => {
              const active = section === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSection(key)}
                  aria-pressed={active}
                  className={cn(
                    'flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                    active
                      ? 'bg-surface-lowest text-foreground elevation-1'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {key === 'operation' ? (
                    <ScrollText className="size-3.5" strokeWidth={2} />
                  ) : (
                    <CalendarClock className="size-3.5" strokeWidth={2} />
                  )}
                  {SECTION_META[key].label}
                </button>
              )
            })}
          </div>

          <div className="flex h-9 min-w-[180px] flex-1 items-center gap-1.5 rounded-lg border border-outline-variant/70 bg-surface-lowest px-2.5 transition-colors focus-within:border-primary focus-within:ring-[3px] focus-within:ring-ring/30 dark:bg-surface-low sm:max-w-[280px]">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索内容、来源或时间"
              aria-label="搜索日志"
              className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground"
            />
            {query && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
                className="grid size-4 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-3" strokeWidth={2.5} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="按级别筛选">
            {LEVEL_ORDER.map((level) => {
              const { Icon, label } = LEVEL_META[level]
              const active = levels.includes(level)
              const count = levelCount(level)
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleLevel(level)}
                  className={cn(
                    'flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11.5px] transition-colors outline-none',
                    'focus-visible:ring-[3px] focus-visible:ring-ring/40',
                    active
                      ? 'border-primary/45 bg-primary-container/55 text-on-primary-container'
                      : 'border-outline-variant/60 text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <Icon className="size-3" strokeWidth={2.2} />
                  {label}
                  <span className="tabular-nums opacity-70">{count}</span>
                </button>
              )
            })}
          </div>
        </div>

        <p className="px-1 text-[11px] text-muted-foreground">{SECTION_META[section].hint}</p>

        {/* 日志列表 */}
        <div className="overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1">
          {rows.length === 0 ? (
            <EmptyState cleared={cleared} section={section} />
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
              <Search className="size-5 text-muted-foreground" strokeWidth={1.6} />
              <p className="text-[13px] font-medium">没有匹配的日志</p>
              <p className="text-[11.5px] text-muted-foreground">换个关键字，或清空筛选条件</p>
              {filtering && (
                <Button variant="ghost" size="sm" onClick={resetFilters}>
                  清空筛选
                </Button>
              )}
            </div>
          ) : (
            visible.map((row, index) => (
              <LogItem key={row.id} row={row} last={index === visible.length - 1} />
            ))
          )}
        </div>

        <p className="px-1 text-[11px] text-muted-foreground">
          {filtering ? `筛选出 ${visible.length} / ${rows.length} 条` : `共 ${rows.length} 条`} ·
          {apiMode === 'mock'
            ? '日志仅保存在当前浏览器（演示用），接入后端后落盘到插件存储'
            : '日志已持久化到插件数据目录（JSONL），超出保留条数自动轮转'}
        </p>
      </div>

      {/* 清空确认 */}
      <Dialog open={Boolean(pendingClear)} onOpenChange={(open) => !open && setPendingClear(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-lg">
              清空{pendingClear && SECTION_META[pendingClear].label}
            </DialogTitle>
            <DialogDescription>
              将删除该分区的全部 {rows.length}{' '}
              条日志，操作无法恢复。定时任务日志清空后不影响任务配置。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingClear(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={confirmClear}>
              清空
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 操作日志 → 统一行结构 */
function toRow(entry: ActivityLogEntry): LogRow {
  return {
    id: entry.id,
    time: entry.time,
    level: entry.level,
    origin: entry.source,
    message: entry.message,
    detail: entry.detail,
  }
}

/** mock 模式按任务 id 从任务清单还原任务名 */
function taskNameOf(taskId: string): string {
  return initialTasks.find((task) => task.id === taskId)?.name ?? taskId
}

/** mock 模式的任务运行批次：沿用演示数据形状拼出摊平行 */
function mockScheduleRuns(): TaskLogRun[] {
  const runs: TaskLogRun[] = []
  for (const [taskId, batches] of Object.entries(taskRunLogs)) {
    const taskName = taskNameOf(taskId)
    for (const batch of batches) {
      runs.push({
        id: batch.id,
        taskId,
        taskName,
        startedAt: batch.startedAt,
        ...(batch.finishedAt ? { finishedAt: batch.finishedAt } : {}),
        duration: batch.duration,
        status: batch.status,
        trigger: 'schedule',
        demo: false,
        entries: batch.entries,
      })
    }
  }
  return runs
}

function LogItem({ row, last }: { row: LogRow; last: boolean }) {
  const { Icon, className, label } = LEVEL_META[row.level]
  return (
    <div
      className={cn(
        'flex gap-3 px-4 py-3 transition-colors hover:bg-state-hover',
        !last && 'border-b border-outline-variant/35',
      )}
    >
      <Icon
        className={cn('mt-0.5 size-4 shrink-0', className)}
        strokeWidth={2}
        aria-label={label}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
            {row.time}
          </span>
          <span className="rounded-md bg-surface-container px-1.5 py-px text-[10.5px] text-muted-foreground">
            {row.origin}
          </span>
          {row.subtask && (
            <span className="text-[10.5px] font-medium text-foreground/70">
              {subtaskLabel(row.subtask)}
            </span>
          )}
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed break-words text-foreground/90">
          {row.message}
        </p>
        {row.detail && (
          <p className="mt-0.5 font-mono text-[11px] break-all text-muted-foreground">
            {row.detail}
          </p>
        )}
      </div>
    </div>
  )
}

function EmptyState({ cleared, section }: { cleared: boolean; section: LogSection }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-20 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-surface-container text-muted-foreground">
        <ScrollText className="size-6" strokeWidth={1.6} />
      </span>
      <p className="text-[14px] font-medium">{cleared ? '日志已清空' : '暂无日志'}</p>
      <p className="max-w-xs text-[12px] text-muted-foreground">
        {cleared
          ? `${SECTION_META[section].label}已全部删除，新的记录会随后续操作出现`
          : '在曲库工作台执行操作，或等定时任务触发后这里会出现记录'}
      </p>
    </div>
  )
}
