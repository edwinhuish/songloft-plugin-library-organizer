import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { UIEvent } from 'react'
import { AudioLines, Disc3, Music2 } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import type { Track } from '@/data/library'
import { coverSrcUrl } from '@/lib/api'
import { DEFAULT_FORMAT_STYLE, FORMAT_STYLE } from '@/lib/format-style'
import { cn } from '@/lib/utils'

const GRID =
  'grid grid-cols-[32px_minmax(0,1fr)_56px_56px] items-center gap-2 md:grid-cols-[32px_minmax(0,1fr)_140px_56px_56px_76px] xl:grid-cols-[32px_minmax(0,1fr)_170px_64px_64px_88px_92px]'

/** 行高（h-14 = 56px，含 border）：虚拟化按固定行高切片 */
const ROW_HEIGHT = 56
/** 视口外多渲染的行数，滚动时避免边缘露白 */
const OVERSCAN_ROWS = 10

type TrackTableProps = {
  tracks: Track[]
  /** 已选曲目 id 集合；用 Set 保证万首选择下的 O(1) 命中 */
  selectedIds: Set<string>
  onToggle: (id: string) => void
  onToggleAll: () => void
  /** 点击歌曲行时打开该曲目的元数据抽屉（勾选仍由复选框承担） */
  onOpenMeta: (track: Track) => void
  /** 控制栏本体的上沿视口坐标；null 表示没有悬浮层。仅 md 及以上用于末尾占位 */
  overlayTop?: number | null
}

export function TrackTable({
  tracks,
  selectedIds,
  onToggle,
  onToggleAll,
  onOpenMeta,
  overlayTop,
}: TrackTableProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const bottomSpacerRef = useRef<HTMLDivElement>(null)
  const previousInsetRef = useRef(0)

  // 万首虚拟化：按固定行高只渲染视口附近行。
  // 手机视图页面整体滚动时 scroller 高度即内容全高，测量后回退为全量渲染。
  const [scrollOffset, setScrollOffset] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(800)
  const scrollRafRef = useRef(0)

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const measure = () => setViewportHeight(scroller.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => {
      observer.disconnect()
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current)
    }
  }, [])

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop
    if (scrollRafRef.current) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0
      setScrollOffset(top)
    })
  }

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const spacer = bottomSpacerRef.current
    if (!scroller || !spacer) return

    const updateInset = () => {
      // 手机视图页面整体滚动，底部留白由页面根容器承担，表格内不再加占位
      const desktop = window.matchMedia('(min-width: 768px)').matches
      const viewportBottom = scroller.getBoundingClientRect().bottom
      // 额外留 8px，让最后一首与悬浮层之间有一点呼吸空间
      const nextInset =
        !desktop || overlayTop === null || overlayTop === undefined
          ? 0
          : Math.max(0, Math.ceil(viewportBottom - overlayTop + 8))
      if (nextInset === previousInsetRef.current) return

      const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2

      // 直接更新占位高度：移动端页面滚动时不必为此重渲染整个工作台
      spacer.style.height = `${nextInset}px`
      previousInsetRef.current = nextInset

      // 仅在列表原本贴底时跟随占位高度变化；浏览中间位置时不改变当前曲目
      if (atBottom) {
        // 读取 scrollHeight 前浏览器会同步完成布局，此时已包含新的占位高度
        scroller.scrollTop = scroller.scrollHeight
      }
    }

    updateInset()
    const observer = new ResizeObserver(updateInset)
    observer.observe(scroller)
    window.addEventListener('resize', updateInset)
    // 跨越 md 断点时占位策略切换（桌面表内占位 / 手机页面留白），需要重算
    const mediaQuery = window.matchMedia('(min-width: 768px)')
    mediaQuery.addEventListener('change', updateInset)
    // 移动端页面自身滚动时，表格相对固定浮层的位置也会变化
    document.addEventListener('scroll', updateInset, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateInset)
      mediaQuery.removeEventListener('change', updateInset)
      document.removeEventListener('scroll', updateInset, true)
    }
  }, [overlayTop, tracks.length])

  // 全选/部分选判定只随列表与选择集变化重算，滚动重渲染时走缓存
  const allSelected = useMemo(
    () => tracks.length > 0 && tracks.every((track) => selectedIds.has(track.id)),
    [tracks, selectedIds],
  )
  const someSelected = useMemo(
    () => tracks.some((track) => selectedIds.has(track.id)),
    [tracks, selectedIds],
  )

  const startIndex = Math.max(0, Math.floor(scrollOffset / ROW_HEIGHT) - OVERSCAN_ROWS)
  const endIndex = Math.min(
    tracks.length,
    Math.ceil((scrollOffset + viewportHeight) / ROW_HEIGHT) + OVERSCAN_ROWS,
  )
  const visibleTracks = tracks.slice(startIndex, endIndex)

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 表头 */}
      <div
        className={cn(
          GRID,
          'sticky top-0 z-10 h-11 border-b border-outline-variant/50 bg-surface-low/95 px-4 text-[11px] font-medium tracking-wide text-muted-foreground uppercase backdrop-blur',
        )}
      >
        <Checkbox
          checked={allSelected ? true : someSelected ? 'indeterminate' : false}
          onCheckedChange={onToggleAll}
          aria-label="全选当前列表"
        />
        <span>曲目</span>
        <span className="hidden md:block">专辑</span>
        <span>格式</span>
        <span className="text-right">时长</span>
        <span className="hidden text-right md:block">大小</span>
        <span className="hidden text-right xl:block">码率</span>
      </div>

      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto" onScroll={handleScroll}>
        {startIndex > 0 && <div style={{ height: startIndex * ROW_HEIGHT }} aria-hidden="true" />}
        {visibleTracks.map((track) => {
          const isSelected = selectedIds.has(track.id)
          return (
            <div
              key={track.id}
              onClick={() => onOpenMeta(track)}
              title="查看歌曲详情"
              className={cn(
                GRID,
                'h-14 cursor-pointer border-b border-outline-variant/25 px-4 text-[13px] transition-colors',
                isSelected ? 'bg-primary-container/45' : 'hover:bg-accent/60',
              )}
            >
              <Checkbox
                checked={isSelected}
                onCheckedChange={() => onToggle(track.id)}
                onClick={(event) => event.stopPropagation()}
                aria-label={`选择 ${track.title}`}
              />

              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn(
                    'relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg',
                    isSelected
                      ? 'bg-primary/15 text-primary'
                      : 'bg-surface-container text-muted-foreground',
                  )}
                >
                  {track.format === 'CUE' ? (
                    <Disc3 className="size-4" strokeWidth={1.8} />
                  ) : track.format === 'WAV' ? (
                    <AudioLines className="size-4" strokeWidth={1.8} />
                  ) : (
                    <Music2 className="size-4" strokeWidth={1.8} />
                  )}
                  {track.coverUrl && (
                    <img
                      src={coverSrcUrl(track.coverUrl)}
                      alt=""
                      // 列表是手动虚拟化（只渲染可视区附近约 30 行），无需浏览器懒加载；
                      // 加 loading="lazy" 反而会触发 Chrome 的占位符干预，把行外图片的
                      // load 事件推迟，onError 兜底与封面刷新都变得不可靠。
                      decoding="async"
                      className="absolute inset-0 size-full object-cover"
                      onError={(event) => {
                        // 封面加载失败（跨源联调 404、链接失效等）时退回图标
                        event.currentTarget.style.display = 'none'
                      }}
                    />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium">{track.title}</p>
                  <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                    {track.artist}
                  </p>
                </div>
              </div>

              <span className="hidden truncate text-[12px] text-muted-foreground md:block">
                {track.album}
              </span>

              <span>
                <span
                  className={cn(
                    'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium',
                    FORMAT_STYLE[track.format] ?? DEFAULT_FORMAT_STYLE,
                  )}
                >
                  {track.format}
                </span>
              </span>

              <span className="text-right text-[12px] tabular-nums text-muted-foreground">
                {track.duration}
              </span>

              <span className="hidden text-right text-[12px] tabular-nums text-muted-foreground md:block">
                {track.size}
              </span>

              <span className="hidden text-right text-[11.5px] tabular-nums text-muted-foreground/80 xl:block">
                {track.bitrate}
              </span>
            </div>
          )
        })}
        {endIndex < tracks.length && (
          <div style={{ height: (tracks.length - endIndex) * ROW_HEIGHT }} aria-hidden="true" />
        )}
        <div
          ref={bottomSpacerRef}
          aria-hidden="true"
          data-testid="track-bottom-inset"
          className="shrink-0"
        />
      </div>
    </div>
  )
}
