import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  CopyCheck,
  FileOutput,
  FileWarning,
  Fingerprint,
  FolderCog,
  FolderMinus,
  FolderSearch,
  Languages,
  ListMusic,
  ListTree,
  MoreHorizontal,
  Replace,
  Scissors,
  Sparkles,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { BatchActionConfirmation } from '@/components/batch-action-drawer'
import { BatchActionDrawer } from '@/components/batch-action-drawer'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { FolderNode, Track } from '@/data/library'
import type { BatchActionKey, SettingValue } from '@/data/mock-data'
import { cn } from '@/lib/utils'

type ActionKey = BatchActionKey | 'close'

type ActionMeta = {
  key: BatchActionKey
  label: string
  icon: LucideIcon
  hint: string
}

const ACTIONS: ActionMeta[] = [
  { key: 'garbled', label: '乱码修复', icon: FileWarning, hint: '修正 GBK / Big5 错误编码' },
  { key: 'split', label: '切割CUE音轨', icon: Scissors, hint: '按 CUE 索引拆分为独立曲目' },
  { key: 'zh', label: '简繁转换', icon: Languages, hint: '标签与文件名简繁互转' },
  {
    key: 'voiceprint',
    label: '声纹识别',
    icon: Fingerprint,
    hint: '提取声纹指纹，匹配歌词、封面并反查歌名歌手',
  },
  {
    key: 'scrape',
    label: '联网检索',
    icon: Sparkles,
    hint: '到在线音乐数据库检索并匹配标签、封面',
  },
  {
    key: 'organize',
    label: '整理文件',
    icon: FolderCog,
    hint: '按「歌手 / 专辑 / 音轨」规则重命名',
  },
  { key: 'duplicate', label: '重复文件检查', icon: CopyCheck, hint: '多种方式比对重复曲目' },
  {
    key: 'clean',
    label: '清理文件夹',
    icon: FolderMinus,
    hint: '递归清理所选目录中的空文件夹',
  },
  { key: 'convert', label: '格式转换', icon: FileOutput, hint: '批量转为 FLAC / MP3 / ALAC' },
  { key: 'replace', label: '替换文本', icon: Replace, hint: '批量替换标签与文件名中的文本' },
  { key: 'index', label: '文件索引', icon: ListTree, hint: '重建曲库索引与波形缓存' },
  { key: 'loudness', label: '音量均衡', icon: AudioLines, hint: '响度归一化到 -14 LUFS' },
]

type SelectionToolbarProps = {
  /** 本次操作覆盖的曲目：显式勾选优先，否则取选中文件夹下的全部曲目 */
  selectedTracks: Track[]
  selectedFolders: FolderNode[]
  /** 是否为用户显式勾选了曲目；false 表示「按文件夹」操作 */
  tracksSelected: boolean
  /** 用户在抽屉中确认执行；values 为该操作的表单原始值 */
  onAction: (action: BatchActionKey, values: Record<string, SettingValue>) => void
  onClose: () => void
  /** 上报整个悬浮层（含抽屉）的上沿位置；卸载时回传 null */
  onOverlayTopChange?: (top: number | null) => void
}

export function SelectionToolbar({
  selectedTracks,
  selectedFolders,
  tracksSelected,
  onAction,
  onClose,
  onOverlayTopChange,
}: SelectionToolbarProps) {
  const selectedCount = selectedTracks.length
  /** 抽屉里正在配置的操作；null 表示抽屉关闭 */
  const [configuring, setConfiguring] = useState<BatchActionKey | null>(null)

  /** 选中项切换后关闭抽屉，避免对着已失效的选择改设置 */
  const [renderedCount, setRenderedCount] = useState(selectedCount)
  if (renderedCount !== selectedCount) {
    setRenderedCount(selectedCount)
    setConfiguring(null)
  }
  /** 每个操作的禁用原因；null 表示可用 */
  const disabledReason = useMemo<Record<ActionKey, string | null>>(() => {
    const formats = new Set(selectedTracks.map((track) => track.format))
    const hasCue = formats.has('CUE')
    const audioOnly = selectedTracks.every((track) => track.format !== 'CUE')
    const garbledCount = selectedTracks.filter((track) => track.garbled).length
    const totalSize = selectedTracks.reduce((sum, track) => sum + parseSizeToMb(track.size), 0)

    /**
     * 以单曲为单位的操作用曲目本身做目标，只勾文件夹时无法确定具体处理哪些音乐，
     * 因此必须先显式勾选音乐；`fallback` 为已勾选曲目后仍需满足的前置条件。
     */
    const requireTracks = (fallback: string | null = null) =>
      tracksSelected ? fallback : '请先勾选要处理的音乐'

    return {
      scrape: requireTracks(),
      voiceprint: requireTracks(audioOnly ? null : 'CUE 是索引文件，没有音频可提取声纹'),
      organize: requireTracks(),
      // 清理不做任何前置检测：是否有可清理目录由执行时遍历得出，按钮恒定可用
      clean: null,
      convert: requireTracks(audioOnly ? null : 'CUE 是索引文件，请先切割音轨再转换'),
      split: hasCue ? null : '需选中 .cue 分轨文件',
      replace: requireTracks(),
      index: totalSize > 4096 ? '单次索引上限 4 GB，请减少选中数量' : null,
      duplicate: requireTracks(selectedCount >= 2 ? null : '至少选择 2 首音乐才能比对'),
      zh: requireTracks(),
      garbled: garbledCount > 0 ? null : '选中项未检测到乱码文件名',
      loudness: requireTracks(audioOnly ? null : 'CUE 索引文件不支持响度分析'),
      close: null,
    }
  }, [selectedTracks, selectedCount, tracksSelected])

  /** 一行放不下的操作收进「更多」 */
  const wrapperRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const [visibleCount, setVisibleCount] = useState(ACTIONS.length)

  const recalc = useCallback(() => {
    const wrapper = wrapperRef.current
    const bar = barRef.current
    const actions = actionsRef.current
    if (!wrapper || !bar || !actions) return

    const available = wrapper.clientWidth - 24 // 外层左右 px-3
    // 除操作区以外的固定宽度（统计、分隔线、关闭按钮、内边距）
    const rest = bar.scrollWidth - actions.offsetWidth
    // 40px 按钮 + 2px 间距；收起时额外占用一个「更多」按钮
    const actionsWidth = (n: number) => (n >= ACTIONS.length ? n * 42 - 2 : (n + 1) * 42 - 2)

    let next = ACTIONS.length
    while (next > 0 && rest + actionsWidth(next) > available) next -= 1
    if (rest + actionsWidth(0) > available) next = 0
    setVisibleCount((prev) => (prev === next ? prev : next))
  }, [])

  useLayoutEffect(() => {
    recalc()
    const wrapper = wrapperRef.current
    const bar = barRef.current
    if (!wrapper || !bar) return
    const observer = new ResizeObserver(recalc)
    observer.observe(wrapper)
    observer.observe(bar)
    return () => observer.disconnect()
    // 选中数量变化会改变统计文案宽度，需重新计算可容纳的按钮数
  }, [recalc, selectedCount, selectedFolders.length])

  // 抽屉展开、窗口缩放或换行都会改变浮层上沿；只上报坐标，具体让多少空间由表格计算
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current
    if (!wrapper || !onOverlayTopChange) return

    // 表格自身滚动不会改变浮层位置；坐标不变时不触发整页重渲染
    let lastTop: number | null = null
    const updateTop = () => {
      const nextTop = Math.round(wrapper.getBoundingClientRect().top * 100) / 100
      if (nextTop === lastTop) return
      lastTop = nextTop
      onOverlayTopChange(nextTop)
    }
    updateTop()
    const observer = new ResizeObserver(updateTop)
    observer.observe(wrapper)
    window.addEventListener('resize', updateTop)
    // 移动端页面本身也会滚动，浮层 fixed 而表格位置会随页面变化
    document.addEventListener('scroll', updateTop, true)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateTop)
      document.removeEventListener('scroll', updateTop, true)
      onOverlayTopChange(null)
    }
  }, [onOverlayTopChange])

  const hiddenActions = ACTIONS.slice(visibleCount)
  const activeAction = ACTIONS.find((action) => action.key === configuring) ?? null

  const totalSize = selectedTracks.reduce((sum, track) => sum + parseSizeToMb(track.size), 0)

  /** 「清理文件夹」执行前的二次确认：说清清理范围与不可撤销的风险 */
  const buildCleanConfirmation = (
    values: Record<string, SettingValue>,
  ): BatchActionConfirmation => {
    // 未改过配置时 values 为空，回落到 schema 的默认值
    const target = typeof values.target === 'string' ? values.target : '空文件夹'
    const paths = selectedFolders.map((folder) => folder.path)
    const scope =
      paths.length <= 2
        ? paths.join('、')
        : `${paths.slice(0, 2).join('、')} 等 ${paths.length} 个目录`

    return {
      title: '确认清理文件夹？',
      description: '清理会直接删除磁盘上的目录，删除后无法撤销。',
      details: [
        `清理范围：${scope}，含其全部子文件夹`,
        `清理对象：${target}${
          target === '无音乐文件的文件夹' ? '（目录内的封面、歌词等非音频文件会一并删除）' : ''
        }`,
        `当前选中 ${selectedCount} 首音乐，清理不会删除任何音乐文件`,
        '操作不可恢复，建议先确认这些目录里没有仍需保留的文件',
      ],
      confirmLabel: '确认清理',
    }
  }

  /** 点击操作按钮：打开对应的设置抽屉，再次点击同一个按钮收起 */
  const openDrawer = (key: BatchActionKey) => {
    setConfiguring((prev) => (prev === key ? null : key))
  }

  return (
    <div
      ref={wrapperRef}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center gap-2 px-3 pb-4 sm:pb-6"
    >
      {activeAction && (
        <BatchActionDrawer
          key={activeAction.key}
          actionKey={activeAction.key}
          label={activeAction.label}
          hint={activeAction.hint}
          icon={activeAction.icon}
          summary={
            tracksSelected
              ? `已选 ${selectedCount} 首 · ${totalSize.toFixed(1)} MB`
              : `已选 ${selectedFolders.length} 个文件夹 · ${selectedCount} 首 · ${totalSize.toFixed(1)} MB`
          }
          onCancel={() => setConfiguring(null)}
          confirm={activeAction.key === 'clean' ? buildCleanConfirmation : undefined}
          onConfirm={(values) => {
            setConfiguring(null)
            onAction(activeAction.key, values)
          }}
        />
      )}

      <div
        ref={barRef}
        className={cn(
          'pointer-events-auto flex w-fit max-w-full flex-nowrap items-center gap-1 rounded-[28px] border border-black/8 bg-white px-2 py-2 shadow-[0_10px_30px_-6px_rgb(0_0_0/0.18),0_2px_8px_-2px_rgb(0_0_0/0.1)]',
          'animate-in fade-in-0 slide-in-from-bottom-6 duration-300',
        )}
        role="toolbar"
        aria-label="批量操作"
      >
        {/* 已选统计 */}
        <div className="flex shrink-0 items-center gap-2.5 pr-2 pl-1.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            {tracksSelected ? (
              <ListMusic className="size-[18px]" />
            ) : (
              <FolderSearch className="size-[18px]" />
            )}
          </span>
          <div className="leading-tight whitespace-nowrap">
            <p className="text-[13px] font-medium text-neutral-900">
              {tracksSelected
                ? `已选 ${selectedCount} 首`
                : `已选 ${selectedFolders.length} 个文件夹`}
            </p>
            <p className="mt-0.5 text-[11px] text-neutral-500 tabular-nums">
              {tracksSelected
                ? `${totalSize.toFixed(1)} MB${selectedFolders.length > 0 ? ` · ${selectedFolders.length} 个文件夹` : ''}`
                : `${selectedCount} 首 · ${totalSize.toFixed(1)} MB`}
            </p>
          </div>
        </div>

        <span className="mx-0.5 hidden h-8 w-px shrink-0 bg-neutral-200 sm:block" />

        {/* 操作按钮：图标 + tooltip */}
        <div ref={actionsRef} className="flex shrink-0 items-center gap-0.5">
          {ACTIONS.slice(0, visibleCount).map((action) => (
            <ToolbarButton
              key={action.key}
              icon={action.icon}
              label={action.label}
              hint={action.hint}
              disabledReason={disabledReason[action.key]}
              onClick={() => openDrawer(action.key)}
            />
          ))}

          {hiddenActions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="更多操作"
                  className="grid size-10 shrink-0 place-items-center rounded-full text-neutral-700 transition-colors duration-150 outline-none hover:bg-neutral-100 focus-visible:ring-[3px] focus-visible:ring-ring/40 active:bg-neutral-200 data-[state=open]:bg-neutral-100"
                >
                  <MoreHorizontal className="size-[19px]" strokeWidth={1.8} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" className="min-w-56">
                {hiddenActions.map((action) => {
                  const reason = disabledReason[action.key]
                  return (
                    <DropdownMenuItem
                      key={action.key}
                      disabled={reason !== null}
                      onSelect={() => openDrawer(action.key)}
                      className="gap-3 py-2"
                    >
                      <action.icon className="size-4 text-neutral-500" strokeWidth={1.8} />
                      <span className="flex-1 leading-tight">
                        <span className="block text-[13px] font-medium">{action.label}</span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">
                          {reason ?? action.hint}
                        </span>
                      </span>
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        <span className="mx-0.5 hidden h-8 w-px shrink-0 bg-neutral-200 sm:block" />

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
