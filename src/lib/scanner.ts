/* ============================================================
   磁盘扫描：递归 readdir(music://) 构建文件夹树 + 文件清单，
   与宿主 songs 合并出统一曲目视图
   ============================================================ */

import { resolveMusicRoot } from './music-root'
import type { FolderNode, LibraryTrack } from './types'
import { formatFromFilename } from './types'

/** 扫描深度上限：防环 / 防超深层级拖垮 VM */
const MAX_DEPTH = 6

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
  const promise = scanLibrary(hostSongs).catch((err) => {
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

/** 迭代式 BFS 逐层 readdir（每层批量 await，避免递归深度失控） */
async function walk(dirRel: string, depth: number, out: ScanEntry[]): Promise<void> {
  if (depth > MAX_DEPTH) return
  let entries: { name: string; isDir: boolean }[] = []
  try {
    entries = await songloft.fs.readdir(`music://${dirRel}`)
  } catch {
    return
  }
  for (const e of entries) {
    const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`
    out.push({ relPath: childRel, name: e.name, isDir: e.isDir })
  }
  // 目录分层推进：本层的子目录在下一轮 readdir
  const subdirs = entries
    .filter((e) => e.isDir)
    .map((e) => (dirRel === '' ? e.name : `${dirRel}/${e.name}`))
  for (const sub of subdirs) {
    await walk(sub, depth + 1, out)
  }
}

/** 扫描 music:// 根目录，返回扁平条目清单（相对路径） */
export async function scanMusicRoot(): Promise<ScanEntry[]> {
  const out: ScanEntry[] = []
  await walk('', 0, out)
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

  // 宿主歌曲按 filePath 建索引（host 侧 filePath 即绝对路径）
  const hostByPath = new Map(hostSongs.map((s) => [s.filePath, s]))

  const tracks: LibraryTrack[] = []
  for (const e of entries) {
    if (e.isDir) continue
    const format = formatFromFilename(e.name)
    if (!format) continue // 非音频/索引文件跳过（封面图、log 等）
    const parentRel = e.relPath.includes('/') ? e.relPath.slice(0, e.relPath.lastIndexOf('/')) : ''
    const folderId = dirNodes.get(parentRel)?.id ?? 'root'
    const absPath = rootAbs ? `${rootAbs}/${e.relPath}` : `music://${e.relPath}`
    const host = hostByPath.get(absPath)

    // 大小未知（fs.stat 逐文件代价高，P0 先给占位，目录同步时由宿主 probe 补）
    // duration 由宿主歌曲提供（秒 → m:ss）；未入库文件显示 --:--
    const duration = host
      ? `${Math.floor(host.duration / 60)}:${String(Math.floor(host.duration % 60)).padStart(2, '0')}`
      : '--:--'

    tracks.push({
      id: host ? `t-${host.id}` : `f-${e.relPath.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '-')}`,
      title: host?.title ?? e.name.replace(/\.[^.]+$/, ''),
      artist: host?.artist || '未知艺术家',
      album: host?.album || '未知专辑',
      format,
      duration,
      size: '--',
      bitrate: '--',
      folderId,
      path: absPath,
      hostSongId: host?.id ?? null,
      ...(host ? {} : { orphan: true }),
      ...(looksGarbled(e.name) ? { garbled: true } : {}),
    })
  }

  // 空目录但挂在树上的叶子节点保留（前端树需要显示「待整理」这类空目录）
  return { tree, tracks }
}
