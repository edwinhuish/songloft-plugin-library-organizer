import { useEffect, useRef, useState } from 'react'
import { ScrollText, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { LEVEL_META, LEVEL_ORDER } from '@/components/log-meta'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { subtaskLabel } from '@/data/mock-data'
import type { RunLogLevel, ScheduleTask, TaskRunLog } from '@/data/mock-data'
import { fetchTaskRuns } from '@/lib/api'
import { cn } from '@/lib/utils'

type TaskRunLogDialogProps = {
  task: ScheduleTask | null
  onOpenChange: (open: boolean) => void
}

const STATUS_META: Record<TaskRunLog['status'], { label: string; className: string }> = {
  success: { label: '成功', className: 'text-primary' },
  failed: { label: '失败', className: 'text-destructive' },
  running: { label: '执行中', className: 'text-foreground' },
  cancelled: { label: '已取消', className: 'text-amber-600 dark:text-amber-400' },
}

const POLL_MS = 2000

/**
 * 运行日志弹窗：左侧按批次列出每次运行（新到旧），右侧展示选中批次的日志
 * （时间线最新在最上面）。弹窗打开期间每 2s 轮询运行历史整批刷新——执行中的
 * 批次会实时追加条目、状态与耗时随之更新。支持按级别筛选与关键字搜索。
 */
export function TaskRunLogDialog({ task, onOpenChange }: TaskRunLogDialogProps) {
  const taskId = task?.id ?? null

  const [batches, setBatches] = useState<TaskRunLog[]>([])
  const [renderedTaskId, setRenderedTaskId] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [levels, setLevels] = useState<RunLogLevel[]>([])
  const listRef = useRef<HTMLDivElement>(null)

  // 换任务时重置到最新批次并清空筛选条件；用渲染期状态调整，避免 effect 内 setState
  if (renderedTaskId !== taskId) {
    setRenderedTaskId(taskId)
    setSelectedRunId(null)
    setQuery('')
    setLevels([])
    setBatches([])
  }

  // 任务变化时拉取该任务的运行批次；弹窗打开期间持续轮询保持实时
  // （首拉失败提示一次，轮询失败静默重试，与队列进度弹窗一致）
  useEffect(() => {
    if (!taskId) return
    let cancelled = false
    const load = (initial: boolean) => {
      fetchTaskRuns(taskId)
        .then((runs) => {
          if (cancelled) return
          setBatches(runs)
          setSelectedRunId((prev) => prev ?? runs[0]?.id ?? null)
        })
        .catch(() => {
          if (initial && !cancelled) toast.error('无法加载运行日志，请检查后端连接')
        })
    }
    load(true)
    const timer = window.setInterval(() => load(false), POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [taskId])

  const log = batches.find((item) => item.id === selectedRunId) ?? batches[0]
  const entries = log?.entries ?? []

  const keyword = query.trim().toLowerCase()
  const visible = entries.filter((entry) => {
    if (levels.length > 0 && !levels.includes(entry.level)) return false
    if (!keyword) return true
    const subtask = entry.subtask ? subtaskLabel(entry.subtask) : ''
    return (
      entry.message.toLowerCase().includes(keyword) ||
      entry.time.includes(keyword) ||
      subtask.toLowerCase().includes(keyword)
    )
  })

  const filtering = levels.length > 0 || keyword.length > 0
  // 时间线倒序渲染：最新条目在最上面（换批次/筛选后回到顶部即看到最新）
  const ordered = [...visible].reverse()
  const resetFilters = () => {
    setQuery('')
    setLevels([])
  }

  const toggleLevel = (level: RunLogLevel) => {
    setLevels((prev) =>
      prev.includes(level) ? prev.filter((item) => item !== level) : [...prev, level],
    )
  }

  // 换批次或改筛选条件后回到顶部，否则会停在上一份日志的滚动位置
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 })
  }, [log?.id, query, levels])

  return (
    <Dialog open={Boolean(task)} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[min(86vh,720px)] w-[calc(100%-2rem)] max-w-[920px] flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="shrink-0 border-b border-outline-variant/50 px-6 py-4">
          <DialogTitle className="text-[17px] leading-6">运行日志</DialogTitle>
          <DialogDescription className="truncate text-[12px]">{task?.name}</DialogDescription>
        </DialogHeader>

        {batches.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 pb-12 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-surface-container text-muted-foreground">
              <ScrollText className="size-5" strokeWidth={1.6} />
            </span>
            <p className="text-[13px] font-medium">暂无运行记录</p>
            <p className="max-w-[260px] text-[11.5px] text-muted-foreground">
              这个任务还没有执行过，点「立即执行」或等周期触发后再来看
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {/* 批次列表：窄屏时退化为横向滚动条带 */}
            <aside className="flex shrink-0 gap-1 overflow-x-auto border-b border-outline-variant/50 p-2 sm:w-[232px] sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0">
              <p className="hidden px-2 pt-1 pb-1.5 text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase sm:block">
                运行批次 · {batches.length}
              </p>
              {batches.map((batch) => {
                const active = batch.id === log?.id
                const status = STATUS_META[batch.status]
                return (
                  <button
                    key={batch.id}
                    type="button"
                    onClick={() => setSelectedRunId(batch.id)}
                    aria-current={active || undefined}
                    className={cn(
                      'flex w-[176px] shrink-0 cursor-pointer flex-col gap-0.5 rounded-xl border px-2.5 py-2 text-left transition-colors outline-none sm:w-full',
                      'focus-visible:ring-[3px] focus-visible:ring-ring/40',
                      active
                        ? 'border-primary/40 bg-primary-container/45'
                        : 'border-transparent hover:bg-accent',
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          batch.status === 'success' && 'bg-primary',
                          batch.status === 'failed' && 'bg-destructive',
                          batch.status === 'running' && 'bg-muted-foreground',
                          batch.status === 'cancelled' && 'bg-amber-500',
                        )}
                      />
                      <span className="truncate text-[12px] font-medium tabular-nums">
                        {batch.startedAt}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 pl-3 text-[11px] text-muted-foreground">
                      <span className={cn('shrink-0', status.className)}>{status.label}</span>
                      <span aria-hidden>·</span>
                      <span className="truncate tabular-nums">{batch.duration}</span>
                    </span>
                  </button>
                )
              })}
            </aside>

            {/* 当前批次详情 */}
            <section className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-outline-variant/50 px-4 py-2.5">
                <p className="flex min-w-0 items-baseline gap-1.5 text-[11.5px]">
                  <span
                    className={cn('shrink-0 font-medium', log && STATUS_META[log.status].className)}
                  >
                    {log && STATUS_META[log.status].label}
                  </span>
                  <span className="truncate text-muted-foreground tabular-nums">
                    {log?.startedAt}
                    {log?.finishedAt ? ` → ${log.finishedAt}` : ''} · 耗时 {log?.duration}
                  </span>
                </p>
                <p className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                  {filtering ? `${visible.length} / ${entries.length}` : entries.length} 条
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-outline-variant/50 px-4 py-2.5">
                <div className="flex h-8 min-w-[150px] flex-1 items-center gap-1.5 rounded-lg border border-outline-variant/70 bg-surface-lowest px-2 transition-colors focus-within:border-primary focus-within:ring-[3px] focus-within:ring-ring/30 dark:bg-surface-low">
                  <Search className="size-3.5 shrink-0 text-muted-foreground" />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索内容或子任务"
                    aria-label="搜索日志"
                    className="h-full min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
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
                  className="flex flex-wrap items-center gap-1"
                  role="group"
                  aria-label="按级别筛选"
                >
                  {LEVEL_ORDER.map((level) => {
                    const { Icon, label } = LEVEL_META[level]
                    const active = levels.includes(level)
                    const count = entries.filter((entry) => entry.level === level).length
                    return (
                      <button
                        key={level}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleLevel(level)}
                        className={cn(
                          'flex cursor-pointer items-center gap-1 rounded-full border px-2 py-1 text-[11px] transition-colors outline-none',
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

              <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                {visible.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                    <Search className="size-5 text-muted-foreground" strokeWidth={1.6} />
                    <p className="text-[12.5px] font-medium">没有匹配的日志</p>
                    <p className="text-[11.5px] text-muted-foreground">
                      换个关键字，或清空筛选条件
                    </p>
                    <Button variant="ghost" size="sm" onClick={resetFilters}>
                      清空筛选
                    </Button>
                  </div>
                ) : (
                  <ol className="flex flex-col">
                    {ordered.map((entry, index) => {
                      const { Icon, className, label } = LEVEL_META[entry.level]
                      return (
                        <li
                          key={`${entry.time}-${index}`}
                          className="relative pb-3.5 pl-6 last:pb-0"
                        >
                          {/* 时间线竖线：独立成一列，避免被图标底色截断；最后一条不画 */}
                          {index < ordered.length - 1 && (
                            <span
                              aria-hidden
                              className="absolute top-4 bottom-0 left-[6.5px] w-px bg-outline-variant/60"
                            />
                          )}
                          <Icon
                            className={cn(
                              'absolute top-0 left-0 size-3.5 bg-surface-lowest',
                              className,
                            )}
                            strokeWidth={2.1}
                            aria-label={label}
                          />
                          <div className="min-w-0 pl-5">
                            <div className="flex items-baseline gap-2">
                              <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                                {entry.time}
                              </span>
                              {entry.subtask && (
                                <span className="text-[10.5px] font-medium text-foreground/70">
                                  {subtaskLabel(entry.subtask)}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-[12.5px] leading-relaxed break-words text-foreground/90">
                              {entry.message}
                            </p>
                          </div>
                        </li>
                      )
                    })}
                  </ol>
                )}
              </div>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
