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
import { Switch } from '@/components/ui/switch'
import { BATCH_ACTION_SETTINGS } from '@/data/mock-data'
import type { BatchActionKey, SettingValue } from '@/data/mock-data'
import { loadBatchFormValues, saveBatchFormValues } from '@/lib/batch-form-store'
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
  /** 模态呈现：全屏遮罩 + 屏幕居中（页面级入口用）；默认浮层定位（控制栏内嵌用） */
  modal?: boolean
  onCancel: () => void
  /** 确认执行；回传当前表单值（未改动的字段不在对象中，由后端回退 schema 默认） */
  onConfirm: (values: Record<string, SettingValue>) => void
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
  modal = false,
  onCancel,
  onConfirm,
}: BatchActionDrawerProps) {
  // 打开抽屉时回填该操作上次提交的值；未持久化的字段保持缺省，由渲染器回退 schema 默认
  const [values, setValues] = useState<Record<string, SettingValue>>(() =>
    loadBatchFormValues(actionKey, BATCH_ACTION_SETTINGS[actionKey]),
  )
  /** 演练模式：只预览不写盘；默认关闭（与通用设置 demoByDefault 无关，后者只作用于新建任务） */
  const [demo, setDemo] = useState(false)
  /** 记住上一次渲染的操作；切换操作时在渲染期重置草稿（不在 effect 里 setState） */
  const [renderedKey, setRenderedKey] = useState(actionKey)
  if (renderedKey !== actionKey) {
    setRenderedKey(actionKey)
    setValues(loadBatchFormValues(actionKey, BATCH_ACTION_SETTINGS[actionKey]))
    setDemo(false)
  }

  /**
   * 二次确认弹窗的内容与开合状态分开存：
   * 关闭时只把 `confirmOpen` 置 false，内容保留到下次打开。
   * 若把内容一起清成 null，退场动画（fade-out / zoom-out）播放期间
   * 标题、要点列表先消失，弹窗会先「塌高」再淡出。
   */
  const [confirmation, setConfirmation] = useState<BatchActionConfirmation | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)

  // 抽屉不在焦点内，Esc 需要挂在 document 上才能响应；二次确认弹窗自己处理 Esc
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 二次确认弹窗开着时，Esc 归它处理。Radix 的 DismissableLayer 在 capture 阶段
      // 就 preventDefault 并关闭弹窗，此时 DOM 里的弹窗已变成 data-state="closed"，
      // 单看 DOM 或 state 都会误判成「没有弹窗」而把抽屉一起关掉。用 defaultPrevented
      // 判定「这一下 Esc 已被别人消费」最可靠。
      if (event.defaultPrevented) return
      onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  /** 点「开始执行」：需要确认的操作先弹二次确认，其余直接执行 */
  const handleStart = () => {
    // 演练模式零写盘：直接执行，不走危险操作二次确认
    if (demo) {
      onConfirm({ ...values, demo })
      return
    }
    const next = confirm?.(values) ?? null
    if (!next) {
      onConfirm({ ...values, demo })
      return
    }
    setConfirmation(next)
    setConfirmOpen(true)
  }

  const card = (
    <div
      role="dialog"
      aria-label={`${label} 设置`}
      className={cn(
        'pointer-events-auto flex w-full max-w-[440px] flex-col overflow-hidden rounded-2xl',
        'border border-outline-variant/60 bg-surface-lowest text-foreground elevation-3',
        modal
          ? 'animate-in fade-in-0 zoom-in-95 duration-200'
          : 'animate-in fade-in-0 slide-in-from-bottom-3 duration-200',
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
          onChange={(key, value) => {
            // 改动即固化：取消、Esc、切页等任何方式关掉抽屉后，重开都回到最后的值
            const next = { ...values, [key]: value }
            setValues(next)
            saveBatchFormValues(actionKey, next, BATCH_ACTION_SETTINGS[actionKey])
          }}
        />
      </div>

      <div className="flex flex-col gap-2.5 border-t border-outline-variant/40 px-4 py-3">
        <span className="truncate text-[11px] text-muted-foreground tabular-nums">{summary}</span>
        <div className="flex items-center justify-between gap-3">
          <label className="flex shrink-0 cursor-pointer items-center gap-2 text-[11.5px] text-muted-foreground">
            <Switch checked={demo} onCheckedChange={setDemo} aria-label="演练模式" />
            <span>演练（不写盘）</span>
          </label>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onCancel}>
              取消
            </Button>
            <Button size="sm" onClick={handleStart}>
              {demo ? '开始演练' : '开始执行'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )

  if (modal) {
    // 页面级入口：全屏遮罩 + 屏幕居中；点击遮罩不关闭，避免误触丢草稿
    return (
      <>
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 animate-in fade-in-0 duration-200"
          onClick={(event) => {
            if (event.target === event.currentTarget) event.stopPropagation()
          }}
        >
          {card}
        </div>
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="text-[17px] leading-6">{confirmation?.title}</DialogTitle>
              <DialogDescription className="text-[12.5px]">
                {confirmation?.description}
              </DialogDescription>
            </DialogHeader>

            <ul className="flex flex-col gap-2 rounded-xl bg-surface-low px-3.5 py-3">
              {confirmation?.details.map((detail) => (
                <li key={detail} className="flex gap-2 text-[12px] leading-relaxed">
                  <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="min-w-0 text-foreground/80">{detail}</span>
                </li>
              ))}
            </ul>

            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmOpen(false)
                  onConfirm({ ...values, demo })
                }}
              >
                {confirmation?.confirmLabel ?? '确认执行'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    )
  }

  return (
    <>
      {card}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[17px] leading-6">{confirmation?.title}</DialogTitle>
            <DialogDescription className="text-[12.5px]">
              {confirmation?.description}
            </DialogDescription>
          </DialogHeader>

          <ul className="flex flex-col gap-2 rounded-xl bg-surface-low px-3.5 py-3">
            {confirmation?.details.map((detail) => (
              <li key={detail} className="flex gap-2 text-[12px] leading-relaxed">
                <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-primary" />
                <span className="min-w-0 text-foreground/80">{detail}</span>
              </li>
            ))}
          </ul>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false)
                onConfirm({ ...values, demo })
              }}
            >
              {confirmation?.confirmLabel ?? '确认执行'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
