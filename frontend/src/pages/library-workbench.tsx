import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ComponentType, KeyboardEvent } from 'react'
import type { LucideIcon } from 'lucide-react'
import {
  Disc3,
  FileWarning,
  FolderMinus,
  FolderSearch,
  HardDrive,
  Image,
  ListFilter,
  ListTree,
  Music2,
  RefreshCw,
  Search,
  UserRound,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { BatchActionDrawer } from '@/components/batch-action-drawer'
import { FolderTree } from '@/components/folder-tree'
import { ACTIONS, SelectionToolbar } from '@/components/selection-toolbar'
import { TrackMetadataDrawer } from '@/components/track-metadata-drawer'
import { TrackTable } from '@/components/track-table'
import type { FolderNode, Track } from '@/data/library'
import { BATCH_ACTION_SETTINGS } from '@/data/mock-data'
import type { BatchActionKey, SettingValue } from '@/data/mock-data'
import {
  fetchLibraryDirs,
  fetchLibraryTracks,
  fetchLibraryTree,
  runBatchActionApi,
  updateTrackMetaApi,
} from '@/lib/api'
import type { BatchActionRequestKey, TrackMetaPatch } from '@/lib/api'
import { buildBatchActionParams } from '@/lib/batch-form-store'
import {
  EMPTY_FOLDER_SELECTION,
  folderRelPath,
  toggleFolderSelection,
} from '@/lib/folder-selection'
import type { FolderSelection } from '@/lib/folder-selection'
import { findFolder, sumTrackSizeMb } from '@/lib/library'
import { onQueueComplete, pokeQueue } from '@/lib/queue-store'
import { invalidateFolderPaths } from '@/lib/use-folder-paths'
import { invalidateLibraryStats, useLibraryStats } from '@/lib/use-library-stats'
import { cn } from '@/lib/utils'

/** 曲库尚未加载时的空树，让渲染逻辑不必到处判空 */
const EMPTY_TREE: FolderNode = { id: '', name: '', path: '', children: [] }
/** 稳定的空曲目列表，避免 useMemo 依赖每次渲染都变 */
const NO_TRACKS: Track[] = []
/** 选择集未绑定到当前目录批次时的空集（保持引用稳定避免 memo 失效） */
const EMPTY_SELECTION = new Set<string>()

/** music:// 路径 → 相对曲库根的路径（后端按相对路径扫描） */
function relOf(path: string): string {
  return path.startsWith('music://') ? path.slice('music://'.length) : path
}

/** 字节数转可读大小（右上角整库统计用） */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(Math.round(bytes / 1024), 0)} KB`
}

/**
 * 结构化筛选字段定义。`field` / `prefix` 是内部代码标识（英文前缀），只用于数据处理，
 * 界面上一律显示中文 `label`；`options` 存在表示枚举分类，选中后直接展开候选值下拉。
 */
type FilterFieldId = 'music' | 'artist' | 'album' | 'cover'
type FilterField = {
  field: FilterFieldId
  label: string
  prefix: `${FilterFieldId}:`
  options?: readonly string[]
}

const FILTER_FIELDS: readonly FilterField[] = [
  { field: 'music', label: '歌曲', prefix: 'music:' },
  { field: 'artist', label: '歌手', prefix: 'artist:' },
  { field: 'album', label: '专辑', prefix: 'album:' },
  { field: 'cover', label: '封面', prefix: 'cover:', options: ['有', '无'] },
]

/** 一条已确认的筛选条件标签；keyword 是自由关键词的特殊项 */
type FilterChip = { field: FilterFieldId | 'keyword'; value: string }

/** 标签的中文展示名：内部英文标识绝不直接出现在界面上 */
const CHIP_LABELS: Record<FilterChip['field'], string> = {
  music: '歌曲',
  artist: '歌手',
  album: '专辑',
  cover: '封面',
  keyword: '关键词',
}

/** 分类联想项的图标（仅界面装饰，与内部英文标识无关） */
const FIELD_ICONS: Record<FilterFieldId | 'keyword', typeof Music2> = {
  music: Music2,
  artist: UserRound,
  album: Disc3,
  cover: Image,
  keyword: ListFilter,
}

/** 编辑器两段式状态：先确认分类，再确认值（枚举直接下拉，文本走联想） */
type Editing = { stage: 'field' } | { stage: 'value'; field: FilterField }

type SuggestItem =
  | { kind: 'field'; field: FilterFieldId; label: string }
  | { kind: 'value'; value: string }
  | { kind: 'raw'; value: string }

/**
 * 匹配度打分：前缀命中最优，包含时出现位置越早越好；null 表示不匹配。
 * 纯本地过滤 + 排序，联想响应远低于 100ms。
 */
function rankMatch(text: string, query: string): number | null {
  if (!query) return 0
  const t = text.toLowerCase()
  const q = query.toLowerCase()
  if (t.startsWith(q)) return 0
  const idx = t.indexOf(q)
  return idx === -1 ? null : 1 + Math.min(idx / 10, 0.9)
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
  const [tracksNonce, setTracksNonce] = useState(0)
  const [query, setQuery] = useState('')
  /** 已确认的筛选条件标签；按添加顺序叠加 AND 过滤 */
  const [filters, setFilters] = useState<FilterChip[]>([])
  /** 编辑器阶段：分类 → 值；值阶段被 Esc 或完成后回分类阶段 */
  const [editing, setEditing] = useState<Editing>({ stage: 'field' })
  /** 搜索框是否聚焦；失焦收起下拉 */
  const [searchFocused, setSearchFocused] = useState(false)
  /** 下拉高亮项；-1 未选中，方向键移动 */
  const [suggestIndex, setSuggestIndex] = useState(-1)
  const searchInputRef = useRef<HTMLInputElement>(null)
  /** 把焦点拉回输入框，保证标签删除/下拉选择后键盘链路不断 */
  const focusSearch = useCallback(() => searchInputRef.current?.focus(), [])
  /** 结束当前条件的输入并生成标签（回车即确认），完成后回分类阶段 */
  const commitChip = useCallback(
    (chip: FilterChip) => {
      setFilters((prev) => [...prev, chip])
      setEditing({ stage: 'field' })
      setQuery('')
      setSuggestIndex(-1)
      focusSearch()
    },
    [focusSearch],
  )
  /** 删除一条已确认标签并保持输入焦点 */
  const removeFilter = useCallback(
    (index: number) => {
      setFilters((prev) => prev.filter((_, i) => i !== index))
      focusSearch()
    },
    [focusSearch],
  )
  /** 目录 id → 相对曲库根的路径（曲目接口按相对路径扫描） */
  const [relPaths, setRelPaths] = useState<Record<string, string>>({})
  /** 正在按需加载子目录的目录 id */
  const [loadingDirs, setLoadingDirs] = useState<string[]>([])
  /** 曲目多选，绑定在产生它的文件夹集合上；ids 用 Set 支撑万首选择 */
  const [trackSelection, setTrackSelection] = useState<{
    owner: string
    ids: Set<string>
  }>({ owner: '', ids: new Set() })
  /** 控制栏是否被用户手动收起；选择变化时自动恢复显示 */
  const [toolbarDismissed, setToolbarDismissed] = useState(false)
  /** 控制栏本体的顶部视口坐标；null 表示无遮挡 */
  const [toolbarOverlayTop, setToolbarOverlayTop] = useState<number | null>(null)
  /** 点击歌曲行时展示元数据抽屉的曲目；null 表示关闭 */
  const [metaTrack, setMetaTrack] = useState<Track | null>(null)
  // 关闭引用保持稳定：抽屉的历史/手势 effect 依赖该回调
  const closeMetaDrawer = useCallback(() => setMetaTrack(null), [])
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
  const [submitting, setSubmitting] = useState(false)

  // 整个队列结束后再刷新一次：曲目、目录树、目录补全与统计快照全部失效重取
  useEffect(() => {
    pokeQueue()
    return onQueueComplete(() => {
      toast.success('任务队列已全部完成')
      invalidateFolderPaths()
      invalidateLibraryStats()
      setTracksNonce((key) => key + 1)
      setReloadKey((key) => key + 1)
    })
  }, [])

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
  const trackRequestKey = `${tracksNonce}:${includedKey}:${excludedKey}`

  /**
   * 保存抽屉元数据编辑：乐观更新列表与抽屉状态（同曲目引用更新不会打断编辑态），
   * 请求失败回滚到保存前值并抛错（抽屉保持编辑态并 toast 提示）。
   */
  const handleSaveTrackMeta = useCallback(async (track: Track, patch: TrackMetaPatch) => {
    if (track.hostSongId == null) throw new Error('未入库文件暂不支持编辑')
    const apply = (t: Track): Track => ({
      ...t,
      title: patch.title,
      artist: patch.artist,
      album: patch.album,
    })
    const rollback = (t: Track): Track => ({
      ...t,
      title: track.title,
      artist: track.artist,
      album: track.album,
    })
    const applyAll = (fn: (t: Track) => Track) => {
      setTracks((prev) =>
        prev.status === 'ready'
          ? { ...prev, tracks: prev.tracks.map((t) => (t.id === track.id ? fn(t) : t)) }
          : prev,
      )
      setMetaTrack((prev) => (prev && prev.id === track.id ? fn(prev) : prev))
    }
    applyAll(apply)
    try {
      const { updatedAt } = await updateTrackMetaApi(track.hostSongId, patch)
      if (updatedAt) applyAll((t) => ({ ...t, updatedAt }))
    } catch (err) {
      applyAll(rollback)
      throw err
    }
  }, [])
  const tracksLoaded = tracks.key === trackRequestKey && tracks.status === 'ready'
  const tracksLoading = includedDirs.length > 0 && tracks.key !== trackRequestKey
  // 目录树只在「重新扫描」或整队完成后重扫；勾选文件夹只影响曲目列表，
  // 右上角按钮的刷新动画只跟树加载走，不被曲目扫描触发
  const treeLoading = treeState.status === 'loading' || treeState.key !== reloadKey

  useEffect(() => {
    if (includedDirs.length === 0) return
    // AbortController 让轮询在销毁/依赖变化时真正停止：勾选切换或卸载后
    // 不再白白轮询最多 4 分钟占用宿主桥并发额度；后端旧扫描由取代语义
    // （下一次不同勾选的请求标记 cancelled）负责取消。
    const controller = new AbortController()
    fetchLibraryTracks(includedDirs, excludedDirs, controller.signal)
      .then((res) => {
        const merged: Track[] = []
        const seen = new Set<string>()
        for (const t of res.tracks ?? []) {
          if (seen.has(t.id)) continue
          seen.add(t.id)
          merged.push(t)
        }
        setTracks({ key: trackRequestKey, status: 'ready', tracks: merged })
      })
      .catch((err: unknown) => {
        // 中止是正常的生命周期事件（卸载/勾选切换），不是错误
        if (controller.signal.aborted) return
        setTracks({
          key: trackRequestKey,
          status: 'error',
          error: err instanceof Error ? err.message : '曲目扫描失败',
        })
      })
    return () => {
      controller.abort()
    }
  }, [includedDirs, excludedDirs, trackRequestKey])

  const allTracks = tracksLoaded ? tracks.tracks : NO_TRACKS
  const error = tracks.key === trackRequestKey && tracks.status === 'error' ? tracks.error : null
  const selectionOwner = trackRequestKey

  // 曲目选择绑定在产生它的文件夹集合与数据批次上：目录或刷新变化后旧选择立即失效。
  // ids 用 Set：万首曲库下勾选/合并都是 O(1)。
  const selectedIds = useMemo(
    () => (trackSelection.owner === selectionOwner ? trackSelection.ids : EMPTY_SELECTION),
    [trackSelection, selectionOwner],
  )
  const setSelectedIds = (updater: (prev: Set<string>) => Set<string>) => {
    setTrackSelection({ owner: selectionOwner, ids: updater(selectedIds) })
  }

  // 曲目清单已按选中目录扫描，无需再按 folderId 过滤
  const visibleTracks = allTracks

  /** 值联想候选池：从当前已加载曲目提取对应字段的去重值 */
  const valuePool = useCallback(
    (field: FilterFieldId) => {
      const values = new Set<string>()
      for (const track of visibleTracks) {
        const text =
          field === 'music' ? track.title : field === 'artist' ? track.artist : track.album
        if (text) values.add(text)
      }
      return [...values]
    },
    [visibleTracks],
  )

  /** 联想条目：分类阶段列分类 + 关键词确认项；值阶段列候选值 + 输入值确认项，按匹配度排序 */
  const suggestItems = useMemo<SuggestItem[]>(() => {
    const q = query.trim()
    const rank = <T,>(list: readonly T[], text: (item: T) => string) =>
      list
        .map((item, index) => ({ item, index, score: rankMatch(text(item), q) }))
        .filter((entry) => entry.score !== null)
        .sort((a, b) => (a.score as number) - (b.score as number) || a.index - b.index)
        .map((entry) => entry.item)

    if (editing.stage === 'field') {
      const items = rank(FILTER_FIELDS, (f) => f.label).map<SuggestItem>((f) => ({
        kind: 'field',
        field: f.field,
        label: f.label,
      }))
      if (q) items.push({ kind: 'raw', value: q })
      return items
    }

    const field = editing.field
    if (field.options) {
      // 枚举分类只能选指定选项：候选全集始终展示（匹配的排前），输入仅用于定位
      return field.options
        .map((value, index) => ({ value, index, score: rankMatch(value, q) ?? 2 }))
        .sort((a, b) => a.score - b.score || a.index - b.index)
        .map<SuggestItem>((x) => ({ kind: 'value', value: x.value }))
    }
    const items = rank(valuePool(field.field), (v) => v).map<SuggestItem>((value) => ({
      kind: 'value',
      value,
    }))
    if (q) items.unshift({ kind: 'raw', value: q })
    return items
  }, [query, editing, valuePool])

  /** 确认联想项：分类进入值阶段；候选值/输入值生成标签 */
  const confirmItem = useCallback(
    (item: SuggestItem) => {
      if (item.kind === 'field') {
        const field = FILTER_FIELDS.find((f) => f.field === item.field)
        if (!field) return
        setEditing({ stage: 'value', field })
        setQuery('')
        setSuggestIndex(0)
        focusSearch()
        return
      }
      if (editing.stage === 'value') {
        commitChip({ field: editing.field.field, value: item.value })
      } else {
        commitChip({ field: 'keyword', value: item.value })
      }
    },
    [editing, commitChip, focusSearch],
  )

  // 阶段切换会把输入框在「主栏 ↔ 进行中标签内」重挂载，渲染后把焦点拉回
  useEffect(() => {
    if (searchFocused) focusSearch()
  }, [editing, searchFocused, focusSearch])

  /** 两个阶段的输入框共享的属性；值阶段嵌在带分类前缀的进行中标签里 */
  const searchInputProps = {
    ref: searchInputRef,
    value: query,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      setQuery(event.target.value)
      setSuggestIndex(-1)
    },
    onFocus: () => setSearchFocused(true),
    onBlur: () => setSearchFocused(false),
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      const size = suggestItems.length
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (size === 0) return
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setSuggestIndex((prev) => (Math.max(prev, -1) + delta + size) % size)
      } else if (event.key === 'Enter') {
        // 回车立即结束当前条件的输入：优先确认高亮联想项；枚举分类无高亮时
        // 默认取第一个候选（值只能来自 options），文本分类按输入文本确认
        event.preventDefault()
        const picked = suggestIndex >= 0 ? suggestItems[suggestIndex] : undefined
        if (picked) {
          confirmItem(picked)
        } else if (editing.stage === 'value' && editing.field.options) {
          const first = suggestItems[0]
          if (first) confirmItem(first)
        } else if (editing.stage === 'value') {
          commitChip({ field: editing.field.field, value: query.trim() })
        } else {
          commitChip({ field: 'keyword', value: query.trim() })
        }
      } else if (event.key === 'Backspace') {
        // 输入为空时退格删除最后一个标签
        if (!query && filters.length > 0) {
          event.preventDefault()
          removeFilter(filters.length - 1)
        }
      } else if (event.key === 'Escape') {
        if (query) {
          setQuery('')
        } else if (editing.stage === 'value') {
          setEditing({ stage: 'field' })
        }
        setSuggestIndex(-1)
      }
    },
  }

  // 已确认标签叠加 AND 过滤：字段标签按对应字段包含匹配，封面标签筛有/无
  const filteredTracks = useMemo(() => {
    let list = visibleTracks
    for (const chip of filters) {
      const kw = chip.value.toLowerCase()
      if (chip.field === 'cover') {
        list = list.filter((track) =>
          chip.value === '有' ? Boolean(track.coverUrl) : !track.coverUrl,
        )
      } else if (chip.field === 'keyword') {
        list = list.filter((track) =>
          `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(kw),
        )
      } else {
        list = list.filter((track) => {
          const text =
            chip.field === 'music'
              ? track.title
              : chip.field === 'artist'
                ? track.artist
                : track.album
          return text.toLowerCase().includes(kw)
        })
      }
    }
    return list
  }, [visibleTracks, filters])

  const selectedTracks = useMemo(
    () => visibleTracks.filter((track) => selectedIds.has(track.id)),
    [visibleTracks, selectedIds],
  )

  /** 是否显式勾选了曲目；否则控制栏按「选中文件夹」口径工作，覆盖该文件夹下全部曲目 */
  const tracksSelected = selectedTracks.length > 0
  const scopedTracks = tracksSelected ? selectedTracks : visibleTracks
  const hasSelection = includedDirs.length > 0 || selectedIds.size > 0

  /**
   * 选择变化时重新显示被 × 收起的控制栏。
   * 用渲染期状态调整（对比上一次的选择指纹），不写 useEffect + setState。
   */
  const selectionKey = `${includedKey}|${excludedKey}|${selectedIds.size}`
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
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllTracks = () => {
    setSelectedIds((prev) => {
      const everySelected =
        filteredTracks.length > 0 && filteredTracks.every((track) => prev.has(track.id))
      const next = new Set(prev)
      for (const track of filteredTracks) {
        if (everySelected) next.delete(track.id)
        else next.add(track.id)
      }
      return next
    })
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
    index: 'index',
    convert: 'convert',
    replace: 'replace',
    loudness: 'loudness',
    clean: 'clean',
  } satisfies Record<BatchActionKey, BatchActionRequestKey>

  /** 抽屉确认后提交：曲目路径 + 表单默认值/当前值 + 所选文件夹（清理用） */
  const submitAction = async (
    action: BatchActionKey,
    values: Record<string, SettingValue>,
  ): Promise<void> => {
    if (submitting) return
    const requestKey = ACTION_KEY_MAP[action]
    const trackPaths = scopedTracks.map((track) => track.path)
    // 未触碰的字段不会出现在 values 中；提交前补齐 schema 默认值，
    // 避免后端把 undefined 按危险默认解释（如区分大小写、保留源文件）
    const params = buildBatchActionParams(BATCH_ACTION_SETTINGS[action] ?? [], values)
    // 未显式勾选曲目时，控制栏按所选文件夹提交；不能只依赖当前可见曲目，
    // 否则搜索过滤、分页或目录未完全加载会缩小实际处理范围。
    // 只有「清理空文件夹」「同步曲库」按目录而非按曲目执行，其它操作传目录会被忽略。
    if (!tracksSelected && (action === 'clean' || action === 'index')) {
      params.folderPaths = selectedFolders.map((folder) => folder.path)
      params.folderExcludedDirs = excludedDirs.map((rel) => `music://${rel}`)
    }
    if (action === 'clean') {
      // tags 控件直接产出 string[]；旧持久化的逗号串按分隔符切分迁移
      const rawExcluded = values.excludedDirs
      params.excludedDirs =
        Array.isArray(rawExcluded) && rawExcluded.every((item) => typeof item === 'string')
          ? (rawExcluded as string[]).map((item) => item.trim()).filter(Boolean)
          : typeof rawExcluded === 'string' && rawExcluded.trim()
            ? rawExcluded
                .split(/[,，]/)
                .map((item) => item.trim())
                .filter(Boolean)
            : []
    }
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
      toast.success(result.queued === false ? '操作已在队列中' : '操作已加入队列', {
        description: result.message ?? `共 ${trackPaths.length} 首，可在顶部「队列」查看进度`,
      })
      pokeQueue()
    } catch (err) {
      toast.error('批量操作启动失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setSubmitting(false)
    }
  }

  /**
   * 目录树节点菜单入口。clean / index 与文件级操作一样先弹设置弹窗，
   * 确认后才提交；表单值原样透传，后端递归枚举目录范围执行。
   */
  const [folderFileAction, setFolderFileAction] = useState<{
    action: BatchActionKey
    rel: string
    name: string
  } | null>(null)
  const submitFolderAction = (action: BatchActionKey, rel: string, folderName: string): void => {
    if (submitting) return
    setFolderFileAction({ action, rel, name: folderName })
  }

  /**
   * 目录树菜单的文件级操作提交：不传 trackPaths，以 folderPaths 为范围；
   * 后端递归枚举目录内音乐文件执行，表单值原样透传。
   */
  const runFolderFileAction = async (
    action: BatchActionKey,
    rel: string,
    folderName: string,
    values: Record<string, SettingValue>,
  ): Promise<void> => {
    if (submitting) return
    const requestKey =
      action === 'clean' ? ('clean' as BatchActionRequestKey) : ACTION_KEY_MAP[action]
    const demo = values.demo === true
    const defaults = buildBatchActionParams(BATCH_ACTION_SETTINGS[action] ?? [], {})
    // 排除目录由 tags 控件产出 string[]；旧逗号串按分隔符切分迁移
    const rawExcluded = values.excludedDirs
    const excludedDirs =
      Array.isArray(rawExcluded) && rawExcluded.every((item) => typeof item === 'string')
        ? (rawExcluded as string[]).map((item) => item.trim()).filter(Boolean)
        : typeof rawExcluded === 'string' && rawExcluded.trim()
          ? rawExcluded
              .split(/[,，]/)
              .map((item) => item.trim())
              .filter(Boolean)
          : []
    setSubmitting(true)
    try {
      const result = await runBatchActionApi({
        action: requestKey,
        trackPaths: [],
        demo,
        params: {
          ...defaults,
          ...values,
          folderPaths: [`music://${rel}`],
          ...(action === 'clean' ? { excludedDirs } : {}),
        },
      })
      if (!result.started) {
        toast.info(result.message ?? '操作未开始')
        return
      }
      toast.success(result.queued === false ? '操作已在队列中' : '操作已加入队列', {
        description:
          result.message ??
          `${demo ? '演练：' : ''}对目录「${folderName}」执行${
            action === 'clean'
              ? '清理空文件夹'
              : (ACTIONS.find((item) => item.key === action)?.label ?? action)
          }`,
      })
      pokeQueue()
    } catch (err) {
      toast.error('操作启动失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setSubmitting(false)
    }
  }

  const selectedSize = useMemo(() => sumTrackSizeMb(selectedTracks), [selectedTracks])
  const formatSize = (mb: number | null) => (mb === null ? '—' : `${mb.toFixed(1)} MB`)
  // 右上角固定展示整库概览，不随文件夹勾选变化；轻量统计立即拉取，
  // 文件夹数需整库遍历（延后拉取、走模块级缓存 hook）
  const { stats: libraryStats, disk: libraryDisk } = useLibraryStats()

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
        'flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-3 transition-[padding] duration-300 sm:p-4 md:overflow-y-auto md:p-6',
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
          <StatChip
            icon={Music2}
            label={libraryStats ? `${libraryStats.trackCount} 首歌曲` : '歌曲数统计中'}
          />
          <StatChip
            icon={FolderSearch}
            label={
              libraryDisk && libraryDisk.folderCount !== null
                ? `${libraryDisk.folderCount} 个文件夹`
                : '文件夹统计中'
            }
          />
          <StatChip
            icon={HardDrive}
            label={
              libraryStats
                ? `${formatBytes(libraryStats.totalSizeBytes)} / ${libraryStats.albumCount} 张专辑`
                : '大小统计中'
            }
          />
          <button
            type="button"
            onClick={() => {
              invalidateLibraryStats({ refreshDisk: true })
              setReloadKey((key) => key + 1)
            }}
            disabled={treeLoading}
            title="重新扫描曲库"
            className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw
              className={cn('size-3.5', treeLoading && 'animate-spin')}
              strokeWidth={1.8}
            />
            {treeLoading ? '扫描中' : '重新扫描'}
          </button>
        </div>
      </div>

      {/* 桌面端也允许整页滚动：播放器客户端等矮视口下，两栏区保住 400px 最小高度，
          列表区表头/表脚不会被裁掉，放不下时页面出滚动条而不是静默截断 */}
      <div className="flex flex-col gap-4 md:min-h-[400px] md:flex-1 md:flex-row">
        {/* 文件夹面板 */}
        <aside className="flex max-h-[46vh] shrink-0 flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1 md:max-h-none md:w-[280px] lg:w-[320px]">
          <FolderTree
            root={tree}
            initialLoading={treeState.status === 'loading'}
            selection={folderSelection}
            onToggle={toggleFolder}
            onSelectAll={selectAllFolders}
            onClear={() => setFolderSelection(EMPTY_FOLDER_SELECTION)}
            effectiveCount={selectedFolders.length}
            onExpand={loadDirs}
            loadingIds={loadingDirs}
            onFolderAction={(action, rel, folderName) =>
              void submitFolderAction(action, rel, folderName)
            }
          />{' '}
        </aside>

        {/* 音乐列表 */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1 md:min-h-0 md:flex-1">
          <div className="flex flex-wrap items-center gap-3 border-b border-outline-variant/50 px-4 py-3">
            {/* order：手机端标题行右侧跟刷新按钮，搜索栏整行；sm 起一行内按「搜索|按钮」排列 */}
            <div className="order-1 min-w-0 flex-1">
              <h2 className="truncate text-[14px] font-medium">{headerTitle}</h2>
              <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                {headerSubtitle}
              </p>
            </div>

            <div className="order-2 flex shrink-0 sm:order-3 sm:flex-1 sm:justify-end">
              <button
                type="button"
                onClick={() => setTracksNonce((key) => key + 1)}
                disabled={tracksLoading}
                title="刷新歌曲列表（重新扫描当前所选文件夹）"
                className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw
                  className={cn('size-4', tracksLoading && 'animate-spin')}
                  strokeWidth={1.8}
                />
              </button>
            </div>

            {/* sm 起标题与刷新按钮分列两侧，搜索栏弹性占位（上限 480px）：窄视口下
                与标题对半分宽，避免定宽搜索栏把左侧标题挤成只剩省略号 */}
            <div className="relative order-3 w-full sm:order-2 sm:min-w-0 sm:max-w-[480px] sm:flex-1">
              <div
                onMouseDown={(event) => {
                  // 点栏空白处聚焦输入框；点 input 本身则保留原生光标定位
                  const target = event.target as HTMLElement
                  if (target.tagName === 'INPUT') return
                  event.preventDefault()
                  setSearchFocused(true)
                  focusSearch()
                }}
                className={cn(
                  'flex min-h-9 flex-wrap items-center gap-1.5 rounded-2xl border bg-surface-lowest px-2 py-1 transition-colors',
                  searchFocused
                    ? 'border-primary ring-[3px] ring-ring/30'
                    : 'border-outline-variant/60',
                )}
              >
                <Search className="ml-1 size-4 shrink-0 text-muted-foreground" />
                {filters.map((chip, index) => (
                  <span
                    key={`${chip.field}:${chip.value}:${index}`}
                    className="flex items-center gap-1 rounded-full bg-surface-container py-0.5 pr-1 pl-2 text-[11.5px] leading-4"
                  >
                    <span className="text-muted-foreground">{CHIP_LABELS[chip.field]}：</span>
                    <span>{chip.value}</span>
                    <button
                      type="button"
                      // mousedown 抢在 blur 前删除，避免下拉闪断
                      onMouseDown={(event) => {
                        event.preventDefault()
                        removeFilter(index)
                      }}
                      className="grid size-4 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={`删除筛选 ${CHIP_LABELS[chip.field]}：${chip.value}`}
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                {editing.stage === 'value' ? (
                  /* 值阶段：输入发生在带分类前缀的进行中标签内，回车后该标签定稿 */
                  <span className="flex items-center gap-0.5 rounded-full border border-primary/50 bg-surface-container py-0.5 pr-2 pl-2 text-[11.5px] leading-4">
                    <span className="shrink-0 text-muted-foreground">{editing.field.label}：</span>
                    <input
                      {...searchInputProps}
                      aria-label={`${editing.field.label}筛选值`}
                      placeholder={editing.field.options ? '从候选中选择' : '输入值，回车确认'}
                      style={{ width: `${Math.max(6, query.length + 2)}ch` }}
                      className="min-w-0 bg-transparent text-[12px] outline-none placeholder:text-muted-foreground"
                    />
                  </span>
                ) : (
                  <input
                    {...searchInputProps}
                    placeholder={filters.length > 0 ? '继续添加筛选' : '添加筛选，或直接输入关键词'}
                    aria-label="筛选条件输入"
                    className="h-7 min-w-[110px] flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground"
                  />
                )}
              </div>

              {searchFocused && suggestItems.length > 0 && (
                <div className="absolute top-full left-0 z-30 mt-1.5 w-full min-w-[280px] overflow-hidden rounded-xl border border-outline-variant/50 bg-surface-lowest py-1 elevation-3">
                  <p className="px-3 pt-1 pb-1.5 text-[10.5px] text-muted-foreground">
                    {editing.stage === 'value'
                      ? editing.field.options
                        ? `${editing.field.label} · 从候选中选择`
                        : `${editing.field.label} · 选择候选或输入后回车`
                      : '筛选分类'}
                  </p>
                  {suggestItems.map((item, index) => {
                    const Icon =
                      item.kind === 'field'
                        ? FIELD_ICONS[item.field]
                        : item.kind === 'raw'
                          ? Search
                          : ListFilter
                    return (
                      <button
                        key={
                          item.kind === 'field'
                            ? `field:${item.field}`
                            : `${item.kind}:${item.value}:${index}`
                        }
                        type="button"
                        // onMouseDown 抢在 blur 前确认，保证焦点不丢
                        onMouseDown={(event) => {
                          event.preventDefault()
                          confirmItem(item)
                        }}
                        className={cn(
                          'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] transition-colors hover:bg-accent',
                          suggestIndex === index && 'bg-accent',
                        )}
                      >
                        <Icon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          strokeWidth={1.8}
                        />
                        <span className="min-w-0 truncate">
                          {item.kind === 'field'
                            ? item.label
                            : item.kind === 'value'
                              ? item.value
                              : editing.stage === 'value'
                                ? `使用输入：${item.value}`
                                : `按关键词：${item.value}`}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {tracksLoading ? (
            <LoadingState />
          ) : error || treeError ? (
            <ErrorState
              message={error ?? treeError ?? ''}
              onRetry={() => setReloadKey((key) => key + 1)}
            />
          ) : filteredTracks.length > 0 ? (
            <TrackTable
              tracks={filteredTracks}
              selectedIds={selectedIds}
              onToggle={toggleTrack}
              onToggleAll={toggleAllTracks}
              onOpenMeta={setMetaTrack}
              overlayTop={toolbarOverlayTop}
            />
          ) : (
            <EmptyState
              hasFolders={includedDirs.length > 0}
              searching={filters.length > 0}
              onReset={() => {
                setFilters([])
                selectAllFolders()
              }}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/50 px-4 py-2.5 text-[11.5px] text-muted-foreground">
            <span>
              共 {filteredTracks.length} 首{filters.length > 0 && ` · ${filters.length} 个筛选条件`}
            </span>
            <span className="tabular-nums">
              已选 {selectedIds.size} 首 · {formatSize(selectedSize)}
            </span>
          </div>
        </section>
      </div>

      {/* 手机视图：控制栏 fixed 不参与布局，用真实块级留白撑开页面可滚动范围 */}
      {mobileBottomGap !== null && (
        <div aria-hidden="true" className="shrink-0" style={{ height: mobileBottomGap }} />
      )}

      {hasSelection && !toolbarDismissed && (
        <SelectionToolbar
          selectedTracks={scopedTracks}
          tracksSelected={tracksSelected}
          selectedFolders={selectedFolders}
          onAction={(action, values) => void submitAction(action, values)}
          onClose={() => setToolbarDismissed(true)}
          onOverlayTopChange={handleToolbarOverlayTopChange}
        />
      )}

      {/* 歌曲详情抽屉：桌面左侧滑出，移动端全屏呈现；已入库曲目支持编辑 */}
      <TrackMetadataDrawer
        track={metaTrack}
        onClose={closeMetaDrawer}
        onSave={handleSaveTrackMeta}
      />

      {/* 目录树菜单发起的目录级/文件级操作设置弹窗：按目录范围提交 */}
      {folderFileAction &&
        (() => {
          const FOLDER_ACTION_META: Partial<
            Record<BatchActionKey, { label: string; hint: string; icon: LucideIcon }>
          > = {
            clean: {
              label: '清理空文件夹',
              hint: '按「清理范围」处理该目录范围内的空文件夹，不删除音乐文件',
              icon: FolderMinus,
            },
            index: {
              label: '同步曲库',
              hint: '请求宿主扫描该目录，把未入库的音乐文件加入曲库',
              icon: ListTree,
            },
          }
          const meta = ACTIONS.find((item) => item.key === folderFileAction.action)
          const folderMeta = meta ?? FOLDER_ACTION_META[folderFileAction.action]
          if (!folderMeta) return null
          return (
            <BatchActionDrawer
              key={folderFileAction.action}
              actionKey={folderFileAction.action}
              label={folderMeta.label}
              hint={folderMeta.hint}
              icon={folderMeta.icon}
              summary={`目录「${folderFileAction.name}」`}
              modal
              confirm={(values) => {
                const details = [`影响范围：目录「${folderFileAction.name}」`]
                if (folderFileAction.action === 'clean') {
                  const target = typeof values.target === 'string' ? values.target : '全空文件夹'
                  if (target === '仅输出日志') return null
                  if (target === '没有音乐文件的文件夹') {
                    details.push(
                      '清理范围：没有音乐文件的文件夹（其中的封面、歌词、日志等非音频文件会一并移除）',
                    )
                  } else {
                    details.push('清理范围：全空文件夹（仅删除完全不含任何文件的空目录）')
                  }
                  details.push('删除后无法撤销')
                  const excluded = values.excludedDirs
                  const excludedList =
                    Array.isArray(excluded) && excluded.every((item) => typeof item === 'string')
                      ? (excluded as string[]).filter(Boolean)
                      : typeof excluded === 'string' && excluded.trim()
                        ? excluded
                            .split(/[,，]/)
                            .map((item) => item.trim())
                            .filter(Boolean)
                        : []
                  if (excludedList.length > 0)
                    details.push(`已排除目录：${excludedList.join('、')}`)
                } else if (folderFileAction.action === 'index') {
                  details.push('将请求宿主扫描该目录并入库其中的未录入音乐文件')
                } else {
                  if (folderFileAction.action === 'convert' && values.keepSource === false) {
                    details.push('「保留源文件」已关闭：转码成功后将删除源文件')
                  }
                  if (folderFileAction.action === 'split' && values.deleteSource === true) {
                    details.push('「删除源文件」已开启：全部新轨入库确认后将删除整轨源文件')
                  }
                  details.push('操作直接写入磁盘，不会自动备份；建议先用演练模式预览影响')
                }
                return {
                  title: `确认对目录「${folderFileAction.name}」执行「${folderMeta.label}」？`,
                  description:
                    folderFileAction.action === 'clean'
                      ? typeof values.target === 'string' &&
                        values.target === '没有音乐文件的文件夹'
                        ? '不含音频文件的目录及其中非音频文件将被删除且无法撤销，请确认后再继续。'
                        : '空目录将被删除且无法撤销，请确认后再继续。'
                      : '请确认范围后再继续。',
                  details,
                  confirmLabel: '确认执行',
                }
              }}
              onCancel={() => setFolderFileAction(null)}
              onConfirm={(values) => {
                setFolderFileAction(null)
                void runFolderFileAction(
                  folderFileAction.action,
                  folderFileAction.rel,
                  folderFileAction.name,
                  values,
                )
              }}
            />
          )
        })()}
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
