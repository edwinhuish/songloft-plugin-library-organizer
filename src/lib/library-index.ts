/* ============================================================
   曲库索引：把扫描结果写成 JSON 索引文件（插件数据目录）
   子任务 index 与批量操作 /api/actions 共用本模块
   ============================================================ */

import { toLibraryRelative } from './music-root'
import type { LibraryTrack } from './types'

/** 索引文件内容（songloft.fs 读写，位于插件数据目录） */
export type LibraryIndex = {
  /** 索引生成时间（ISO） */
  generatedAt: string
  /** 曲库根目录绝对路径 */
  musicRoot: string
  /** 曲目总数 */
  trackCount: number
  tracks: Array<{
    id: string
    title: string
    artist: string
    album: string
    format: string
    /** 相对曲库根的路径 */
    path: string
    hostSongId: number | null
    orphan: boolean
  }>
}

const INDEX_FILE = 'library-index.json'

/**
 * 宿主 fs 单文件上限 10MB：索引/清单写超限会整体失败。
 * 2 空格缩进下每条曲目约 300-400B，15000 条约 5-6MB，留足余量；
 * 清单是紧凑 JSON，每条路径约 80B，50000 条约 4MB。
 * 超限截断并在结果里报告，由调用方写 warn 提醒用户缩小范围。
 */
const MAX_INDEX_TRACKS = 15_000
const MAX_MANIFEST_PATHS = 50_000

/** 现有索引（不存在或损坏时返回 null） */
export async function readLibraryIndex(): Promise<LibraryIndex | null> {
  try {
    const raw = await songloft.fs.readFile(INDEX_FILE)
    return JSON.parse(raw) as LibraryIndex
  } catch {
    return null
  }
}

/** 扫描结果 → 索引结构（path 归一为相对路径，便于索引文件可迁移） */
function toIndexTracks(tracks: LibraryTrack[], musicRoot: string): LibraryIndex['tracks'] {
  return tracks.map((t) => ({
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album,
    format: t.format,
    // 无法相对化时退回文件名，绝不把整段绝对路径写进「相对路径」字段
    path: toLibraryRelative(t.path, musicRoot || null) ?? t.path.split(/[/\\]/).pop() ?? t.path,
    hostSongId: t.hostSongId,
    orphan: t.orphan ?? false,
  }))
}

/**
 * 写出索引文件。
 * - 全量重建：直接覆盖（调用方负责先跑一次完整扫描）
 * - 增量更新：合并现有索引中仍存在、但本次扫描未覆盖到的曲目（不同时机扫描的差集）
 */
export async function writeLibraryIndex(
  musicRoot: string,
  tracks: LibraryTrack[],
  mode: '增量更新' | '全量重建',
): Promise<{ written: number; merged: number; truncated: number }> {
  let merged = 0
  let finalTracks = tracks

  if (mode === '增量更新') {
    const existing = await readLibraryIndex()
    if (existing) {
      // 以相对路径为键：与 toIndexTracks 输出同口径，避免绝对/ music:// 混用导致重复合并
      const nowKeys = new Set(
        tracks.map(
          (t) =>
            toLibraryRelative(t.path, musicRoot || null) ?? t.path.split(/[/\\]/).pop() ?? t.path,
        ),
      )
      const kept = existing.tracks.filter((t) => !nowKeys.has(t.path))
      merged = kept.length
      finalTracks = [
        ...tracks,
        ...kept.map((t): LibraryTrack => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          format: t.format as LibraryTrack['format'],
          duration: '--:--',
          size: '--',
          bitrate: '--',
          folderId: 'root',
          path: `music://${t.path}`,
          hostSongId: t.hostSongId,
          ...(t.orphan ? { orphan: true } : {}),
        })),
      ]
    }
  }

  // 增量合并后可能超出容量上限：当前批次的曲目优先保留，旧的合并条目被截断
  const truncated = Math.max(0, finalTracks.length - MAX_INDEX_TRACKS)
  if (truncated > 0) finalTracks = finalTracks.slice(0, MAX_INDEX_TRACKS)

  const index: LibraryIndex = {
    generatedAt: new Date().toISOString(),
    musicRoot,
    trackCount: finalTracks.length,
    tracks: toIndexTracks(finalTracks, musicRoot),
  }
  await songloft.fs.writeFile(INDEX_FILE, JSON.stringify(index, null, 2))
  return { written: finalTracks.length, merged, truncated }
}

/** 波形/封面缓存（index 子任务的可选项）：生成占位清单文件 */
export async function writeCacheManifest(
  tracks: LibraryTrack[],
  kind: 'waveform' | 'cover',
): Promise<{ pending: number; truncated: number }> {
  const file = kind === 'waveform' ? 'waveform-cache.json' : 'cover-cache.json'
  // 真实波形/封面提取需要逐文件跑 ffmpeg，代价高；先落一份待处理清单，
  // 宿主播放器按需取用时再生成缓存（P1 优化）
  const pending = tracks.map((t) => t.path)
  const truncated = Math.max(0, pending.length - MAX_MANIFEST_PATHS)
  const manifest = {
    generatedAt: new Date().toISOString(),
    pending: pending.slice(0, MAX_MANIFEST_PATHS),
  }
  await songloft.fs.writeFile(file, JSON.stringify(manifest))
  return { pending: manifest.pending.length, truncated }
}
