import type { ComponentType } from 'react'

/** 整库汇总胶囊：图标 + 数值文案 */
export function StatChip({
  icon: Icon,
  label,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  label: string
}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-[11.5px] text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.8} />
      <span className="tabular-nums">{label}</span>
    </span>
  )
}
