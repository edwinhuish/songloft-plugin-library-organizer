import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Settings2 } from 'lucide-react'
import { DirectoryInput } from '@/components/directory-input'
import { ScheduleEditor } from '@/components/schedule-editor'
import { SubtaskConfigDialog } from '@/components/subtask-config-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  SUBTASK_CATALOG,
  canMoveSubtask,
  executionOrder,
  moveSubtask,
  normalizeSubtaskOrder,
  normalizeSubtasks,
  subtaskLabel,
} from '@/data/mock-data'
import type {
  ScheduleSpec,
  ScheduleTask,
  SettingValue,
  SubtaskSettings,
  SubtaskType,
} from '@/data/mock-data'
import { validateSchedule } from '@/lib/schedule'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { cn } from '@/lib/utils'

type TaskDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  task: ScheduleTask | null
  onSubmit: (value: Omit<ScheduleTask, 'id' | 'lastRun'>) => void
}

/** 新建任务时的默认周期 */
const DEFAULT_SCHEDULE: ScheduleSpec = { kind: 'daily', time: '02:00' }

/** 表单草稿，由弹窗打开状态派生；渲染期调整避免 effect 级联渲染 */
type Draft = {
  name: string
  directory: string
  schedule: ScheduleSpec
  /** 全部子任务的连续位次（含未启用项） */
  subtaskOrder: SubtaskType[]
  /** 已启用的子任务集合；执行顺序由 subtaskOrder 过滤得出 */
  subtasks: SubtaskType[]
  subtaskSettings: SubtaskSettings
  error: string | null
}

function draftFor(task: ScheduleTask | null, open: boolean): Draft {
  if (!open)
    return {
      name: '',
      directory: '',
      schedule: DEFAULT_SCHEDULE,
      subtaskOrder: normalizeSubtaskOrder([]),
      subtasks: [],
      subtaskSettings: {},
      error: null,
    }
  const subtasks = task ? normalizeSubtasks(task.subtasks) : []
  return {
    name: task?.name ?? '',
    directory: task?.directory ?? '/volume1/媒体库/音乐/待整理',
    schedule: task?.schedule ?? DEFAULT_SCHEDULE,
    subtaskOrder: normalizeSubtaskOrder(task?.subtaskOrder ?? subtasks),
    subtasks,
    subtaskSettings: task?.subtaskSettings ?? {},
    error: null,
  }
}

export function TaskDialog({ open, onOpenChange, task, onSubmit }: TaskDialogProps) {
  const [draft, setDraft] = useState<Draft>(draftFor(task, open))
  const [renderedOpen, setRenderedOpen] = useState(open)
  const [renderedTask, setRenderedTask] = useState(task)
  const [configOpen, setConfigOpen] = useState(false)
  const [configType, setConfigType] = useState<SubtaskType | null>(null)

  // 打开状态或目标任务变化时，在渲染期重置草稿（官方推荐的 state 调整模式）
  if (renderedOpen !== open || renderedTask !== task) {
    setRenderedOpen(open)
    setRenderedTask(task)
    setDraft(draftFor(task, open))
    setConfigOpen(false)
    setConfigType(null)
  }

  const { name, directory, schedule, subtaskOrder, subtasks, subtaskSettings, error } = draft
  const setName = (value: string) => setDraft((prev) => ({ ...prev, name: value }))
  const setDirectory = (value: string) => setDraft((prev) => ({ ...prev, directory: value }))
  const setSchedule = (value: ScheduleSpec) =>
    setDraft((prev) => ({ ...prev, schedule: value, error: null }))
  const setError = (value: string | null) => setDraft((prev) => ({ ...prev, error: value }))

  /** 启停子任务只增删启用集合，位次保持不变（不留空位、不重排） */
  const toggleSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      if (prev.subtasks.includes(type)) {
        const next = { ...prev.subtaskSettings }
        delete next[type]
        return { ...prev, subtasks: prev.subtasks.filter((item) => item !== type) }
      }
      return { ...prev, subtasks: [...prev.subtasks, type], error: null }
    })
  }

  /** 打开某个子任务的设置弹窗（顺带用于调整执行顺序） */
  const openConfig = (type: SubtaskType) => {
    setConfigType(type)
    setConfigOpen(true)
  }

  /** 与相邻的已启用子任务交换位次，可跨越中间的未启用项 */
  const shiftSubtask = (type: SubtaskType, offset: -1 | 1) => {
    setDraft((prev) => ({
      ...prev,
      subtaskOrder: moveSubtask(prev.subtaskOrder, prev.subtasks, type, offset),
    }))
  }

  const setSettingValue = (type: SubtaskType, key: string, value: SettingValue) => {
    setDraft((prev) => ({
      ...prev,
      subtaskSettings: {
        ...prev.subtaskSettings,
        [type]: { ...(prev.subtaskSettings[type] ?? {}), [key]: value },
      },
    }))
  }

  const resetSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      const next = { ...prev.subtaskSettings }
      delete next[type]
      return { ...prev, subtaskSettings: next }
    })
  }

  const handleSubmit = () => {
    if (!name.trim()) {
      setError('请填写任务名称')
      return
    }
    if (!directory.trim()) {
      setError('请填写执行目录')
      return
    }
    const scheduleError = validateSchedule(schedule)
    if (scheduleError) {
      setError(`执行周期：${scheduleError}`)
      return
    }
    if (subtasks.length === 0) {
      setError('至少添加一个子任务')
      return
    }
    onSubmit({
      name: name.trim(),
      directory: directory.trim(),
      schedule,
      enabled: task?.enabled ?? true,
      subtasks: executionOrder(subtaskOrder, subtasks),
      subtaskOrder,
      subtaskSettings,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent pageScroll className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{task ? '编辑刮削任务' : '新建刮削任务'}</DialogTitle>
          <DialogDescription>
            任务按设定周期扫描执行目录，并按子任务的执行顺序依次运行
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-name">任务名称</Label>
            <Input
              id="task-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：下载目录自动入库"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-directory">执行目录</Label>
            <DirectoryInput
              id="task-directory"
              value={directory}
              onChange={setDirectory}
              placeholder="/volume1/媒体库/音乐"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>执行周期</Label>
            <ScheduleEditor value={schedule} onChange={setSchedule} />
          </div>

          {/* 子任务：全部子任务按位次排列，未启用项占位但不可移动 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <Label>子任务</Label>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                已启用 {subtasks.length} / {SUBTASK_CATALOG.length}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              {subtaskOrder.map((type, orderIndex) => {
                const enabled = subtasks.includes(type)
                const Icon = SUBTASK_ICONS[type]
                const settings = subtaskSettings[type]
                const label = subtaskLabel(type)
                return (
                  <div
                    key={type}
                    className={cn(
                      'flex items-center gap-2 rounded-xl border bg-surface-lowest px-3 py-2 transition-colors',
                      enabled
                        ? 'border-outline-variant'
                        : 'border-dashed border-outline-variant/60',
                    )}
                  >
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={label}
                      onClick={() => toggleSubtask(type)}
                      className={cn(
                        'grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors',
                        enabled
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-outline-variant text-transparent hover:border-primary/50',
                      )}
                    >
                      <Check className="size-3" strokeWidth={3} />
                    </button>

                    <span
                      className={cn(
                        'grid size-5 shrink-0 place-items-center rounded-full text-[10.5px] font-medium tabular-nums',
                        enabled
                          ? 'bg-surface-container text-muted-foreground'
                          : 'bg-transparent text-muted-foreground/50',
                      )}
                      aria-label={`排序第 ${orderIndex + 1} 位`}
                    >
                      {orderIndex + 1}
                    </span>

                    <Icon
                      className={cn(
                        'size-4 shrink-0',
                        enabled ? 'text-primary' : 'text-muted-foreground',
                      )}
                      strokeWidth={1.8}
                    />

                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-[12.5px]',
                        enabled ? 'text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {label}
                    </span>

                    {enabled && settings && (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-primary"
                        aria-label="已自定义"
                      />
                    )}

                    <span className="flex shrink-0 items-center">
                      <button
                        type="button"
                        aria-label={`上移「${label}」`}
                        disabled={!canMoveSubtask(subtaskOrder, subtasks, type, -1)}
                        onClick={() => shiftSubtask(type, -1)}
                        className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                      >
                        <ArrowUp className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`下移「${label}」`}
                        disabled={!canMoveSubtask(subtaskOrder, subtasks, type, 1)}
                        onClick={() => shiftSubtask(type, 1)}
                        className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                      >
                        <ArrowDown className="size-3.5" />
                      </button>
                    </span>

                    <Button
                      variant="ghost"
                      size="sm"
                      className="-mr-1 h-6 shrink-0 gap-1 px-1.5 text-[11px] text-muted-foreground"
                      disabled={!enabled}
                      onClick={() => openConfig(type)}
                    >
                      <Settings2 className="size-3.5" />
                      设置
                    </Button>
                  </div>
                )
              })}
            </div>

            <p className="px-1 text-[11px] text-muted-foreground">
              序号为全部子任务的位次；点亮即启用，上下箭头可在已启用项之间跨越未启用项调整执行先后。
            </p>
          </div>

          {error && <p className="text-[12px] text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleSubmit}>{task ? '保存修改' : '创建任务'}</Button>
        </DialogFooter>
      </DialogContent>

      <SubtaskConfigDialog
        open={configOpen}
        onOpenChange={setConfigOpen}
        order={subtaskOrder}
        enabled={subtasks}
        settings={subtaskSettings}
        initialType={configType}
        onChangeSetting={setSettingValue}
        onReset={resetSubtask}
      />
    </Dialog>
  )
}
