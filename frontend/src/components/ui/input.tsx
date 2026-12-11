import * as React from 'react'
import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'flex h-11 w-full min-w-0 rounded-xl border border-outline-variant/70 bg-surface-lowest px-3.5 py-2 text-sm outline-none transition-colors dark:bg-surface-low',
        'placeholder:text-muted-foreground',
        'hover:border-outline-variant focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/30',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
