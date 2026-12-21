import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  CalendarClock,
  Download,
  Ellipsis,
  FileWarning,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { subtaskLabel } from '@/data/mock-data'
import type { ActivityLogEntry, RunLogLevel } from '@/data/mock-data'
import { clearActivityLogsApi, clearTaskLogs, fetchActivityLogs, fetchTaskLogs } from '@/lib/api'
import type { TaskLogRun } from '@/lib/api'
import {
  buildOperationGroups,
  buildTaskGroups,
  filterLogGroups,
  flattenRuns,
} from '@/lib/log-grouping'
import type { FlatLogRun, LogRunGroup } from '@/lib/log-grouping'
import { cn } from '@/lib/utils'

/** 日志页的两个分区 */
type LogSection = 'operation' | 'schedule'

const SECTION_META: Record<LogSection, { label: string; hint: string }> = {
  operation: { label: '操作日志', hint: '曲库工作台的人工操作与系统事件' },
  schedule: { label: '定时任务日志', hint: '刮削任务每次周期触发的执行记录' },
}

const RUN_STATUS_META: Record<
  NonNullable<LogRunGroup['status']>,
  { label: string; className: string; dot: string }
> = {
  success: { label: '成功', className: 'text-primary', dot: 'bg-primary' },
  failed: { label: '失败', className: 'text-error', dot: 'bg-error' },
  running: { label: '执行中', className: 'text-foreground', dot: 'bg-muted-foreground' },
  cancelled: {
    label: '已取消',
    className: 'text-amber-600 dark:text-amber-400',
    dot: 'bg-amber-500',
  },
}

export function ActivityLogPage() {
  const [section, setSection] = useState<LogSection>('operation')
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
  /** 当前选中的执行；null = 未选中。runKey 全局不一定唯一，以列表项为键 */
  const [selected, setSelected] = useState<FlatLogRun | null>(null)
  /** 窄屏单栏切换：显示详情还是列表 */
  const [showDetailOnNarrow, setShowDetailOnNarrow] = useState(false)

  // 换分区时清空筛选与选中，避免上一分区的条件悄悄作用在新列表上（渲染期状态调整）
  const [renderedSection, setRenderedSection] = useState<LogSection>(section)
  if (renderedSection !== section) {
    setRenderedSection(section)
    setQuery('')
    setLevels([])
    // 清空状态按分区隔离；切回来时不误显示「已清空」。
    setCleared(false)
    setSelected(null)
    setShowDetailOnNarrow(false)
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

  const groups = useMemo<Parameters<typeof flattenRuns>[0]>(() => {
    if (cleared) return []
    return section === 'operation'
      ? buildOperationGroups(remoteLogs ?? [])
      : buildTaskGroups(remoteTaskRuns ?? [])
  }, [cleared, section, remoteLogs, remoteTaskRuns])

  const filtered = useMemo(
    () => filterLogGroups(groups, { query, levels }),
    [groups, query, levels],
  )
  const items = useMemo(() => flattenRuns(filtered.groups), [filtered])
  // 所有日志行，供清空确认与统计展示
  const totalRows = useMemo(
    () => groups.flatMap((group) => group.runs.flatMap((run) => run.rows)),
    [groups],
  )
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

  const openRun = (item: FlatLogRun) => {
    setSelected(item)
    setShowDetailOnNarrow(true)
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
    toast.success('日志已导出', { description: `共 ${totalRows.length} 条，已下载为文本文件` })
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
      setSelected(null)
      setShowDetailOnNarrow(false)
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

  const levelCount = (level: RunLogLevel) => totalRows.filter((row) => row.level === level).length
  const exportDisabled = items.length === 0 && totalRows.length > 0

  return (
    <div className="flex h-full min-h-0 flex-col p-3 sm:p-4 md:p-6 lg:gap-3">
      {/* 分区切换 + 搜索 + 级别筛选 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 pb-4">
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

        <p className="w-full text-[11px] text-muted-foreground lg:hidden">
          {SECTION_META[section].hint}
        </p>
      </div>

      {/* 主从布局：lg 起固定两列比例（42% / 58%，minmax(0, 1fr) 防止内容撑开列宽），
          窄屏仍为单栏切换 */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,42fr)_minmax(0,58fr)] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch">
        {/* 日志列表 */}
        <aside
          className={cn(
            'flex min-h-0 min-w-0 flex-col',
            showDetailOnNarrow && selected ? 'hidden lg:flex' : 'flex flex-1',
          )}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-outline-variant/40 bg-surface-low px-4 py-1.5">
              <p className="min-w-0 truncate text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase">
                {filtering
                  ? `筛选出 ${items.length} 次执行`
                  : `${SECTION_META[section].label} · ${items.length} 次执行`}
              </p>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 text-muted-foreground"
                    aria-label="日志操作"
                  >
                    <Ellipsis className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={exportLogs} disabled={exportDisabled}>
                    <Download className="size-4" />
                    导出
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => setPendingClear(section)}
                    disabled={totalRows.length === 0}
                  >
                    <Trash2 className="size-4" />
                    清空
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="min-h-0 w-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
              {loading ? (
                <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
                  <RefreshCw
                    className="size-5 animate-spin text-muted-foreground"
                    strokeWidth={1.6}
                  />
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
              ) : totalRows.length === 0 ? (
                <EmptyState cleared={cleared} section={section} />
              ) : items.length === 0 ? (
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
                <ul>
                  {items.map((item, index) => (
                    <RunListItem
                      key={`${item.group.key}/${item.run.key}`}
                      item={item}
                      last={index === items.length - 1}
                      active={
                        selected?.run.key === item.run.key && selected.group.key === item.group.key
                      }
                      onOpen={() => openRun(item)}
                    />
                  ))}
                </ul>
              )}
            </div>
          </div>
        </aside>

        {/* 日志详情 */}
        <section
          className={cn(
            'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1',
            // lg 起常驻右栏（列宽由父级 grid 的 58vw 决定）；窄屏仅在选中后展示
            !showDetailOnNarrow || !selected ? 'hidden lg:flex' : 'flex',
          )}
        >
          {selected ? (
            <RunDetail item={selected} onBack={() => setShowDetailOnNarrow(false)} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <span className="grid size-14 place-items-center rounded-full bg-surface-container text-muted-foreground">
                <ScrollText className="size-6" strokeWidth={1.6} />
              </span>
              <p className="text-[14px] font-medium">选择一次执行查看详情</p>
              <p className="max-w-xs text-[12px] text-muted-foreground">
                在左侧列表选择任意一次执行，这里会展示完整的日志时间线
              </p>
            </div>
          )}
        </section>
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
              将删除该分区的全部 {totalRows.length}{' '}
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

/** 左侧列表项：一次执行 + 所属分组（任务名/来源） */
function RunListItem({
  item,
  last,
  active,
  onOpen,
}: {
  item: FlatLogRun
  last: boolean
  active: boolean
  onOpen: () => void
}) {
  const { run } = item
  const status = run.status ? RUN_STATUS_META[run.status] : null
  const severity = run.errorCount > 0 ? 'error' : run.warnCount > 0 ? 'warn' : (run.level ?? 'info')
  const { Icon, className: levelClassName } = LEVEL_META[severity]
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active || undefined}
        className={cn(
          'flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-3 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/40',
          !last && 'border-b border-outline-variant/30',
          active ? 'bg-primary-container/45' : 'hover:bg-state-hover',
        )}
      >
        <Icon
          className={cn('mt-0.5 size-4 shrink-0', levelClassName)}
          strokeWidth={2}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] font-medium text-foreground/90">
            {run.title}
          </span>
          <span className="mt-0.5 block truncate text-[10.5px] text-muted-foreground">
            {item.group.title}
            {run.demo && ' · 演练'}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted-foreground">
            {status && (
              <span className={cn('flex items-center gap-1 font-medium', status.className)}>
                <span aria-hidden className={cn('size-1.5 rounded-full', status.dot)} />
                {status.label}
              </span>
            )}
            {run.duration && <span className="tabular-nums">{run.duration}</span>}
            {run.errorCount > 0 && (
              <span className="font-medium text-error">{run.errorCount} 错误</span>
            )}
            {run.warnCount > 0 && (
              <span className="font-medium text-[var(--warning)]">{run.warnCount} 警告</span>
            )}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block font-mono text-[10px] text-muted-foreground tabular-nums">
            {run.time.slice(0, 19).replace('T', ' ')}
          </span>
          <span className="mt-0.5 block text-[10px] text-muted-foreground tabular-nums">
            {run.rows.length} 行
          </span>
        </span>
      </button>
    </li>
  )
}

/** 右侧详情：选中执行的头部概要 + 日志行时间线 */
function RunDetail({ item, onBack }: { item: FlatLogRun; onBack: () => void }) {
  const { run } = item
  const status = run.status ? RUN_STATUS_META[run.status] : null
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
      {/* 详情头部：单行布局；窄屏带返回按钮，lg 起隐藏 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-outline-variant/40 bg-surface-low px-4 py-2">
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 lg:hidden"
          aria-label="返回列表"
          onClick={onBack}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-x-2">
          <span className="min-w-0 truncate text-[13px] font-medium">{run.title}</span>
          {status && (
            <span
              className={cn(
                'flex shrink-0 items-center gap-1 text-[10.5px] font-medium',
                status.className,
              )}
            >
              <span aria-hidden className={cn('size-1.5 rounded-full', status.dot)} />
              {status.label}
            </span>
          )}
          {run.demo && (
            <span className="shrink-0 rounded bg-secondary-container px-1.5 py-px text-[10px] text-on-secondary-container">
              演练
            </span>
          )}
          <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">
            {item.group.title}
            {run.duration ? ` · 耗时 ${run.duration}` : ''}
            {run.finishedAt ? ` · 结束 ${run.finishedAt.slice(0, 19).replace('T', ' ')}` : ''}
          </span>
        </div>
        <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
          {run.rows.length} 行
        </span>
      </div>
      <div className="min-h-0 w-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        {run.rows.map((row, index) => (
          <LogItem key={row.id} row={row} last={index === run.rows.length - 1} />
        ))}
      </div>
    </div>
  )
}

function LogItem({ row, last }: { row: FlatLogRun['run']['rows'][number]; last: boolean }) {
  const { Icon, className, label } = LEVEL_META[row.level]
  return (
    <div
      className={cn(
        'flex w-full min-w-0 gap-3 px-4 py-3 transition-colors hover:bg-state-hover',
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
        <p className="mt-1 text-[12.5px] leading-relaxed break-words [overflow-wrap:anywhere] text-foreground/90">
          {row.message}
        </p>
        {row.detail && (
          <p className="mt-0.5 max-h-64 max-w-full overflow-y-auto whitespace-pre-wrap font-mono text-[11px] break-all text-muted-foreground">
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
