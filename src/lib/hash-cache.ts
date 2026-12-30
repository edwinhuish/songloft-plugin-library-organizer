/* ============================================================
   文件内容摘要缓存（md5）：避免每次重复检查 / 音乐洗版重复算同一文件的 hash。
   - 缓存键 = 归一化路径；记录 { size, mtime, digest }，文件大小或修改时间变即失效。
   - 落盘 songloft.storage（hashCache 键），跨会话复用。
   - 本插件移动/重命名/删除文件时同步迁移或删除对应记录；外部移动留下的
     失效记录由 prune/remove 在读写时清理（见 pruneHashCache / removeHashCache）。
   ============================================================ */

import { md5File } from './hash-digest'
import { normalizePath, statMusicFile, toAbsolutePath } from './music-root'

/** storage 里的缓存表键名（宿主 storage 只接受 [a-zA-Z0-9_-]，用 __ 分层） */
export const HASH_CACHE_KEY = 'cache__file_hash'

/** 响度测量缓存：键为文件内容 md5（与路径无关，移动/改名后仍可命中） */
export const LOUDNESS_CACHE_KEY = 'cache__loudness'

/** 单文件摘要记录：size/mtime 任一变化即视为失效 */
export type HashCacheEntry = {
  size: number
  mtime: string
  digest: string
}

type HashCacheMap = Record<string, HashCacheEntry>

async function readCache(): Promise<HashCacheMap> {
  try {
    const raw = (await songloft.storage.get(HASH_CACHE_KEY)) as HashCacheMap | null
    if (!raw || typeof raw !== 'object') return {}
    return raw
  } catch {
    return {}
  }
}

async function writeCache(cache: HashCacheMap): Promise<void> {
  try {
    await songloft.storage.set(HASH_CACHE_KEY, cache)
  } catch {
    // 缓存写失败不影响主流程
  }
}

/** 缓存键：归一化路径（绝对路径与根相对路径统一为去除多余斜杠的写法） */
function cacheKey(filePath: string): string {
  return normalizePath(filePath)
}

/** 计算并缓存 md5；命中有效缓存直接返回，文件大小/修改时间变化则重算 */
export async function md5FileCached(
  absPath: string,
  size: number,
  mtime: string | undefined,
): Promise<string | null> {
  const key = cacheKey(absPath)
  const cache = await readCache()
  const hit = cache[key]
  if (hit && hit.size === size && hit.mtime === (mtime ?? '') && hit.digest) {
    return hit.digest
  }
  const digest = await md5File(absPath)
  if (!digest) return null
  cache[key] = { size, mtime: mtime ?? '', digest }
  await writeCache(cache)
  return digest
}

/**
 * 直接写入一条摘要记录（已知内容变化后的主动刷新，如音量均衡替换文件）。
 * 调用方必须提供与后续 md5FileCached 读取一致的大小与 mtime。
 */
export async function setHashCache(
  absPath: string,
  size: number,
  mtime: string | undefined,
  digest: string,
): Promise<void> {
  const cache = await readCache()
  cache[cacheKey(absPath)] = { size, mtime: mtime ?? '', digest }
  await writeCache(cache)
}

/**
 * 歌曲文件摘要：缓存有效性以磁盘实际 stat 为准（宿主歌曲记录的
 * file_size / file_modified_at 在本插件改文件后要等扫描才刷新）。
 * 取不到 stat 时回退调用方给的歌曲记录值。
 */
export async function md5MusicFileCached(
  absPath: string,
  rootAbs: string | null,
  fallbackSize: number,
  fallbackMtime: string | undefined,
): Promise<string | null> {
  const stat = await statMusicFile(absPath, rootAbs)
  const size = stat ? stat.size : fallbackSize
  const mtime = stat ? String(stat.modTime) : fallbackMtime
  return md5FileCached(absPath, size, mtime)
}

/** 删除某条缓存记录（文件被删除时调用） */
export async function dropHashCache(absPath: string): Promise<void> {
  const key = cacheKey(absPath)
  const cache = await readCache()
  if (!(key in cache)) return
  delete cache[key]
  await writeCache(cache)
}

/** 文件被本插件移动/重命名后，把缓存键从旧路径迁到新路径（携带同一 digest 与 size/mtime） */
export async function moveHashCache(fromAbs: string, toAbs: string): Promise<void> {
  const fromKey = cacheKey(fromAbs)
  const toKey = cacheKey(toAbs)
  if (fromKey === toKey) return
  const cache = await readCache()
  const entry = cache[fromKey]
  if (!entry) return
  delete cache[fromKey]
  cache[toKey] = entry
  await writeCache(cache)
}

/**
 * 清理失效记录：传入当前仍存在的文件路径集合（归一化），不在集合中的缓存键整条删除。
 * 用于纠正「文件被外部移动/删除后缓存残留」——每轮洗版/重复检查前跑一次，
 * 以当前曲库范围内见到的路径为准（范围外的缓存也已不可信，一并不留）。
 */
export async function pruneHashCache(livePaths: Iterable<string>): Promise<void> {
  const live = new Set<string>()
  for (const p of livePaths) live.add(cacheKey(p))
  const cache = await readCache()
  let changed = false
  for (const key of Object.keys(cache)) {
    if (!live.has(key)) {
      delete cache[key]
      changed = true
    }
  }
  if (changed) await writeCache(cache)
}

/** organize 批量结果迁移缓存：把每条成功项的缓存键从旧路径迁到新路径 */
export async function moveHashCacheForOrganize(
  items: { id: number; target_path: string }[],
  results: { id: number; status: string; file_path?: string }[],
  songsById: Map<number, { file_path: string }>,
  rootAbs: string | null,
): Promise<void> {
  const resultsById = new Map(results.map((r) => [r.id, r]))
  for (const item of items) {
    const result = resultsById.get(item.id)
    if (result?.status !== 'ok') continue
    const song = songsById.get(item.id)
    if (!song) continue
    const fromAbs = toAbsolutePath(song.file_path, rootAbs)
    const toAbs = toAbsolutePath(item.target_path, rootAbs)
    await moveHashCache(fromAbs, toAbs)
  }
}

/* ============================================================
   响度测量缓存（loudnorm 第一遍的测量结果）
   - 键 = 文件内容 md5：内容不变则测得的响度不变，路径移动/改名也照样命中；
   - 记录测量时用的目标响度与峰值上限，参数变了即视为未命中（不同参数下的
     input_* 不能混用）；
   - 整表驻留内存、由 flushLoudnessCache 在子任务结束时落盘一次，
     避免每首文件都整表读改写。
   ============================================================ */

/** loudnorm 第一遍输出的输入参数（第二遍线性归一化要用） */
export type LoudnessMeasure = {
  input_i: string
  input_tp: string
  input_lra: string
  input_thresh: string
  target_offset: string
}

/** 缓存记录：附带测量参数，参数不一致时不复用 */
export type LoudnessCacheEntry = {
  lufs: number
  peak: number
  measured: LoudnessMeasure
  updatedAt: string
}

type LoudnessCacheMap = Record<string, LoudnessCacheEntry>

/** 缓存条数上限：超出时按 updatedAt 淘汰最旧记录，避免 storage 无界增长 */
const LOUDNESS_CACHE_MAX = 2000

let loudnessCache: LoudnessCacheMap | null = null
let loudnessDirty = false

async function ensureLoudnessCache(): Promise<LoudnessCacheMap> {
  if (loudnessCache) return loudnessCache
  try {
    const raw = (await songloft.storage.get(LOUDNESS_CACHE_KEY)) as LoudnessCacheMap | null
    loudnessCache = raw && typeof raw === 'object' ? raw : {}
  } catch {
    loudnessCache = {}
  }
  return loudnessCache
}

/** 按内容摘要取缓存的测量值；目标响度/峰值参数不一致时视为未命中 */
export async function getCachedLoudnessMeasure(
  digest: string,
  lufs: number,
  peak: number,
): Promise<LoudnessMeasure | null> {
  const cache = await ensureLoudnessCache()
  const entry = cache[digest]
  if (!entry || entry.lufs !== lufs || entry.peak !== peak) return null
  return entry.measured
}

/** 记录一次测量结果（只写内存，落盘由 flushLoudnessCache 完成） */
export async function putCachedLoudnessMeasure(
  digest: string,
  lufs: number,
  peak: number,
  measured: LoudnessMeasure,
): Promise<void> {
  const cache = await ensureLoudnessCache()
  cache[digest] = { lufs, peak, measured, updatedAt: new Date().toISOString() }
  loudnessDirty = true
}

/** 把响度测量缓存写回 storage（子任务结束时调一次即可；无变更时不写） */
export async function flushLoudnessCache(): Promise<void> {
  const cache = loudnessCache
  if (!cache || !loudnessDirty) return
  const keys = Object.keys(cache)
  if (keys.length > LOUDNESS_CACHE_MAX) {
    keys
      .sort((a, b) => (cache[a].updatedAt < cache[b].updatedAt ? -1 : 1))
      .slice(0, keys.length - LOUDNESS_CACHE_MAX)
      .forEach((key) => delete cache[key])
  }
  try {
    await songloft.storage.set(LOUDNESS_CACHE_KEY, cache)
    loudnessDirty = false
  } catch {
    // 缓存写失败不影响主流程
  }
}
