/* ============================================================
   磁盘扫描：递归 readdir(music://) 构建文件夹树 + 文件清单，
   与宿主 songs 合并出统一曲目视图
   ============================================================ */

import {
  folderScopeAllows,
  folderScopeShouldTraverse,
  normalizeFolderScope,
  topLevelIncludedRels,
} from './folder-scope'
import type { FolderScope } from './folder-scope'
import { fsReadDir, FsTimeoutError } from './fs-guard'
import { getHostScanExcludes, isExcludedByHost } from './host-scan-config'
import { buildTrackPathVariants, normalizePath, resolveMusicRoot } from './music-root'
import type { FolderNode, LibraryTrack } from './types'
import { formatFromFilename } from './types'

/** 单次扫描的目录数硬上限：防宿主异常/无限目录拖垮插件 */
const MAX_DIRS = 50_000
/** walk 每批并发 readdir 的目录数；宿主 fs 桥可承受的合理并发 */
const WALK_CONCURRENCY = 32
/** 后台整库扫描的并发上限：NAS 上一次整库遍历可达数分钟，32 并发会把宿主
 *  fs 桥的请求队列填满，让同期的目录树懒加载 readdir 排队 26-30s（实测撞上
 *  宿主 30s 超时返回 504）。降到 8 给其它请求留出空档；后台扫描有缓存兜底，
 *  慢一点无妨。 */
const BACKGROUND_WALK_CONCURRENCY = 8
/** 磁盘概况缓存 TTL：整库遍历在 NAS 上代价极高（分钟级），10 分钟内的重复
 *  请求直接复用；插件内的文件变更走 invalidateScanCache 即时失效。 */
const SCAN_CACHE_TTL_MS = 10 * 60_000

/**
 * 宿主内部内容寻址目录（exclude_paths 同款），不属于用户曲库且子目录数上万，
 * 遍历会阻塞插件 VM。任意层级命中都跳过，不只限顶层。
 */
const SKIP_DIRS = new Set(['attachments', '.@#local'])

/** 磁盘概况扫描的三态结果（见 getLibraryDiskScan） */
export type ScanOutcome =
  | { kind: 'fresh'; result: ScanResult }
  | { kind: 'stale'; result: ScanResult }
  | { kind: 'pending' }

/**
 * 全局 walk 门闩：任意时刻最多一个 walk 在跑（整库扫描或曲目范围扫描）。
 * 实测两个并发 walk（32+ 并发 readdir）会把宿主 fs 桥压满，让目录树懒加载
 * 排队 26-30s 撞 504。cancelled 标记在 walk 的批次边界检查，让被取代/失效的
 * 扫描尽早退出，而不是跑完全程浪费 fs 桥。
 */
type WalkJob =
  | { kind: 'disk'; generation: number; cancelled: boolean }
  | { kind: 'tracks'; key: string; cancelled: boolean }

let walkActive: WalkJob | null = null
/** 进行中/已落地扫描所属的失效代数：invalidateScanCache 后旧扫描结果不再落地 */
let scanGeneration = 0
let scanCache: { result: ScanResult; scannedAt: number; generation: number } | null = null

/** 曲目范围扫描的结果缓存：key = 排序后的 dirs#excluded；LRU 上限防内存膨胀 */
const TRACKS_CACHE_TTL_MS = 60_000
const TRACKS_CACHE_MAX = 8
const trackCaches = new Map<
  string,
  { tracks: LibraryTrack[]; scannedAt: number; generation: number }
>()

/** 数据库或磁盘变更后调用：作废缓存；进行中的旧扫描在下一个批次边界退出 */
export function invalidateScanCache(): void {
  scanGeneration += 1
  scanCache = null
  trackCaches.clear()
  if (walkActive) walkActive.cancelled = true
}

/**
 * 磁盘概况的扫描调度（缓存 + 后台刷新 + pending 首响应），自身不做任何 await：
 * - fresh：缓存新鲜（TTL 内且未失效）直接返回，不遍历；
 * - stale：缓存过期（或 forceRefresh）立即返回旧值，同时后台重新扫描；
 * - pending：无缓存可用时后台启动扫描，本次请求只回 pending，绝不阻塞等待。
 * 整库遍历在 NAS 上可达数分钟，任何同步等扫描完成的请求都会撞宿主 30s
 * 超时（实测 504），所以扫描一律放后台，前端按 pending 轮询收敛。
 */
export function getLibraryDiskScan(
  fetchSongs: () => Promise<HostSongLike[]>,
  options: { forceRefresh?: boolean } = {},
): ScanOutcome {
  const generation = scanGeneration
  if (walkActive) {
    // 已有扫描在跑（含已被失效的旧代扫描，其结果不会落地）：先回旧值或
    // pending，不再叠加第二个整库遍历——并发 walk 会把 fs 桥压得更死
    if (scanCache && scanCache.generation === generation) {
      return { kind: 'stale', result: scanCache.result }
    }
    return { kind: 'pending' }
  }
  if (scanCache && scanCache.generation === generation) {
    if (!options.forceRefresh && Date.now() - scanCache.scannedAt < SCAN_CACHE_TTL_MS) {
      return { kind: 'fresh', result: scanCache.result }
    }
    startBackgroundScan(fetchSongs, generation)
    return { kind: 'stale', result: scanCache.result }
  }
  startBackgroundScan(fetchSongs, generation)
  return { kind: 'pending' }
}

/** 启动后台整库扫描：结果按代数落地缓存，被失效的扫描完成后直接丢弃 */
function startBackgroundScan(fetchSongs: () => Promise<HostSongLike[]>, generation: number): void {
  const job: WalkJob = { kind: 'disk', generation, cancelled: false }
  walkActive = job
  void runLibraryScan(fetchSongs, job).finally(() => {
    if (walkActive === job) walkActive = null
  })
}

/** 后台整库扫描主体：不抛错（失败打日志），被失效的结果不落地 */
async function runLibraryScan(
  fetchSongs: () => Promise<HostSongLike[]>,
  job: Extract<WalkJob, { kind: 'disk' }>,
): Promise<void> {
  // 延后一个 tick 再开始扫描：让同一 VM 上排队的轻量请求先走，
  // 不被整棵目录树遍历阻塞
  await new Promise((resolve) => setTimeout(resolve, 0))
  const generation = job.generation
  if (job.cancelled || generation !== scanGeneration) return
  const startedAt = Date.now()
  try {
    const hostSongs = await fetchSongs()
    const result = await scanLibrary(hostSongs, {
      concurrency: BACKGROUND_WALK_CONCURRENCY,
      shouldStop: () => job.cancelled || job.generation !== scanGeneration,
    })
    if (job.cancelled || job.generation !== scanGeneration) return
    scanCache = { result, scannedAt: Date.now(), generation }
    const dirs = countTreeFolders(result.tree)
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
    songloft.log.info(`整库扫描完成：${dirs} 目录 / ${result.tracks.length} 曲目，耗时 ${seconds}s`)
  } catch (err) {
    if (generation === scanGeneration) {
      songloft.log.error(`整库扫描失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

/** 曲目范围扫描的三态结果（见 getScopedTracks） */
export type ScopedTracksOutcome = { kind: 'done'; tracks: LibraryTrack[] } | { kind: 'pending' }

/**
 * 曲目范围扫描的调度（缓存 + 后台扫描 + pending 首响应），与磁盘概况同一套模式：
 * - 缓存命中（TTL 内、代数未失效）直接返回，不遍历；
 * - 否则启动后台范围扫描，本次请求只回 pending，前端按 pending 轮询收敛。
 * 大子树的一次范围遍历同样可达分钟级，同步等待必然撞宿主 30s 超时（实测 504）。
 * 全局与整库扫描共用 walk 门闩：用户正在浏览（track 请求）优先于后台统计刷新
 * （disk 扫描被标记取消，下次 /api/stats/disk 请求会重新触发）。
 */
export function getScopedTracks(
  fetchSongs: () => Promise<HostSongLike[]>,
  dirRels: string[],
  excludedRels: string[],
): ScopedTracksOutcome {
  const generation = scanGeneration
  const key = `${dirRels.slice().sort().join('|')}#${excludedRels.slice().sort().join('|')}`
  const cached = trackCaches.get(key)
  if (cached) {
    if (cached.generation !== generation) {
      trackCaches.delete(key)
    } else if (Date.now() - cached.scannedAt < TRACKS_CACHE_TTL_MS) {
      // LRU 触碰：命中后挪到队尾，淘汰时优先丢最久未用
      trackCaches.delete(key)
      trackCaches.set(key, cached)
      return { kind: 'done', tracks: cached.tracks }
    }
  }
  if (walkActive) {
    // 门闩被占：同为曲目扫描但 key 不同（用户切换了勾选）→ 取代旧扫描；
    // 是后台整库统计 → 让位给用户浏览，统计由下次 /api/stats/disk 重启。
    if (walkActive.kind === 'tracks' && walkActive.key !== key) walkActive.cancelled = true
    if (walkActive.kind === 'disk') walkActive.cancelled = true
    return { kind: 'pending' }
  }
  startTrackScan(fetchSongs, dirRels, excludedRels, key)
  return { kind: 'pending' }
}

/** 启动后台曲目范围扫描：被取代/失效的结果不落地 */
function startTrackScan(
  fetchSongs: () => Promise<HostSongLike[]>,
  dirRels: string[],
  excludedRels: string[],
  key: string,
): void {
  const job: WalkJob = { kind: 'tracks', key, cancelled: false }
  walkActive = job
  void runTrackScan(fetchSongs, dirRels, excludedRels, job).finally(() => {
    if (walkActive === job) walkActive = null
  })
}

/** 后台曲目范围扫描主体：不抛错（失败打日志），被取代/失效的结果不落地 */
async function runTrackScan(
  fetchSongs: () => Promise<HostSongLike[]>,
  dirRels: string[],
  excludedRels: string[],
  job: Extract<WalkJob, { kind: 'tracks' }>,
): Promise<void> {
  // 延后一个 tick：让同一 VM 上排队的轻量请求先走
  await new Promise((resolve) => setTimeout(resolve, 0))
  if (job.cancelled) return
  try {
    const hostSongs = await fetchSongs()
    const tracks = await scanTracksIn(hostSongs, dirRels, excludedRels, {
      concurrency: BACKGROUND_WALK_CONCURRENCY,
      shouldStop: () => job.cancelled,
    })
    if (job.cancelled) return
    trackCaches.delete(job.key)
    trackCaches.set(job.key, { tracks, scannedAt: Date.now(), generation: scanGeneration })
    // LRU 淘汰：超过上限丢最旧（Map 迭代序即插入序）
    while (trackCaches.size > TRACKS_CACHE_MAX) {
      const oldest = trackCaches.keys().next().value
      if (oldest === undefined) break
      trackCaches.delete(oldest)
    }
  } catch (err) {
    songloft.log.error(`曲目范围扫描失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

type ScanEntry = {
  relPath: string
  name: string
  isDir: boolean
}

type RawEntry = { name: string; isDir: boolean }

/** 读取单层目录；目录被删/无权限时按空处理（超时向上传播，见 fs-guard） */
async function readDirOnce(dirRel: string): Promise<RawEntry[] | null> {
  try {
    return await fsReadDir(dirRel ? `music://${dirRel}` : 'music://')
  } catch (err) {
    // 目录树/目录补全等启动关键路径必须让超时变成可行动的错误，
    // 而不是静默回一棵空树让用户以为曲库是空的
    if (err instanceof FsTimeoutError) throw err
    return null
  }
}

/** 异常名称不参与扫描：宿主 fs 桥按「完整路径子串含 ..」拒绝请求（实测
 *  readdir 报 path cannot contain '..'，不只校验路径段），名字里任何位置
 *  出现 .. 的目录都读不了，直接跳过。 */
function isSafeEntryName(name: string): boolean {
  return Boolean(name) && name !== '.' && !name.includes('/') && !name.includes('..')
}

/** 宿主歌曲中本模块需要的字段（由路由层从 songs 表投影） */
type HostSongLike = {
  id: number
  title: string
  artist: string
  album: string
  duration: number
  filePath: string
  fileSize?: number
  bitRate?: number
  sampleRate?: number
  coverUrl?: string
  /** 入库时间（宿主 added_at，ISO 字符串；老宿主可能缺省） */
  addedAt?: string
  /** 元数据最近更新时间（宿主 updated_at） */
  updatedAt?: string
  /** 音频文件最后修改时间（宿主未探测时省略） */
  fileModifiedAt?: string
  /** 发行年份（未知为 0） */
  year?: number
  /** 流派（未知为空串） */
  genre?: string
  /** 是否含视频画面 */
  isVideo?: boolean
  /** ISRC 编码（宿主未记录时省略） */
  isrc?: string
  /** 本地歌词文件地址（宿主未关联时省略） */
  lyricUrl?: string
  /** 远程歌词地址（宿主未关联时省略） */
  lyricRemoteUrl?: string
}

/** 单层目录读取：返回直接子项（相对路径），供目录树逐层懒加载 */
export async function listMusicDir(dirRel: string): Promise<ScanEntry[]> {
  // readdir 与排除配置并行拉取：树首屏不必串行等两次宿主往返
  const [excludes, entries] = await Promise.all([getHostScanExcludes(), readDirOnce(dirRel)])
  // 宿主排除规则匹配：exclude_paths 形如 "music/@eaDir"，首段是音乐目录名，
  // 剥掉后相对 music:// 根与 fullRel 同口径；exclude_dirs 是纯目录名黑名单。
  const out: ScanEntry[] = []
  for (const e of entries ?? []) {
    // 防止异常名称拼出 .. 路径；宿主 fs 也会做穿越校验，这里提前跳过
    if (!isSafeEntryName(e.name)) continue
    if (SKIP_DIRS.has(e.name)) continue
    const fullRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`
    if (isExcludedByHost(fullRel, excludes) || isExcludedByHost(e.name, excludes)) continue
    out.push({ relPath: e.name, name: e.name, isDir: e.isDir })
  }
  return out
}

/**
 * 并发遍历目录树；不限制目录深度，仅用已访问路径与目录数上限防环。
 * rootRel 非空时只扫描该子目录（相对路径），调用方负责保证其合法。
 * 同层目录并发 readdir（walk 并发数），整库遍历从串行的数十秒降到秒级。
 */
async function walk(
  rootRel: string,
  out: ScanEntry[],
  scope?: FolderScope,
  concurrency = WALK_CONCURRENCY,
  shouldStop?: () => boolean,
): Promise<void> {
  const visited = new Set<string>()
  const shouldVisit = (rel: string) => (scope ? folderScopeShouldTraverse(scope, rel) : true)
  const shouldInclude = (rel: string) => (scope ? folderScopeAllows(scope, rel) : true)
  // 根路径 '' 是 music:// 本身（不属于任何排除规则），必须始终可访问
  let pending: string[] = rootRel === '' || shouldVisit(rootRel) ? [rootRel] : []
  while (pending.length > 0) {
    // 批次边界检查取消标记：被取代/失效的扫描尽早退出，不浪费 fs 桥
    if (shouldStop?.()) return
    if (visited.size > MAX_DIRS) return
    const batch = pending
    pending = []
    for (let i = 0; i < batch.length; i += concurrency) {
      const slice = batch.slice(i, i + concurrency)
      const results = await Promise.all(
        slice.map(async (dirRel) => {
          if (visited.has(dirRel) || visited.size > MAX_DIRS) return []
          visited.add(dirRel)
          // 超时按空目录处理并告警，让后台扫描跳过挂死的子树继续推进；
          // 其它错误保持向上抛，由 runner 记录整次扫描失败
          let children: ScanEntry[]
          try {
            children = await listMusicDir(dirRel)
          } catch (err) {
            if (err instanceof FsTimeoutError) {
              songloft.log.warn(`目录读取超时，跳过：${dirRel || '/'}（${err.message}）`)
              return []
            }
            throw err
          }
          const collected: ScanEntry[] = []
          for (const e of children) {
            const relPath = dirRel === '' ? e.name : `${dirRel}/${e.relPath}`
            if (!shouldVisit(relPath)) continue
            // 目录条目仍需保留给重新包含的后代；文件则只收录当前规则允许的。
            if (e.isDir || shouldInclude(relPath)) collected.push({ ...e, relPath })
            if (e.isDir && !visited.has(relPath)) pending.push(relPath)
          }
          return collected
        }),
      )
      for (const items of results) out.push(...items)
    }
    // 让出 VM：宿主按请求 FIFO 派发到同一 VM，长循环必须留出空档，
    // 否则同 VM 的其它请求（bootstrap/配置读取）会排在整个扫描之后
    // （实测等待十余秒，这也是 /api/stats 拆成轻量聚合的直接原因）。
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

/** 扫描 music:// 根目录（或指定子目录），返回扁平条目清单（相对路径） */
export async function scanMusicRoot(
  rootRel = '',
  concurrency = WALK_CONCURRENCY,
  shouldStop?: () => boolean,
): Promise<ScanEntry[]> {
  const out: ScanEntry[] = []
  await walk(rootRel, out, undefined, concurrency, shouldStop)
  return out
}

type ScanResult = {
  tree: FolderNode
  tracks: LibraryTrack[]
}

/**
 * 完整扫描：构建树 + 文件清单，并与宿主 songs（按 file_path 匹配）合并。
 * hostSongs 由调用方传入（避免本模块重复拉全量）。
 *
 * music:// 根就是音乐目录本身（music_path 相对宿主 cwd），树根直接列其下的
 * 一级子目录（music、downloads 等），没有需要隐藏的「容器层」。
 */
export async function scanLibrary(
  hostSongs: HostSongLike[],
  options: { concurrency?: number; shouldStop?: () => boolean } = {},
): Promise<ScanResult> {
  const entries = await scanMusicRoot('', options.concurrency, options.shouldStop)

  const tree: FolderNode = {
    id: 'root',
    name: '音乐',
    path: 'music://',
    children: [],
  }

  const dirNodes = new Map<string, FolderNode>()
  dirNodes.set('', tree)

  for (const e of entries) {
    if (!e.isDir) continue
    const parentRel = dirParent(e.relPath)
    const parent = parentRel === '' ? tree : dirNodes.get(parentRel)
    if (!parent) continue
    const node: FolderNode = {
      id: folderId(e.relPath),
      name: e.name,
      path: `music://${e.relPath}`,
      children: [],
    }
    dirNodes.set(e.relPath, node)
    parent.children!.push(node)
  }

  const tracks = await mergeTracks(hostSongs, entries, (relPath) => {
    return dirNodes.get(dirParent(relPath))?.id ?? 'root'
  })

  // 空目录但挂在树上的叶子节点保留（前端树需要显示「待整理」这类空目录）
  return { tree, tracks }
}

/**
 * 只扫描指定子目录（含其子孙）并返回曲目清单，不构建目录树。
 * 工作台按勾选的文件夹按需调用，避免每次请求都遍历整个 music:// 根。
 */
export async function scanTracksIn(
  hostSongs: HostSongLike[],
  dirRels: string[],
  excludedRels: string[] = [],
  options: { concurrency?: number; shouldStop?: () => boolean } = {},
): Promise<LibraryTrack[]> {
  const scope = normalizeFolderScope(dirRels, excludedRels)
  const roots = topLevelIncludedRels(scope.included)
  const entries: ScanEntry[] = []
  for (const rel of roots) {
    await walk(rel, entries, scope, options.concurrency, options.shouldStop)
  }
  // 多个包含根可能在目录/文件重叠时重复；按相对路径去重后再匹配宿主元数据。
  const uniqueEntries = new Map(entries.map((entry) => [entry.relPath, entry]))
  return mergeTracks(hostSongs, [...uniqueEntries.values()], (relPath) =>
    folderId(dirParent(relPath)),
  )
}

/** 目录 id：与前端树节点 id 同口径，由相对路径派生，逐层加载时无需整棵树 */
export function folderId(relPath: string): string {
  return relPath === '' ? 'root' : `d-${relPath.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '-')}`
}

function dirParent(relPath: string): string {
  return relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : ''
}

/** 统计树内目录数（不含根）：整库扫描完成日志用 */
function countTreeFolders(node: FolderNode): number {
  let n = 0
  for (const c of node.children ?? []) {
    n += 1 + countTreeFolders(c)
  }
  return n
}

/** 宿主曲目 → 统一曲目视图：按路径匹配已入库歌曲，补齐大小/码率/时长 */
async function mergeTracks(
  hostSongs: HostSongLike[],
  entries: ScanEntry[],
  folderIdOf: (relPath: string) => string,
): Promise<LibraryTrack[]> {
  // 宿主歌曲按路径变体建索引：file_path 可能是绝对路径（宿主扫描保存的
  // filepath.Join(musicPath,...)）、相对形式（music/Album/01.mp3，首段是音乐
  // 目录名）或带 music:// 前缀。扫描条目 relPath 是音乐根相对路径（Album/01.mp3）。
  // 用 buildTrackPathVariants 生成所有等价形式，覆盖绝对/相对两种宿主实现。
  const rootAbs = await resolveMusicRoot()
  const hostByPath = new Map<string, HostSongLike>()
  for (const s of hostSongs) {
    const fp = normalizePath(s.filePath)
    const variants = buildTrackPathVariants([s.filePath], rootAbs)
    for (const v of variants) hostByPath.set(normalizePath(v), s)
    hostByPath.set(`music://${fp}`, s)
    // 兜底：音乐根解析失败（rootAbs=null）时变体集合不含「去首段」形式，
    // 而宿主相对 file_path（music/Album/a.mp3）与扫描条目（Album/a.mp3）
    // 只差首段目录名；没有这条会整库误判 orphan
    const slash = fp.indexOf('/')
    if (slash > 0) hostByPath.set(fp.slice(slash + 1), s)
  }

  const tracks: LibraryTrack[] = []
  for (const e of entries) {
    if (e.isDir) continue
    const format = formatFromFilename(e.name)
    if (!format) continue // 非音频/索引文件跳过（封面图、log 等）
    const absPath = `music://${e.relPath}`
    // file_path 首段是音乐目录名（music），music:// 根相对路径直接同形
    const host = hostByPath.get(e.relPath) ?? hostByPath.get(absPath)

    // 大小/码率优先使用宿主已探测的元数据，避免逐文件 stat 阻塞 VM；
    // 未入库文件没有这些信息，显示 --，不伪造 0。
    const duration = host
      ? `${Math.floor(host.duration / 60)}:${String(Math.floor(host.duration % 60)).padStart(2, '0')}`
      : '--:--'
    const sizeBytes = host?.fileSize ?? 0
    const size = sizeBytes > 0 ? formatBytes(sizeBytes) : '--'
    const bitrate = host?.bitRate
      ? `${Math.round(host.bitRate / 1000)} kbps${host.sampleRate ? ` · ${(host.sampleRate / 1000).toFixed(1)} kHz` : ''}`
      : '--'

    tracks.push({
      id: host ? `t-${host.id}` : `f-${e.relPath.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '-')}`,
      title: host?.title ?? e.name.replace(/\.[^.]+$/, ''),
      artist: host?.artist || '未知艺术家',
      album: host?.album || '未知专辑',
      format,
      duration,
      size,
      bitrate,
      folderId: folderIdOf(e.relPath),
      path: absPath,
      hostSongId: host?.id ?? null,
      ...(sizeBytes > 0 ? { sizeBytes } : {}),
      ...(host?.coverUrl ? { coverUrl: host.coverUrl } : {}),
      ...(host ? {} : { orphan: true }),
      // 宿主侧完整元数据：未入库文件没有这些信息，全部省略
      ...(host
        ? {
            addedAt: host.addedAt,
            updatedAt: host.updatedAt,
            ...(host.fileModifiedAt ? { fileModifiedAt: host.fileModifiedAt } : {}),
            ...(host.year ? { year: host.year } : {}),
            ...(host.genre ? { genre: host.genre } : {}),
            ...(host.isVideo ? { isVideo: true } : {}),
            ...(host.isrc ? { isrc: host.isrc } : {}),
            ...(host.lyricUrl ? { lyricUrl: host.lyricUrl } : {}),
            ...(host.lyricRemoteUrl ? { lyricRemoteUrl: host.lyricRemoteUrl } : {}),
          }
        : {}),
    })
  }
  return tracks
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
