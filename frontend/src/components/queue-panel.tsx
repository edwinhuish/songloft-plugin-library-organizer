import { useState } from 'react'
import { Ban, ChevronRight, ListOrdered, LoaderCircle, Play, X } from 'lucide-react'
import { toast } from 'sonner'
import { QueueRunDialog, runTitle } from '@/components/queue-run-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { subtaskLabel } from '@/data/mock-data'
import type { CurrentRun, QueuedRun } from '@/lib/api'
import { cancelQueueRun } from '@/lib/api'
import { pokeQueue, useQueue } from '@/lib/queue-store'
import { cn } from '@/lib/utils'

function runStep(run: CurrentRun): string {
  if (run.subtask) return subtaskLabel(run.subtask as Parameters<typeof subtaskLabel>[0])
  return '准备中'
}

function QueueProgress({ run }: { run: CurrentRun }) {
  const subDone = run.total > 0 ? Math.min(run.processed, run.total) : 0
  const step = Math.max(run.subtaskIndex, 0)
  // 整体进度 = 已完成子任务数 + 当前子任务完成分数，除以启用的子任务总数；
  // 批量操作（无 stepCount）回退为当前子任务自身的进度
  const stepCount = run.stepCount ?? 0
  const percent =
    stepCount > 0
      ? Math.round(((step + (run.total > 0 ? subDone / run.total : 0)) / stepCount) * 100)
      : run.total > 0
        ? Math.round((subDone / run.total) * 100)
        : 0
  const unknown = stepCount === 0 && run.total === 0
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary" />
        <span className="truncate text-[12px] font-medium">{runTitle(run)}</span>
        {(run.subtaskDemo ?? run.demo) === true && (
          <span className="shrink-0 rounded bg-secondary-container px-1.5 py-px text-[10px]">
            演练
          </span>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <span className="max-w-[150px] truncate text-[10.5px] text-muted-foreground">
          {runStep(run)}
          {run.total > 0 && ` ${subDone}/${run.total}`}
        </span>
        <div className="h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-surface-container">
          <div
            className={cn(
              'h-full rounded-full bg-primary transition-[width] duration-500',
              unknown && 'w-1/3 animate-pulse',
            )}
            style={!unknown ? { width: `${percent}%` } : undefined}
          />
        </div>
        <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
          {unknown ? '处理中' : `${percent}%`}
        </span>
      </div>
    </div>
  )
}

function PendingItem({
  job,
  cancelling,
  onCancel,
}: {
  job: QueuedRun
  cancelling: boolean
  onCancel: (job: QueuedRun) => void
}) {
  return (
    <div className="flex items-center gap-2 px-3 py-2">
      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-container text-[10px] tabular-nums text-muted-foreground">
        {job.position}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px]">{job.label}</p>
        <p className="text-[10.5px] text-muted-foreground">
          {job.kind === 'action'
            ? '工作台操作'
            : job.trigger === 'schedule'
              ? '定时任务'
              : '手动任务'}
          {job.demo ? ' · 演练' : ''}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
        aria-label={`取消排队中的「${job.label}」`}
        disabled={cancelling}
        onClick={() => onCancel(job)}
      >
        {cancelling ? (
          <LoaderCircle className="size-3 animate-spin" strokeWidth={2.2} />
        ) : (
          <X className="size-3.5" strokeWidth={2.2} />
        )}
      </Button>
    </div>
  )
}

/** 顶部全局队列入口；任务页与工作台共享同一份后端队列快照。 */
export function QueuePanel() {
  const queue = useQueue()
  const [menuOpen, setMenuOpen] = useState(false)
  /** 弹窗锁定的队列项快照；null 表示弹窗关闭 */
  const [activeRun, setActiveRun] = useState<CurrentRun | null>(null)
  /** 正在请求取消的目标：'current' = 执行中的运行，否则是排队作业的 queueId */
  const [cancellingKey, setCancellingKey] = useState<string | null>(null)

  const cancelCurrent = async (run: CurrentRun) => {
    setCancellingKey('current')
    try {
      await cancelQueueRun({ queueId: run.queueId, runId: run.runId })
      toast.success('已请求取消，将在当前文件处理后停止')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消失败')
    } finally {
      setCancellingKey(null)
      pokeQueue()
    }
  }

  const cancelPending = async (job: QueuedRun) => {
    setCancellingKey(job.queueId)
    try {
      await cancelQueueRun({ queueId: job.queueId })
      toast.success(`已取消排队任务「${job.label}」`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消失败')
    } finally {
      setCancellingKey(null)
      pokeQueue()
    }
  }

  const count = queue.pending.length + (queue.current ? 1 : 0)
  // 弹窗期间轮询到同一 runId 的新快照时持续跟进；队列里已无该项则停在最后一次快照
  const shownRun =
    activeRun && queue.current && queue.current.runId === activeRun.runId
      ? queue.current
      : activeRun
  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn('relative shrink-0 gap-1.5', count === 0 && 'text-muted-foreground')}
            aria-label={count > 0 ? `任务队列，${count} 项` : '任务队列，当前空闲'}
          >
            <ListOrdered className="size-4" />
            <span className="hidden text-[11.5px] sm:inline">队列</span>
            {count > 0 && (
              <span className="grid min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] text-on-primary tabular-nums">
                {count}
              </span>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[360px] max-w-[calc(100vw-16px)] p-0">
          <div className="flex items-center justify-between px-3 py-2.5 text-[13px] font-medium">
            <span>任务队列</span>
            <span className="text-[10.5px] font-normal text-muted-foreground">
              {count > 0 ? `${count} 项 · 串行执行` : '当前空闲'}
            </span>
          </div>
          <DropdownMenuSeparator />
          <div className="max-h-[60vh] overflow-y-auto py-1">
            {queue.current && (
              <div className="px-3 py-2.5">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => {
                    setMenuOpen(false)
                    setActiveRun(queue.current)
                  }}
                  className="flex w-full cursor-pointer items-center gap-1 rounded-xl px-1.5 py-1 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40"
                >
                  <QueueProgress run={queue.current} />
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                </button>
                <p className="px-1.5 pt-1 text-[10px] text-muted-foreground">
                  点击查看进度与实时日志
                </p>
                <div className="flex items-center justify-between px-1.5 pt-1">
                  <p className="text-[10px] text-muted-foreground">不需要时可取消该任务</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 gap-1 px-2 text-[11px] text-destructive hover:text-destructive"
                    disabled={cancellingKey === 'current' || queue.current.cancelRequested === true}
                    onClick={() => {
                      if (queue.current) void cancelCurrent(queue.current)
                    }}
                  >
                    {cancellingKey === 'current' || queue.current.cancelRequested === true ? (
                      <LoaderCircle className="size-3 animate-spin" strokeWidth={2.2} />
                    ) : (
                      <Ban className="size-3" strokeWidth={2.2} />
                    )}
                    {queue.current.cancelRequested === true ? '取消中…' : '取消任务'}
                  </Button>
                </div>
              </div>
            )}{' '}
            {queue.pending.map((job) => (
              <PendingItem
                key={job.queueId}
                job={job}
                cancelling={cancellingKey === job.queueId}
                onCancel={(item) => void cancelPending(item)}
              />
            ))}
            {count === 0 && (
              <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center text-muted-foreground">
                <Play className="size-4" />
                <p className="text-[12px]">没有执行中或等待中的任务</p>
                <p className="text-[10.5px]">手动操作优先于定时任务，同类按提交顺序执行</p>
              </div>
            )}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>

      <QueueRunDialog
        run={shownRun}
        live={Boolean(queue.current && shownRun && queue.current.runId === shownRun.runId)}
        onOpenChange={(open) => !open && setActiveRun(null)}
      />
    </>
  )
}
