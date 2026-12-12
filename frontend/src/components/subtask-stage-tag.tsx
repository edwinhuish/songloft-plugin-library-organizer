import type { SubtaskStage } from '@/data/mock-data'
import { cn } from '@/lib/utils'

/** 环节 → 配色：三种色相彼此区分，沿用格式标签的明暗双套写法 */
const STAGE_STYLE: Record<SubtaskStage, string> = {
  预处理: 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  检索: 'border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  整理: 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
}

/** 子任务名称右侧的环节小标签；纯展示，颜色即语义通道 */
export function SubtaskStageTag({ stage }: { stage: SubtaskStage }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10px] leading-[1.4] font-medium',
        STAGE_STYLE[stage],
      )}
    >
      {stage}
    </span>
  )
}
