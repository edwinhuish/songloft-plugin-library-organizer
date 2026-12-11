import * as React from 'react'
import { cn } from '@/lib/utils'

/** 单选组：原生 radio 分组，方向键切换由浏览器原生行为提供 */
function RadioGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      role="radiogroup"
      data-slot="radio-group"
      className={cn('flex flex-col gap-0.5', className)}
      {...props}
    />
  )
}

/** 单项：label 包裹原生 radio，点击整行都能选中 */
function RadioGroupItem({
  className,
  label,
  hint,
  ...props
}: Omit<React.ComponentProps<'input'>, 'type'> & {
  /** 选项文案 */
  label: string
  /** 选项补充说明，显示在文案下方 */
  hint?: string
}) {
  return (
    <label
      data-slot="radio-group-item"
      className={cn(
        'flex cursor-pointer items-start gap-2.5 rounded-lg px-1.5 py-2 transition-colors',
        'hover:bg-state-hover',
        className,
      )}
    >
      <input type="radio" className="peer sr-only" {...props} />
      <span
        className={cn(
          'relative mt-0.5 size-[18px] shrink-0 rounded-full border-2 border-outline transition-colors duration-150',
          'peer-checked:border-primary',
          'peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/40',
          'after:absolute after:inset-[3px] after:scale-0 after:rounded-full after:bg-primary',
          'after:transition-transform after:duration-150 peer-checked:after:scale-100',
          'peer-disabled:opacity-40',
        )}
      />
      <span className="min-w-0 leading-tight">
        <span className="block text-[13px] text-foreground">{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

export { RadioGroup, RadioGroupItem }
