/* ============================================================
   音乐洗版：同曲多版本按规则择优保留，处置劣版（删除或移动）。
   纯函数 + 借助宿主 fs 的执行；删除/移动默认保守（规则无法比较时保留全部）。
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'
import { pathBasename } from './music-root'

/** 洗版设置（对应前端「音乐洗版」分组字段） */
export type SongWashSettings = {
  /** 是否启用洗版 */
  songWash: boolean
  /** 格式优先级（越靠前越优）；空数组时不按格式比较 */
  formatPriority?: string[]
  sizeRule?: string
  bitrateRule?: string
  sampleRule?: string
  nameRule?: string
  /** 劣版处置方式；缺省（或任何非「删除」值）按「移动」到 _washed 处理 */
  deleteStrategy?: string
}

/** 两个版本的比较结果：正值表示 a 优于 b */
export type WashComparison = number

/** 单次比较的维度数量；用于判断「是否真的分出胜负」 */
export const WASH_DIMENSIONS = 4

/** 格式优先级比较：无优先级表时返回 0（不可比较） */
function compareFormat(a: Song, b: Song, priority: string[]): WashComparison {
  if (priority.length === 0) return 0
  const rank = (song: Song): number => {
    const fmt = (song.format || extOf(song.file_path) || '').replace(/^\./, '').toUpperCase()
    const index = priority.indexOf(fmt)
    // 未列入优先级的格式排在末尾，彼此等序
    return index >= 0 ? index : priority.length
  }
  return rank(b) - rank(a)
}

function extOf(filePath: string): string {
  const base = pathBasename(filePath)
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1) : ''
}

/** 文件大小比较（字节）；未知大小不可比较 */
function compareSize(a: Song, b: Song, rule: string): WashComparison {
  if (rule === '不判断') return 0
  if (!a.file_size || !b.file_size || a.file_size === b.file_size) return 0
  const bigger = a.file_size > b.file_size ? 1 : -1
  // 「删除较大文件」= 保留较小 → 大者劣
  return rule === '删除较大文件' ? -bigger : bigger
}

/** 比特率比较（kbps）；未知比特率不可比较。「删除较小比特率」= 高者为优 */
function compareBitrate(a: Song, b: Song, rule: string): WashComparison {
  if (rule === '不判断') return 0
  if (!a.bit_rate || !b.bit_rate || a.bit_rate === b.bit_rate) return 0
  const bigger = a.bit_rate > b.bit_rate ? 1 : -1
  // 「删除较小比特率」= 保留较高 → 高者优
  return rule === '删除较大比特率' ? -bigger : bigger
}

/** 采样率比较（Hz）；未知采样率不可比较 */
function compareSample(a: Song, b: Song, rule: string): WashComparison {
  if (rule === '不判断') return 0
  if (!a.sample_rate || !b.sample_rate || a.sample_rate === b.sample_rate) return 0
  const bigger = a.sample_rate > b.sample_rate ? 1 : -1
  // 「删除较小采样率」= 保留较高 → 高者优
  return rule === '删除较大采样率' ? -bigger : bigger
}

/**
 * 文件名规则：比较文件名中「删除含有后缀名」类标记词的存在性。
 * 实际判断：文件名含「清洗标记」（如 (1) 副本、复制品、clean、dup）者视为劣版。
 * 这是启发式：两边都含或都不含视为平局。
 */
const WASH_NAME_MARKERS =
  /[(（【[]?\s*(副本|复制品|备份|copy|dup|clean|suffix|后缀)\s*[)）】]]?|_\d{3,}\.(flac|mp3|wav|m4a|aac|ogg|ape|wma|dsf|dff|tta|aiff?|opus|alac)$/i

function compareName(a: Song, b: Song, rule: string): WashComparison {
  if (rule === '不判断') return 0
  const aMarked = WASH_NAME_MARKERS.test(pathBasename(a.file_path))
  const bMarked = WASH_NAME_MARKERS.test(pathBasename(b.file_path))
  if (aMarked === bMarked) return 0
  if (rule === '删除含有后缀名') return aMarked ? -1 : 1
  return aMarked ? 1 : -1
}

/** 洗版保留版平局时的兜底排序键：先入库（added_at 更早）者优先，缺省时间排最后 */
function keepTieBreakKey(song: Song): string {
  return song.added_at || '9999'
}

/**
 * 对一组同曲版本按规则择优：
 * - 逐维度累加比较分（格式优先级 → 大小 → 比特率 → 采样率 → 文件名）；
 * - 总分胜出者为保留版；并列时按「已整理入库更早」兜底择一保留，其余按劣版处置
 *   （内容完全相同的重复记录不适用「整组保留」，否则整理永远撞名）；
 * - 返回劣版清单（可能为空）。
 */
export function pickLosers(
  group: Song[],
  settings: SongWashSettings,
  hashOf?: (song: Song) => string,
): { keep: Song; losers: Song[] } {
  const priority = Array.isArray(settings.formatPriority) ? settings.formatPriority : []
  const score = (song: Song): number => {
    let total = 0
    for (const other of group) {
      if (other === song) continue
      total +=
        compareFormat(song, other, priority) +
        compareSize(song, other, settings.sizeRule ?? '不判断') +
        compareBitrate(song, other, settings.bitrateRule ?? '不判断') +
        compareSample(song, other, settings.sampleRule ?? '不判断') +
        compareName(song, other, settings.nameRule ?? '不判断')
    }
    return total
  }

  const scored = group.map((song) => ({ song, score: score(song) }))
  const best = Math.max(...scored.map((item) => item.score))
  const tied = scored.filter((item) => item.score === best)
  const outranked = scored.filter((item) => item.score < best).map((item) => item.song)
  if (tied.length === 1) return { keep: tied[0].song, losers: outranked }
  // 并列：只在全部内容等价（同 hash 或同指纹）时兜底择一保留，其余按劣版处置；
  // 内容不同则整组保留不处置（保守策略，等待人工比对）
  const [keepCandidate, ...rest] = [...tied]
    .sort((a, b) => keepTieBreakKey(a.song).localeCompare(keepTieBreakKey(b.song)))
    .map((item) => item.song)
  const allEquivalent = rest.every((song) => isContentEquivalent(song, keepCandidate, hashOf))
  if (!allEquivalent) return { keep: keepCandidate, losers: [] }
  return { keep: keepCandidate, losers: [...outranked, ...rest] }
}

/** 两条记录是否为同一内容：同 hash（调用方经 settings 之外的证据补齐）或同指纹且时长接近 */
function isContentEquivalent(a: Song, b: Song, hashOf?: (song: Song) => string): boolean {
  if (hashOf) {
    const ha = hashOf(a)
    const hb = hashOf(b)
    if (ha && hb) return ha === hb
  }
  const fa = a.fingerprint?.trim()
  const fb = b.fingerprint?.trim()
  if (fa && fb && fa === fb) return withinFingerprintDuration(a, b)
  return false
}

/** 同曲分组的文本键：归一化「标题|艺术家|专辑」，与重复检查的元数据比对一致 */
export function washGroupKey(song: Song): string {
  return [song.title, song.artist, song.album].map((v) => (v ?? '').trim().toLowerCase()).join('|')
}

/** 声纹时长容差（秒）：与宿主重复检测的 duplicateDurationTolerance 口径一致 */
export const WASH_FINGERPRINT_DURATION_TOLERANCE = 30

/** 两条同指纹记录的时长是否在容差内 */
function withinFingerprintDuration(a: Song, b: Song): boolean {
  const da = a.fingerprint_duration ?? 0
  const db = b.fingerprint_duration ?? 0
  if (!da || !db) return true
  return Math.abs(da - db) <= WASH_FINGERPRINT_DURATION_TOLERANCE
}

/** 并查集：节点为歌曲下标，边为「任一依据判定为重复」 */
function makeUnionFind(size: number): {
  find: (x: number) => number
  union: (a: number, b: number) => void
} {
  const parent = Array.from({ length: size }, (_, i) => i)
  const find = (x: number): number => {
    let root = x
    while (parent[root] !== root) root = parent[root]
    let cur = x
    while (parent[cur] !== root) {
      const next = parent[cur]
      parent[cur] = root
      cur = next
    }
    return root
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  return { find, union }
}

/** 把「同键」的下标连成一组（同箱内两两相连） */
function unionByKey<K>(buckets: Map<K, number[]>, union: (a: number, b: number) => void): void {
  for (const bucket of buckets.values()) {
    for (let i = 1; i < bucket.length; i++) union(bucket[0], bucket[i])
  }
}

/**
 * 把宿主歌曲按「重复关系」分组（任意一项判定一致即为重复）：
 *  1. 文件内容 hash（内容完全相同的文件）；
 *  2. 声纹指纹（同指纹且时长容差内，视为同一录音）；
 *  3. title|artist|album 文本键（前三都未命中时的最软依据）。
 * 三条边全部并入同一并查集，连通分量即洗版组（大小 ≥ 2）。
 * 纯函数：hash/指纹需调用方提前补齐到 Song 上（见 subtasks.ts 的 washScopedSongs）。
 */
export function groupWashCandidates(songs: Song[], hashOf?: (song: Song) => string): Song[][] {
  const uf = makeUnionFind(songs.length)

  // 1) hash 边：内容字节级相同
  if (hashOf) {
    const byHash = new Map<string, number[]>()
    for (let i = 0; i < songs.length; i++) {
      const hash = hashOf(songs[i])
      if (!hash) continue
      const bucket = byHash.get(hash) ?? []
      bucket.push(i)
      byHash.set(hash, bucket)
    }
    unionByKey(byHash, uf.union)
  }

  // 2) 声纹边：同指纹 + 时长容差内
  const byFp = new Map<string, number[]>()
  for (let i = 0; i < songs.length; i++) {
    const fp = songs[i].fingerprint?.trim()
    if (!fp) continue
    const bucket = byFp.get(fp) ?? []
    bucket.push(i)
    byFp.set(fp, bucket)
  }
  for (const bucket of byFp.values()) {
    for (let i = 1; i < bucket.length; i++) {
      for (let j = 0; j < i; j++) {
        if (withinFingerprintDuration(songs[bucket[j]], songs[bucket[i]])) {
          uf.union(bucket[0], bucket[i])
          break
        }
      }
    }
  }

  // 3) 文本键边：title|artist|album 全同；空键（无任何元数据）不参与
  const byKey = new Map<string, number[]>()
  for (let i = 0; i < songs.length; i++) {
    const key = washGroupKey(songs[i])
    if (key === '||') continue
    const bucket = byKey.get(key) ?? []
    bucket.push(i)
    byKey.set(key, bucket)
  }
  unionByKey(byKey, uf.union)

  const groups = new Map<number, Song[]>()
  for (let i = 0; i < songs.length; i++) {
    const root = uf.find(i)
    const group = groups.get(root) ?? []
    group.push(songs[i])
    groups.set(root, group)
  }
  return [...groups.values()].filter((group) => group.length > 1)
}
