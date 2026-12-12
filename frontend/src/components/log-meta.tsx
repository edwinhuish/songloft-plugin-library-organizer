import { CircleAlert, CircleCheck, CircleDot, TriangleAlert } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { RunLogLevel } from '@/data/mock-data'

/** 级别 → 图标与配色，四种状态各有形状区分，不只靠颜色 */
export const LEVEL_META: Record<
  RunLogLevel,
  { Icon: LucideIcon; className: string; label: string }
> = {
  info: { Icon: CircleDot, className: 'text-muted-foreground', label: '信息' },
  success: { Icon: CircleCheck, className: 'text-primary', label: '成功' },
  warn: { Icon: TriangleAlert, className: 'text-amber-600 dark:text-amber-400', label: '警告' },
  error: { Icon: CircleAlert, className: 'text-destructive', label: '错误' },
}

/** 筛选按钮的固定顺序 */
export const LEVEL_ORDER: RunLogLevel[] = ['info', 'success', 'warn', 'error']
