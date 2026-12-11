import type { MouseEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

type MultiSelectProps = {
  options: string[]
  value: string[]
  onChange: (value: string[]) => void
  /** 下拉首项的「全选」文案 */
  allLabel?: string
  placeholder?: string
  disabled?: boolean
  className?: string
  id?: string
  /** 供屏幕阅读器识别该下拉的用途 */
  'aria-label'?: string
}

/**
 * 多选下拉：点击任意选项后菜单保持展开（普通 button 不触发 Radix 的关闭行为），
 * 已选项在列表中以勾选框标记。选中结果按 options 顺序排列。
 */
export function MultiSelect({
  options,
  value,
  onChange,
  allLabel = '全选',
  placeholder = '未选择',
  disabled,
  className,
  id,
  'aria-label': ariaLabel,
}: MultiSelectProps) {
  const allSelected = options.length > 0 && value.length === options.length

  const summary = allSelected
    ? allLabel
    : value.length === 0
      ? placeholder
      : `已选 ${value.length} 项`

  const toggle = (option: string) => {
    const picked = value.includes(option)
    onChange(options.filter((item) => (item === option ? !picked : value.includes(item))))
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          aria-label={ariaLabel}
          className={cn(
            'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-outline-variant/70 bg-surface-lowest px-3 text-left text-[12.5px] outline-none transition-colors dark:bg-surface-low',
            'hover:border-outline-variant focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/30',
            'disabled:cursor-not-allowed disabled:opacity-40',
            className,
          )}
        >
          <span
            className={cn(
              'truncate',
              !allSelected && value.length === 0 && 'text-muted-foreground',
            )}
          >
            {summary}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-[15.5rem] p-1">
        <OptionRow
          label={allLabel}
          selected={allSelected}
          bold
          onToggle={() => onChange(allSelected ? [] : [...options])}
        />
        <DropdownMenuSeparator />
        <div className="max-h-[264px] overflow-y-auto">
          {options.map((option) => (
            <OptionRow
              key={option}
              label={option}
              selected={value.includes(option)}
              onToggle={() => toggle(option)}
            />
          ))}
        </div>
        <DropdownMenuSeparator />
        <p className="px-2.5 py-1.5 text-[10.5px] text-muted-foreground">
          {allSelected ? '已选择全部' : `已选 ${value.length} / ${options.length} 项`}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function OptionRow({
  label,
  selected,
  bold = false,
  onToggle,
}: {
  label: string
  selected: boolean
  bold?: boolean
  onToggle: () => void
}) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    // 阻止事件冒泡到 Radix 菜单，避免选项点击后菜单收起
    event.preventDefault()
    event.stopPropagation()
    onToggle()
  }

  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={selected}
      onClick={handleClick}
      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none select-none hover:bg-accent focus-visible:bg-accent"
    >
      <span
        className={cn(
          'grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors',
          selected ? 'border-primary bg-primary' : 'border-outline-variant bg-transparent',
        )}
      >
        {selected && <Check className="size-3 text-primary-foreground" strokeWidth={3} />}
      </span>
      <span className={cn('min-w-0 flex-1 truncate text-[12px]', bold && 'font-medium')}>
        {label}
      </span>
    </button>
  )
}
