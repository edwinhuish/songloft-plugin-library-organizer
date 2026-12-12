import { useEffect, useMemo, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import {
  CalendarClock,
  CalendarPlus,
  Clock3,
  FolderOpen,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Power,
  ScrollText,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { SubtaskStageTag } from '@/components/subtask-stage-tag'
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
import {
  initialTasks,
  normalizeSubtaskOrder,
  normalizeSubtasks,
  SUBTASK_STAGE,
  subtaskLabel,
} from '@/data/mock-data'
import type { ScheduleTask } from '@/data/mock-data'
import {
  createTask,
  deleteTask,
  fetchTasks,
  patchTask,
  runTaskApi,
  updateTask,
  apiMode,
} from '@/lib/api'
import { computeNextRuns, describeSchedule, formatRunTime, scheduleToCron } from '@/lib/schedule'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { cn } from '@/lib/utils'

const STORAGE_KEY = 'media-library-tasks'

const ROW_GRID =
  'grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.45fr)_64px_minmax(0,1.15fr)_136px_minmax(0,1.5fr)_112px] lg:items-center lg:gap-2'

function loadTasks(): ScheduleTask[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return initialTasks
    const parsed = JSON.parse(raw) as ScheduleTask[]
    if (!Array.isArray(parsed) || parsed.length === 0) return initialTasks
    // 旧版本只存了 cycle/cron 字符串，缺少 schedule 时回落到默认每日 02:00
    // 子任务只做去重与非法值清理，保留用户设定的执行顺序；位次缺失时按启用顺序补全
    return parsed.map((task) => {
      const subtasks = normalizeSubtasks(task.subtasks)
      return {
        ...task,
        schedule: task.schedule ?? { kind: 'daily', time: '02:00' },
        subtasks,
        subtaskOrder: normalizeSubtaskOrder(task.subtaskOrder ?? subtasks),
      }
    })
  } catch {
    return initialTasks
  }
}

export function ScheduledTasksPage() {
  const [tasks, setTasks] = useState<ScheduleTask[]>(loadTasks)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ScheduleTask | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ScheduleTask | null>(null)
  /** 运行日志弹窗当前展示的任务；为 null 表示弹窗关闭 */
  const [logTask, setLogTask] = useState<ScheduleTask | null>(null)
  /** 宿主/本地模式下从后端拉取的任务清单；mock 模式为 null 直接用本地状态 */
  const [remoteTasks, setRemoteTasks] = useState<ScheduleTask[] | null>(null)

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks))
  }, [tasks])

  // 宿主/本地模式：挂载时拉取后端任务（await 之后的 setState，不在 effect 同步体内）
  useEffect(() => {
    if (apiMode === 'mock') return
    let cancelled = false
    fetchTasks()
      .then((data) => {
        if (!cancelled) {
          setRemoteTasks(data.tasks)
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data.tasks))
        }
      })
      .catch(() => {
        if (!cancelled) toast.error('无法连接插件后端，显示本地演示数据')
      })
    return () => {
      cancelled = true
    }
  }, [])

  /** 展示清单：远端优先（后端为准），mock/降级时用本地编辑状态 */
  const displayTasks = remoteTasks ?? tasks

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
    if (editing) {
      if (apiMode === 'mock') {
        setTasks((prev) =>
          prev.map((task) => (task.id === editing.id ? { ...task, ...value } : task)),
        )
      } else {
        updateTask(editing.id, value)
          .then((updated) => {
            setRemoteTasks((prev) =>
              (prev ?? displayTasks).map((task) => (task.id === editing.id ? updated : task)),
            )
            toast.success('任务已更新', { description: value.name })
          })
          .catch(() => toast.error('任务更新失败，请检查后端连接'))
      }
      if (apiMode === 'mock') toast.success('任务已更新', { description: value.name })
    } else {
      if (apiMode === 'mock') {
        const created: ScheduleTask = {
          ...value,
          id: `task-${Date.now()}`,
          lastRun: '尚未执行',
        }
        setTasks((prev) => [created, ...prev])
        toast.success('任务已创建', {
          description: `${value.name} · ${describeSchedule(value.schedule)}`,
        })
      } else {
        createTask(value)
          .then((created) => {
            setRemoteTasks((prev) => [created, ...(prev ?? displayTasks)])
            toast.success('任务已创建', { description: created.name })
          })
          .catch(() => toast.error('任务创建失败，请检查后端连接'))
      }
    }
    setDialogOpen(false)
  }

  const toggleTask = (task: ScheduleTask, enabled: boolean) => {
    if (apiMode === 'mock') {
      setTasks((prev) => prev.map((item) => (item.id === task.id ? { ...item, enabled } : item)))
    } else {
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
    }
    toast(enabled ? `已启用「${task.name}」` : `已暂停「${task.name}」`, {
      description: enabled
        ? `将按「${describeSchedule(task.schedule)}」自动执行`
        : '暂停后不会再触发，配置保留',
    })
  }

  const removeTask = () => {
    if (!pendingDelete) return
    if (apiMode === 'mock') {
      setTasks((prev) => prev.filter((task) => task.id !== pendingDelete.id))
    } else {
      setRemoteTasks((prev) =>
        (prev ?? displayTasks).filter((task) => task.id !== pendingDelete.id),
      )
      deleteTask(pendingDelete.id).catch(() => toast.error('删除请求失败，请刷新页面核对'))
    }
    toast.success('任务已删除', { description: pendingDelete.name })
    setPendingDelete(null)
  }

  const runTask = (task: ScheduleTask) => {
    if (apiMode === 'mock') {
      setTasks((prev) =>
        prev.map((item) => (item.id === task.id ? { ...item, lastRun: '刚刚 手动执行' } : item)),
      )
    } else {
      runTaskApi(task.id)
        .then(() => {
          toast.success(`已手动触发「${task.name}」`, {
            description: '可在「运行日志」查看执行过程',
          })
        })
        .catch(() => toast.error(`触发失败：「${task.name}」`))
      return
    }
    toast.success(`已手动触发「${task.name}」`, { description: '可在「运行日志」查看执行过程' })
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
                <CalendarPlus className="size-6" strokeWidth={1.6} />
              </span>
              <p className="text-[14px] font-medium">还没有刮削任务</p>
              <p className="max-w-xs text-[12px] text-muted-foreground">
                创建第一个任务，让曲库在后台自动整理、匹配与转换
              </p>
              <Button variant="tonal" size="sm" onClick={openCreate}>
                新建任务
              </Button>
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
                        <SubtaskStageTag stage={SUBTASK_STAGE[type]} />
                      </span>
                    )
                  })}
                </div>

                {/* 操作 */}
                <div className="flex items-center justify-end gap-0.5">
                  <IconAction label="立即执行" onClick={() => runTask(task)}>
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
          共 5 种周期类型可选 ·
          {apiMode === 'mock'
            ? '任务变更仅保存在当前浏览器（演示用），接入后端后由服务端调度'
            : '任务配置由插件后端持久化，按周期由服务端自动调度执行'}
        </p>
      </div>

      <TaskRunLogDialog task={logTask} onOpenChange={(open) => !open && setLogTask(null)} />

      <TaskDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        task={editing}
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
