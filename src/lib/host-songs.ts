/* ============================================================
   宿主歌曲完整读取

   songs.list 不传 limit 时宿主默认只返回 20 首；早期实现传 10000
   又会在万首曲库静默漏掉后续歌曲。这里统一按 id 稳定排序并翻页，
   供曲库扫描、刮削、整理、重复检查等所有需要全量歌曲的流程使用。
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'

/** 每页 1000 首，兼顾桥接 JSON 体积与万首曲库的调用次数 */
const PAGE_SIZE = 1000
/** 防御异常宿主一直返回满页；正常曲库远低于此上限 */
const MAX_PAGES = 10_000

type ListSongsOptions = {
  limit?: number
  offset?: number
  orderBy?: string
  order?: string
}

type SongsApiWithOrder = typeof songloft.songs & {
  list(options?: ListSongsOptions): Promise<Song[]>
}

/**
 * 拉取全部歌曲（包含远程/在线歌曲，由调用方按 type 与 file_path 过滤）。
 * 按 id 去重，避免曲库在翻页期间发生少量删除/新增时重复处理同一首。
 */
export async function listAllHostSongs(): Promise<Song[]> {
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
