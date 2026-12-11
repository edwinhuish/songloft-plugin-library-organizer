import { useEffect, useRef } from 'react'
import { CircleAlert, CircleCheck, CircleDot, TriangleAlert } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { subtaskLabel, taskRunLogs } from '@/data/mock-data'
import type { RunLogLevel, ScheduleTask } from '@/data/mock-data'
import { cn } from '@/lib/utils'

type TaskRunLogDrawerProps = {
  task: ScheduleTask | null
  onOpenChange: (open: boolean) => void
}

/** 级别 → 图标与配色，四种状态各有形状区分，不只靠颜色 */
const LEVEL_STYLE: Record<
  RunLogLevel,
  { Icon: typeof CircleDot; className: string; label: string }
> = {
  info: { Icon: CircleDot, className: 'text-muted-foreground', label: '信息' },
  success: { Icon: CircleCheck, className: 'text-primary', label: '成功' },
  warn: { Icon: TriangleAlert, className: 'text-amber-600 dark:text-amber-400', label: '警告' },
  error: { Icon: CircleAlert, className: 'text-destructive', label: '错误' },
}

/** 运行日志抽屉：从右侧滑入，展示任务最近一次运行的逐条记录 */
export function TaskRunLogDrawer({ task, onOpenChange }: TaskRunLogDrawerProps) {
  const log = task ? taskRunLogs[task.id] : undefined
  const scrollRef = useRef<HTMLDivElement>(null)

  // 换任务重新打开时回到顶部，否则会停在上一份日志的滚动位置
  useEffect(() => {
    if (task) scrollRef.current?.scrollTo({ top: 0 })
  }, [task])

  return (
    <Sheet open={Boolean(task)} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>运行日志</SheetTitle>
          <SheetDescription>{task?.name}</SheetDescription>
        </SheetHeader>

        {log ? (
          <>
            {/* 概要：状态、时间与耗时 */}
            <div className="mx-6 mb-4 grid grid-cols-3 gap-2 rounded-xl bg-surface-low px-3 py-2.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-[10.5px] text-muted-foreground">状态</span>
                <span
                  className={cn(
                    'text-[12px] font-medium',
                    log.status === 'success' && 'text-primary',
                    log.status === 'failed' && 'text-destructive',
                    log.status === 'running' && 'text-foreground',
                  )}
                >
                  {log.status === 'success' ? '成功' : log.status === 'failed' ? '失败' : '执行中'}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[10.5px] text-muted-foreground">开始</span>
                <span className="text-[12px] tabular-nums">{log.startedAt}</span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[10.5px] text-muted-foreground">耗时</span>
                <span className="text-[12px] tabular-nums">{log.duration}</span>
              </div>
            </div>

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
              <ol className="flex flex-col">
                {log.entries.map((entry, index) => {
                  const { Icon, className, label } = LEVEL_STYLE[entry.level]
                  return (
                    <li key={`${entry.time}-${index}`} className="relative pb-3.5 pl-6 last:pb-0">
                      {/* 时间线竖线：独立成一列，避免被图标底色截断；最后一条不画 */}
                      {index < log.entries.length - 1 && (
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
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 pb-16 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-surface-container text-muted-foreground">
              <CircleDot className="size-5" strokeWidth={1.6} />
            </span>
            <p className="text-[13px] font-medium">暂无运行记录</p>
            <p className="max-w-[240px] text-[11.5px] text-muted-foreground">
              这个任务还没有执行过，点「立即执行」或等周期触发后再来看
            </p>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
