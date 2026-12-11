import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close

const CARD_CLASS =
  'grid gap-5 rounded-3xl border border-outline-variant/60 bg-surface-lowest p-6 elevation-3'
const FADE_CLASS =
  'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
/**
 * 缩放退场只给居中固定高度的弹窗用。整页滚动的弹窗（TaskDialog）卡片很高，
 * 95% 缩放会让它在淡出前先明显变矮一下，改为只淡出。
 */
const ANIMATION_CLASS = `${FADE_CLASS} data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95`

function DialogContent({
  className,
  children,
  showCloseButton = true,
  pageScroll = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  /**
   * 整页滚动模式：弹窗本体不再限制高度、没有内部滚动条，
   * 改为让 DialogContent 自身铺满视口并整体滚动，卡片随内容自然展开。
   * Radix 会把 Content 加入滚动白名单，因此模态状态下依然可以滚动。
   */
  pageScroll?: boolean
}) {
  const closeButton = showCloseButton && (
    <DialogPrimitive.Close className="absolute top-4 right-4 rounded-full p-1.5 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40">
      <X className="size-4" />
      <span className="sr-only">关闭</span>
    </DialogPrimitive.Close>
  )

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        className={cn(
          'fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
        )}
      />
      {pageScroll ? (
        <DialogPrimitive.Content
          className={cn(
            'fixed inset-0 z-50 overflow-y-auto overscroll-contain',
            'w-auto max-w-none border-0 bg-transparent p-0',
            FADE_CLASS,
          )}
          {...props}
        >
          <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
            <div className={cn('relative w-full max-w-lg', CARD_CLASS, className)}>
              {children}
              {closeButton}
            </div>
          </div>
        </DialogPrimitive.Content>
      ) : (
        <DialogPrimitive.Content
          className={cn(
            'fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2',
            CARD_CLASS,
            'duration-200',
            ANIMATION_CLASS,
            className,
          )}
          {...props}
        >
          {children}
          {closeButton}
        </DialogPrimitive.Content>
      )}
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 pr-8 text-left', className)} {...props} />
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-xl leading-7 font-medium tracking-tight', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-sm leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
