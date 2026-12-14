import { useEffect, useMemo, useState } from 'react'
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Download,
  FileWarning,
  Folder,
  List,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  X,
} from 'lucide-react'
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
import { subtaskLabel } from '@/data/mock-data'
import type { ActivityLogEntry, RunLogLevel } from '@/data/mock-data'
import { clearActivityLogsApi, clearTaskLogs, fetchActivityLogs, fetchTaskLogs } from '@/lib/api'
import type { TaskLogRun } from '@/lib/api'
import { buildOperationGroups, buildTaskGroups, filterLogGroups } from '@/lib/log-grouping'
import type { LogGroup, LogRow, LogRunGroup } from '@/lib/log-grouping'
import { cn } from '@/lib/utils'

/** 日志页的两个分区 */
type LogSection = 'operation' | 'schedule'
type ViewMode = 'task' | 'timeline'

const SECTION_META: Record<LogSection, { label: string; hint: string }> = {
  operation: { label: '操作日志', hint: '曲库工作台的人工操作与系统事件' },
  schedule: { label: '定时任务日志', hint: '刮削任务每次周期触发的执行记录' },
}

export function ActivityLogPage() {
  const [section, setSection] = useState<LogSection>('operation')
  const [viewMode, setViewMode] = useState<ViewMode>('task')
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [collapsedRuns, setCollapsedRuns] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [levels, setLevels] = useState<RunLogLevel[]>([])
  const [cleared, setCleared] = useState(false)
  const [pendingClear, setPendingClear] = useState<LogSection | null>(null)
  const [clearing, setClearing] = useState(false)
  /** 从后端拉取的操作日志；null 表示尚未返回 */
  const [remoteLogs, setRemoteLogs] = useState<ActivityLogEntry[] | null>(null)
  /** 从后端拉取的定时任务日志；null 表示尚未返回 */
  const [remoteTaskRuns, setRemoteTaskRuns] = useState<TaskLogRun[] | null>(null)
  /** 拉取失败信息：区分「加载中」与「加载失败」，失败时不再显示假日志 */
  const [loadError, setLoadError] = useState<string | null>(null)

  // 换分区时清空筛选，避免上一分区的条件悄悄作用在新列表上（渲染期状态调整）
  const [renderedSection, setRenderedSection] = useState<LogSection>(section)
  if (renderedSection !== section) {
    setRenderedSection(section)
    setQuery('')
    setLevels([])
    // 清空状态按分区隔离；切回来时不误显示「已清空」。
    setCleared(false)
  }

  // 挂载时拉取后端操作日志与任务日志（await 之后的 setState，不在 effect 同步体内）
  useEffect(() => {
    let cancelled = false
    fetchActivityLogs()
      .then((data) => {
        if (!cancelled) setRemoteLogs(data.logs)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setRemoteLogs([])
        setLoadError(err instanceof Error ? err.message : '操作日志读取失败')
      })
    fetchTaskLogs()
      .then((runs) => {
        if (!cancelled) setRemoteTaskRuns(runs)
      })
      .catch(() => {
        if (!cancelled) setRemoteTaskRuns([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const loading = remoteLogs === null || remoteTaskRuns === null

  const groups = useMemo<LogGroup[]>(() => {
    if (cleared) return []
    return section === 'operation'
      ? buildOperationGroups(remoteLogs ?? [])
      : buildTaskGroups(remoteTaskRuns ?? [])
  }, [cleared, section, remoteLogs, remoteTaskRuns])

  const filtered = useMemo(
    () => filterLogGroups(groups, { query, levels }),
    [groups, query, levels],
  )
  const rows = useMemo(
    () => groups.flatMap((group) => group.runs.flatMap((run) => run.rows)),
    [groups],
  )
  const visible = filtered.rows
  const filtering = levels.length > 0 || query.trim().length > 0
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
    const lines: string[] = []
    for (const group of filtered.groups) {
      lines.push(`# ${group.title}（${group.subtitle}）`)
      for (const run of group.runs) {
        lines.push(`## ${run.title} · ${run.time}${run.duration ? ` · ${run.duration}` : ''}`)
        for (const row of run.rows) {
          lines.push(
            `[${row.time}] [${LEVEL_META[row.level].label}] [${row.origin}] ${row.message}`,
          )
          if (row.detail) lines.push(row.detail)
        }
      }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${SECTION_META[section].label}-${new Date().toISOString().slice(0, 10)}.txt`
    anchor.click()
    URL.revokeObjectURL(url)
    toast.success('日志已导出', { description: `共 ${visible.length} 条，已下载为文本文件` })
  }

  const confirmClear = async () => {
    const sectionToClear = pendingClear
    if (!sectionToClear || clearing) return
    setClearing(true)
    try {
      if (sectionToClear === 'operation') await clearActivityLogsApi()
      else await clearTaskLogs()

      // 仅在服务端确认删除成功后更新界面，避免失败时假清空。
      if (sectionToClear === 'operation') setRemoteLogs([])
      else setRemoteTaskRuns([])
      setCleared(true)
      setPendingClear(null)
      resetFilters()
      toast.success('日志已清空', { description: SECTION_META[sectionToClear].label })
    } catch (error) {
      toast.error('清空失败', {
        description: error instanceof Error ? error.message : '请稍后重试',
      })
    } finally {
      setClearing(false)
    }
  }

  const levelCount = (level: RunLogLevel) => rows.filter((row) => row.level === level).length
  const toggleSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
    setter((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const allGroupKeys = filtered.groups.map((group) => group.key)
  const allRunKeys = filtered.groups.flatMap((group) => group.runs.map((run) => run.key))
  const allCollapsed =
    allGroupKeys.length > 0 && allGroupKeys.every((key) => collapsedGroups.has(key))
  const setAllCollapsed = (collapsed: boolean) => {
    setCollapsedGroups(collapsed ? new Set(allGroupKeys) : new Set())
    if (collapsed) setCollapsedRuns(new Set(allRunKeys))
  }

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

          <div
            className="flex rounded-lg border border-outline-variant/60 p-0.5"
            role="group"
            aria-label="日志显示方式"
          >
            <button
              type="button"
              aria-pressed={viewMode === 'task'}
              onClick={() => setViewMode('task')}
              className={cn(
                'flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                viewMode === 'task'
                  ? 'bg-surface-container font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Folder className="size-3.5" />
              按任务
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'timeline'}
              onClick={() => setViewMode('timeline')}
              className={cn(
                'flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                viewMode === 'timeline'
                  ? 'bg-surface-container font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <List className="size-3.5" />
              平铺
            </button>
          </div>

          {viewMode === 'task' && filtered.groups.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setAllCollapsed(!allCollapsed)}>
              {allCollapsed ? '全部展开' : '全部折叠'}
            </Button>
          )}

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
          {loading ? (
            <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
              <RefreshCw className="size-5 animate-spin text-muted-foreground" strokeWidth={1.6} />
              <p className="text-[13px] font-medium">正在读取日志…</p>
            </div>
          ) : loadError && section === 'operation' ? (
            <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
              <FileWarning className="size-5 text-destructive" strokeWidth={1.6} />
              <p className="text-[13px] font-medium">日志读取失败</p>
              <p className="max-w-sm text-[11.5px] break-words text-muted-foreground">
                {loadError}
              </p>
            </div>
          ) : rows.length === 0 ? (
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
          ) : viewMode === 'timeline' ? (
            visible.map((row, index) => (
              <LogItem key={row.id} row={row} last={index === visible.length - 1} />
            ))
          ) : (
            <div className="divide-y divide-outline-variant/35">
              {filtered.groups.map((group) => (
                <LogGroupSection
                  key={group.key}
                  group={group}
                  operation={section === 'operation'}
                  filtering={filtering}
                  collapsed={collapsedGroups.has(group.key)}
                  collapsedRuns={collapsedRuns}
                  onToggleGroup={() => toggleSet(setCollapsedGroups, group.key)}
                  onToggleRun={(key) => toggleSet(setCollapsedRuns, key)}
                />
              ))}
            </div>
          )}
        </div>

        <p className="px-1 text-[11px] text-muted-foreground">
          {filtering
            ? `筛选出 ${filtered.runCount} 个批次、${visible.length} / ${rows.length} 条`
            : `共 ${groups.length} 个分组、${filtered.runCount} 个批次、${rows.length} 条`}{' '}
          · 日志已持久化到插件数据目录（JSONL），超出保留条数自动轮转
        </p>
      </div>

      {/* 清空确认 */}
      <Dialog
        open={Boolean(pendingClear)}
        onOpenChange={(open) => {
          if (!open && !clearing) setPendingClear(null)
        }}
      >
        <DialogContent
          className="max-w-sm"
          showCloseButton={!clearing}
          onEscapeKeyDown={(event) => {
            if (clearing) event.preventDefault()
          }}
          onInteractOutside={(event) => {
            if (clearing) event.preventDefault()
          }}
        >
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
            <Button variant="ghost" disabled={clearing} onClick={() => setPendingClear(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={clearing} onClick={confirmClear}>
              {clearing ? '清空中…' : '清空'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function LogGroupSection({
  group,
  operation,
  filtering,
  collapsed,
  collapsedRuns,
  onToggleGroup,
  onToggleRun,
}: {
  group: LogGroup
  operation: boolean
  filtering: boolean
  collapsed: boolean
  collapsedRuns: Set<string>
  onToggleGroup: () => void
  onToggleRun: (key: string) => void
}) {
  const groupOpen = filtering || !collapsed
  const latest = group.runs[0]
  return (
    <section>
      <button
        type="button"
        onClick={onToggleGroup}
        aria-expanded={groupOpen}
        className="flex w-full cursor-pointer items-center gap-3 bg-surface-low px-4 py-3 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/40"
      >
        {groupOpen ? (
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-container text-muted-foreground">
          {operation ? <Play className="size-3.5" /> : <Folder className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-[13px] font-medium">{group.title}</span>
            <span className="rounded-full bg-surface-container px-2 py-0.5 text-[10.5px] text-muted-foreground tabular-nums">
              {group.subtitle}
            </span>
            {group.errorCount > 0 && (
              <span className="text-[10.5px] font-medium text-error">{group.errorCount} 错误</span>
            )}
            {group.warnCount > 0 && (
              <span className="text-[10.5px] font-medium text-[var(--warning)]">
                {group.warnCount} 警告
              </span>
            )}
          </span>
          <span className="mt-0.5 block truncate font-mono text-[10.5px] text-muted-foreground">
            最近：{latest?.time}
          </span>
        </span>
      </button>

      {groupOpen && (
        <div className="border-t border-outline-variant/25">
          {group.runs.map((run, runIndex) => (
            <LogRunSection
              key={run.key}
              run={run}
              operation={operation}
              filtering={filtering}
              defaultOpen={runIndex === 0}
              collapsed={collapsedRuns.has(run.key)}
              onToggle={() => onToggleRun(run.key)}
            />
          ))}
        </div>
      )}
    </section>
  )
}

const RUN_STATUS_META: Record<string, { label: string; className: string }> = {
  success: { label: '成功', className: 'text-primary' },
  failed: { label: '失败', className: 'text-error' },
  running: { label: '执行中', className: 'text-foreground' },
}

function LogRunSection({
  run,
  operation,
  filtering,
  defaultOpen,
  collapsed,
  onToggle,
}: {
  run: LogRunGroup
  operation: boolean
  filtering: boolean
  defaultOpen: boolean
  collapsed: boolean
  onToggle: () => void
}) {
  // 未手动折叠时，每组最近一次执行默认展开；筛选时全部展开命中批次。
  const open = filtering || (!collapsed && defaultOpen) || (!collapsed && run.rows.length <= 3)
  const status = run.status ? RUN_STATUS_META[run.status] : null
  return (
    <div className="border-b border-outline-variant/25 last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-start gap-2.5 px-5 py-2.5 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/40"
      >
        {open ? (
          <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-[12px] font-medium text-foreground/85">
              {operation ? run.title : `${run.title} · ${run.time}`}
            </span>
            {status && (
              <span className={cn('text-[10.5px] font-medium', status.className)}>
                {status.label}
              </span>
            )}
            {run.demo && (
              <span className="rounded bg-secondary-container px-1.5 py-px text-[10px] text-on-secondary-container">
                演练
              </span>
            )}
            {run.duration && (
              <span className="text-[10.5px] text-muted-foreground">{run.duration}</span>
            )}
            {run.errorCount > 0 && (
              <span className="text-[10.5px] text-error">{run.errorCount} 错误</span>
            )}
            {run.warnCount > 0 && (
              <span className="text-[10.5px] text-[var(--warning)]">{run.warnCount} 警告</span>
            )}
            <span className="text-[10.5px] text-muted-foreground tabular-nums">
              {run.rows.length} 行
            </span>
          </span>
          {operation && (
            <span className="mt-0.5 block font-mono text-[10px] text-muted-foreground">
              {run.time}
            </span>
          )}
        </span>
      </button>
      {open && (
        <div className="bg-surface-lowest/60">
          {run.rows.map((row, index) => (
            <LogItem
              key={row.id}
              row={row}
              last={index === run.rows.length - 1}
              nested
              hideSummary={row.isSummary === true && run.entryCount > 0}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function LogItem({
  row,
  last,
  nested = false,
  hideSummary = false,
}: {
  row: LogRow
  last: boolean
  nested?: boolean
  hideSummary?: boolean
}) {
  const { Icon, className, label } = LEVEL_META[row.level]
  if (hideSummary) return null
  return (
    <div
      className={cn(
        'flex gap-3 px-4 py-3 transition-colors hover:bg-state-hover',
        nested && 'py-2.5 pl-8',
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
            {row.displayTime ?? row.time}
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
          <p className="mt-0.5 max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] break-all text-muted-foreground">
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
