import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { SubtaskOrderList, SubtaskSettingsFields } from '@/components/subtask-settings-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { subtaskLabel } from '@/data/mock-data'
import type { SettingValue, SubtaskSettings, SubtaskType } from '@/data/mock-data'

type SubtaskConfigDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 全部子任务的连续位次（含未启用项） */
  order: SubtaskType[]
  /** 已启用的子任务 */
  enabled: SubtaskType[]
  settings: SubtaskSettings
  /** 打开时定位的子任务 */
  initialType: SubtaskType | null
  onChangeSetting: (type: SubtaskType, key: string, value: SettingValue) => void
  onReset: (type: SubtaskType) => void
}

/**
 * 任务弹窗内的子任务参数设置：左列按全量位次列出子任务，右侧为所选子任务的参数面板。
 * 修改执行顺序的入口在任务弹窗的子任务列表（上移/下移按钮），此处只读顺序。
 */
export function SubtaskConfigDialog({
  open,
  onOpenChange,
  order,
  enabled,
  settings,
  initialType,
  onChangeSetting,
  onReset,
}: SubtaskConfigDialogProps) {
  const activeOptions = order.filter((type) => enabled.includes(type))
  const [active, setActive] = useState<SubtaskType | null>(initialType)
  const [renderedKey, setRenderedKey] = useState<string | null>(null)

  // 打开或目标子任务变化时，在渲染期重置选中项（官方推荐的 state 调整模式）
  const nextKey = open ? (initialType ?? activeOptions[0] ?? '') : null
  if (renderedKey !== nextKey) {
    setRenderedKey(nextKey)
    setActive(open ? (initialType ?? activeOptions[0] ?? null) : null)
  }

  // 选中项可能因启停变化而失效，渲染期回落到第一个已启用子任务
  const current = active && enabled.includes(active) ? active : (activeOptions[0] ?? null)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] max-w-[700px] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>子任务设置</DialogTitle>
          <DialogDescription>
            选择左侧子任务，在右侧调整其参数；执行先后在任务列表里用上移/下移按钮调整
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
          {activeOptions.length === 0 ? (
            <p className="px-2 py-6 text-center text-[12px] text-muted-foreground md:w-[248px] md:shrink-0">
              还没有启用的子任务
            </p>
          ) : (
            <SubtaskOrderList
              order={order}
              enabled={enabled}
              active={current}
              configured={(type) => Boolean(settings[type])}
              onSelect={setActive}
              onlyEnabled
            />
          )}

          {/* 右侧：当前子任务的设置项 */}
          <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-outline-variant/50 bg-surface-low p-3.5">
            {current ? (
              <div className="flex flex-col gap-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium">{subtaskLabel(current)}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {settings[current]
                        ? '已自定义，修改后立即生效于本任务'
                        : '使用默认值，可按需调整'}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1.5"
                    disabled={!settings[current]}
                    onClick={() => onReset(current)}
                  >
                    <RotateCcw className="size-3.5" />
                    恢复默认
                  </Button>
                </div>

                <SubtaskSettingsFields
                  type={current}
                  value={settings[current] ?? {}}
                  onChange={(key, value) => onChangeSetting(current, key, value)}
                />
              </div>
            ) : (
              <p className="py-10 text-center text-[12.5px] text-muted-foreground">
                该任务还没有子任务
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
