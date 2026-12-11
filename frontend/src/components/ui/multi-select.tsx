import { useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

type MultiSelectProps = {
  options: string[]
  value: string[]
  onChange: (value: string[]) => void
  /** 选项的补充说明，按 option 文案索引；在下拉列表里显示为副标题 */
  optionHints?: Record<string, string>
  /** 「全选」行的文案 */
  allLabel?: string
  /** 「反选」按钮的文案 */
  invertLabel?: string
  placeholder?: string
  disabled?: boolean
  className?: string
  id?: string
  /** 供屏幕阅读器识别该下拉的用途 */
  'aria-label'?: string
}

/**
 * 多选下拉：已选项在触发区以标签展示（可单个删除或全部清空），
 * 下拉内提供搜索、全选与反选。输出始终按 options 顺序排列。
 */
export function MultiSelect({
  options,
  value,
  onChange,
  optionHints,
  allLabel = '全选',
  invertLabel = '反选',
  placeholder = '未选择',
  disabled,
  className,
  id,
  'aria-label': ariaLabel,
}: MultiSelectProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const triggerRef = useRef<HTMLDivElement>(null)

  const allSelected = options.length > 0 && value.length === options.length
  const hasHints = options.some((option) => optionHints?.[option])
  const keyword = query.trim().toLowerCase()
  const visible = keyword
    ? options.filter((option) => option.toLowerCase().includes(keyword))
    : options

  /**
   * 触发区是 div（内部要放标签删除按钮，button 不能嵌套 button），
   * 无法被 `<fieldset disabled>` 原生禁用，因此在这里显式拦截展开。
   */
  const locked = () => Boolean(disabled || triggerRef.current?.closest('fieldset:disabled'))

  const handleOpenChange = (next: boolean) => {
    if (next) {
      if (locked()) return
    } else {
      // 收起时清空搜索词，下次打开回到完整列表
      setQuery('')
    }
    setOpen(next)
  }

  const toggle = (option: string) => {
    const picked = value.includes(option)
    onChange(options.filter((item) => (item === option ? !picked : value.includes(item))))
  }

  /** 单个标签删除：同样按 options 顺序输出 */
  const remove = (option: string) => {
    onChange(options.filter((item) => item !== option && value.includes(item)))
  }

  /** 阻止指针事件冒泡到 Radix 触发器，避免点标签删除时把菜单打开 */
  const stop = (event: MouseEvent | PointerEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }

  /** 外层是 dropdown 触发器，输入框的方向键/字符不能被菜单截获 */
  const stopKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <div
          ref={triggerRef}
          id={id}
          role="combobox"
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-disabled={disabled || undefined}
          className={cn(
            'flex min-h-9 w-full cursor-pointer items-center gap-1 rounded-lg border border-outline-variant/70 bg-surface-lowest py-1 pr-2 pl-2 text-left text-[12.5px] outline-none transition-colors dark:bg-surface-low',
            'hover:border-outline-variant focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/30',
            'aria-disabled:cursor-not-allowed [fieldset:disabled_&]:cursor-not-allowed [fieldset:disabled_&]:hover:border-outline-variant/70',
            className,
          )}
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {value.length === 0 ? (
              <span className="px-1 py-0.5 text-muted-foreground">{placeholder}</span>
            ) : (
              value.map((option) => (
                <span
                  key={option}
                  className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-surface-container py-0.5 pr-0.5 pl-1.5 text-[11.5px] leading-4 text-foreground"
                >
                  <span className="truncate">{option}</span>
                  <button
                    type="button"
                    aria-label={`移除「${option}」`}
                    onPointerDown={stop}
                    onClick={(event) => {
                      stop(event)
                      remove(option)
                    }}
                    className="grid size-3.5 shrink-0 place-items-center rounded-[3px] text-muted-foreground transition-colors hover:bg-outline-variant/60 hover:text-foreground"
                  >
                    <X className="size-2.5" strokeWidth={2.5} />
                  </button>
                </span>
              ))
            )}
          </div>

          {value.length > 0 && (
            <button
              type="button"
              aria-label="清空全部选择"
              onPointerDown={stop}
              onClick={(event) => {
                stop(event)
                onChange([])
              }}
              className="grid size-4 shrink-0 place-items-center rounded-full bg-outline-variant/70 text-surface-lowest transition-colors hover:bg-outline-variant dark:text-surface-low dark:hover:bg-surface-highest dark:hover:text-muted-foreground"
            >
              <X className="size-2.5" strokeWidth={3} />
            </button>
          )}

          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </div>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="w-[var(--radix-dropdown-menu-trigger-width)] min-w-[15rem] p-0"
      >
        <div className="flex items-center gap-1.5 border-b border-outline-variant/50 px-2.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={stopKeys}
            placeholder="搜索选项"
            aria-label="搜索选项"
            className="h-8 min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            onPointerDown={stop}
            onClick={(event) => {
              stop(event)
              onChange(allSelected ? [] : [...options])
            }}
            className="shrink-0 cursor-pointer rounded-md px-1.5 py-1 text-[11px] text-muted-foreground outline-none transition-[color] select-none hover:bg-accent hover:text-foreground focus-visible:bg-accent"
          >
            {allLabel}
          </button>
          <button
            type="button"
            onPointerDown={stop}
            onClick={(event) => {
              stop(event)
              onChange(options.filter((option) => !value.includes(option)))
            }}
            className="shrink-0 cursor-pointer rounded-md px-1.5 py-1 text-[11px] text-muted-foreground outline-none transition-[color] select-none hover:bg-accent hover:text-foreground focus-visible:bg-accent"
          >
            {invertLabel}
          </button>
        </div>

        <div className="max-h-[248px] overflow-y-auto p-1">
          <div className={cn('grid gap-x-1 gap-y-0.5', hasHints ? 'grid-cols-1' : 'grid-cols-2')}>
            {visible.map((option) => {
              const checked = value.includes(option)
              const hint = optionHints?.[option]
              return (
                <button
                  key={option}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={checked}
                  onPointerDown={stop}
                  onClick={(event) => {
                    stop(event)
                    toggle(option)
                  }}
                  className={cn(
                    'flex w-full cursor-pointer gap-1.5 rounded-lg px-2 text-left text-[12px] outline-none select-none transition-[color] hover:bg-accent focus-visible:bg-accent',
                    hint ? 'items-start py-2' : 'items-center py-1.5',
                  )}
                >
                  {/* 有副标题时勾选框靠上对齐标题行 */}
                  {hint && (
                    <span
                      aria-hidden
                      className={cn(
                        'mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
                        checked
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-outline-variant',
                      )}
                    >
                      {checked && <Check className="size-2.5" strokeWidth={3} />}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option}</span>
                    {hint && (
                      <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                        {hint}
                      </span>
                    )}
                  </span>
                  {!hint && checked && (
                    <Check className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={2.5} />
                  )}
                </button>
              )
            })}
          </div>

          {visible.length === 0 && (
            <p className="px-2 py-6 text-center text-[11.5px] text-muted-foreground">
              没有匹配的选项
            </p>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
