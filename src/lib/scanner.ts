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
import { getHostScanExcludes, isExcludedByHost } from './host-scan-config'
import { buildTrackPathVariants, normalizePath, resolveMusicRoot } from './music-root'
import type { FolderNode, LibraryTrack } from './types'
import { formatFromFilename } from './types'

/** 单次扫描的目录数硬上限：防宿主异常/无限目录拖垮插件 */
const MAX_DIRS = 50_000
/** walk 每批并发 readdir 的目录数；宿主 fs 桥可承受的合理并发 */
const WALK_CONCURRENCY = 32

/**
 * 宿主内部内容寻址目录（exclude_paths 同款），不属于用户曲库且子目录数上万，
 * 遍历会阻塞插件 VM。任意层级命中都跳过，不只限顶层。
 */
const SKIP_DIRS = new Set(['attachments', '.@#local'])

/**
 * 实时性要求：目录树必须反映磁盘当前状态，不做结果缓存；
 * 每次请求都重新遍历。性能靠 walk 的并发 readdir 保证。
 * 并发合并：磁盘概况（/api/stats/disk）同时被多个前端入口触发时，
 * 进行中的整库扫描直接共享，
 * 避免同一时刻多棵树并发遍历把 VM 打满。
 */
let scanInFlight: Promise<ScanResult> | null = null

export async function getOrScanLibrary(
  hostSongs: Parameters<typeof scanLibrary>[0],
): Promise<ScanResult> {
  if (scanInFlight) return scanInFlight
  const promise = (async () => {
    // 延后一个 tick 再开始扫描：请求方先排到队列，扫描在 VM 空闲时执行，
    // 让同一 VM 上排队的轻量请求先走，不被整棵目录树遍历阻塞
    await new Promise((resolve) => setTimeout(resolve, 0))
    return scanLibrary(hostSongs)
  })()
  scanInFlight = promise
  const clear = () => {
    if (scanInFlight === promise) scanInFlight = null
  }
  promise.then(clear, clear)
  return promise
}

type ScanEntry = {
  relPath: string
  name: string
  isDir: boolean
}

type RawEntry = { name: string; isDir: boolean }

/** 读取单层目录；目录被删/无权限时按空处理 */
async function readDirOnce(dirRel: string): Promise<RawEntry[] | null> {
  try {
    return await songloft.fs.readdir(dirRel ? `music://${dirRel}` : 'music://')
  } catch {
    return null
  }
}

/** 异常名称不参与扫描：防止拼出 .. 路径（宿主 fs 也会做穿越校验） */
function isSafeEntryName(name: string): boolean {
  return Boolean(name) && name !== '.' && name !== '..' && !name.includes('/')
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
async function walk(rootRel: string, out: ScanEntry[], scope?: FolderScope): Promise<void> {
  const visited = new Set<string>()
  const shouldVisit = (rel: string) => (scope ? folderScopeShouldTraverse(scope, rel) : true)
  const shouldInclude = (rel: string) => (scope ? folderScopeAllows(scope, rel) : true)
  // 根路径 '' 是 music:// 本身（不属于任何排除规则），必须始终可访问
  let pending: string[] = rootRel === '' || shouldVisit(rootRel) ? [rootRel] : []
  while (pending.length > 0) {
    if (visited.size > MAX_DIRS) return
    const batch = pending
    pending = []
    for (let i = 0; i < batch.length; i += WALK_CONCURRENCY) {
      const slice = batch.slice(i, i + WALK_CONCURRENCY)
      const results = await Promise.all(
        slice.map(async (dirRel) => {
          if (visited.has(dirRel) || visited.size > MAX_DIRS) return []
          visited.add(dirRel)
          const children = await listMusicDir(dirRel)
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
export async function scanMusicRoot(rootRel = ''): Promise<ScanEntry[]> {
  const out: ScanEntry[] = []
  await walk(rootRel, out)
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
export async function scanLibrary(hostSongs: HostSongLike[]): Promise<ScanResult> {
  const entries = await scanMusicRoot()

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
): Promise<LibraryTrack[]> {
  const scope = normalizeFolderScope(dirRels, excludedRels)
  const roots = topLevelIncludedRels(scope.included)
  const entries: ScanEntry[] = []
  for (const rel of roots) {
    await walk(rel, entries, scope)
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
