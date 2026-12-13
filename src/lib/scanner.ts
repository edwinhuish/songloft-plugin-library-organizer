/* ============================================================
   磁盘扫描：递归 readdir(music://) 构建文件夹树 + 文件清单，
   与宿主 songs 合并出统一曲目视图
   ============================================================ */

import type { HostScanExcludes } from './host-scan-config'
import { getHostScanExcludes, isExcludedByHost } from './host-scan-config'
import {
  isSafeLibraryRelative,
  joinPath,
  normalizePath,
  resolveMusicRoot,
  toLibraryRelative,
} from './music-root'
import type { FolderNode, LibraryTrack } from './types'
import { formatFromFilename } from './types'

/** 单次扫描的目录数硬上限：防宿主异常/无限目录拖垮插件 */
const MAX_DIRS = 50_000

/**
 * 目录树预读：每次列目录时顺带读一层子目录，用来判断哪些目录真的还有子目录
 * （前端据此隐藏空目录的展开箭头）。
 * 实测 800 个一级目录预读约 11ms（热缓存），上限 2000 既能覆盖常见曲库，
 * 也留出余量防止异常目录结构把首屏拖慢；超出上限的节点前端仍保守显示箭头。
 */
const PRELOAD_DIR_LIMIT = 2_000
const PRELOAD_CONCURRENCY = 16

/**
 * 音乐根下由宿主内部使用的目录，不属于用户曲库，扫描时跳过。
 * attachments 是宿主缓存封面等附件的内容寻址目录（顶层即上万个子目录），
 * 遍历它会阻塞插件 VM 数十秒，导致设置页/工作台所有接口排队超时。
 */
const SKIP_TOP_DIRS = new Set(['attachments', '.@#local'])

/**
 * 扫描结果短缓存：工作台会并发请求 tree + tracks，bootstrap 也可能紧接着扫描。
 * 合并同一时刻的扫描 Promise，并在 5 秒内复用结果，避免重复递归整个音乐树。
 * 文件操作/整理完成后调用 invalidateScanCache()。
 */
const SCAN_TTL_MS = 5_000
let scanCache: { at: number; promise: Promise<ScanResult> } | null = null

export function invalidateScanCache(): void {
  scanCache = null
}

export function getOrScanLibrary(
  hostSongs: Parameters<typeof scanLibrary>[0],
): Promise<ScanResult> {
  const now = Date.now()
  if (scanCache && now - scanCache.at < SCAN_TTL_MS) return scanCache.promise
  // 延后一个 tick 再开始扫描：请求先拿到响应，扫描在 VM 空闲时执行，
  // 避免同一 VM 上排队的设置页请求被整棵目录树遍历阻塞
  const promise = new Promise((resolve) => setTimeout(resolve, 0))
    .then(() => scanLibrary(hostSongs))
    .catch((err) => {
      // 失败不缓存，下一次请求可立即重试
      if (scanCache?.promise === promise) scanCache = null
      throw err
    })
  scanCache = { at: now, promise }
  return promise
}

type ScanEntry = {
  relPath: string
  name: string
  isDir: boolean
  /** 目录下是否还有子目录；undefined 表示未预读（目录过多时跳过） */
  hasChildren?: boolean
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
}

/** 单层目录读取：返回直接子项（相对路径），供目录树逐层懒加载 */
export async function listMusicDir(dirRel: string, preload = true): Promise<ScanEntry[]> {
  const excludes = await getHostScanExcludes()
  const entries = (await readDirOnce(dirRel)) ?? []
  // music:// 的根就是 music_path 本身，读到的条目相对路径即条目名；
  // 宿主排除路径带 "music/" 前缀，需要额外按该前缀再匹配一次
  const rootPrefix = /^music\/(.+)$/.exec((await resolveMusicRoot()) ?? '')?.[1]
  const topLevel = dirRel === ''
  const out: ScanEntry[] = []
  for (const e of entries) {
    // 防止异常名称拼出 .. 路径；宿主 fs 也会做穿越校验，这里提前跳过
    if (!isSafeEntryName(e.name)) continue
    if (topLevel && e.isDir && SKIP_TOP_DIRS.has(e.name)) continue
    if (isExcludedByHost(e.name, excludes)) continue
    if (rootPrefix && isExcludedByHost(`${rootPrefix}/${e.name}`, excludes)) continue
    out.push({ relPath: e.name, name: e.name, isDir: e.isDir })
  }
  if (preload) await preloadChildFlags(out, excludes)
  return out
}

/**
 * 预读每个子目录一层，标出它是否真的还有子目录。
 * 前端据此决定展开箭头是否显示，避免 downloads 这类空目录也挂一个点了才知为空的箭头。
 * 目录过多时只标注前 PRELOAD_DIR_LIMIT 个，其余保持 undefined（前端保守显示箭头）。
 */
async function preloadChildFlags(entries: ScanEntry[], excludes: HostScanExcludes): Promise<void> {
  const dirs = entries.filter((e) => e.isDir).slice(0, PRELOAD_DIR_LIMIT)
  for (const e of dirs) e.hasChildren = false
  // music:// 的根就是 music_path 本身，不再多套一层同名目录；
  // 宿主配置里 "music/downloads" 这类排除项要换算成相对音乐根的 "downloads"
  const rootPrefix = /^music\/(.+)$/.exec((await resolveMusicRoot()) ?? '')?.[1]
  for (let i = 0; i < dirs.length; i += PRELOAD_CONCURRENCY) {
    await Promise.all(
      dirs.slice(i, i + PRELOAD_CONCURRENCY).map(async (entry) => {
        const children = (await readDirOnce(entry.relPath)) ?? []
        entry.hasChildren = children.some((candidate) => {
          if (!candidate.isDir || !isSafeEntryName(candidate.name)) return false
          const childRel = `${entry.relPath}/${candidate.name}`
          if (isExcludedByHost(childRel, excludes)) return false
          return !(rootPrefix && isExcludedByHost(`${rootPrefix}/${childRel}`, excludes))
        })
      }),
    )
    // 让出 VM：宿主按请求 FIFO 派发到同一 VM，长循环必须留空档
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

/**
 * 迭代遍历目录树；不限制目录深度，仅用已访问路径与目录数上限防环。
 * rootRel 非空时只扫描该子目录（相对路径），调用方负责保证其合法。
 */
async function walk(rootRel: string, out: ScanEntry[]): Promise<void> {
  const queue: string[] = [rootRel]
  const visited = new Set<string>()
  // listMusicDir 返回的是相对 music:// 根的路径，递归时需补回起点前缀
  while (queue.length > 0) {
    const dirRel = queue.shift()!
    if (visited.has(dirRel)) continue
    visited.add(dirRel)
    if (visited.size > MAX_DIRS) return
    // 递归扫描本身会走到下一层，无需预读
    const children = await listMusicDir(dirRel, false)
    for (const e of children) {
      const relPath = dirRel === '' ? e.name : `${dirRel}/${e.relPath}`
      out.push({ ...e, relPath })
      if (e.isDir) queue.push(relPath)
    }
    // 让出 VM：宿主按请求 FIFO 派发到同一 VM，长循环必须留出空档，
    // 否则设置页的配置读取会排在整个扫描之后（实测等待十余秒）。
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
 */
export async function scanLibrary(hostSongs: HostSongLike[]): Promise<ScanResult> {
  const root = await resolveMusicRoot()
  const entries = await scanMusicRoot()

  const tree: FolderNode = {
    id: 'root',
    name: root ? root.split('/').pop() || '音乐' : '音乐',
    path: root ?? 'music://',
    children: [],
  }

  // 目录节点表：relPath → FolderNode
  const dirNodes = new Map<string, FolderNode>()
  dirNodes.set('', tree)

  for (const e of entries) {
    if (!e.isDir) continue
    const parent = dirNodes.get(dirParent(e.relPath))
    if (!parent) continue
    const node: FolderNode = {
      id: folderId(e.relPath),
      name: e.name,
      path: root ? `${root}/${e.relPath}` : `music://${e.relPath}`,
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
): Promise<LibraryTrack[]> {
  const entries: ScanEntry[] = []
  for (const rel of dirRels) {
    if (!isSafeLibraryRelative(rel)) continue
    entries.push(...(await scanMusicRoot(rel)))
  }
  return mergeTracks(hostSongs, entries, (relPath) => folderId(dirParent(relPath)))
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
  const rootAbs = await resolveMusicRoot()

  // 宿主歌曲按规范化绝对路径建索引（file_path 为绝对路径，兼容旧宿主 music:// 形式）
  const hostByPath = new Map<string, HostSongLike>()
  for (const s of hostSongs) {
    hostByPath.set(normalizePath(s.filePath), s)
    const rel = toLibraryRelative(s.filePath, rootAbs)
    if (rel) {
      hostByPath.set(joinPath(rootAbs ?? '', rel), s)
      hostByPath.set(`music://${rel}`, s)
    }
  }

  const tracks: LibraryTrack[] = []
  for (const e of entries) {
    if (e.isDir) continue
    const format = formatFromFilename(e.name)
    if (!format) continue // 非音频/索引文件跳过（封面图、log 等）
    const absPath = rootAbs ? `${rootAbs}/${e.relPath}` : `music://${e.relPath}`
    const host = hostByPath.get(normalizePath(absPath)) ?? hostByPath.get(`music://${e.relPath}`)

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
      ...(host ? {} : { orphan: true }),
    })
  }
  return tracks
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
