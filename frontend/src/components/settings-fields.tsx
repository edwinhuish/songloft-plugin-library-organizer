import { useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { ArrowRight, CircleHelp, Plus, X } from 'lucide-react'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ReplaceRule, SettingField, SettingValue } from '@/data/mock-data'
import {
  ORGANIZE_TEMPLATE_KEYS,
  previewOrganizeTemplate,
  validateOrganizeTemplate,
} from '@/lib/organize-template'
import { cn, isValidRegExp } from '@/lib/utils'

/** 一组设置字段，按传入的 `SettingField[]` schema 渲染；刮削子任务与批量操作共用 */
export function SettingsFields({
  fields,
  value,
  onChange,
  compact = false,
}: {
  fields: SettingField[]
  value: Record<string, SettingValue>
  onChange: (key: string, value: SettingValue) => void
  /** 紧凑排版：用于行式列表里的内联配置，减少纵向留白 */
  compact?: boolean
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
  /** 条件字段的显隐：取同一表单里被引用字段的当前值（未配置时回落到它的默认值） */
  const conditionMet = (field: SettingField) => {
    if (!field.showWhen) return true
    const { key, is } = field.showWhen
    const source = fields.find((item) => item.key === key)
    if (!source) return true
    const raw = value[key]
    const current =
      typeof raw === 'string'
        ? raw
        : source.kind === 'select' || source.kind === 'radio'
          ? source.defaultValue
          : undefined
    return current === is
  }
  /** 规则行按哪种模式渲染：取 `rules` 字段 `modeKey` 指向字段的当前值 */
  const ruleMode = (field: SettingField) => {
    if (field.kind !== 'rules') return undefined
    const raw = value[field.modeKey]
    return typeof raw === 'string' ? raw : undefined
  }
  return (
    <div className="divide-y divide-outline-variant/40">
      {fields.map((field, index) => {
        // 组内其余字段跟随总开关显隐；总开关自身始终可见
        if (!isGroupToggle(field) && !groupEnabled(field.group)) return null
        if (!conditionMet(field)) return null
        return (
          <div key={field.key}>
            {/* 开新分组时插一行小节标题；总开关自己就是分组标题，不重复加 */}
            {field.group && field.group !== fields[index - 1]?.group && !isGroupToggle(field) && (
              <p className="pt-3 pb-1 text-[11px] font-medium text-foreground/70">{field.group}</p>
            )}
            <SettingRow
              field={field}
              value={value[field.key]}
              mode={ruleMode(field)}
              compact={compact}
              onChange={(next) => onChange(field.key, next)}
            />
          </div>
        )
      })}
    </div>
  )
}

/** 开关组：每个选项独立 Switch，约束至少启用一项——关闭最后一项时阻止并提示 */
function TogglesGroup({
  options,
  value,
  onChange,
  optionHints,
  ariaLabel,
}: {
  options: string[]
  value: string[]
  onChange: (value: string[]) => void
  optionHints?: Record<string, string>
  ariaLabel: string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="overflow-hidden rounded-xl border border-outline-variant/50 bg-surface-lowest"
    >
      {options.map((option, index) => {
        const enabled = value.includes(option)
        // 至少一项：只有当还有其它启用项时才允许关闭当前项
        const canDisable = value.filter((item) => item !== option).length > 0
        return (
          <div
            key={option}
            className={cn(
              'flex items-start justify-between gap-3 px-3.5 py-3',
              index > 0 && 'border-t border-outline-variant/40',
            )}
          >
            <div className="min-w-0">
              <p className="text-[12.5px] leading-5 font-medium">{option}</p>
              {optionHints?.[option] && (
                <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  {optionHints[option]}
                </p>
              )}
            </div>
            <Switch
              checked={enabled}
              onCheckedChange={(next) => {
                if (!next && !canDisable) return
                onChange(next ? [...value, option] : value.filter((item) => item !== option))
              }}
              aria-label={option}
            />
          </div>
        )
      })}
    </div>
  )
}

/** 整理路径模板：占位符 chip 悬浮显示说明、点击插入到输入框光标处，下方实时预览示例路径并提示不合法输入 */
function TemplateInput({
  value,
  onChange,
  ariaLabel,
  tokens,
}: {
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  tokens?: { token: string; description: string }[]
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const error = validateOrganizeTemplate(value)
  /** 占位符 chip：无效输入时预览退回默认模板的示例，保证下方始终有可读示例 */
  const samplePath = previewOrganizeTemplate(
    value.trim() && !error ? value : '{albumartist}/{album}/{filename}',
  )
  /** chip 顺序与说明以 schema 的 placeholderHelp 为准；缺省按全集键渲染（无说明） */
  const chips = tokens ?? ORGANIZE_TEMPLATE_KEYS.map((token) => ({ token, description: '' }))

  /** 在光标处插入 `{token}`，插入后光标停在占位符末尾 */
  const insertToken = (token: string) => {
    const input = inputRef.current
    const text = `{${token}}`
    if (!input) {
      onChange(`${value}${text}`)
      return
    }
    const start = input.selectionStart ?? value.length
    const end = input.selectionEnd ?? start
    onChange(value.slice(0, start) + text + value.slice(end))
    const caret = start + text.length
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(caret, caret)
    })
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {chips.map((item) => (
          <Tooltip key={item.token}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => insertToken(item.token)}
                aria-label={`插入占位符 {${item.token}}`}
                className="rounded-md border border-outline-variant/60 bg-surface-lowest px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
              >
                {`{${item.token}}`}
              </button>
            </TooltipTrigger>
            {item.description && (
              <TooltipContent side="top" className="max-w-[240px]">
                {item.description}
              </TooltipContent>
            )}
          </Tooltip>
        ))}
      </div>
      <Input
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="{albumartist}/{album}/{filename}"
        aria-label={ariaLabel}
        aria-invalid={error ? true : undefined}
        className={cn(
          'h-9 rounded-lg font-mono text-[12px]',
          error && 'border-destructive focus-visible:border-destructive',
        )}
      />
      <div aria-live="polite">
        <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <p className="truncate" aria-label="整理路径示例">
            示例：{samplePath}
          </p>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="整理路径示例说明"
                className="shrink-0 text-muted-foreground/70 transition-colors hover:text-muted-foreground"
              >
                <CircleHelp className="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[260px]">
              示例为相对任务「执行目录」的整理结果；模板未带扩展名时自动保留原扩展名
            </TooltipContent>
          </Tooltip>
        </div>
        {error && (
          <p role="alert" className="text-[11px] text-destructive">
            「整理路径」{error}
          </p>
        )}
      </div>
    </div>
  )
}
/** 替换规则：可增删的「查找内容 → 替换为」行，按行序依次执行 */
function RulesInput({
  mode,
  value,
  onChange,
  ariaLabel,
}: {
  /** 正则模式下查找框按正则校验 */
  mode: '全文替换' | '正则替换'
  value: ReplaceRule[]
  onChange: (value: ReplaceRule[]) => void
  ariaLabel: string
}) {
  const rules = value
  const update = (index: number, patch: Partial<ReplaceRule>) =>
    onChange(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)))

  return (
    <div className="flex flex-col gap-2">
      {rules.length === 0 && (
        <p className="rounded-lg border border-dashed border-outline-variant/70 px-3 py-2.5 text-[11.5px] text-muted-foreground">
          还没有替换规则，添加一条后填写查找与替换内容
        </p>
      )}

      {rules.map((rule, index) => {
        const invalid = mode === '正则替换' && rule.from !== '' && !isValidRegExp(rule.from)

        return (
          <div key={index} className="flex flex-col gap-1.5 rounded-lg bg-surface-low p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground tabular-nums">
                规则 {index + 1}
              </span>
              <button
                type="button"
                aria-label={`删除规则 ${index + 1}`}
                onClick={() => onChange(rules.filter((_, i) => i !== index))}
                className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <Input
                value={rule.from}
                onChange={(event) => update(index, { from: event.target.value })}
                placeholder={mode === '正则替换' ? '正则表达式，如 \\s+-.*$' : '要替换掉的文本'}
                aria-label={`${ariaLabel}第 ${index + 1} 条查找内容`}
                aria-invalid={invalid || undefined}
                className={cn(
                  'h-8 rounded-lg font-mono text-[12px]',
                  invalid && 'border-destructive focus-visible:border-destructive',
                )}
              />
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={2} />
              <Input
                value={rule.to}
                onChange={(event) => update(index, { to: event.target.value })}
                placeholder={mode === '正则替换' ? '可引用 $1 捕获组' : '留空表示删除'}
                aria-label={`${ariaLabel}第 ${index + 1} 条替换为`}
                className="h-8 rounded-lg font-mono text-[12px]"
              />
            </div>

            {invalid && (
              <p className="text-[11px] text-destructive">正则表达式无法解析，请检查括号与转义</p>
            )}
          </div>
        )
      })}

      <button
        type="button"
        onClick={() => onChange([...rules, { from: '', to: '' }])}
        className="inline-flex w-fit items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-primary transition-colors hover:bg-accent"
      >
        <Plus className="size-3.5" />
        添加替换规则
      </button>
    </div>
  )
}

/** 标签输入：回车（含中文逗号/分号）提交一个标签，Backspace 删末项，避免分隔符歧义 */
function TagsInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
  ariaLabel: string
}) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  /** 提交草稿为一个标签：去首尾空白、去重；空串不产生标签 */
  const commitDraft = () => {
    const item = draft.trim()
    if (item !== '' && !value.includes(item)) onChange([...value, item])
    setDraft('')
  }

  /** 中文逗号 / 全角逗号 / 分号在输入阶段即切分为标签，用户无须关心分隔符 */
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitDraft()
    } else if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }

  const handleChange = (next: string) => {
    // 输入了逗号（中英文）或分号：把已输入内容立即固化为标签
    if (/[,，;；]/.test(next)) {
      const parts = next
        .split(/[,，;；]/)
        .map((item) => item.trim())
        .filter(Boolean)
      const merged = [...value]
      for (const part of parts) {
        if (!merged.includes(part)) merged.push(part)
      }
      onChange(merged)
      setDraft('')
      return
    }
    setDraft(next)
  }

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="flex min-h-11 w-full flex-wrap items-center gap-1.5 rounded-xl border border-outline-variant/70 bg-surface-lowest px-2.5 py-1.5 transition-colors hover:border-outline-variant dark:bg-surface-low"
    >
      {value.map((item) => (
        <span
          key={item}
          className="inline-flex max-w-full items-center gap-1 rounded-md bg-primary-container py-1 pr-1 pl-2.5 text-[12px] text-on-primary-container"
        >
          <span className="truncate">{item}</span>
          <button
            type="button"
            aria-label={`移除「${item}」`}
            onClick={() => onChange(value.filter((tag) => tag !== item))}
            className="grid size-5 shrink-0 place-items-center rounded-sm transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        value={draft}
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={commitDraft}
        placeholder={value.length === 0 ? placeholder : undefined}
        aria-label={ariaLabel}
        className="h-7 min-w-[120px] flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground"
      />
    </div>
  )
}

function SettingRow({
  field,
  value,
  onChange,
  mode,
  compact = false,
}: {
  field: SettingField
  value: SettingValue | undefined
  onChange: (value: SettingValue) => void
  /** 同一表单里「替换方式」的当前值，供规则行切换占位与校验 */
  mode?: string
  /** 紧凑模式：压缩行高，用于手风琴内的内联配置 */
  compact?: boolean
}) {
  // 多选未配置时取 schema 的 defaultValue，缺省全选
  const multiValue =
    field.kind === 'multiselect'
      ? Array.isArray(value) && value.every((item) => typeof item === 'string')
        ? value
        : (field.defaultValue ?? field.options)
      : []
  // 整理路径模板未配置时取 schema 的 defaultValue（缺省空，由 TemplateInput 展示空态与错误）
  const templateValue =
    field.kind === 'template'
      ? typeof value === 'string'
        ? value
        : (field.defaultValue ?? '')
      : ''
  // 替换规则未配置时取 schema 的 defaultValue（缺省空）
  const ruleValue =
    field.kind === 'rules'
      ? Array.isArray(value) && value.every((item) => typeof item === 'object')
        ? value
        : (field.defaultValue ?? [])
      : []
  const label = (
    <div className="min-w-0">
      <Label className="text-[12.5px] text-foreground">
        {field.label}
        {field.disabled && (
          <span className="ml-1.5 inline-flex items-center rounded bg-surface-container px-1 py-px align-middle text-[10px] font-normal text-muted-foreground">
            未实装
          </span>
        )}
      </Label>
      {field.hint && (
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{field.hint}</p>
      )}
    </div>
  )

  // 开关：标题与控件同行，右侧对齐；未配置时取 schema 的 defaultValue
  if (field.kind === 'switch') {
    return (
      <div className={cn('flex items-center justify-between gap-3', compact ? 'py-2' : 'py-3')}>
        {label}
        <Switch
          checked={value === undefined ? Boolean(field.defaultValue) : Boolean(value)}
          onCheckedChange={onChange}
          disabled={field.disabled}
          aria-label={field.label}
        />
      </div>
    )
  }

  // 未实装的控件整体禁用交互并降透明度（Switch 自身支持 disabled，其它控件统一包裹）
  const disabledWrapper = (node: ReactNode) =>
    field.disabled ? (
      <div className="pointer-events-none opacity-55" aria-disabled>
        {node}
      </div>
    ) : (
      node
    )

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

      {field.kind === 'toggles' && (
        <TogglesGroup
          options={field.options}
          value={
            Array.isArray(value) && value.every((item) => typeof item === 'string')
              ? value
              : (field.defaultValue ?? [field.options[0]])
          }
          onChange={onChange}
          optionHints={field.optionHints}
          ariaLabel={field.label}
        />
      )}

      {field.kind === 'template' && (
        <TemplateInput
          value={typeof templateValue === 'string' ? templateValue : ''}
          onChange={onChange}
          ariaLabel={field.label}
          tokens={field.placeholderHelp}
        />
      )}

      {field.kind === 'rules' && (
        <RulesInput
          mode={mode === '正则替换' ? '正则替换' : '全文替换'}
          value={ruleValue}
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

      {field.kind === 'tags' && (
        <TagsInput
          value={
            Array.isArray(value) && value.every((item) => typeof item === 'string')
              ? value
              : // 旧逗号串值：按分隔符切分迁移，避免升级后悄悄丢配置
                typeof value === 'string'
                ? value
                    .split(/[,，;；]/)
                    .map((item) => item.trim())
                    .filter(Boolean)
                : []
          }
          onChange={onChange}
          placeholder={field.placeholder}
          ariaLabel={field.label}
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
            step={field.step ?? 1}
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

  // 多选、单选、目录、标签、整理路径与替换规则：控件整行占满，上下堆叠
  if (
    field.kind === 'multiselect' ||
    field.kind === 'toggles' ||
    field.kind === 'radio' ||
    field.kind === 'directory' ||
    field.kind === 'tags' ||
    field.kind === 'template' ||
    field.kind === 'rules'
  ) {
    return (
      <div className="flex flex-col gap-2 py-3">
        {label}
        {disabledWrapper(control)}
      </div>
    )
  }

  // 其余：窄屏堆叠，宽屏标题左、控件右
  return (
    <div
      className={cn(
        'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4',
        compact ? 'py-2' : 'py-3',
      )}
    >
      {label}
      <div className="w-full shrink-0 sm:w-[210px]">{disabledWrapper(control)}</div>
    </div>
  )
}
