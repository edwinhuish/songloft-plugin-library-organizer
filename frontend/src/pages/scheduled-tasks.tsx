import { useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import {
  AlertCircle,
  CalendarClock,
  CalendarPlus,
  Clock3,
  FolderOpen,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  ScrollText,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { TaskDialog } from '@/components/task-dialog'
import { TaskRunLogDialog } from '@/components/task-run-log-dialog'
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
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { subtaskLabel } from '@/data/mock-data'
import type { ScheduleTask, SubtaskType } from '@/data/mock-data'
import {
  createTask,
  deleteTask,
  fetchBootstrap,
  fetchTasks,
  patchTask,
  runTaskApi,
  updateTask,
} from '@/lib/api'
import type { CurrentRun } from '@/lib/api'
import { onQueueComplete, pokeQueue, useQueue } from '@/lib/queue-store'
import { computeNextRuns, describeSchedule, formatRunTime, scheduleToCron } from '@/lib/schedule'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { invalidateFolderPaths } from '@/lib/use-folder-paths'
import { cn } from '@/lib/utils'

const ROW_GRID =
  'grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.45fr)_64px_minmax(0,1.15fr)_136px_minmax(0,1.5fr)_112px] lg:items-center lg:gap-2'

/** 清单未返回时的稳定空数组，避免每次渲染都产生新引用 */
const NO_TASKS: ScheduleTask[] = []

export function ScheduledTasksPage() {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ScheduleTask | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ScheduleTask | null>(null)
  /** 运行日志弹窗当前展示的任务；为 null 表示弹窗关闭 */
  const [logTask, setLogTask] = useState<ScheduleTask | null>(null)
  /** 从后端拉取的任务清单；null 表示尚未返回 */
  const [remoteTasks, setRemoteTasks] = useState<ScheduleTask[] | null>(null)
  /** 最近一次清单读取失败原因；有值时展示错误与重试入口 */
  const [loadError, setLoadError] = useState<string | null>(null)
  /** 清单请求序号：慢响应/失败响应不得覆盖更新的状态 */
  const tasksRequestSeq = useRef(0)
  /** 任务创建/更新请求进行中：防止重复提交 */
  const [savingTask, setSavingTask] = useState(false)
  /** 「新建任务默认开启演练模式」设置；读取失败时按关闭处理 */
  const [defaultDemo, setDefaultDemo] = useState(false)
  const queue = useQueue()
  const currentRun = queue.current && !queue.current.actionKey ? queue.current : null
  const queuedTaskByRun = useMemo(() => {
    const map = new Map<string, (typeof queue.pending)[number]>()
    for (const job of queue.pending) if (job.kind === 'task') map.set(job.taskId, job)
    return map
  }, [queue])

  const loadTasks = () => {
    const seq = ++tasksRequestSeq.current
    return fetchTasks()
      .then((data) => {
        if (seq !== tasksRequestSeq.current) return
        setRemoteTasks(data.tasks)
        setLoadError(null)
      })
      .catch((err) => {
        // 仅最新一次请求的结果生效；旧失败不覆盖新数据，也不重复弹错
        if (seq !== tasksRequestSeq.current) return
        setLoadError(err instanceof Error ? err.message : '任务清单读取失败')
      })
  }

  // 挂载时拉取任务清单；队列状态由全局 store 恢复，页面切换不会丢进度。
  useEffect(() => {
    void loadTasks()
    pokeQueue()
    // 新建任务弹窗需要「默认演练」设置；读取失败不影响任务清单，按关闭处理
    fetchBootstrap()
      .then((data) => setDefaultDemo(data.settings.demoByDefault === true))
      .catch(() => setDefaultDemo(false))
    return onQueueComplete(() => {
      invalidateFolderPaths()
      void loadTasks()
    })
  }, [])

  /** 展示清单：以后端为准，未返回时按空清单渲染加载态 */
  const displayTasks = useMemo(() => remoteTasks ?? NO_TASKS, [remoteTasks])

  const enabledCount = useMemo(
    () => displayTasks.filter((task) => task.enabled).length,
    [displayTasks],
  )

  /** 所有已启用任务里最近的一次触发，用于概览 chip */
  const nextRun = useMemo(() => {
    const now = new Date()
    const candidates = displayTasks
      .filter((task) => task.enabled)
      .flatMap((task) => computeNextRuns(task.schedule, 1, now))
      .sort((a, b) => a.getTime() - b.getTime())
    return candidates[0] ?? null
  }, [displayTasks])

  const openCreate = () => {
    setEditing(null)
    setDialogOpen(true)
  }

  const openEdit = (task: ScheduleTask) => {
    setEditing(task)
    setDialogOpen(true)
  }

  const submitTask = (value: Omit<ScheduleTask, 'id' | 'lastRun'>) => {
    if (savingTask) return
    setSavingTask(true)
    const request = editing ? updateTask(editing.id, value) : createTask(value)
    request
      .then((saved) => {
        if (editing) {
          setRemoteTasks((prev) =>
            (prev ?? displayTasks).map((task) => (task.id === editing.id ? saved : task)),
          )
          toast.success('任务已更新', { description: value.name })
        } else {
          setRemoteTasks((prev) => [saved, ...(prev ?? displayTasks)])
          toast.success('任务已创建', { description: saved.name })
        }
        setDialogOpen(false)
      })
      .catch(() => {
        // 保存失败保持弹窗打开，表单草稿不丢，可直接重试
        toast.error(editing ? '任务更新失败，请检查后端连接' : '任务创建失败，请检查后端连接')
      })
      .finally(() => setSavingTask(false))
  }

  const toggleTask = (task: ScheduleTask, enabled: boolean) => {
    // 乐观更新：开关立即反馈，失败时回滚并提示
    setRemoteTasks((prev) =>
      (prev ?? displayTasks).map((item) => (item.id === task.id ? { ...item, enabled } : item)),
    )
    patchTask(task.id, { enabled })
      .then((updated) => {
        setRemoteTasks((prev) =>
          (prev ?? displayTasks).map((item) => (item.id === task.id ? updated : item)),
        )
      })
      .catch(() => {
        setRemoteTasks((prev) =>
          (prev ?? displayTasks).map((item) =>
            item.id === task.id ? { ...item, enabled: !enabled } : item,
          ),
        )
        toast.error('操作失败，请检查后端连接')
      })
    toast(enabled ? `已启用「${task.name}」` : `已暂停「${task.name}」`, {
      description: enabled
        ? `将按「${describeSchedule(task.schedule)}」自动执行`
        : '暂停后不会再触发，配置保留',
    })
  }

  const removeTask = () => {
    if (!pendingDelete) return
    const target = pendingDelete
    setPendingDelete(null)
    setRemoteTasks((prev) => (prev ?? displayTasks).filter((task) => task.id !== target.id))
    deleteTask(target.id)
      .then(() => toast.success('任务已删除', { description: target.name }))
      .catch(() => {
        // 删除失败回滚列表，不假成功
        setRemoteTasks((prev) => {
          const base = prev ?? displayTasks
          return base.some((task) => task.id === target.id) ? base : [...base, target]
        })
        toast.error('任务删除失败，已恢复任务', { description: target.name })
      })
  }

  const runTask = (task: ScheduleTask) => {
    runTaskApi(task.id)
      .then((result) => {
        if (result.duplicate) {
          toast.info(`「${task.name}」已在队列中，无需重复触发`)
        } else {
          toast.success(`「${task.name}」已加入队列`, {
            description:
              result.position > 1
                ? `当前前方还有 ${result.position - 1} 项，可在顶部「队列」查看`
                : '即将开始执行，可在本页或运行日志查看进度',
          })
        }
        pokeQueue()
      })
      .catch((err) =>
        toast.error(`触发失败：「${task.name}」`, {
          description: err instanceof Error ? err.message : String(err),
        }),
      )
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-4 p-4 pb-16 md:p-6">
        {/* 标题 */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] leading-7 font-medium tracking-tight">刮削任务</h1>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              按周期自动扫描执行目录，按子任务设定的顺序依次运行
            </p>
          </div>
          <Button onClick={openCreate} className="gap-1.5">
            <Plus className="size-4" />
            新建任务
          </Button>
        </div>

        {/* 概览 */}
        <div className="flex flex-wrap gap-2">
          <SummaryChip icon={CalendarClock} label={`${displayTasks.length} 个任务`} />
          <SummaryChip
            icon={Power}
            label={`${enabledCount} 个已启用`}
            tone={enabledCount > 0 ? 'active' : 'muted'}
          />
          <SummaryChip
            icon={Clock3}
            label={nextRun ? `下一次触发 · ${formatRunTime(nextRun)}` : '暂无即将触发的任务'}
          />
        </div>

        {/* 最近一次刷新失败时提示，已有数据仍照常展示（避免清空列表） */}
        {loadError && displayTasks.length > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-2.5">
            <span className="min-w-0 truncate text-[12px] text-destructive">
              任务清单刷新失败：{loadError}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void loadTasks()}>
              重试
            </Button>
          </div>
        )}

        {/* 运行进度：仅在执行器有任务在跑时出现 */}
        {currentRun && (
          <RunningTaskCard
            run={currentRun}
            task={displayTasks.find((task) => task.id === currentRun.taskId) ?? null}
          />
        )}

        {/* 任务表 */}
        <div className="overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1">
          <div
            className={cn(
              ROW_GRID,
              'hidden border-b border-outline-variant/50 bg-surface-low px-4 py-2.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase lg:grid',
            )}
          >
            <span>任务名称</span>
            <span>启用状态</span>
            <span>执行目录</span>
            <span>执行周期</span>
            <span>子任务</span>
            <span className="text-right">操作</span>
          </div>

          {displayTasks.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-20 text-center">
              <span className="grid size-14 place-items-center rounded-full bg-surface-container text-muted-foreground">
                {remoteTasks === null && !loadError ? (
                  <RefreshCw className="size-6 animate-spin" strokeWidth={1.6} />
                ) : remoteTasks === null ? (
                  <AlertCircle className="size-6" strokeWidth={1.6} />
                ) : (
                  <CalendarPlus className="size-6" strokeWidth={1.6} />
                )}
              </span>
              <p className="text-[14px] font-medium">
                {remoteTasks === null && !loadError
                  ? '正在读取任务清单…'
                  : remoteTasks === null
                    ? '任务清单读取失败'
                    : '还没有刮削任务'}
              </p>
              {remoteTasks === null && loadError ? (
                <>
                  <p className="max-w-xs text-[12px] text-muted-foreground">{loadError}</p>
                  <Button variant="tonal" size="sm" onClick={() => void loadTasks()}>
                    重试
                  </Button>
                </>
              ) : remoteTasks === null ? null : (
                <>
                  <p className="max-w-xs text-[12px] text-muted-foreground">
                    创建第一个任务，让曲库在后台自动整理、匹配与转换
                  </p>
                  <Button variant="tonal" size="sm" onClick={openCreate}>
                    新建任务
                  </Button>
                </>
              )}
            </div>
          ) : (
            displayTasks.map((task, index) => (
              <div
                key={task.id}
                className={cn(
                  ROW_GRID,
                  'px-4 py-3.5 transition-colors hover:bg-state-hover',
                  index !== displayTasks.length - 1 && 'border-b border-outline-variant/35',
                  !task.enabled && '*:opacity-70',
                )}
              >
                {/* 任务名称 */}
                <div className="min-w-0">
                  <p className="flex items-center gap-2 truncate text-[13.5px] font-medium">
                    <span className="truncate">{task.name}</span>
                    {!task.enabled && (
                      <span className="shrink-0 rounded-full bg-surface-container px-1.5 py-px text-[10px] font-normal text-muted-foreground">
                        已暂停
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    上次执行：{task.lastRun}
                  </p>
                </div>

                {/* 启用状态（仅开关，状态文案由开关本体与行首「已暂停」标签表达） */}
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-muted-foreground lg:hidden">启用状态</span>
                  <Switch
                    checked={task.enabled}
                    onCheckedChange={(checked) => toggleTask(task, checked)}
                    aria-label={`${task.enabled ? '暂停' : '启用'} ${task.name}`}
                  />
                </div>

                {/* 执行目录 */}
                <div className="flex min-w-0 items-start gap-1.5">
                  <span className="mt-0.5 text-[11px] text-muted-foreground lg:hidden">目录</span>
                  <FolderOpen className="mt-px hidden size-3.5 shrink-0 text-muted-foreground lg:block" />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="truncate font-mono text-[11.5px] text-muted-foreground">
                        {task.directory}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top">{task.directory}</TooltipContent>
                  </Tooltip>
                </div>

                {/* 执行周期 */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground lg:hidden">周期</span>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 text-[11.5px]">
                    <Clock3 className="size-3" strokeWidth={2} />
                    <span className="truncate">{describeSchedule(task.schedule)}</span>
                  </span>
                  <span className="font-mono text-[10.5px] text-muted-foreground/80">
                    {scheduleToCron(task.schedule) || '自定义周期'}
                  </span>
                </div>

                {/* 子任务 */}
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[11px] text-muted-foreground lg:hidden">子任务</span>
                  {task.subtasks.map((type) => {
                    const Icon = SUBTASK_ICONS[type]
                    const label = subtaskLabel(type)
                    return (
                      <span
                        key={type}
                        className="inline-flex items-center gap-1 rounded-md border border-outline-variant/60 bg-surface-low px-1.5 py-0.5 text-[11px] text-foreground/85"
                      >
                        <Icon className="size-3 text-primary" strokeWidth={1.9} />
                        <span>{label}</span>
                      </span>
                    )
                  })}
                </div>

                {/* 操作 */}
                <div className="flex items-center justify-end gap-0.5">
                  {(currentRun?.taskId === task.id || queuedTaskByRun.has(task.id)) && (
                    <span className="mr-1 hidden rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] text-primary xl:inline">
                      {currentRun?.taskId === task.id
                        ? '执行中'
                        : `排队 #${queuedTaskByRun.get(task.id)?.position}`}
                    </span>
                  )}
                  <IconAction
                    label={queuedTaskByRun.has(task.id) ? '已在队列中，点击重新提示' : '立即执行'}
                    onClick={() => runTask(task)}
                  >
                    <Play className="size-4" />
                  </IconAction>
                  <IconAction label="运行日志" onClick={() => setLogTask(task)}>
                    <ScrollText className="size-4" />
                  </IconAction>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="更多操作"
                        className="grid size-9 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
                      >
                        <MoreVertical className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => openEdit(task)}>
                        <Pencil />
                        编辑
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => runTask(task)}>
                        <Play />
                        立即执行
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setLogTask(task)}>
                        <ScrollText />
                        运行日志
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => toggleTask(task, !task.enabled)}>
                        <Power />
                        {task.enabled ? '暂停任务' : '启用任务'}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => setPendingDelete(task)}
                      >
                        <Trash2 />
                        删除
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            ))
          )}
        </div>

        <p className="px-1 text-[11px] text-muted-foreground">
          共 5 种周期类型可选 · 任务配置由插件后端持久化，按周期由服务端自动调度执行
        </p>
      </div>

      <TaskRunLogDialog task={logTask} onOpenChange={(open) => !open && setLogTask(null)} />

      <TaskDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        task={editing}
        submitting={savingTask}
        defaultDemo={defaultDemo}
        onSubmit={submitTask}
      />

      {/* 删除确认 */}
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-lg">删除刮削任务</DialogTitle>
            <DialogDescription>
              「{pendingDelete?.name}」删除后无法恢复，已生成的文件不会受影响。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingDelete(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={removeTask}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 行内的图标按钮：悬停显示中文提示，与「更多操作」同尺寸 */
function IconAction({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          className="grid size-9 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

/** 执行器当前运行的进度卡：展示任务名、当前子任务与已处理/总数 */
function RunningTaskCard({ run, task }: { run: CurrentRun; task: ScheduleTask | null }) {
  const subtasks = task?.subtasks ?? []
  const [elapsed, setElapsed] = useState(() => Date.now() - new Date(run.startedAt).getTime())

  // 每秒刷新已用时（本地计时，不依赖轮询）
  useEffect(() => {
    const startedAt = new Date(run.startedAt).getTime()
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 1000)
    return () => window.clearInterval(timer)
  }, [run.startedAt])

  const total = run.total
  const done = Math.min(run.processed, total)
  // total 未知（适配器尚未上报）时用不确定态进度条
  const percent = total > 0 ? Math.round((done / total) * 100) : 0
  const step = run.subtaskIndex >= 0 ? run.subtaskIndex + 1 : 0
  const label = run.subtask ? subtaskLabel(run.subtask as SubtaskType) : '准备中'
  const seconds = Math.max(Math.floor(elapsed / 1000), 0)
  const elapsedText =
    seconds < 60
      ? `${seconds} 秒`
      : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`

  return (
    <div className="rounded-2xl border border-primary/25 bg-primary/[0.04] px-4 py-3.5 elevation-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <RefreshCw className="size-4 shrink-0 animate-spin text-primary" strokeWidth={2} />
          <span className="truncate text-[13px] font-medium">
            {task?.name ?? '未知任务'}
            {(run.subtaskDemo ?? run.demo) && (
              <span className="ml-2 rounded-full bg-surface-container px-1.5 py-px text-[10px] font-normal text-muted-foreground">
                演练
              </span>
            )}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground tabular-nums">
          {subtasks.length > 0 && step > 0 && (
            <span>
              第 {step}/{subtasks.length} 步
            </span>
          )}
          <span>已用时 {elapsedText}</span>
        </div>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <span className="shrink-0 text-[12px] text-muted-foreground">{label}</span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-container">
          <div
            className={cn(
              'h-full rounded-full bg-primary transition-[width] duration-500',
              total === 0 && 'w-1/3 animate-pulse',
            )}
            style={total > 0 ? { width: `${percent}%` } : undefined}
          />
        </div>
        <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
          {total > 0 ? `${done}/${total} · ${percent}%` : '处理中…'}
        </span>
      </div>
    </div>
  )
}

function SummaryChip({
  icon: Icon,
  label,
  tone = 'default',
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  label: string
  tone?: 'default' | 'active' | 'muted'
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px]',
        tone === 'active'
          ? 'border-primary/30 bg-primary/10 text-primary'
          : 'border-outline-variant/60 bg-surface-container text-muted-foreground',
      )}
    >
      <Icon className="size-3.5" strokeWidth={1.9} />
      <span>{label}</span>
    </span>
  )
}
