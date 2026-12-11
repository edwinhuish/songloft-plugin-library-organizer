import { useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Check, ChevronDown, ChevronRight, GripVertical, RotateCcw } from 'lucide-react'
import { DirectoryInput } from '@/components/directory-input'
import { ScheduleEditor } from '@/components/schedule-editor'
import { SubtaskSettingsFields } from '@/components/subtask-settings-dialog'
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
import { Switch } from '@/components/ui/switch'
import {
  SUBTASK_CATALOG,
  executionOrder,
  normalizeSubtaskOrder,
  normalizeSubtasks,
  reorderSubtaskOrder,
  subtaskLabel,
} from '@/data/mock-data'
import type {
  ScheduleSpec,
  ScheduleTask,
  SettingValue,
  SubtaskFlags,
  SubtaskRunFlags,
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
  /** 各子任务的运行开关 */
  subtaskFlags: SubtaskFlags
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
      subtaskFlags: {},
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
    subtaskFlags: task?.subtaskFlags ?? {},
    error: null,
  }
}

export function TaskDialog({ open, onOpenChange, task, onSubmit }: TaskDialogProps) {
  const [draft, setDraft] = useState<Draft>(draftFor(task, open))
  const [renderedOpen, setRenderedOpen] = useState(open)
  const [renderedTask, setRenderedTask] = useState(task)
  /** 当前展开的子任务；同一时刻只展开一个 */
  const [expandedType, setExpandedType] = useState<SubtaskType | null>(null)
  /** 拖拽中的源位次与悬停位次；ref 供事件处理同步读取，state 只驱动视觉反馈 */
  const dragFrom = useRef<number | null>(null)
  const overTo = useRef<number | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)

  // 打开状态或目标任务变化时，在渲染期重置草稿（官方推荐的 state 调整模式）
  if (renderedOpen !== open || renderedTask !== task) {
    setRenderedOpen(open)
    setRenderedTask(task)
    setDraft(draftFor(task, open))
    setExpandedType(null)
    setDragIndex(null)
    setOverIndex(null)
  }

  const {
    name,
    directory,
    schedule,
    subtaskOrder,
    subtasks,
    subtaskSettings,
    subtaskFlags,
    error,
  } = draft
  const setName = (value: string) => setDraft((prev) => ({ ...prev, name: value }))
  const setDirectory = (value: string) => setDraft((prev) => ({ ...prev, directory: value }))
  const setSchedule = (value: ScheduleSpec) =>
    setDraft((prev) => ({ ...prev, schedule: value, error: null }))
  const setError = (value: string | null) => setDraft((prev) => ({ ...prev, error: value }))

  /** 启停子任务只增删启用集合，位次保持不变（不留空位、不重排） */
  const toggleSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      if (prev.subtasks.includes(type)) {
        const nextSettings = { ...prev.subtaskSettings }
        delete nextSettings[type]
        const nextFlags = { ...prev.subtaskFlags }
        delete nextFlags[type]
        return {
          ...prev,
          subtasks: prev.subtasks.filter((item) => item !== type),
          subtaskSettings: nextSettings,
          subtaskFlags: nextFlags,
        }
      }
      return { ...prev, subtasks: [...prev.subtasks, type], error: null }
    })
    if (expandedType === type) setExpandedType(null)
  }

  /** 切换卡片的折叠/展开；再次点击同一张卡即收起 */
  const toggleExpanded = (type: SubtaskType) => {
    setExpandedType((prev) => (prev === type ? null : type))
  }

  /** 拖拽开始：立即收起所有展开面板，避免拖动时高度跳动 */
  const handleDragStart = (event: DragEvent<HTMLElement>, index: number) => {
    dragFrom.current = index
    overTo.current = index
    setExpandedType(null)
    setDragIndex(index)
    setOverIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (dragFrom.current === null) return
    // 必须阻止默认行为，否则 drop 不会被触发
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (overTo.current !== index) {
      overTo.current = index
      setOverIndex(index)
    }
  }

  /** 拖拽落点：把源位次插入到目标位次，其余项顺延 */
  const handleDrop = (event: DragEvent<HTMLDivElement>, index: number) => {
    event.preventDefault()
    const from = dragFrom.current
    if (from !== null && from !== index) {
      setDraft((prev) => ({
        ...prev,
        subtaskOrder: reorderSubtaskOrder(prev.subtaskOrder, from, index),
      }))
    }
    dragFrom.current = null
    overTo.current = null
    setDragIndex(null)
    setOverIndex(null)
  }

  const handleDragEnd = () => {
    dragFrom.current = null
    overTo.current = null
    setDragIndex(null)
    setOverIndex(null)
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

  /** 恢复默认值：清空该子任务的配置项与运行开关，回到 schema 预设 */
  const resetSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      const nextSettings = { ...prev.subtaskSettings }
      delete nextSettings[type]
      const nextFlags = { ...prev.subtaskFlags }
      delete nextFlags[type]
      return { ...prev, subtaskSettings: nextSettings, subtaskFlags: nextFlags }
    })
  }

  /** 出错停止 / 演示模式：独立开关，与设置值分开存放 */
  const setSubtaskFlag = (type: SubtaskType, key: keyof SubtaskRunFlags, value: boolean) => {
    setDraft((prev) => ({
      ...prev,
      subtaskFlags: {
        ...prev.subtaskFlags,
        [type]: {
          stopOnError: false,
          demo: false,
          ...prev.subtaskFlags[type],
          [key]: value,
        },
      },
    }))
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
      subtaskFlags,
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

          {/* 子任务：全部子任务按位次排列，可折叠展开、可拖拽排序 */}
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
                const flags = subtaskFlags[type]
                const label = subtaskLabel(type)
                const expanded = expandedType === type
                const dragging = dragIndex === orderIndex
                const isDropTarget =
                  dragIndex !== null && overIndex === orderIndex && dragIndex !== orderIndex
                return (
                  <div
                    key={type}
                    onDragOver={(event) => handleDragOver(event, orderIndex)}
                    onDrop={(event) => handleDrop(event, orderIndex)}
                    className={cn(
                      'relative flex flex-col rounded-xl border bg-surface-lowest transition-colors',
                      enabled
                        ? 'border-outline-variant'
                        : 'border-dashed border-outline-variant/60',
                      isDropTarget && 'border-primary/60',
                      dragging && 'opacity-40',
                    )}
                  >
                    {isDropTarget && (
                      <span
                        className={cn(
                          'pointer-events-none absolute inset-x-2 h-[2px] rounded-full bg-primary',
                          dragIndex < orderIndex ? '-bottom-[3px]' : '-top-[3px]',
                        )}
                        aria-hidden
                      />
                    )}

                    <div
                      onClick={() => toggleExpanded(type)}
                      className="flex cursor-pointer select-none items-center gap-2 px-3 py-2"
                    >
                      <button
                        type="button"
                        draggable
                        aria-label={`拖拽调整「${label}」顺序`}
                        title="拖拽调整顺序"
                        onClick={(event) => event.stopPropagation()}
                        onDragStart={(event) => handleDragStart(event, orderIndex)}
                        onDragEnd={handleDragEnd}
                        className={cn(
                          '-ml-1 grid size-4 shrink-0 cursor-grab place-items-center rounded-sm text-muted-foreground/50 transition-colors hover:text-foreground focus-visible:text-foreground active:cursor-grabbing',
                          dragging && 'cursor-grabbing text-primary',
                        )}
                      >
                        <GripVertical className="size-3.5" />
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={label}
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleSubtask(type)
                        }}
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

                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? '收起' : '展开'}「${label}」`}
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleExpanded(type)
                        }}
                        className={cn(
                          '-mr-1 grid size-6 shrink-0 place-items-center rounded-full transition-colors hover:bg-accent',
                          expanded
                            ? 'text-foreground'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {expanded ? (
                          <ChevronDown className="size-4" />
                        ) : (
                          <ChevronRight className="size-4" />
                        )}
                      </button>
                    </div>

                    {expanded && (
                      <div className="flex flex-col gap-3 border-t border-outline-variant/40 px-3 pt-1 pb-3">
                        <SubtaskSettingsFields
                          type={type}
                          value={settings ?? {}}
                          onChange={(key, value) => setSettingValue(type, key, value)}
                        />

                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-outline-variant/40 pt-2.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 gap-1 px-2 text-[11.5px] text-muted-foreground"
                            disabled={!settings && !flags}
                            onClick={() => resetSubtask(type)}
                          >
                            <RotateCcw className="size-3.5" />
                            恢复默认值
                          </Button>

                          <div className="flex items-center gap-3">
                            <span className="flex items-center gap-1.5">
                              <span className="text-[11.5px] text-muted-foreground">出错停止</span>
                              <Switch
                                checked={flags?.stopOnError ?? false}
                                onCheckedChange={(value) =>
                                  setSubtaskFlag(type, 'stopOnError', value)
                                }
                                aria-label={`${label}出错停止`}
                              />
                            </span>
                            <span className="flex items-center gap-1.5">
                              <span className="text-[11.5px] text-muted-foreground">演示模式</span>
                              <Switch
                                checked={flags?.demo ?? false}
                                onCheckedChange={(value) => setSubtaskFlag(type, 'demo', value)}
                                aria-label={`${label}演示模式`}
                              />
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <p className="px-1 text-[11px] text-muted-foreground">
              拖动手柄可调整执行先后；点亮即启用，展开箭头可配置该子任务的参数。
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
    </Dialog>
  )
}
