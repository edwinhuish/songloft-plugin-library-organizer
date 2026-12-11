import { useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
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

  // 打开状态或目标任务变化时，在渲染期重置草稿（官方推荐的 state 调整模式）
  if (renderedOpen !== open || renderedTask !== task) {
    setRenderedOpen(open)
    setRenderedTask(task)
    setDraft(draftFor(task, open))
  }

  const { name, directory, schedule, subtasks, subtaskSettings, error } = draft
  const setName = (value: string) => setDraft((prev) => ({ ...prev, name: value }))
  const setDirectory = (value: string) => setDraft((prev) => ({ ...prev, directory: value }))
  const setSchedule = (value: ScheduleSpec) =>
    setDraft((prev) => ({ ...prev, schedule: value, error: null }))
  const setError = (value: string | null) => setDraft((prev) => ({ ...prev, error: value }))

  const toggleSubtask = (type: SubtaskType) => {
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

          {/* 三个环节与上方字段同级，各自一节；环节内平铺子任务，顺序由流水线固定 */}
          {SUBTASK_STAGES.map((stage) => {
            const stageItems = SUBTASK_CATALOG.filter((item) => item.stage === stage.key)
            const enabledCount = stageItems.filter((item) => subtasks.includes(item.type)).length
            return (
              <div
                key={stage.key}
                role="group"
                aria-labelledby={`stage-label-${stage.key}`}
                className="flex flex-col gap-1.5"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <Label id={`stage-label-${stage.key}`}>{stage.label}</Label>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    已启用 {enabledCount}/{stageItems.length}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">{stage.description}</p>

                <div className="overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-lowest">
                  {stageItems.map((item, index) => {
                    const Icon = SUBTASK_ICONS[item.type]
                    const enabled = subtasks.includes(item.type)
                    const settings = subtaskSettings[item.type]
                    return (
                      <div
                        key={item.type}
                        className={cn(index > 0 && 'border-t border-outline-variant/40')}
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
                          <Icon
                            className={cn(
                              'size-4 shrink-0',
                              enabled ? 'text-primary' : 'text-muted-foreground',
                            )}
                            strokeWidth={1.8}
                          />
                          <button
                            type="button"
                            disabled={!enabled}
                            onClick={() => toggleSubtask(item.type)}
                            className="min-w-0 flex-1 truncate text-left text-[12.5px] disabled:cursor-default"
                          >
                            <span className={enabled ? 'text-foreground' : 'text-muted-foreground'}>
                              {subtaskLabel(item.type)}
                            </span>
                          </button>
                          {enabled && settings && (
                            <>
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-primary"
                                aria-label="已自定义"
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 shrink-0 gap-1 px-1.5 text-[11px]"
                                onClick={() => resetSubtask(item.type)}
                              >
                                <RotateCcw className="size-3" />
                                恢复默认
                              </Button>
                            </>
                          )}
                        </div>

                        {enabled && (
                          <div className="border-t border-outline-variant/25 bg-surface-low/40 px-3 pb-1">
                            <SubtaskSettingsFields
                              type={item.type}
                              value={settings ?? {}}
                              onChange={(key, value) => setSettingValue(item.type, key, value)}
                            />
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}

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
