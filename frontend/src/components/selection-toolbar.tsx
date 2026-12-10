import { useMemo } from 'react'
import {
  AudioLines,
  CopyCheck,
  FileOutput,
  FileWarning,
  FolderCog,
  FolderMinus,
  Languages,
  ListMusic,
  ListTree,
  Replace,
  Scissors,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { FolderNode, Track } from '@/data/mock-data'
import { isFolderEmpty } from '@/lib/library'

type ActionKey =
  | 'scrape'
  | 'organize'
  | 'clean'
  | 'convert'
  | 'split'
  | 'replace'
  | 'index'
  | 'duplicate'
  | 'zh'
  | 'garbled'
  | 'loudness'
  | 'close'

type ActionMeta = {
  key: ActionKey
  label: string
  icon: LucideIcon
  hint: string
}

const ACTIONS: ActionMeta[] = [
  { key: 'scrape', label: '刮削', icon: Sparkles, hint: '从音乐库抓取标签、封面与年份' },
  { key: 'organize', label: '整理文件', icon: FolderCog, hint: '按「歌手 / 专辑 / 音轨」规则重命名' },
  { key: 'clean', label: '清理文件夹', icon: FolderMinus, hint: '删除曲库中的空目录' },
  { key: 'convert', label: '格式转换', icon: FileOutput, hint: '批量转为 FLAC / MP3 / ALAC' },
  { key: 'split', label: '切割音轨', icon: Scissors, hint: '按 CUE 索引拆分为独立曲目' },
  { key: 'replace', label: '替换文本', icon: Replace, hint: '批量替换标签与文件名中的文本' },
  { key: 'index', label: '文件索引', icon: ListTree, hint: '重建曲库索引与波形缓存' },
  { key: 'duplicate', label: '重复文件检查', icon: CopyCheck, hint: '按声纹指纹比对重复曲目' },
  { key: 'zh', label: '简繁转换', icon: Languages, hint: '标签与文件名简繁互转' },
  { key: 'garbled', label: '乱码修复', icon: FileWarning, hint: '修正 GBK / Big5 错误编码' },
  { key: 'loudness', label: '音量均衡', icon: AudioLines, hint: '响度归一化到 -14 LUFS' },
]

type SelectionToolbarProps = {
  selectedCount: number
  selectedTracks: Track[]
  selectedFolders: FolderNode[]
  onAction: (label: string) => void
  onClose: () => void
}

export function SelectionToolbar({
  selectedCount,
  selectedTracks,
  selectedFolders,
  onAction,
  onClose,
}: SelectionToolbarProps) {
  /** 每个操作的禁用原因；null 表示可用 */
  const disabledReason = useMemo<Record<ActionKey, string | null>>(() => {
    const formats = new Set(selectedTracks.map((track) => track.format))
    const hasCue = formats.has('CUE')
    const audioOnly = selectedTracks.every((track) => track.format !== 'CUE')
    const garbledCount = selectedTracks.filter((track) => track.garbled).length
    const emptyFolderCount = selectedFolders.filter(isFolderEmpty).length
    const totalSize = selectedTracks.reduce(
      (sum, track) => sum + parseSizeToMb(track.size),
      0,
    )

    return {
      scrape: null,
      organize: null,
      clean:
        emptyFolderCount > 0
          ? null
          : selectedFolders.length === 0
            ? '请先在左侧选择要清理的文件夹'
            : '所选文件夹内仍有音乐，没有可清理的空目录',
      convert: audioOnly ? null : 'CUE 是索引文件，请先切割音轨再转换',
      split: hasCue ? null : '需选中 .cue 分轨文件',
      replace: null,
      index: totalSize > 4096 ? '单次索引上限 4 GB，请减少选中数量' : null,
      duplicate: selectedCount >= 2 ? null : '至少选择 2 首音乐才能比对',
      zh: null,
      garbled: garbledCount > 0 ? null : '选中项未检测到乱码文件名',
      loudness: audioOnly ? null : 'CUE 索引文件不支持响度分析',
      close: null,
    }
  }, [selectedTracks, selectedFolders, selectedCount])

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-4 sm:pb-6 lg:left-[244px]">
      <div
        className={cn(
          'pointer-events-auto flex w-full max-w-[min(1080px,100%)] flex-wrap items-center gap-1 rounded-[28px] border border-black/8 bg-white px-2 py-2 shadow-[0_10px_30px_-6px_rgb(0_0_0/0.18),0_2px_8px_-2px_rgb(0_0_0/0.1)]',
          'animate-in fade-in-0 slide-in-from-bottom-6 duration-300',
        )}
        role="toolbar"
        aria-label="批量操作"
      >
        {/* 已选统计 */}
        <div className="flex items-center gap-2.5 pr-2 pl-1.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <ListMusic className="size-[18px]" />
          </span>
          <div className="leading-tight">
            <p className="text-[13px] font-medium text-neutral-900">已选 {selectedCount} 首</p>
            <p className="mt-0.5 text-[11px] text-neutral-500 tabular-nums">
              {selectedTracks.reduce((sum, track) => sum + parseSizeToMb(track.size), 0).toFixed(1)} MB
              {selectedFolders.length > 0 && ` · ${selectedFolders.length} 个文件夹`}
            </p>
          </div>
        </div>

        <span className="mx-0.5 hidden h-8 w-px bg-neutral-200 sm:block" />

        {/* 操作按钮：图标 + tooltip */}
        <div className="flex flex-1 flex-wrap items-center justify-center gap-0.5 sm:justify-start">
          {ACTIONS.map((action) => (
            <ToolbarButton
              key={action.key}
              icon={action.icon}
              label={action.label}
              hint={action.hint}
              disabledReason={disabledReason[action.key]}
              onClick={() => onAction(action.label)}
            />
          ))}
        </div>

        <span className="mx-0.5 hidden h-8 w-px bg-neutral-200 sm:block" />

        <ToolbarButton
          icon={X}
          label="关闭"
          hint="关闭批量操作栏并清空选择"
          disabledReason={null}
          onClick={onClose}
          tone="close"
        />
      </div>
    </div>
  )
}

function ToolbarButton({
  icon: Icon,
  label,
  hint,
  disabledReason,
  onClick,
  tone = 'default',
}: {
  icon: LucideIcon
  label: string
  hint: string
  disabledReason: string | null
  onClick: () => void
  tone?: 'default' | 'close'
}) {
  const disabled = disabledReason !== null

  return (
    <Tooltip>
      {/* span 承接悬停事件：按钮 disabled 时也能弹出 tooltip */}
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <button
            type="button"
            aria-label={label}
            aria-disabled={disabled}
            disabled={disabled}
            onClick={onClick}
            className={cn(
              'grid size-10 place-items-center rounded-full transition-colors duration-150 outline-none',
              'focus-visible:ring-[3px] focus-visible:ring-ring/40',
              tone === 'close'
                ? 'text-neutral-500 hover:bg-red-50 hover:text-red-600'
                : 'text-neutral-700 hover:bg-neutral-100 active:bg-neutral-200',
              'disabled:pointer-events-none disabled:opacity-35',
            )}
          >
            <Icon className="size-[19px]" strokeWidth={1.8} />
          </button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-56">
        <p className="font-medium">{label}</p>
        <p className={cn('mt-0.5 opacity-70', disabled && 'opacity-90')}>
          {disabled ? disabledReason : hint}
        </p>
      </TooltipContent>
    </Tooltip>
  )
}

export function parseSizeToMb(size: string) {
  const value = Number.parseFloat(size)
  if (Number.isNaN(value)) return 0
  if (size.includes('GB')) return value * 1024
  if (size.includes('KB')) return value / 1024
  return value
}