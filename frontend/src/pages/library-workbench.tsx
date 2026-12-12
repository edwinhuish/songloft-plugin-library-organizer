import { useEffect, useMemo, useState } from 'react'
import type { ComponentType } from 'react'
import { FileWarning, FolderSearch, HardDrive, ListMusic, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { FolderTree } from '@/components/folder-tree'
import { SelectionToolbar } from '@/components/selection-toolbar'
import { TrackTable } from '@/components/track-table'
import { Input } from '@/components/ui/input'
import type { FolderNode, Track } from '@/data/library'
import { fetchLibraryTracks, fetchLibraryTree } from '@/lib/api'
import {
  collectFolderIds,
  findFolder,
  flattenFolders,
  sumTrackSizeMb,
  tracksUnderFolders,
} from '@/lib/library'
import { cn } from '@/lib/utils'

/** 曲库尚未加载时的空树，让渲染逻辑不必到处判空 */
const EMPTY_TREE: FolderNode = { id: '', name: '', path: '', children: [] }
/** 稳定的空曲目列表，避免 useMemo 依赖每次渲染都变 */
const NO_TRACKS: Track[] = []

/** 一次扫描的结果：按请求批次号区分「加载中」与「已就绪」 */
type LibraryState =
  | { key: number; status: 'loading' }
  | { key: number; status: 'ready'; tree: FolderNode; tracks: Track[] }
  | { key: number; status: 'error'; error: string }

export function LibraryWorkbenchPage() {
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([])
  const [library, setLibrary] = useState<LibraryState>({ key: 0, status: 'loading' })
  const [reloadKey, setReloadKey] = useState(0)
  const [query, setQuery] = useState('')
  /** 曲目多选，绑定在产生它的文件夹集合上 */
  const [trackSelection, setTrackSelection] = useState<{
    owner: string[]
    ids: string[]
  }>({ owner: [], ids: [] })
  /** 控制栏是否被用户手动收起；选择变化时自动恢复显示 */
  const [toolbarDismissed, setToolbarDismissed] = useState(false)

  // loading 由「结果批次 ≠ 当前请求批次」推导，effect 内只负责异步回填结果
  const pending = library.key !== reloadKey
  const loading = library.status === 'loading' || pending
  const tree = library.status === 'ready' ? library.tree : EMPTY_TREE
  const allTracks = library.status === 'ready' ? library.tracks : NO_TRACKS
  const error = library.status === 'error' ? library.error : null

  // 文件夹树与曲目清单都来自后端扫描结果，两个接口并发拉取
  useEffect(() => {
    let alive = true
    Promise.all([fetchLibraryTree(), fetchLibraryTracks()])
      .then(([treeRes, tracksRes]) => {
        if (!alive) return
        setLibrary({
          key: reloadKey,
          status: 'ready',
          tree: treeRes.tree,
          tracks: tracksRes.tracks,
        })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setLibrary({
          key: reloadKey,
          status: 'error',
          error: err instanceof Error ? err.message : '曲库扫描失败',
        })
      })
    return () => {
      alive = false
    }
  }, [reloadKey])

  // 曲目选择绑定在产生它的文件夹集合上：文件夹变化即在渲染期失效，避免「选了却看不到」
  const selectedTrackIds = useMemo(
    () => (trackSelection.owner === selectedFolderIds ? trackSelection.ids : []),
    [trackSelection, selectedFolderIds],
  )
  const setSelectedTrackIds = (updater: (prev: string[]) => string[]) => {
    setTrackSelection({ owner: selectedFolderIds, ids: updater(selectedTrackIds) })
  }

  const visibleTracks = useMemo(
    () => tracksUnderFolders(tree, allTracks, selectedFolderIds),
    [tree, allTracks, selectedFolderIds],
  )

  const filteredTracks = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return visibleTracks
    return visibleTracks.filter((track) =>
      [track.title, track.artist, track.album].join(' ').toLowerCase().includes(keyword),
    )
  }, [visibleTracks, query])

  const selectedTracks = useMemo(
    () => visibleTracks.filter((track) => selectedTrackIds.includes(track.id)),
    [visibleTracks, selectedTrackIds],
  )

  /** 是否显式勾选了曲目；否则控制栏按「选中文件夹」口径工作，覆盖该文件夹下全部曲目 */
  const tracksSelected = selectedTracks.length > 0
  const scopedTracks = tracksSelected ? selectedTracks : visibleTracks
  const hasSelection = selectedFolderIds.length > 0 || selectedTrackIds.length > 0

  /**
   * 选择变化时重新显示被 × 收起的控制栏。
   * 用渲染期状态调整（对比上一次的选择指纹），不写 useEffect + setState。
   */
  const selectionKey = `${selectedFolderIds.join(',')}|${selectedTrackIds.join(',')}`
  const [renderedSelectionKey, setRenderedSelectionKey] = useState(selectionKey)
  if (renderedSelectionKey !== selectionKey) {
    setRenderedSelectionKey(selectionKey)
    setToolbarDismissed(false)
  }

  // 只保留「顶层」选中项：父目录已选中时不再重复统计子目录
  const selectedFolders = useMemo(() => {
    const picked = selectedFolderIds
      .map((id) => findFolder(tree, id))
      .filter((folder): folder is FolderNode => folder !== null)
    return picked.filter(
      (folder) =>
        !picked.some(
          (other) =>
            other.id !== folder.id &&
            folder.path.startsWith(other.path.endsWith('/') ? other.path : `${other.path}/`),
        ),
    )
  }, [tree, selectedFolderIds])

  const toggleFolder = (id: string) => {
    const target = findFolder(tree, id)
    if (!target) return
    const subtreeIds = collectFolderIds(target)
    setSelectedFolderIds((prev) => {
      const isSelected = prev.includes(id)
      if (isSelected) return prev.filter((item) => !subtreeIds.includes(item))
      return Array.from(new Set([...prev, ...subtreeIds]))
    })
  }

  const selectAllFolders = () => {
    setSelectedFolderIds(flattenFolders(tree).map((folder) => folder.id))
  }

  const toggleTrack = (id: string) => {
    setSelectedTrackIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  const toggleAllTracks = () => {
    const allIds = filteredTracks.map((track) => track.id)
    const everySelected =
      filteredTracks.length > 0 &&
      filteredTracks.every((track) => selectedTrackIds.includes(track.id))
    setSelectedTrackIds((prev) =>
      everySelected
        ? prev.filter((id) => !allIds.includes(id))
        : Array.from(new Set([...prev, ...allIds])),
    )
  }

  const totalSize = useMemo(() => sumTrackSizeMb(allTracks), [allTracks])
  const selectedSize = useMemo(() => sumTrackSizeMb(selectedTracks), [selectedTracks])
  const formatSize = (mb: number | null) => (mb === null ? '—' : `${mb.toFixed(1)} MB`)
  /** 含根节点，标题里的文件夹数按「不含根」计 */
  const folders = useMemo(() => flattenFolders(tree), [tree])

  const headerTitle =
    selectedFolders.length === 0
      ? '尚未选择文件夹'
      : selectedFolders.length === 1
        ? selectedFolders[0].name
        : `已选 ${selectedFolders.length} 个文件夹`

  const headerSubtitle =
    selectedFolders.length === 0
      ? '在左侧勾选文件夹，其子文件夹的音乐会一并列出'
      : selectedFolders.length === 1
        ? selectedFolders[0].path
        : '结果取并集，包含全部子文件夹'

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 transition-[padding] duration-300 md:overflow-hidden md:p-6',
      )}
    >
      {/* 页面标题 */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] leading-7 font-medium tracking-tight">曲库工作台</h1>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            按文件夹浏览音乐库，勾选曲目后使用批量工具处理
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatChip icon={ListMusic} label={`${allTracks.length} 首`} />
          <StatChip icon={FolderSearch} label={`${Math.max(folders.length - 1, 0)} 个文件夹`} />
          <StatChip
            icon={HardDrive}
            label={totalSize === null ? '大小未知' : formatSize(totalSize)}
          />
          <button
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
            disabled={loading}
            title="重新扫描曲库"
            className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} strokeWidth={1.8} />
            {loading ? '扫描中' : '重新扫描'}
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
        {/* 文件夹面板 */}
        <aside className="flex max-h-[46vh] shrink-0 flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1 md:max-h-none md:w-[280px] lg:w-[320px]">
          <FolderTree
            root={tree}
            tracks={allTracks}
            selectedIds={selectedFolderIds}
            onToggle={toggleFolder}
            onSelectAll={selectAllFolders}
            onClear={() => setSelectedFolderIds([])}
            effectiveCount={selectedFolders.length}
          />
        </aside>

        {/* 音乐列表 */}
        <section className="flex min-h-[58vh] flex-1 flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1 md:min-h-0">
          <div className="flex flex-wrap items-center gap-3 border-b border-outline-variant/50 px-4 py-3">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[14px] font-medium">{headerTitle}</h2>
              <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                {headerSubtitle}
              </p>
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索曲目、歌手、专辑"
                className="h-9 rounded-full pr-8 pl-9 text-[13px]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-accent"
                  aria-label="清空搜索"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <LoadingState />
          ) : error ? (
            <ErrorState message={error} onRetry={() => setReloadKey((key) => key + 1)} />
          ) : filteredTracks.length > 0 ? (
            <TrackTable
              tracks={filteredTracks}
              selectedIds={selectedTrackIds}
              onToggle={toggleTrack}
              onToggleAll={toggleAllTracks}
            />
          ) : (
            <EmptyState
              hasFolders={selectedFolderIds.length > 0}
              searching={Boolean(query)}
              onReset={() => {
                setQuery('')
                selectAllFolders()
              }}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/50 px-4 py-2.5 text-[11.5px] text-muted-foreground">
            <span>
              共 {filteredTracks.length} 首{query && ` · 已筛选「${query}」`}
            </span>
            <span className="tabular-nums">
              已选 {selectedTrackIds.length} 首 · {formatSize(selectedSize)}
            </span>
          </div>
        </section>
      </div>

      {hasSelection && !toolbarDismissed && (
        <SelectionToolbar
          selectedTracks={scopedTracks}
          tracksSelected={tracksSelected}
          selectedFolders={selectedFolders}
          onAction={(label) =>
            toast.success(`已提交「${label}」`, {
              description: `共 ${scopedTracks.length} 首音乐加入处理队列`,
            })
          }
          onClose={() => setToolbarDismissed(true)}
        />
      )}
    </div>
  )
}

function StatChip({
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

function LoadingState() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <RefreshCw className="size-6 animate-spin text-muted-foreground" strokeWidth={1.6} />
      <p className="text-[12.5px] text-muted-foreground">正在扫描曲库…</p>
    </div>
  )
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-error/12 text-error">
        <FileWarning className="size-6" strokeWidth={1.6} />
      </span>
      <div>
        <p className="text-[14px] font-medium">曲库读取失败</p>
        <p className="mt-1 max-w-sm text-[12px] break-words text-muted-foreground">{message}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="mt-1 rounded-full bg-primary-container px-4 py-1.5 text-[12.5px] font-medium text-on-primary-container transition-colors hover:brightness-[0.97] dark:hover:brightness-110"
      >
        重试
      </button>
    </div>
  )
}

function EmptyState({
  hasFolders,
  searching,
  onReset,
}: {
  hasFolders: boolean
  searching: boolean
  onReset: () => void
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-surface-container text-muted-foreground">
        <FolderSearch className="size-6" strokeWidth={1.6} />
      </span>
      <div>
        <p className="text-[14px] font-medium">
          {searching ? '没有匹配的曲目' : hasFolders ? '该文件夹暂无音乐' : '先选一个文件夹'}
        </p>
        <p className="mt-1 max-w-xs text-[12px] text-muted-foreground">
          {searching
            ? '换个关键词试试，或清空筛选条件'
            : hasFolders
              ? '这个目录及其子目录下还没有扫描到音频文件'
              : '在左侧勾选文件夹，子文件夹里的音乐会一起列在这里'}
        </p>
      </div>
      <button
        type="button"
        onClick={onReset}
        className={cn(
          'mt-1 rounded-full bg-primary-container px-4 py-1.5 text-[12.5px] font-medium text-on-primary-container',
          'transition-colors hover:brightness-[0.97] dark:hover:brightness-110',
        )}
      >
        {searching ? '清空筛选' : '全选文件夹'}
      </button>
    </div>
  )
}
