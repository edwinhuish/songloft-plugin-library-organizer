import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import { FileWarning, FolderSearch, HardDrive, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { FolderTree } from '@/components/folder-tree'
import { SelectionToolbar } from '@/components/selection-toolbar'
import { TrackTable } from '@/components/track-table'
import { Input } from '@/components/ui/input'
import type { FolderNode, Track } from '@/data/library'
import { BATCH_ACTION_SETTINGS, subtaskLabel } from '@/data/mock-data'
import type { BatchActionKey, SettingValue, SubtaskType } from '@/data/mock-data'
import {
  fetchActionCurrentRun,
  fetchLibraryDirs,
  fetchLibraryTracks,
  fetchLibraryTree,
  runBatchActionApi,
} from '@/lib/api'
import type { BatchActionRequestKey, CurrentRun } from '@/lib/api'
import {
  EMPTY_FOLDER_SELECTION,
  folderRelPath,
  selectionToRequestPaths,
  toggleFolderSelection,
} from '@/lib/folder-selection'
import type { FolderSelection } from '@/lib/folder-selection'
import { findFolder, flattenFolders, sumTrackSizeMb } from '@/lib/library'
import { invalidateFolderPaths } from '@/lib/use-folder-paths'
import { cn } from '@/lib/utils'

/** 曲库尚未加载时的空树，让渲染逻辑不必到处判空 */
const EMPTY_TREE: FolderNode = { id: '', name: '', path: '', children: [] }
/** 稳定的空曲目列表，避免 useMemo 依赖每次渲染都变 */
const NO_TRACKS: Track[] = []

/** music:// 路径 → 相对曲库根的路径（后端按相对路径扫描） */
function relOf(path: string): string {
  return path.startsWith('music://') ? path.slice('music://'.length) : path
}

/** 把懒加载到的子目录挂到指定节点上（不可变更新，保留其它分支引用） */
function fillChildren(root: FolderNode, id: string, children: FolderNode[]): FolderNode {
  if (root.id === id) return { ...root, children, expandedOnce: true }
  if (!root.children || root.children.length === 0) return root
  return { ...root, children: root.children.map((child) => fillChildren(child, id, children)) }
}

/** 目录树首屏：只加载根与一级子目录；reloadKey 表示这批结果对应的重载批次 */
type TreeState =
  | { key: number; status: 'loading' }
  | { key: number; status: 'ready'; tree: FolderNode }
  | { key: number; status: 'error'; error: string }

/** 已勾选目录下的曲目清单（按请求批次号区分「加载中」与「已就绪」） */
type TracksState =
  | { key: string; status: 'ready'; tracks: Track[] }
  | { key: string; status: 'error'; error: string }

export function LibraryWorkbenchPage() {
  const [folderSelection, setFolderSelection] = useState<FolderSelection>(EMPTY_FOLDER_SELECTION)
  const [treeState, setTreeState] = useState<TreeState>({ key: 0, status: 'loading' })
  const [reloadKey, setReloadKey] = useState(0)
  const [query, setQuery] = useState('')
  /** 目录 id → 相对曲库根的路径（曲目接口按相对路径扫描） */
  const [relPaths, setRelPaths] = useState<Record<string, string>>({})
  /** 正在按需加载子目录的目录 id */
  const [loadingDirs, setLoadingDirs] = useState<string[]>([])
  /** 曲目多选，绑定在产生它的文件夹集合上 */
  const [trackSelection, setTrackSelection] = useState<{
    owner: string
    ids: string[]
  }>({ owner: '', ids: [] })
  /** 控制栏是否被用户手动收起；选择变化时自动恢复显示 */
  const [toolbarDismissed, setToolbarDismissed] = useState(false)
  /** 控制栏本体的顶部视口坐标；null 表示无遮挡 */
  const [toolbarOverlayTop, setToolbarOverlayTop] = useState<number | null>(null)
  // 保持回调引用稳定，避免浮层测量 effect 因页面重渲染而反复解绑
  const handleToolbarOverlayTopChange = useCallback((top: number | null) => {
    setToolbarOverlayTop((prev) => (prev === top ? prev : top))
  }, [])
  /** md 及以上列表在固定面板内滚动，手机视图则是整页滚动，底部留白策略不同 */
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia('(min-width: 768px)').matches)

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 768px)')
    const sync = () => setIsDesktop(mediaQuery.matches)
    sync()
    mediaQuery.addEventListener('change', sync)
    return () => mediaQuery.removeEventListener('change', sync)
  }, [])
  /** 当前批量操作运行态；非 null 时轮询进度并禁用重复提交 */
  const [actionRun, setActionRun] = useState<CurrentRun | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const actionRunRef = useRef<CurrentRun | null>(null)

  // 挂载时恢复可能仍在执行的批量操作（页面切换/刷新后进度条不丢）
  useEffect(() => {
    let alive = true
    void fetchActionCurrentRun()
      .then((run) => {
        if (!alive) return
        actionRunRef.current = run
        setActionRun(run)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  // 有操作运行时每 2s 轮询；结束时刷新曲目（重命名/转换/整理后视图可能过期）
  const actionRunning = actionRun !== null
  useEffect(() => {
    if (!actionRunning) return
    let alive = true
    const timer = window.setInterval(() => {
      void fetchActionCurrentRun()
        .then((run) => {
          if (!alive) return
          const wasRunning = actionRunRef.current !== null
          actionRunRef.current = run
          setActionRun(run)
          if (!run && wasRunning) {
            toast.success('批量操作已完成')
            invalidateFolderPaths()
            setReloadKey((key) => key + 1)
          }
        })
        .catch(() => {})
    }, 2000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [actionRunning])

  // loading 由「结果批次 ≠ 当前请求批次」推导，effect 内只负责异步回填结果
  const tree = treeState.status === 'ready' ? treeState.tree : EMPTY_TREE
  const treeError = treeState.status === 'error' ? treeState.error : null

  // 首屏只拉一级目录树：不再递归整个 music:// 根，工作台立即可用
  useEffect(() => {
    let alive = true
    fetchLibraryTree()
      .then((res) => {
        if (!alive) return
        const paths: Record<string, string> = {}
        const collect = (node: FolderNode, rel: string) => {
          paths[node.id] = rel
          for (const child of node.children ?? []) collect(child, relOf(child.path))
        }
        collect(res.tree, '')
        setRelPaths(paths)
        setTreeState({ key: reloadKey, status: 'ready', tree: res.tree })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setTreeState({
          key: reloadKey,
          status: 'error',
          error: err instanceof Error ? err.message : '曲库目录读取失败',
        })
      })
    return () => {
      alive = false
    }
  }, [reloadKey])

  /** 展开目录时按需加载其子目录，结果合并进树（同 id 节点只补一次） */
  const loadDirs = useCallback(
    (node: FolderNode) => {
      if (node.expandedOnce) return
      const rel = relPaths[node.id] ?? relOf(node.path)
      setLoadingDirs((prev) => (prev.includes(node.id) ? prev : [...prev, node.id]))
      fetchLibraryDirs(rel)
        .then((res) => {
          setRelPaths((prev) => {
            const next = { ...prev }
            for (const dir of res.dirs) next[dir.id] = dir.relPath
            return next
          })
          setTreeState((prev) => {
            if (prev.status !== 'ready') return prev
            return {
              ...prev,
              tree: fillChildren(
                prev.tree,
                node.id,
                res.dirs.map((dir) => ({
                  id: dir.id,
                  name: dir.name,
                  path: dir.path,
                  children: [],
                })),
              ),
            }
          })
        })
        .catch(() => {})
        .finally(() => setLoadingDirs((prev) => prev.filter((id) => id !== node.id)))
    },
    [relPaths],
  )

  /**
   * 曲目只在勾选了目录时才扫描：请求批次由「选中的相对路径」派生，
   * 选择未变时不重复扫描，选择变化时立即进入加载态。
   */
  const includedKey = JSON.stringify(folderSelection.included.slice().sort())
  const excludedKey = JSON.stringify(folderSelection.excluded.slice().sort())
  const includedDirs = useMemo(() => JSON.parse(includedKey) as string[], [includedKey])
  const excludedDirs = useMemo(() => JSON.parse(excludedKey) as string[], [excludedKey])
  const [tracks, setTracks] = useState<TracksState>({ key: '', status: 'ready', tracks: [] })
  // 结果批次与请求批次不一致即为加载中，effect 内无需同步 setState
  const trackRequestKey = `${includedKey}:${excludedKey}`
  const tracksLoaded = tracks.key === trackRequestKey && tracks.status === 'ready'
  const loading = includedDirs.length > 0 && tracks.key !== trackRequestKey

  useEffect(() => {
    if (includedDirs.length === 0) return
    let alive = true
    // 全选时一次请求可能递归整个曲库（数万目录），超过宿主 30s 调用上限
    // 会 504。按目录数分批并发请求，每批控制在秒级，全部完成后合并去重。
    const BATCH = 50
    const batches: string[][] = []
    for (let i = 0; i < includedDirs.length; i += BATCH) {
      batches.push(includedDirs.slice(i, i + BATCH))
    }
    Promise.all(batches.map((b) => fetchLibraryTracks(b, excludedDirs).then((res) => res.tracks)))
      .then((groups) => {
        if (!alive) return
        const seen = new Set<string>()
        const merged: Track[] = []
        for (const list of groups) {
          for (const t of list) {
            if (seen.has(t.id)) continue
            seen.add(t.id)
            merged.push(t)
          }
        }
        setTracks({ key: trackRequestKey, status: 'ready', tracks: merged })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setTracks({
          key: trackRequestKey,
          status: 'error',
          error: err instanceof Error ? err.message : '曲目扫描失败',
        })
      })
    return () => {
      alive = false
    }
  }, [includedDirs, excludedDirs, trackRequestKey])

  const allTracks = tracksLoaded ? tracks.tracks : NO_TRACKS
  const error = tracks.key === trackRequestKey && tracks.status === 'error' ? tracks.error : null
  const selectionOwner = trackRequestKey

  // 曲目选择绑定在产生它的文件夹集合与数据批次上：目录或刷新变化后旧选择立即失效。
  const selectedTrackIds = useMemo(
    () => (trackSelection.owner === selectionOwner ? trackSelection.ids : []),
    [trackSelection, selectionOwner],
  )
  const setSelectedTrackIds = (updater: (prev: string[]) => string[]) => {
    setTrackSelection({ owner: selectionOwner, ids: updater(selectedTrackIds) })
  }

  // 曲目清单已按选中目录扫描，无需再按 folderId 过滤
  const visibleTracks = allTracks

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
  const hasSelection = includedDirs.length > 0 || selectedTrackIds.length > 0

  /**
   * 选择变化时重新显示被 × 收起的控制栏。
   * 用渲染期状态调整（对比上一次的选择指纹），不写 useEffect + setState。
   */
  const selectionKey = `${includedKey}|${excludedKey}|${selectedTrackIds.join(',')}`
  const [renderedSelectionKey, setRenderedSelectionKey] = useState(selectionKey)
  if (renderedSelectionKey !== selectionKey) {
    setRenderedSelectionKey(selectionKey)
    setToolbarDismissed(false)
  }

  // 包含规则就是实际扫描/清理根；树中尚未展开的目录不需要枚举。
  const selectedFolders = useMemo(
    () =>
      includedDirs.map((rel) => ({
        id: `rel:${rel}`,
        name: rel.split('/').pop() || rel,
        path: `music://${rel}`,
        children: [],
      })),
    [includedDirs],
  )

  const toggleFolder = (id: string) => {
    const target = findFolder(tree, id)
    if (!target) return
    const rel = folderRelPath(tree, target)
    if (!rel) return
    setFolderSelection((previous) => toggleFolderSelection(previous, rel))
  }

  const selectAllFolders = () => {
    // 全选只写顶层目录；后端递归覆盖未展开节点，取消某个子目录时再加排除规则。
    const topLevel = (tree.children ?? [])
      .map((child) => folderRelPath(tree, child))
      .filter(Boolean)
    setFolderSelection({ included: topLevel, excluded: [] })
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

  /** 前端操作 key → 后端 /api/actions 的 action key */
  const ACTION_KEY_MAP: Record<BatchActionKey, BatchActionRequestKey> = {
    garbled: 'garbled',
    split: 'split-cue',
    zh: 'zh-convert',
    voiceprint: 'voiceprint',
    scrape: 'scrape',
    organize: 'organize',
    duplicate: 'duplicate',
    clean: 'clean',
    convert: 'convert',
    replace: 'replace',
    index: 'index',
    loudness: 'loudness',
  }

  /** 抽屉确认后提交：曲目路径 + 表单默认值/当前值 + 所选文件夹（清理用） */
  const submitAction = async (
    action: BatchActionKey,
    values: Record<string, SettingValue>,
  ): Promise<void> => {
    if (submitting || actionRunning) return
    const requestKey = ACTION_KEY_MAP[action]
    const trackPaths = scopedTracks.map((track) => track.path)
    const requestSelection = selectionToRequestPaths(folderSelection)
    // 显式勾选曲目后，「清理」只处理这些曲目所在目录；未勾选曲目时才按文件夹范围清理。
    const folderPaths =
      requestKey === 'clean' && !tracksSelected
        ? requestSelection.includedDirs.map((rel) => `music://${rel}`)
        : []
    const excludedDirs =
      requestKey === 'clean' && !tracksSelected ? requestSelection.excludedDirs : []
    // 未触碰的字段不会出现在 values 中；提交前补齐 schema 默认值，
    // 避免后端把 undefined 按危险默认解释（如区分大小写、保留源文件）
    const defaults: Record<string, SettingValue> = {}
    for (const field of BATCH_ACTION_SETTINGS[action] ?? []) {
      if ('defaultValue' in field && field.defaultValue !== undefined) {
        defaults[field.key] = field.defaultValue
      } else if (field.kind === 'select' || field.kind === 'radio') {
        if (field.options[0] !== undefined) defaults[field.key] = field.options[0]
      } else if (field.kind === 'number') {
        defaults[field.key] = field.min ?? 0
      } else if (field.kind === 'switch') {
        defaults[field.key] = false
      }
    }
    const params = { ...defaults, ...values, folderPaths, excludedDirs }
    setSubmitting(true)
    try {
      const result = await runBatchActionApi({
        action: requestKey,
        trackPaths,
        demo: values.demo === true,
        params,
      })
      if (!result.started) {
        toast.info(result.message ?? '操作未开始')
        return
      }
      toast.success('批量操作已开始', {
        description:
          trackPaths.length > 0
            ? `共 ${trackPaths.length} 首，可在本页底部查看进度`
            : `共 ${folderPaths.length} 个目录`,
      })
      // 先立即显示「准备中」，避免首次轮询时序导致进度条不出现
      const placeholder: CurrentRun = {
        taskId: `action-${requestKey}`,
        runId: result.runId ?? `pending-${Date.now()}`,
        demo: values.demo === true,
        trigger: 'manual',
        subtaskIndex: 0,
        subtask: null,
        processed: 0,
        total: trackPaths.length,
        startedAt: new Date().toISOString(),
        label: action,
        actionKey: requestKey,
      }
      actionRunRef.current = placeholder
      setActionRun(placeholder)
      // 再用后端真实状态校正（若操作极快已结束，下一次轮询会拿到 null）
      const run = await fetchActionCurrentRun().catch(() => null)
      if (run) {
        actionRunRef.current = run
        setActionRun(run)
      }
    } catch (err) {
      toast.error('批量操作启动失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setSubmitting(false)
    }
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

  /**
   * 副标题只展示相对曲库根的路径：FolderNode.path 带音乐根前缀（宿主的 music_path
   * 可能就是一个相对串 "music"），直接展示会多出一段 music。
   */
  const singleSelectedRel =
    selectedFolders.length === 1
      ? (relPaths[selectedFolders[0].id] ?? relOf(selectedFolders[0].path))
      : ''
  const headerSubtitle =
    selectedFolders.length === 0
      ? '在左侧勾选文件夹，其子文件夹的音乐会一并列出'
      : selectedFolders.length === 1
        ? singleSelectedRel || '曲库根目录'
        : '结果取并集，包含全部子文件夹'

  // 手机视图整页滚动：页面末尾留白代替表格内占位，保证最后一首能滚出控制栏
  const mobileBottomGap =
    isDesktop || toolbarOverlayTop === null
      ? null
      : Math.max(16, Math.ceil(window.innerHeight - toolbarOverlayTop + 8))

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

      <div className="flex flex-col gap-4 md:min-h-0 md:flex-1 md:flex-row">
        {/* 文件夹面板 */}
        <aside className="flex max-h-[46vh] shrink-0 flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1 md:max-h-none md:w-[280px] lg:w-[320px]">
          <FolderTree
            root={tree}
            tracks={allTracks}
            selection={folderSelection}
            onToggle={toggleFolder}
            onSelectAll={selectAllFolders}
            onClear={() => setFolderSelection(EMPTY_FOLDER_SELECTION)}
            effectiveCount={selectedFolders.length}
            onExpand={loadDirs}
            loadingIds={loadingDirs}
          />
        </aside>

        {/* 音乐列表 */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1 md:min-h-0 md:flex-1">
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
          ) : error || treeError ? (
            <ErrorState
              message={error ?? treeError ?? ''}
              onRetry={() => setReloadKey((key) => key + 1)}
            />
          ) : filteredTracks.length > 0 ? (
            <TrackTable
              tracks={filteredTracks}
              selectedIds={selectedTrackIds}
              onToggle={toggleTrack}
              onToggleAll={toggleAllTracks}
              overlayTop={toolbarOverlayTop}
            />
          ) : (
            <EmptyState
              hasFolders={includedDirs.length > 0}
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

      {actionRun && <ActionRunCard run={actionRun} />}

      {/* 手机视图：控制栏 fixed 不参与布局，用真实块级留白撑开页面可滚动范围 */}
      {mobileBottomGap !== null && (
        <div aria-hidden="true" className="shrink-0" style={{ height: mobileBottomGap }} />
      )}

      {hasSelection && !toolbarDismissed && !actionRun && (
        <SelectionToolbar
          selectedTracks={scopedTracks}
          tracksSelected={tracksSelected}
          selectedFolders={selectedFolders}
          onAction={(action, values) => void submitAction(action, values)}
          onClose={() => setToolbarDismissed(true)}
          onOverlayTopChange={handleToolbarOverlayTopChange}
        />
      )}
    </div>
  )
}

/** 批量操作进度副标题：独立操作名与后端子任务 key 不完全一致 */
const ACTION_SHORT_LABELS: Record<string, string> = {
  duplicate: '重复检查',
  clean: '清理目录',
  convert: '格式转换',
  replace: '文本替换',
}

/** 批量操作进度卡：与任务页进度条同一视觉语言，数据来自 /api/actions/current */
function ActionRunCard({ run }: { run: CurrentRun }) {
  const [elapsed, setElapsed] = useState(() => Date.now() - new Date(run.startedAt).getTime())

  useEffect(() => {
    const startedAt = new Date(run.startedAt).getTime()
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 1000)
    return () => window.clearInterval(timer)
  }, [run.startedAt])

  const total = run.total
  const done = Math.min(run.processed, total)
  const percent = total > 0 ? Math.round((done / total) * 100) : 0
  const fallbackLabel = run.subtask
    ? (ACTION_SHORT_LABELS[run.subtask] ?? subtaskLabel(run.subtask as SubtaskType))
    : '准备中'
  const label = run.label ?? fallbackLabel
  const seconds = Math.max(Math.floor(elapsed / 1000), 0)
  const elapsedText =
    seconds < 60
      ? `${seconds} 秒`
      : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`

  return (
    <div className="rounded-2xl border border-primary/25 bg-primary/[0.04] px-4 py-3.5 elevation-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <RefreshCw className="size-4 shrink-0 animate-spin text-primary" strokeWidth={2} />
          <span className="truncate text-[13px] font-medium">
            {label}
            {run.demo && (
              <span className="ml-2 rounded-full bg-surface-container px-1.5 py-px text-[10px] font-normal text-muted-foreground">
                演练
              </span>
            )}
          </span>
        </div>
        <span className="text-[11.5px] text-muted-foreground tabular-nums">
          已用时 {elapsedText}
        </span>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <span className="shrink-0 text-[12px] text-muted-foreground">{fallbackLabel}</span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-container">
          <div
            className={cn(
              'h-full rounded-full bg-primary transition-[width] duration-500',
              total === 0 && 'w-1/3 animate-pulse',
            )}
            style={total > 0 ? { width: `${percent}%` } : undefined}
          />
        </div>
        <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
          {total > 0 ? `${done}/${total} · ${percent}%` : '处理中…'}
        </span>
      </div>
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
      <p className="text-[12.5px] text-muted-foreground">正在扫描选中文件夹…</p>{' '}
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
