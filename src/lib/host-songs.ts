/* ============================================================
   宿主歌曲完整读取

   songs.list 不传 limit 时宿主默认只返回 20 首；早期实现传 10000
   又会在万首曲库静默漏掉后续歌曲。这里统一按 id 稳定排序并翻页，
   供曲库扫描、刮削、整理、重复检查等所有需要全量歌曲的流程使用。
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'
import { invalidateScanCache } from './scanner'

/** 每页 1000 首，兼顾桥接 JSON 体积与万首曲库的调用次数 */
const PAGE_SIZE = 1000
/** 防御异常宿主一直返回满页；正常曲库远低于此上限 */
const MAX_PAGES = 10_000
/** 缓存 TTL：只覆盖同一轮刷新里的重复读取（工作台按目录分批并发拉曲目，
 *  每批请求都要全量歌曲合并元数据；3 秒足够覆盖一轮并发与连续刷新）。
 *  数据库/磁盘变更走 invalidateHostSongsCache 显式失效，不依赖 TTL 兜底。 */
const CACHE_TTL_MS = 3000

type ListSongsOptions = {
  limit?: number
  offset?: number
  orderBy?: string
  order?: string
}

type SongsApiWithOrder = typeof songloft.songs & {
  list(options?: ListSongsOptions): Promise<Song[]>
}

/** 短 TTL 缓存与进行中的翻页共享 */
let cache: { songs: Song[]; fetchedAt: number } | null = null
let inFlight: Promise<Song[]> | null = null

/**
 * 拉取全部歌曲（包含远程/在线歌曲，由调用方按 type 与 file_path 过滤）。
 * 按 id 去重，避免曲库在翻页期间发生少量删除/新增时重复处理同一首。
 *
 * 短 TTL + 并发合并：同一轮里的重复调用共享一次翻页结果；
 * 返回数组浅拷贝，防止调用方原地排序/追加污染共享数组。
 * song 对象本身视为只读（全代码仅构建 Map/Set，不原地改写）；
 * 变更后由调用方调用 invalidateHostSongsCache 保证下一轮读取最新数据。
 */
export async function listAllHostSongs(): Promise<Song[]> {
  const now = Date.now()
  if (cache && now - cache.fetchedAt < CACHE_TTL_MS) return cache.songs.slice()
  if (!inFlight) {
    inFlight = readAllPages().then(
      (songs) => {
        cache = { songs, fetchedAt: Date.now() }
        inFlight = null
        return songs
      },
      (err) => {
        inFlight = null
        throw err
      },
    )
  }
  const songs = await inFlight
  return songs.slice()
}

/** 跳过缓存立即翻页：延迟删源核对等必须看到最新数据库状态的路径专用 */
export async function listAllHostSongsFresh(): Promise<Song[]> {
  cache = null
  return listAllHostSongs()
}

/** 数据库或磁盘变更后调用：下一轮全量读取重新翻页 */
export function invalidateHostSongsCache(): void {
  cache = null
  // 整库扫描结果含按 file_path 匹配的曲目视图，数据库变更后同样作废，
  // 让下一次磁盘概况请求按新数据重扫（scanner.ts invalidateScanCache）
  invalidateScanCache()
}

/** 翻页读取主体（结果写入缓存前不含拷贝，共享数组由 listAllHostSongs 拷贝出站） */
async function readAllPages(): Promise<Song[]> {
  const songsApi = songloft.songs as SongsApiWithOrder
  const out: Song[] = []
  const seen = new Set<number>()
  let offset = 0
  let previousFirstId: number | null = null

  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await songsApi.list({
      limit: PAGE_SIZE,
      offset,
      // 当前宿主支持白名单排序；老宿主不认识时会回退默认排序，仍可正常 offset。
      orderBy: 'id',
      order: 'asc',
    })
    if (!Array.isArray(batch)) throw new Error('宿主 songs.list 返回了非数组结果')
    if (batch.length === 0) return out

    const firstId = typeof batch[0]?.id === 'number' ? batch[0].id : null
    if (page > 0 && firstId !== null && firstId === previousFirstId) {
      throw new Error('宿主 songs.list 疑似忽略 offset，已停止翻页以避免重复读取')
    }
    previousFirstId = firstId

    for (const song of batch) {
      if (seen.has(song.id)) continue
      seen.add(song.id)
      out.push(song)
    }

    // 必须按宿主实际返回条数推进，而不是去重后的数量；否则重复项会改变 offset 语义。
    offset += batch.length
    if (batch.length < PAGE_SIZE) return out
  }

  throw new Error(`宿主歌曲数量超过 ${MAX_PAGES * PAGE_SIZE} 首或分页异常，已停止读取`)
}
