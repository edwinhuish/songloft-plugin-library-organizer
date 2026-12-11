import { useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check, FolderOpen, Plus, Settings2, Trash2 } from 'lucide-react'
import { SubtaskSettingsDialog } from '@/components/subtask-settings-dialog'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CYCLE_OPTIONS, SUBTASK_CATALOG, subtaskLabel } from '@/data/mock-data'
import type { ScheduleTask, SubtaskSettings, SubtaskType } from '@/data/mock-data'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { cn } from '@/lib/utils'

type TaskDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  task: ScheduleTask | null
  onSubmit: (value: Omit<ScheduleTask, 'id' | 'lastRun'>) => void
}

/** 表单草稿，由弹窗打开状态派生；渲染期调整避免 effect 级联渲染 */
type Draft = {
  name: string
  directory: string
  cycle: string
  subtasks: SubtaskType[]
  subtaskSettings: SubtaskSettings
  error: string | null
}

function draftFor(task: ScheduleTask | null, open: boolean): Draft {
  if (!open)
    return {
      name: '',
      directory: '',
      cycle: CYCLE_OPTIONS[1].value,
      subtasks: [],
      subtaskSettings: {},
      error: null,
    }
  const matched = CYCLE_OPTIONS.find((option) => option.label === task?.cycle)
  return {
    name: task?.name ?? '',
    directory: task?.directory ?? '/volume1/媒体库/音乐/待整理',
    cycle: matched?.value ?? CYCLE_OPTIONS[1].value,
    subtasks: task?.subtasks ?? [],
    subtaskSettings: task?.subtaskSettings ?? {},
    error: null,
  }
}

export function TaskDialog({ open, onOpenChange, task, onSubmit }: TaskDialogProps) {
  const [draft, setDraft] = useState<Draft>(draftFor(task, open))
  const [renderedOpen, setRenderedOpen] = useState(open)
  const [renderedTask, setRenderedTask] = useState(task)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsFocus, setSettingsFocus] = useState<SubtaskType | null>(null)

  // 打开状态或目标任务变化时，在渲染期重置草稿（官方推荐的 state 调整模式）
  if (renderedOpen !== open || renderedTask !== task) {
    setRenderedOpen(open)
    setRenderedTask(task)
    setDraft(draftFor(task, open))
    setSettingsOpen(false)
    setSettingsFocus(null)
  }

  const { name, directory, cycle, subtasks, subtaskSettings, error } = draft
  const setName = (value: string) => setDraft((prev) => ({ ...prev, name: value }))
  const setDirectory = (value: string) => setDraft((prev) => ({ ...prev, directory: value }))
  const setCycle = (value: string) => setDraft((prev) => ({ ...prev, cycle: value }))
  const setError = (value: string | null) => setDraft((prev) => ({ ...prev, error: value }))

  const cycleOption = CYCLE_OPTIONS.find((option) => option.value === cycle) ?? CYCLE_OPTIONS[1]

  const addSubtask = (type: SubtaskType) => {
    setDraft((prev) => ({
      ...prev,
      subtasks: prev.subtasks.includes(type) ? prev.subtasks : [...prev.subtasks, type],
      error: null,
    }))
  }

  const removeSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      const next = { ...prev.subtaskSettings }
      delete next[type]
      return {
        ...prev,
        subtasks: prev.subtasks.filter((item) => item !== type),
        subtaskSettings: next,
      }
    })
  }

  /** 打开当前子任务的设置面板，直接改草稿里的 subtaskSettings */
  const openSubtaskSettings = (type: SubtaskType) => {
    setSettingsFocus(type)
    setSettingsOpen(true)
  }

  // 供设置面板复用：用当前草稿拼一个只读的任务快照
  const draftTask: ScheduleTask = {
    id: 'draft-task',
    name: name.trim() || '未命名任务',
    enabled: true,
    directory,
    cycle: cycleOption.label,
    cron: cycleOption.cron,
    subtasks,
    subtaskSettings,
    lastRun: '尚未执行',
  }

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= subtasks.length) return
    setDraft((prev) => {
      const next = [...prev.subtasks]
      ;[next[index], next[target]] = [next[target], next[index]]
      return { ...prev, subtasks: next }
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
    if (subtasks.length === 0) {
      setError('至少添加一个子任务')
      return
    }
    onSubmit({
      name: name.trim(),
      directory: directory.trim(),
      cycle: cycleOption.label,
      cron: cycleOption.cron,
      enabled: task?.enabled ?? true,
      subtasks,
      subtaskSettings,
    })
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90dvh] max-w-[560px] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{task ? '编辑定时任务' : '新建定时任务'}</DialogTitle>
            <DialogDescription>任务按设定周期扫描执行目录，并依次执行下列子任务</DialogDescription>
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
              <div className="relative">
                <FolderOpen className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="task-directory"
                  value={directory}
                  onChange={(event) => setDirectory(event.target.value)}
                  placeholder="/volume1/媒体库/音乐"
                  className="pl-9 font-mono text-[12.5px]"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>执行周期</Label>
              <Select value={cycle} onValueChange={setCycle}>
                <SelectTrigger>
                  <SelectValue placeholder="选择执行周期" />
                </SelectTrigger>
                <SelectContent>
                  {CYCLE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                cron 表达式：
                <span className="font-mono text-foreground/80">{cycleOption.cron}</span>
              </p>
            </div>

            {/* 子任务 */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label>子任务 · 按顺序执行</Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {subtasks.length} 个
                </span>
              </div>

              <div className="flex flex-col gap-1.5 rounded-2xl border border-outline-variant/60 bg-surface-low p-2">
                {subtasks.length === 0 ? (
                  <p className="px-2 py-3 text-center text-[12px] text-muted-foreground">
                    还没有子任务，从下方列表添加
                  </p>
                ) : (
                  subtasks.map((type, index) => {
                    const Icon = SUBTASK_ICONS[type]
                    return (
                      <div
                        key={type}
                        className="flex items-center gap-2 rounded-xl bg-surface-lowest px-2.5 py-2 elevation-1"
                      >
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary-container text-[11px] font-medium text-on-primary-container tabular-nums">
                          {index + 1}
                        </span>
                        <Icon className="size-4 shrink-0 text-primary" strokeWidth={1.8} />
                        <span className="flex-1 truncate text-[12.5px]">{subtaskLabel(type)}</span>
                        <div className="flex items-center gap-0.5">
                          <IconButton
                            label={`设置「${subtaskLabel(type)}」`}
                            onClick={() => openSubtaskSettings(type)}
                          >
                            <Settings2
                              className={cn('size-3.5', subtaskSettings[type] && 'text-primary')}
                            />
                          </IconButton>
                          <IconButton
                            label="上移"
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          >
                            <ArrowUp className="size-3.5" />
                          </IconButton>
                          <IconButton
                            label="下移"
                            disabled={index === subtasks.length - 1}
                            onClick={() => move(index, 1)}
                          >
                            <ArrowDown className="size-3.5" />
                          </IconButton>
                          <IconButton label="移除" onClick={() => removeSubtask(type)} danger>
                            <Trash2 className="size-3.5" />
                          </IconButton>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {SUBTASK_CATALOG.map((item) => {
                  const Icon = SUBTASK_ICONS[item.type]
                  const added = subtasks.includes(item.type)
                  return (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => (added ? removeSubtask(item.type) : addSubtask(item.type))}
                      title={item.description}
                      className={cn(
                        'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] transition-colors',
                        added
                          ? 'border-primary/40 bg-primary/12 text-primary'
                          : 'border-outline-variant/70 text-foreground hover:bg-accent',
                      )}
                    >
                      {added ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                      <Icon className="size-3.5" strokeWidth={1.8} />
                      <span className="truncate">{item.label}</span>
                    </button>
                  )
                })}
              </div>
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

      {/* 子任务设置：直接改当前草稿，不必先保存任务 */}
      <SubtaskSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        task={settingsOpen ? draftTask : null}
        initialSubtask={settingsFocus}
        onSubmit={(next) => {
          setDraft((prev) => ({ ...prev, subtaskSettings: next }))
          setSettingsOpen(false)
        }}
      />
    </>
  )
}

function IconButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'grid size-7 place-items-center rounded-full text-muted-foreground transition-colors',
        danger
          ? 'hover:bg-destructive/12 hover:text-destructive'
          : 'hover:bg-accent hover:text-foreground',
        'disabled:pointer-events-none disabled:opacity-40',
      )}
    >
      {children}
    </button>
  )
}
