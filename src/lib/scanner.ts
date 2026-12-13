/* ============================================================
   磁盘扫描：递归 readdir(music://) 构建文件夹树 + 文件清单，
   与宿主 songs 合并出统一曲目视图
   ============================================================ */

import { joinPath, normalizePath, resolveMusicRoot, toLibraryRelative } from './music-root'
import type { FolderNode, LibraryTrack } from './types'
import { formatFromFilename } from './types'

/** 单次扫描的目录数硬上限：防宿主异常/无限目录拖垮插件 */
const MAX_DIRS = 50_000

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
}

/** 迭代遍历目录树；不限制目录深度，仅用已访问路径与目录数上限防环 */
async function walk(rootRel: string, out: ScanEntry[]): Promise<void> {
  const queue: string[] = [rootRel]
  const visited = new Set<string>()
  // 只在顶层过滤宿主内部目录：用户子目录里同名的文件夹照常扫描
  const topLevel = rootRel === ''
  while (queue.length > 0) {
    const dirRel = queue.shift()!
    if (visited.has(dirRel)) continue
    visited.add(dirRel)
    if (visited.size > MAX_DIRS) return
    let entries: { name: string; isDir: boolean }[] = []
    try {
      entries = await songloft.fs.readdir(`music://${dirRel}`)
    } catch {
      continue
    }
    for (const e of entries) {
      // 防止异常名称拼出 .. 路径；宿主 fs 也会做穿越校验，这里提前跳过
      if (!e.name || e.name === '.' || e.name === '..' || e.name.includes('/')) continue
      if (topLevel && e.isDir && SKIP_TOP_DIRS.has(e.name)) continue
      const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`
      out.push({ relPath: childRel, name: e.name, isDir: e.isDir })
      if (e.isDir) queue.push(childRel)
    }
    // 让出 VM：宿主按请求 FIFO 派发到同一 VM，长循环必须留出空档，
    // 否则设置页的配置读取会排在整个扫描之后（实测等待十余秒）。
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

/** 扫描 music:// 根目录，返回扁平条目清单（相对路径） */
export async function scanMusicRoot(): Promise<ScanEntry[]> {
  const out: ScanEntry[] = []
  await walk('', out)
  return out
}

type ScanResult = {
  tree: FolderNode
  tracks: LibraryTrack[]
}

/** 双重编码特征检测：UTF-8 字节被再次按 Latin-1 编码的典型模式 */
function looksGarbled(name: string): boolean {
  return /[ÃÂ][\u0080-\u00ff]/.test(name) || /æ|ç|å[\u0080-\u00ff]/.test(name)
}

/**
 * 完整扫描：构建树 + 文件清单，并与宿主 songs（按 file_path 匹配）合并。
 * hostSongs 由调用方传入（避免本模块重复拉全量）。
 */
export async function scanLibrary(
  hostSongs: {
    id: number
    title: string
    artist: string
    album: string
    duration: number
    filePath: string
    fileSize?: number
    bitRate?: number
    sampleRate?: number
  }[],
): Promise<ScanResult> {
  const rootAbs = await resolveMusicRoot()
  const entries = await scanMusicRoot()

  const tree: FolderNode = {
    id: 'root',
    name: rootAbs ? rootAbs.split('/').pop() || '音乐' : '音乐',
    path: rootAbs ?? 'music://',
    children: [],
  }

  // 目录节点表：relPath → FolderNode
  const dirNodes = new Map<string, FolderNode>()
  dirNodes.set('', tree)

  for (const e of entries) {
    if (!e.isDir) continue
    const parentRel = e.relPath.includes('/') ? e.relPath.slice(0, e.relPath.lastIndexOf('/')) : ''
    const parent = dirNodes.get(parentRel)
    if (!parent) continue
    const node: FolderNode = {
      id: `d-${e.relPath.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '-')}`,
      name: e.name,
      path: rootAbs ? `${rootAbs}/${e.relPath}` : `music://${e.relPath}`,
      children: [],
    }
    dirNodes.set(e.relPath, node)
    parent.children!.push(node)
  }

  // 宿主歌曲按规范化绝对路径建索引（file_path 为绝对路径，兼容旧宿主 music:// 形式）
  const hostByPath = new Map<string, (typeof hostSongs)[number]>()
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
    const parentRel = e.relPath.includes('/') ? e.relPath.slice(0, e.relPath.lastIndexOf('/')) : ''
    const folderId = dirNodes.get(parentRel)?.id ?? 'root'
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
      folderId,
      path: absPath,
      hostSongId: host?.id ?? null,
      ...(sizeBytes > 0 ? { sizeBytes } : {}),
      ...(host ? {} : { orphan: true }),
      ...(looksGarbled(e.name) ? { garbled: true } : {}),
    })
  }

  // 空目录但挂在树上的叶子节点保留（前端树需要显示「待整理」这类空目录）
  return { tree, tracks }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
