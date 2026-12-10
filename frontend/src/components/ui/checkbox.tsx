import * as React from 'react'
import { Check, Minus } from 'lucide-react'
import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { cn } from '@/lib/utils'

function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'group/checkbox peer size-[18px] shrink-0 rounded-[4px] border-2 border-outline bg-transparent text-primary-foreground outline-none transition-colors duration-150',
        'hover:border-foreground/70',
        'focus-visible:ring-[3px] focus-visible:ring-ring/40',
        'data-[state=checked]:border-primary data-[state=checked]:bg-primary',
        'data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex size-full items-center justify-center text-current"
      >
        <Check
          className="size-3 group-data-[state=indeterminate]/checkbox:hidden"
          strokeWidth={3.5}
        />
        <Minus
          className="hidden size-3 group-data-[state=indeterminate]/checkbox:block"
          strokeWidth={3.5}
        />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
