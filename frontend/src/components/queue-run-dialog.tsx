import { useEffect, useState } from 'react'
import { Ban, CheckCircle2, CircleAlert, LoaderCircle, Radio, ScrollText } from 'lucide-react'
import { toast } from 'sonner'
import { LEVEL_META } from '@/components/log-meta'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { subtaskLabel } from '@/data/mock-data'
import type { RunLogEntry, ScheduleTask, SubtaskType, TaskRunLog } from '@/data/mock-data'
import type { CurrentRun } from '@/lib/api'
import { cancelQueueRun, fetchTaskRuns, fetchTasks } from '@/lib/api'
import { pokeQueue } from '@/lib/queue-store'
import { cn } from '@/lib/utils'

const POLL_MS = 2000

/** 批次状态展示元数据（与运行日志弹窗一致） */
const STATUS_META: Record<TaskRunLog['status'], { label: string; className: string }> = {
  success: { label: '成功', className: 'text-primary' },
  failed: { label: '失败', className: 'text-destructive' },
  running: { label: '执行中', className: 'text-foreground' },
  cancelled: { label: '已取消', className: 'text-amber-600 dark:text-amber-400' },
}

/** 队列项的展示名：批量操作用后端给的 label，任务运行按来源回退 */
export function runTitle(run: CurrentRun): string {
  if (run.label) return run.label
  return run.taskId.startsWith('action-') ? '工作台操作' : '定时任务'
}

type QueueRunDialogProps = {
  /** 打开时锁定的队列项；弹窗期间面板轮询到同 runId 的新快照会持续传入，进度随之刷新 */
  run: CurrentRun | null
  /** 是否仍是队列当前项（false = 该运行已结束，进度区转为结果态） */
  live: boolean
  onOpenChange: (open: boolean) => void
}

type BatchInfo = Pick<TaskRunLog, 'status' | 'duration' | 'startedAt' | 'finishedAt'>

/**
 * 队列进度弹窗：点顶部队列里执行中的项弹出。
 * 上半是队列进度（整体进度：已完成子任务数 + 当前子任务分数），下半是当前批次的实时日志
 * （每 2s 轮询任务运行历史，按 runId 定位批次，最新条目在最上面）。
 */
export function QueueRunDialog({ run, live, onOpenChange }: QueueRunDialogProps) {
  const [entries, setEntries] = useState<RunLogEntry[]>([])
  const [batch, setBatch] = useState<BatchInfo | null>(null)
  /** 任务运行的完整任务体（取任务名与子任务总数）；批量操作不需要 */
  const [task, setTask] = useState<ScheduleTask | null>(null)
  /** 秒级滴答，驱动「已用时」在渲染期计算 */
  const [now, setNow] = useState(() => Date.now())
  /** 取消请求发出中；成功与否都以队列快照回显为准 */
  const [cancelling, setCancelling] = useState(false)

  const requestCancel = async () => {
    if (!run || cancelling) return
    setCancelling(true)
    try {
      await cancelQueueRun({ queueId: run.queueId, runId: run.runId })
      toast.success('已请求取消，将在当前文件处理后停止')
      pokeQueue()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消失败')
    } finally {
      setCancelling(false)
    }
  }

  const runTaskId = run?.taskId ?? null
  const runRunId = run?.runId ?? null
  const runStartedAt = run?.startedAt ?? null
  const runLabel = run?.label ?? null
  const isAction = run?.actionKey != null

  // 换目标时重置；渲染期状态调整，避免 effect 内同步 setState（ref 不能在渲染期碰）
  const [renderedRunId, setRenderedRunId] = useState<string | null>(null)
  if (renderedRunId !== runRunId) {
    setRenderedRunId(runRunId)
    setEntries([])
    setBatch(null)
    setTask(null)
  }

  // 已用时：仅执行中计时；结束后进度区改展示批次状态与耗时
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live])

  // 实时日志：轮询运行历史并按 runId 对齐批次；批量操作没有运行历史，跳过
  useEffect(() => {
    if (!runTaskId || !runRunId || isAction) return
    let cancelled = false
    const load = () => {
      fetchTaskRuns(runTaskId)
        .then((runs) => {
          if (cancelled) return
          const target =
            runs.find((item) => item.id === runRunId) ??
            runs.find((item) => item.status === 'running') ??
            null
          setBatch(
            target
              ? {
                  status: target.status,
                  duration: target.duration,
                  startedAt: target.startedAt,
                  ...(target.finishedAt ? { finishedAt: target.finishedAt } : {}),
                }
              : null,
          )
          setEntries(target?.entries ?? [])
        })
        .catch(() => {
          // 轮询失败静默重试，不打断进度展示
        })
    }
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [runTaskId, runRunId, isAction])

  // 任务名与子任务总数：打开时取一次任务清单即可，运行期间不会变
  useEffect(() => {
    if (!runTaskId || isAction) return
    let cancelled = false
    fetchTasks()
      .then((data) => {
        if (cancelled) return
        setTask(data.tasks.find((item) => item.id === runTaskId) ?? null)
      })
      .catch(() => {
        // 取不到任务名时回退 runTitle，不打断弹窗
      })
    return () => {
      cancelled = true
    }
  }, [runTaskId, isAction])

  const title = run ? (runLabel ?? task?.name ?? runTitle(run)) : ''
  const startedMs = runStartedAt ? new Date(runStartedAt).getTime() : 0
  const elapsedMs = live && run ? Math.max(now - startedMs, 0) : null
  const seconds = elapsedMs === null ? 0 : Math.max(Math.floor(elapsedMs / 1000), 0)
  const elapsedText =
    elapsedMs === null
      ? ''
      : seconds < 60
        ? `${seconds} 秒`
        : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`

  const total = run?.total ?? 0
  const done = total > 0 ? Math.min(run?.processed ?? 0, total) : 0
  const step = run && run.subtaskIndex >= 0 ? run.subtaskIndex + 1 : 0
  const stepCount = run?.stepCount ?? task?.subtasks.length ?? 0
  // 整体进度 = 已完成子任务数 + 当前子任务完成分数，除以启用的子任务总数；
  // 批量操作（无 stepCount）回退为当前子任务自身的进度
  const overall =
    stepCount > 0
      ? ((step > 0 ? step - 1 : 0) + (total > 0 ? done / total : 0)) / stepCount
      : total > 0
        ? done / total
        : 0
  const finishedOk = !live && batch?.status === 'success'
  const percent = finishedOk ? 100 : Math.min(Math.round(overall * 100), 100)
  const unknown = !finishedOk && stepCount === 0 && total === 0
  const stepLabel = run?.subtask ? subtaskLabel(run.subtask as SubtaskType) : '准备中'
  const demo = (run?.subtaskDemo ?? run?.demo) === true

  const logHeader =
    entries.length === 0
      ? isAction
        ? '批量操作不产生实时日志，完成后可在日志页查看结果'
        : live
          ? '等待日志输出…'
          : '该批次没有日志条目'
      : null
  /** 时间线最新在最上面（全站日志约定）：轮询返回的是旧→新，渲染前整体倒序 */
  const ordered = entries.slice().reverse()

  return (
    <Dialog open={Boolean(run)} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[min(72vh,600px)] w-[calc(100%-2rem)] max-w-[560px] flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex-row items-start justify-between gap-3 space-y-0 border-b border-outline-variant/50 px-6 py-4">
          <div className="min-w-0">
            <DialogTitle className="text-[17px] leading-6">队列进度</DialogTitle>
            <DialogDescription className="truncate text-[12px]">
              {title}
              {demo && ' · 演练'}
            </DialogDescription>
          </div>
          {live && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 gap-1.5 px-2.5 text-[12px] text-destructive hover:text-destructive"
              disabled={cancelling || run?.cancelRequested === true}
              onClick={() => void requestCancel()}
            >
              {cancelling || run?.cancelRequested === true ? (
                <LoaderCircle className="size-3 animate-spin" strokeWidth={2.2} />
              ) : (
                <Ban className="size-3" strokeWidth={2.2} />
              )}
              {run?.cancelRequested === true ? '取消中…' : '取消任务'}
            </Button>
          )}
        </DialogHeader>

        {run && (
          <>
            {/* 队列进度：与列表页进度卡同一套口径 */}
            <div className="shrink-0 border-b border-outline-variant/50 px-6 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {live ? (
                    <LoaderCircle
                      className="size-4 shrink-0 animate-spin text-primary"
                      strokeWidth={2}
                    />
                  ) : batch?.status === 'success' ? (
                    <CheckCircle2 className="size-4 shrink-0 text-primary" strokeWidth={2} />
                  ) : batch?.status === 'failed' ? (
                    <CircleAlert className="size-4 shrink-0 text-destructive" strokeWidth={2} />
                  ) : batch?.status === 'cancelled' ? (
                    <Ban
                      className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
                      strokeWidth={2}
                    />
                  ) : (
                    <ScrollText className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} />
                  )}
                  <span className="truncate text-[13px] font-medium">
                    {live
                      ? '正在执行'
                      : batch?.status === 'cancelled'
                        ? '已取消'
                        : batch
                          ? `执行${STATUS_META[batch.status].label}`
                          : '已结束'}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground tabular-nums">
                  {stepCount > 0 && step > 0 && (
                    <span>
                      第 {step}/{stepCount} 步
                    </span>
                  )}
                  {elapsedMs !== null && <span>已用时 {elapsedText}</span>}
                  {batch && !live && <span>耗时 {batch.duration}</span>}
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <span className="shrink-0 text-[12px] text-muted-foreground">
                  {stepLabel}
                  {total > 0 && ` ${done}/${total}`}
                </span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-container">
                  <div
                    className={cn(
                      'h-full rounded-full bg-primary transition-[width] duration-500',
                      unknown && 'w-1/3 animate-pulse',
                    )}
                    style={!unknown ? { width: `${percent}%` } : undefined}
                  />
                </div>
                <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
                  {unknown ? '处理中…' : `${percent}%`}
                </span>
              </div>
            </div>

            {/* 实时日志：当前批次的日志时间线，轮询增量 */}
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-outline-variant/50 px-6 py-2.5">
                <p className="flex items-center gap-1.5 text-[11.5px] font-medium">
                  <Radio
                    className={cn(
                      'size-3',
                      live ? 'animate-pulse text-primary' : 'text-muted-foreground',
                    )}
                    strokeWidth={2.1}
                    aria-hidden
                  />
                  实时日志
                </p>
                <p className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                  {batch && (
                    <span className={cn('shrink-0', STATUS_META[batch.status].className)}>
                      {STATUS_META[batch.status].label}
                    </span>
                  )}
                  <span>{entries.length} 条</span>
                </p>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                {logHeader ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                    <span className="grid size-10 place-items-center rounded-full bg-surface-container text-muted-foreground">
                      <ScrollText className="size-4.5" strokeWidth={1.6} />
                    </span>
                    <p className="text-[12px] text-muted-foreground">{logHeader}</p>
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
                          {/* 时间线竖线独立成一列，避免被图标底色截断；最后一条不画 */}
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
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
