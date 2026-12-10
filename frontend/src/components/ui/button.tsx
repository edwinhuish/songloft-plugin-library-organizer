import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium transition-[background-color,box-shadow,color,opacity,transform] duration-200 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0",
  {
    variants: {
      variant: {
        // Material 3：填充按钮
        default:
          'bg-primary text-primary-foreground elevation-1 hover:elevation-2 hover:brightness-[1.06] active:brightness-95',
        // Material 3：色调按钮
        tonal:
          'bg-primary-container text-on-primary-container hover:brightness-[0.97] dark:hover:brightness-110',
        // Material 3：描边按钮
        outline:
          'border border-outline-variant bg-transparent text-foreground hover:bg-accent active:bg-secondary',
        // Material 3：文字按钮
        ghost: 'text-foreground hover:bg-accent active:bg-secondary',
        secondary:
          'bg-secondary text-secondary-foreground hover:brightness-[0.97] dark:hover:brightness-110',
        destructive:
          'bg-destructive text-destructive-foreground elevation-1 hover:elevation-2 hover:brightness-[1.06]',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-10 rounded-full px-5',
        sm: 'h-8 rounded-full px-3 text-[13px]',
        lg: 'h-12 rounded-full px-6 text-[15px]',
        icon: 'size-10 rounded-full',
        'icon-sm': 'size-8 rounded-full',
        'icon-lg': 'size-11 rounded-full',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot : 'button'
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
