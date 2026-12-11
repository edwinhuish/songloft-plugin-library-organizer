import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { SettingsFields } from '@/components/settings-fields'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { BATCH_ACTION_SETTINGS } from '@/data/mock-data'
import type { BatchActionKey, SettingValue } from '@/data/mock-data'
import { cn } from '@/lib/utils'

/** 执行前的二次确认内容；由调用方按当前字段值生成 */
export type BatchActionConfirmation = {
  title: string
  description: string
  /** 清理范围、清理对象、风险提示等要点，逐条列出 */
  details: string[]
  confirmLabel: string
}

type BatchActionDrawerProps = {
  /** 当前要配置的批量操作 */
  actionKey: BatchActionKey
  label: string
  hint: string
  icon: LucideIcon
  /** 左侧的选中摘要，如「已选 12 首 · 84.2 MB」 */
  summary: string
  /** 返回 null 表示该操作无需二次确认，直接执行 */
  confirm?: (values: Record<string, SettingValue>) => BatchActionConfirmation | null
  onCancel: () => void
  onConfirm: () => void
}

/**
 * 批量操作抽屉：浮在操作栏正上方的设置卡片。
 * 字段由 `BATCH_ACTION_SETTINGS[actionKey]` 的 schema 驱动，与刮削子任务共用渲染器。
 */
export function BatchActionDrawer({
  actionKey,
  label,
  hint,
  icon: Icon,
  summary,
  confirm,
  onCancel,
  onConfirm,
}: BatchActionDrawerProps) {
  const [values, setValues] = useState<Record<string, SettingValue>>({})
  /** 记住上一次渲染的操作；切换操作时在渲染期重置草稿（不在 effect 里 setState） */
  const [renderedKey, setRenderedKey] = useState(actionKey)
  if (renderedKey !== actionKey) {
    setRenderedKey(actionKey)
    setValues({})
  }

  /** 待确认的二次确认内容；null 表示没有待确认的弹窗 */
  const [pending, setPending] = useState<BatchActionConfirmation | null>(null)

  // 抽屉不在焦点内，Esc 需要挂在 document 上才能响应；二次确认弹窗自己处理 Esc
  useEffect(() => {
    if (pending) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel, pending])

  /** 点「开始执行」：需要确认的操作先弹二次确认，其余直接执行 */
  const handleStart = () => {
    const confirmation = confirm?.(values) ?? null
    if (confirmation) setPending(confirmation)
    else onConfirm()
  }

  return (
    <>
      <div
        role="dialog"
        aria-label={`${label} 设置`}
        className={cn(
          'pointer-events-auto flex w-full max-w-[440px] flex-col overflow-hidden rounded-2xl',
          'border border-outline-variant/60 bg-surface-lowest text-foreground elevation-3',
          'animate-in fade-in-0 slide-in-from-bottom-3 duration-200',
        )}
      >
        <div className="flex items-start gap-2.5 px-4 pt-3.5 pb-3">
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-primary-container text-on-primary-container">
            <Icon className="size-4" strokeWidth={1.8} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] leading-5 font-medium">{label}</p>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭设置"
            className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="max-h-[min(56vh,460px)] overflow-y-auto border-t border-outline-variant/40 px-4">
          <SettingsFields
            fields={BATCH_ACTION_SETTINGS[actionKey]}
            value={values}
            onChange={(key, value) => setValues((prev) => ({ ...prev, [key]: value }))}
          />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-outline-variant/40 px-4 py-3">
          <span className="truncate text-[11px] text-muted-foreground tabular-nums">{summary}</span>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onCancel}>
              取消
            </Button>
            <Button size="sm" onClick={handleStart}>
              开始执行
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[17px] leading-6">{pending?.title}</DialogTitle>
            <DialogDescription className="text-[12.5px]">{pending?.description}</DialogDescription>
          </DialogHeader>

          <ul className="flex flex-col gap-2 rounded-xl bg-surface-low px-3.5 py-3">
            {pending?.details.map((detail) => (
              <li key={detail} className="flex gap-2 text-[12px] leading-relaxed">
                <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-primary" />
                <span className="min-w-0 text-foreground/80">{detail}</span>
              </li>
            ))}
          </ul>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setPending(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setPending(null)
                onConfirm()
              }}
            >
              {pending?.confirmLabel ?? '确认执行'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
