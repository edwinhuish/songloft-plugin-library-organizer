import { useEffect, useMemo, useState } from 'react'
import type { ComponentType } from 'react'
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
  Settings2,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { SettingsBadge, SubtaskSettingsDialog } from '@/components/subtask-settings-dialog'
import { TaskDialog } from '@/components/task-dialog'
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
import { initialTasks, subtaskLabel, SUBTASK_CATALOG } from '@/data/mock-data'
import type { ScheduleTask, SubtaskSettings, SubtaskType } from '@/data/mock-data'
import { computeNextRuns, describeSchedule, formatRunTime, scheduleToCron } from '@/lib/schedule'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { cn } from '@/lib/utils'

const STORAGE_KEY = 'media-library-tasks'

/** 当前有效的子任务类型，用于过滤 localStorage 里的历史数据 */
const VALID_SUBTASKS = new Set<SubtaskType>(SUBTASK_CATALOG.map((item) => item.type))

const ROW_GRID =
  'grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.45fr)_112px_minmax(0,1.15fr)_136px_minmax(0,1.5fr)_40px] lg:items-center lg:gap-2'

function loadTasks(): ScheduleTask[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return initialTasks
    const parsed = JSON.parse(raw) as ScheduleTask[]
    if (!Array.isArray(parsed) || parsed.length === 0) return initialTasks
    return parsed.map((task) => {
      // 丢弃已下线的子任务类型（如旧版的「声纹识别」已并入元数据刮削）
      const subtasks = task.subtasks.filter((type) => VALID_SUBTASKS.has(type))
      return {
        ...task,
        // 旧版本只存了 cycle/cron 字符串，缺少 schedule 时回落到默认每日 02:00
        schedule: task.schedule ?? { kind: 'daily', time: '02:00' },
        subtasks,
        subtaskSettings: Object.fromEntries(
          Object.entries(task.subtaskSettings ?? {}).filter(([type]) =>
            subtasks.includes(type as SubtaskType),
          ),
        ),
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
  const [settingsTask, setSettingsTask] = useState<ScheduleTask | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsFocus, setSettingsFocus] = useState<SubtaskType | null>(null)

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks))
  }, [tasks])

  const enabledCount = useMemo(() => tasks.filter((task) => task.enabled).length, [tasks])

  /** 所有已启用任务里最近的一次触发，用于概览 chip */
  const nextRun = useMemo(() => {
    const now = new Date()
    const candidates = tasks
      .filter((task) => task.enabled)
      .flatMap((task) => computeNextRuns(task.schedule, 1, now))
      .sort((a, b) => a.getTime() - b.getTime())
    return candidates[0] ?? null
  }, [tasks])

  const openCreate = () => {
    setEditing(null)
    setDialogOpen(true)
  }

  const openEdit = (task: ScheduleTask) => {
    setEditing(task)
    setDialogOpen(true)
  }

  /** 打开子任务设置；focusType 可选，用于从具体子任务 chip 进入 */
  const openSettings = (task: ScheduleTask, focusType?: SubtaskType) => {
    setSettingsTask(task)
    setSettingsFocus(focusType ?? null)
    setSettingsOpen(true)
  }

  const submitSettings = (subtaskSettings: SubtaskSettings) => {
    if (!settingsTask) return
    setTasks((prev) =>
      prev.map((task) => (task.id === settingsTask.id ? { ...task, subtaskSettings } : task)),
    )
    const customCount = Object.keys(subtaskSettings).length
    toast.success('子任务设置已保存', {
      description:
        customCount > 0
          ? `${settingsTask.name} · ${customCount} 个子任务已自定义`
          : `${settingsTask.name} · 全部恢复默认值`,
    })
    setSettingsOpen(false)
  }

  /** 该任务自定义了设置的子任务数，用于行内徽标 */
  const settingsCount = (task: ScheduleTask) => Object.keys(task.subtaskSettings ?? {}).length

  const submitTask = (value: Omit<ScheduleTask, 'id' | 'lastRun'>) => {
    if (editing) {
      setTasks((prev) =>
        prev.map((task) => (task.id === editing.id ? { ...task, ...value } : task)),
      )
      toast.success('任务已更新', { description: value.name })
    } else {
      const created: ScheduleTask = {
        ...value,
        id: `task-${Date.now()}`,
        lastRun: '尚未执行',
      }
      setTasks((prev) => [created, ...prev])
      toast.success('任务已创建', {
        description: `${value.name} · ${describeSchedule(value.schedule)}`,
      })
    }
    setDialogOpen(false)
  }

  const toggleTask = (task: ScheduleTask, enabled: boolean) => {
    setTasks((prev) => prev.map((item) => (item.id === task.id ? { ...item, enabled } : item)))
    toast(enabled ? `已启用「${task.name}」` : `已暂停「${task.name}」`, {
      description: enabled
        ? `将按「${describeSchedule(task.schedule)}」自动执行`
        : '暂停后不会再触发，配置保留',
    })
  }

  const removeTask = () => {
    if (!pendingDelete) return
    setTasks((prev) => prev.filter((task) => task.id !== pendingDelete.id))
    toast.success('任务已删除', { description: pendingDelete.name })
    setPendingDelete(null)
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-4 p-4 pb-16 md:p-6">
        {/* 标题 */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] leading-7 font-medium tracking-tight">定时任务</h1>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              按周期自动扫描执行目录，并依次运行子任务
            </p>
          </div>
          <Button onClick={openCreate} className="gap-1.5">
            <Plus className="size-4" />
            新建任务
          </Button>
        </div>

        {/* 概览 */}
        <div className="flex flex-wrap gap-2">
          <SummaryChip icon={CalendarClock} label={`${tasks.length} 个任务`} />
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

          {tasks.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-20 text-center">
              <span className="grid size-14 place-items-center rounded-full bg-surface-container text-muted-foreground">
                <CalendarPlus className="size-6" strokeWidth={1.6} />
              </span>
              <p className="text-[14px] font-medium">还没有定时任务</p>
              <p className="max-w-xs text-[12px] text-muted-foreground">
                创建第一个任务，让曲库在后台自动整理、刮削与转换
              </p>
              <Button variant="tonal" size="sm" onClick={openCreate}>
                新建任务
              </Button>
            </div>
          ) : (
            tasks.map((task, index) => (
              <div
                key={task.id}
                className={cn(
                  ROW_GRID,
                  'px-4 py-3.5 transition-colors hover:bg-accent/40',
                  index !== tasks.length - 1 && 'border-b border-outline-variant/35',
                  !task.enabled && 'opacity-70',
                )}
              >
                {/* 任务名称 */}
                <div className="min-w-0">
                  <p className="flex items-center gap-2 truncate text-[13.5px] font-medium">
                    <span className="truncate">{task.name}</span>
                    <SettingsBadge count={settingsCount(task)} />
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

                {/* 启用状态 */}
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-muted-foreground lg:hidden">启用状态</span>
                  <Switch
                    checked={task.enabled}
                    onCheckedChange={(checked) => toggleTask(task, checked)}
                    aria-label={`${task.enabled ? '暂停' : '启用'} ${task.name}`}
                  />
                  <span
                    className={cn(
                      'text-[12px]',
                      task.enabled ? 'text-primary' : 'text-muted-foreground',
                    )}
                  >
                    {task.enabled ? '已启用' : '已暂停'}
                  </span>
                </div>

                {/* 执行目录 */}
                <div className="flex min-w-0 items-start gap-1.5">
                  <span className="mt-0.5 text-[11px] text-muted-foreground lg:hidden">目录</span>
                  <FolderOpen className="mt-px hidden size-3.5 shrink-0 text-muted-foreground lg:block" />
                  <span
                    className="truncate font-mono text-[11.5px] text-muted-foreground"
                    title={task.directory}
                  >
                    {task.directory}
                  </span>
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
                  {task.subtasks.map((type: SubtaskType) => {
                    const Icon = SUBTASK_ICONS[type]
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => openSettings(task, type)}
                        title={`设置「${subtaskLabel(type)}」`}
                        className="inline-flex items-center gap-1 rounded-md border border-outline-variant/60 bg-surface-low px-1.5 py-0.5 text-[11px] text-foreground/85 transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                      >
                        <Icon className="size-3 text-primary" strokeWidth={1.9} />
                        <span>{subtaskLabel(type)}</span>
                      </button>
                    )
                  })}
                </div>

                {/* 操作 */}
                <div className="flex justify-end">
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
                      <DropdownMenuItem onSelect={() => openSettings(task)}>
                        <Settings2 />
                        子任务设置
                        {settingsCount(task) > 0 && (
                          <span className="ml-auto rounded-full bg-primary/10 px-1.5 text-[10.5px] text-primary tabular-nums">
                            {settingsCount(task)}
                          </span>
                        )}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => toast.success(`已手动触发「${task.name}」`)}
                      >
                        <Play />
                        立即执行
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
          共 5 种周期类型可选 · 任务变更仅保存在当前浏览器（演示用），接入后端后由服务端调度
        </p>
      </div>

      <TaskDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        task={editing}
        onSubmit={submitTask}
      />

      <SubtaskSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        task={settingsTask}
        initialSubtask={settingsFocus}
        onSubmit={submitSettings}
      />

      {/* 删除确认 */}
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-lg">删除定时任务</DialogTitle>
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
