import { useState } from 'react'
import { Check, ChevronDown, RotateCcw } from 'lucide-react'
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
import { SUBTASK_CATALOG, SUBTASK_STAGES, sortSubtasks, subtaskLabel } from '@/data/mock-data'
import type {
  ScheduleSpec,
  ScheduleTask,
  SettingValue,
  SubtaskSettings,
  SubtaskType,
} from '@/data/mock-data'
import { describeSchedule, scheduleToCron, validateSchedule } from '@/lib/schedule'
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
      subtasks: [],
      subtaskSettings: {},
      error: null,
    }
  return {
    name: task?.name ?? '',
    directory: task?.directory ?? '/volume1/媒体库/音乐/待整理',
    schedule: task?.schedule ?? DEFAULT_SCHEDULE,
    subtasks: task ? sortSubtasks(task.subtasks) : [],
    subtaskSettings: task?.subtaskSettings ?? {},
    error: null,
  }
}

export function TaskDialog({ open, onOpenChange, task, onSubmit }: TaskDialogProps) {
  const [draft, setDraft] = useState<Draft>(draftFor(task, open))
  const [renderedOpen, setRenderedOpen] = useState(open)
  const [renderedTask, setRenderedTask] = useState(task)
  const [expanded, setExpanded] = useState<SubtaskType[]>([])

  // 打开状态或目标任务变化时，在渲染期重置草稿（官方推荐的 state 调整模式）
  if (renderedOpen !== open || renderedTask !== task) {
    setRenderedOpen(open)
    setRenderedTask(task)
    setDraft(draftFor(task, open))
    setExpanded([])
  }

  const { name, directory, schedule, subtasks, subtaskSettings, error } = draft
  const setName = (value: string) => setDraft((prev) => ({ ...prev, name: value }))
  const setDirectory = (value: string) => setDraft((prev) => ({ ...prev, directory: value }))
  const setSchedule = (value: ScheduleSpec) =>
    setDraft((prev) => ({ ...prev, schedule: value, error: null }))
  const setError = (value: string | null) => setDraft((prev) => ({ ...prev, error: value }))

  const toggleSubtask = (type: SubtaskType) => {
    const wasEnabled = subtasks.includes(type)
    setDraft((prev) => {
      if (prev.subtasks.includes(type)) {
        const next = { ...prev.subtaskSettings }
        delete next[type]
        return {
          ...prev,
          subtasks: prev.subtasks.filter((item) => item !== type),
          subtaskSettings: next,
        }
      }
      // 始终按流水线顺序落盘，与界面展示一致
      return { ...prev, subtasks: sortSubtasks([...prev.subtasks, type]), error: null }
    })
    // 启用即展开（此前已手动展开过也不收起）；停用则收起该卡
    setExpanded((prev) =>
      wasEnabled ? prev.filter((item) => item !== type) : [...new Set([...prev, type])],
    )
  }

  /** 展开/收起配置面板；允许多个同时展开 */
  const toggleExpanded = (type: SubtaskType) => {
    setExpanded((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    )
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
      subtasks,
      subtaskSettings,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent pageScroll className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{task ? '编辑刮削任务' : '新建刮削任务'}</DialogTitle>
          <DialogDescription>
            任务按设定周期扫描执行目录，并按「预处理 → 匹配 → 文件整理」三个环节依次执行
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
            <p className="text-[11px] text-muted-foreground">
              周期摘要：<span className="text-foreground/80">{describeSchedule(schedule)}</span>
              {scheduleToCron(schedule) && (
                <>
                  {' · cron '}
                  <span className="font-mono text-foreground/80">{scheduleToCron(schedule)}</span>
                </>
              )}
            </p>
          </div>

          {/* 子任务：环节只做排版分隔，每个子任务一张卡片，点卡片展开该子任务的配置 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label>子任务</Label>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                已启用 {subtasks.length} / {SUBTASK_CATALOG.length} · 按环节顺序执行
              </span>
            </div>

            <div className="flex flex-col gap-3">
              {SUBTASK_STAGES.map((stage) => {
                const stageItems = SUBTASK_CATALOG.filter((item) => item.stage === stage.key)
                const enabledCount = stageItems.filter((item) =>
                  subtasks.includes(item.type),
                ).length
                return (
                  <div
                    key={stage.key}
                    role="group"
                    aria-labelledby={`stage-label-${stage.key}`}
                    className="flex flex-col gap-1.5"
                  >
                    <div className="flex items-baseline gap-2 px-1">
                      <span
                        id={`stage-label-${stage.key}`}
                        className="shrink-0 text-[11.5px] font-medium text-foreground/80"
                      >
                        {stage.label}
                      </span>
                      <span className="truncate text-[10.5px] text-muted-foreground">
                        {stage.description}
                      </span>
                      <span className="ml-auto shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
                        {enabledCount}/{stageItems.length}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      {stageItems.map((item) => {
                        const Icon = SUBTASK_ICONS[item.type]
                        const enabled = subtasks.includes(item.type)
                        const settings = subtaskSettings[item.type]
                        const open = expanded.includes(item.type)
                        return (
                          <div
                            key={item.type}
                            className={cn(
                              'overflow-hidden rounded-xl border bg-surface-lowest transition-colors',
                              enabled
                                ? 'border-outline-variant'
                                : 'border-dashed border-outline-variant/60',
                            )}
                          >
                            <div className="flex items-center gap-2 px-3 py-2">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={enabled}
                                aria-label={subtaskLabel(item.type)}
                                onClick={() => toggleSubtask(item.type)}
                                className={cn(
                                  'grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors',
                                  enabled
                                    ? 'border-primary bg-primary text-primary-foreground'
                                    : 'border-outline-variant text-transparent hover:border-primary/50',
                                )}
                              >
                                <Check className="size-3" strokeWidth={3} />
                              </button>

                              <button
                                type="button"
                                aria-expanded={open}
                                aria-controls={`subtask-panel-${item.type}`}
                                onClick={() => toggleExpanded(item.type)}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              >
                                <Icon
                                  className={cn(
                                    'size-4 shrink-0',
                                    enabled ? 'text-primary' : 'text-muted-foreground',
                                  )}
                                  strokeWidth={1.8}
                                />

                                <span
                                  className={cn(
                                    'truncate text-[12.5px]',
                                    enabled ? 'text-foreground' : 'text-muted-foreground',
                                  )}
                                >
                                  {subtaskLabel(item.type)}
                                </span>

                                {enabled && settings && (
                                  <span
                                    className="size-1.5 shrink-0 rounded-full bg-primary"
                                    aria-label="已自定义"
                                  />
                                )}
                              </button>

                              {enabled && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="-mr-1 h-6 shrink-0 gap-1 px-1.5 text-[11px] text-muted-foreground"
                                  disabled={!settings}
                                  onClick={() => resetSubtask(item.type)}
                                >
                                  <RotateCcw className="size-3" />
                                  恢复默认
                                </Button>
                              )}

                              <button
                                type="button"
                                aria-label={
                                  open
                                    ? `收起「${subtaskLabel(item.type)}」配置`
                                    : `展开「${subtaskLabel(item.type)}」配置`
                                }
                                onClick={() => toggleExpanded(item.type)}
                                className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                              >
                                <ChevronDown
                                  className={cn(
                                    'size-4 transition-transform duration-200',
                                    open && 'rotate-180',
                                  )}
                                />
                              </button>
                            </div>

                            {open && (
                              <div
                                id={`subtask-panel-${item.type}`}
                                className="animate-in border-t border-outline-variant/40 px-3 pt-1 pb-2 pl-[2.75rem] fade-in-0 slide-in-from-top-1"
                              >
                                {/* 未启用时整组字段置为不可编辑：fieldset 会原生禁用内部所有控件 */}
                                <fieldset
                                  disabled={!enabled}
                                  className={cn(
                                    'm-0 min-w-0 border-0 p-0',
                                    !enabled && 'opacity-55',
                                  )}
                                >
                                  <SubtaskSettingsFields
                                    type={item.type}
                                    value={settings ?? {}}
                                    onChange={(key, value) =>
                                      setSettingValue(item.type, key, value)
                                    }
                                  />
                                </fieldset>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>

            <p className="px-1 text-[11px] text-muted-foreground">
              点亮需要执行的子任务即可；点击卡片可展开或收起配置，可同时展开多个。同一环节内的先后由流水线固定。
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
