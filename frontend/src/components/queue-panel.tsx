import { ListOrdered, LoaderCircle, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { subtaskLabel } from '@/data/mock-data'
import type { CurrentRun, QueuedRun } from '@/lib/api'
import { useQueue } from '@/lib/queue-store'
import { cn } from '@/lib/utils'

function runTitle(run: CurrentRun): string {
  if (run.label) return run.label
  return run.taskId.startsWith('action-') ? '工作台操作' : '定时任务'
}

function runStep(run: CurrentRun): string {
  if (run.subtask) return subtaskLabel(run.subtask as Parameters<typeof subtaskLabel>[0])
  return '准备中'
}

function QueueProgress({ run }: { run: CurrentRun }) {
  const total = run.total
  const done = total > 0 ? Math.min(run.processed, total) : 0
  const percent = total > 0 ? Math.round((done / total) * 100) : 0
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
        <span className="max-w-[110px] truncate text-[10.5px] text-muted-foreground">
          {runStep(run)}
        </span>
        <div className="h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-surface-container">
          <div
            className={cn(
              'h-full rounded-full bg-primary transition-[width] duration-500',
              total === 0 && 'w-1/3 animate-pulse',
            )}
            style={total > 0 ? { width: `${percent}%` } : undefined}
          />
        </div>
        <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
          {total > 0 ? `${done}/${total}` : '处理中'}
        </span>
      </div>
    </div>
  )
}

function PendingItem({ job }: { job: QueuedRun }) {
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
    </div>
  )
}

/** 顶部全局队列入口；任务页与工作台共享同一份后端队列快照。 */
export function QueuePanel() {
  const queue = useQueue()
  const count = queue.pending.length + (queue.current ? 1 : 0)
  return (
    <DropdownMenu>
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
              <QueueProgress run={queue.current} />
            </div>
          )}
          {queue.pending.map((job) => (
            <PendingItem key={job.queueId} job={job} />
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
  )
}
