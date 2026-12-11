import { Plus, X } from 'lucide-react'
import { DirectoryInput } from '@/components/directory-input'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MultiSelect } from '@/components/ui/multi-select'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { SettingField, SettingValue } from '@/data/mock-data'

/** 一组设置字段，按传入的 `SettingField[]` schema 渲染；刮削子任务与批量操作共用 */
export function SettingsFields({
  fields,
  value,
  onChange,
}: {
  fields: SettingField[]
  value: Record<string, SettingValue>
  onChange: (key: string, value: SettingValue) => void
}) {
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

      {field.kind === 'radio' && (
        <RadioGroup aria-label={field.label}>
          {field.options.map((option) => (
            <RadioGroupItem
              key={option}
              name={field.key}
              value={option}
              label={option}
              hint={field.optionHints?.[option]}
              checked={
                (typeof value === 'string' ? value : (field.defaultValue ?? field.options[0])) ===
                option
              }
              onChange={() => onChange(option)}
            />
          ))}
        </RadioGroup>
      )}

      {field.kind === 'multiselect' && (
        <MultiSelect
          options={field.options}
          value={multiValue}
          onChange={onChange}
          optionHints={field.optionHints}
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
            value={typeof value === 'number' ? value : (field.defaultValue ?? field.min ?? 0)}
            onChange={(event) => {
              const next = Number(event.target.value)
              onChange(Number.isFinite(next) ? next : (field.defaultValue ?? field.min ?? 0))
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

  // 多选、单选、目录与目录层级：控件整行占满，上下堆叠
  if (
    field.kind === 'multiselect' ||
    field.kind === 'radio' ||
    field.kind === 'directory' ||
    field.kind === 'levels'
  ) {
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
