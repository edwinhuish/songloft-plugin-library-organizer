import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, RotateCcw, Settings2, X } from 'lucide-react'
import { DirectoryInput } from '@/components/directory-input'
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
import { MultiSelect } from '@/components/ui/multi-select'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  SUBTASK_SETTINGS,
  canMoveSubtask,
  moveSubtask,
  normalizeSubtaskOrder,
  subtaskLabel,
} from '@/data/mock-data'
import type {
  ScheduleTask,
  SettingField,
  SettingValue,
  SubtaskSettings,
  SubtaskType,
} from '@/data/mock-data'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { cn } from '@/lib/utils'

type SubtaskSettingsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  task: ScheduleTask | null
  /** 打开时默认展开的子任务（例如从任务行某个子任务 chip 点进来） */
  initialSubtask?: SubtaskType | null
  onSubmit: (subtaskSettings: SubtaskSettings, subtaskOrder: SubtaskType[]) => void
}

/** 设置对话框：左侧为该任务包含的子任务列表，右侧展示所选子任务的设置项 */
export function SubtaskSettingsDialog({
  open,
  onOpenChange,
  task,
  initialSubtask,
  onSubmit,
}: SubtaskSettingsDialogProps) {
  const subtasks = task?.subtasks ?? []
  const [active, setActive] = useState<SubtaskType | null>(subtasks[0] ?? null)
  const [draft, setDraft] = useState<SubtaskSettings>({})
  const [order, setOrder] = useState<SubtaskType[]>(normalizeSubtaskOrder(subtasks))
  const [renderedKey, setRenderedKey] = useState<string | null>(null)

  // 打开上下文变化时，在渲染期重置选中项与草稿（官方推荐的 state 调整模式）
  const nextKey = open ? `${task?.id ?? ''}:${initialSubtask ?? ''}` : null
  if (renderedKey !== nextKey) {
    setRenderedKey(nextKey)
    const nextSubtasks = task?.subtasks ?? []
    setOrder(normalizeSubtaskOrder(task?.subtaskOrder ?? nextSubtasks))
    if (open) {
      const valid = initialSubtask && nextSubtasks.includes(initialSubtask)
      setActive(valid ? initialSubtask : (nextSubtasks[0] ?? null))
      setDraft(task?.subtaskSettings ?? {})
    } else {
      setActive(null)
      setDraft({})
    }
  }

  /** 与相邻的已启用子任务交换位次，可跨越中间的未启用项 */
  const move = (type: SubtaskType, offset: -1 | 1) => {
    setOrder((prev) => moveSubtask(prev, subtasks, type, offset))
  }

  const values = (type: SubtaskType): Record<string, SettingValue> => ({
    ...(draft[type] ?? {}),
  })

  const setValue = (type: SubtaskType, key: string, value: SettingValue) => {
    setDraft((prev) => ({ ...prev, [type]: { ...values(type), [key]: value } }))
  }

  const resetSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      const next = { ...prev }
      delete next[type]
      return next
    })
  }

  const handleSubmit = () => {
    if (!task) return
    onSubmit(draft, order)
  }

  if (!task) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] max-w-[640px] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>子任务设置</DialogTitle>
          <DialogDescription>
            上下移动可调整执行先后，顺序自上而下依次执行；右侧配置当前子任务的参数
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
          <SubtaskOrderList
            order={order}
            enabled={subtasks}
            active={active}
            configured={(type) => Boolean(draft[type])}
            onSelect={setActive}
            onMove={move}
          />

          {/* 右侧：当前子任务的设置项 */}
          <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-outline-variant/50 bg-surface-low p-3.5">
            {active ? (
              <div className="flex flex-col gap-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium">{subtaskLabel(active)}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {draft[active]
                        ? '已自定义，修改后立即生效于本任务'
                        : '使用默认值，可按需调整'}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1.5"
                    disabled={!draft[active]}
                    onClick={() => resetSubtask(active)}
                  >
                    <RotateCcw className="size-3.5" />
                    恢复默认
                  </Button>
                </div>

                <SubtaskSettingsFields
                  type={active}
                  value={values(active)}
                  onChange={(key, next) => setValue(active, key, next)}
                />
              </div>
            ) : (
              <p className="py-10 text-center text-[12.5px] text-muted-foreground">
                该任务还没有子任务
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleSubmit}>保存设置</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 子任务顺序列表：按全量位次展示（未启用项占位但不可移动），可选中查看配置。
 * 传入 `onMove` 时额外渲染上移/下移按钮，仅对已启用项生效；任务弹窗内的配置面板只读，不传即可。
 */
export function SubtaskOrderList({
  order,
  enabled,
  active,
  configured,
  onSelect,
  onMove,
  onlyEnabled = false,
}: {
  order: SubtaskType[]
  enabled: SubtaskType[]
  active: SubtaskType | null
  configured: (type: SubtaskType) => boolean
  onSelect: (type: SubtaskType) => void
  onMove?: (type: SubtaskType, offset: -1 | 1) => void
  /** 只列出已启用项（用于参数面板），序号仍取全量位次 */
  onlyEnabled?: boolean
}) {
  const rows = order
    .map((type, index) => ({ type, index }))
    .filter(({ type }) => !onlyEnabled || enabled.includes(type))

  return (
    <div className="flex flex-col gap-1 md:min-h-0 md:w-[248px] md:shrink-0 md:overflow-y-auto">
      {rows.map(({ type, index }) => {
        const Icon = SUBTASK_ICONS[type]
        const isEnabled = enabled.includes(type)
        const selected = type === active
        const label = subtaskLabel(type)
        return (
          <div
            key={type}
            className={cn(
              'flex items-center gap-1 rounded-xl pr-1 transition-colors',
              selected ? 'bg-primary-container text-on-primary-container' : 'hover:bg-accent',
            )}
          >
            <button
              type="button"
              onClick={() => onSelect(type)}
              aria-current={selected ? 'true' : undefined}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-2 text-left"
            >
              <span
                className={cn(
                  'grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-medium tabular-nums',
                  selected
                    ? 'bg-surface-lowest text-on-primary-container'
                    : isEnabled
                      ? 'bg-surface-container text-muted-foreground'
                      : 'bg-transparent text-muted-foreground/50',
                )}
                aria-label={`排序第 ${index + 1} 位`}
              >
                {index + 1}
              </span>
              <Icon
                className={cn(
                  'size-4 shrink-0',
                  selected ? 'text-primary' : 'text-muted-foreground',
                  !isEnabled && 'opacity-50',
                )}
                strokeWidth={1.9}
              />
              <span
                className={cn(
                  'flex-1 truncate text-[12.5px] font-medium',
                  !isEnabled && 'text-muted-foreground',
                )}
              >
                {label}
              </span>
              {isEnabled && configured(type) && !selected && (
                <span className="size-1.5 shrink-0 rounded-full bg-primary" />
              )}
            </button>

            {onMove && (
              <span className="flex shrink-0 items-center">
                <button
                  type="button"
                  aria-label={`上移「${label}」`}
                  disabled={!canMoveSubtask(order, enabled, type, -1)}
                  onClick={() => onMove(type, -1)}
                  className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                >
                  <ArrowUp className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`下移「${label}」`}
                  disabled={!canMoveSubtask(order, enabled, type, 1)}
                  onClick={() => onMove(type, 1)}
                  className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                >
                  <ArrowDown className="size-3.5" />
                </button>
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** 一组子任务设置字段，供设置弹窗与任务弹窗内联面板共用 */
export function SubtaskSettingsFields({
  type,
  value,
  onChange,
}: {
  type: SubtaskType
  value: Record<string, SettingValue>
  onChange: (key: string, value: SettingValue) => void
}) {
  const fields = SUBTASK_SETTINGS[type]
  /** 该字段是否为分组总开关（渲染成分组标题行，并控制组内其余字段显隐） */
  const isGroupToggle = (field: SettingField) =>
    field.kind === 'switch' && field.groupToggle === true
  /** 分组总开关是否开启；组内字段只有在开关打开时才渲染 */
  const groupEnabled = (group?: string) => {
    if (!group) return true
    const toggle = fields.find(
      (item) => item.kind === 'switch' && item.groupToggle && item.group === group,
    )
    if (!toggle || toggle.kind !== 'switch') return true
    const raw = value[toggle.key]
    return raw === undefined ? Boolean(toggle.defaultValue) : Boolean(raw)
  }
  return (
    <div className="divide-y divide-outline-variant/40">
      {fields.map((field, index) => {
        // 组内其余字段跟随总开关显隐；总开关自身始终可见
        if (!isGroupToggle(field) && !groupEnabled(field.group)) return null
        return (
          <div key={field.key}>
            {/* 开新分组时插一行小节标题；总开关自己就是分组标题，不重复加 */}
            {field.group && field.group !== fields[index - 1]?.group && !isGroupToggle(field) && (
              <p className="pt-3 pb-1 text-[11px] font-medium text-foreground/70">{field.group}</p>
            )}
            <SettingRow
              field={field}
              value={value[field.key]}
              onChange={(next) => onChange(field.key, next)}
            />
          </div>
        )
      })}
    </div>
  )
}

/** 目录层级：每行一个下拉，选择该层目录使用的元数据；可增删、可重复 */
function LevelsInput({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: string[]
  value: string[]
  onChange: (value: string[]) => void
  ariaLabel: string
}) {
  const levels = value
  const update = (index: number, next: string) =>
    onChange(levels.map((item, i) => (i === index ? next : item)))

  return (
    <div className="flex flex-col gap-1.5">
      {levels.map((level, index) => (
        <div key={`${index}-${level}`} className="flex items-center gap-1.5">
          <span className="w-4 shrink-0 text-center text-[11px] text-muted-foreground tabular-nums">
            {index + 1}
          </span>
          <Select value={level} onValueChange={(next) => update(index, next)}>
            <SelectTrigger
              className="h-9 flex-1 text-[12.5px]"
              aria-label={`${ariaLabel}第 ${index + 1} 层`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="min-w-[var(--radix-select-trigger-width)]">
              {options.map((option) => (
                <SelectItem key={option} value={option}>
                  <span className="text-[13px] leading-5">{option}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <button
            type="button"
            aria-label={`删除第 ${index + 1} 层`}
            onClick={() => onChange(levels.filter((_, i) => i !== index))}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}

      <button
        type="button"
        onClick={() => onChange([...levels, options[0]])}
        className="mt-0.5 inline-flex w-fit items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-primary transition-colors hover:bg-accent"
      >
        <Plus className="size-3.5" />
        添加目录层级
      </button>
    </div>
  )
}

function SettingRow({
  field,
  value,
  onChange,
}: {
  field: SettingField
  value: SettingValue | undefined
  onChange: (value: SettingValue) => void
}) {
  // 多选未配置时取 schema 的 defaultValue，缺省全选
  const multiValue =
    field.kind === 'multiselect'
      ? Array.isArray(value)
        ? value
        : (field.defaultValue ?? field.options)
      : []
  // 目录层级未配置时取 schema 的 defaultValue（缺省空）
  const levelValue =
    field.kind === 'levels' ? (Array.isArray(value) ? value : (field.defaultValue ?? [])) : []

  const label = (
    <div className="min-w-0">
      <Label className="text-[12.5px] text-foreground">{field.label}</Label>
      {field.hint && (
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{field.hint}</p>
      )}
    </div>
  )

  // 开关：标题与控件同行，右侧对齐；未配置时取 schema 的 defaultValue
  if (field.kind === 'switch') {
    return (
      <div className="flex items-center justify-between gap-3 py-3">
        {label}
        <Switch
          checked={value === undefined ? Boolean(field.defaultValue) : Boolean(value)}
          onCheckedChange={onChange}
          aria-label={field.label}
        />
      </div>
    )
  }

  const control = (
    <>
      {field.kind === 'select' && (
        <Select
          value={typeof value === 'string' ? value : (field.defaultValue ?? field.options[0])}
          onValueChange={onChange}
        >
          <SelectTrigger className="h-9 text-[12.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="min-w-[var(--radix-select-trigger-width)]">
            {field.options.map((option) => (
              <SelectItem
                key={option}
                value={option}
                hint={field.optionHints?.[option]}
                className={field.optionHints?.[option] ? 'items-start py-2.5' : undefined}
              >
                <span className="text-[13px] leading-5">{option}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {field.kind === 'multiselect' && (
        <MultiSelect
          options={field.options}
          value={multiValue}
          onChange={onChange}
          aria-label={field.label}
        />
      )}

      {field.kind === 'levels' && (
        <LevelsInput
          options={field.options}
          value={levelValue}
          onChange={onChange}
          ariaLabel={field.label}
        />
      )}

      {field.kind === 'text' && (
        <Input
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
          placeholder={field.placeholder}
          className="h-9 rounded-lg font-mono text-[12px]"
        />
      )}

      {field.kind === 'directory' && (
        <DirectoryInput
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          placeholder={field.placeholder}
          className="h-9 rounded-lg text-[12px]"
        />
      )}

      {field.kind === 'number' && (
        <div className="relative">
          <Input
            type="number"
            min={field.min}
            max={field.max}
            value={typeof value === 'number' ? value : (field.min ?? 0)}
            onChange={(event) => {
              const next = Number(event.target.value)
              onChange(Number.isFinite(next) ? next : (field.min ?? 0))
            }}
            className="h-9 rounded-lg pr-12 text-[12.5px] tabular-nums"
          />
          {field.suffix && (
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] text-muted-foreground">
              {field.suffix}
            </span>
          )}
        </div>
      )}
    </>
  )

  // 多选、目录与目录层级：控件整行占满，上下堆叠
  if (field.kind === 'multiselect' || field.kind === 'directory' || field.kind === 'levels') {
    return (
      <div className="flex flex-col gap-2 py-3">
        {label}
        {control}
      </div>
    )
  }

  // 其余：窄屏堆叠，宽屏标题左、控件右
  return (
    <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      {label}
      <div className="w-full shrink-0 sm:w-[210px]">{control}</div>
    </div>
  )
}

/** 任务行内「N 项已自定义」小徽标，提示该任务存在子任务级设置 */
export function SettingsBadge({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-px text-[10px] text-primary">
      <Settings2 className="size-3" strokeWidth={2} />
      {count}
    </span>
  )
}
