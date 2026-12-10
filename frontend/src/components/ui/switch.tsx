import * as React from 'react'
import * as SwitchPrimitive from '@radix-ui/react-switch'

import { cn } from '@/lib/utils'

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border-2 transition-colors duration-200 outline-none',
        'focus-visible:ring-[3px] focus-visible:ring-ring/40',
        'data-[state=unchecked]:border-outline data-[state=unchecked]:bg-surface-high',
        'data-[state=checked]:border-primary data-[state=checked]:bg-primary',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          'pointer-events-none block rounded-full ring-0 transition-transform duration-200',
          'data-[state=unchecked]:size-4 data-[state=unchecked]:translate-x-0.5 data-[state=unchecked]:bg-outline',
          'data-[state=checked]:size-5 data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-primary-foreground',
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }