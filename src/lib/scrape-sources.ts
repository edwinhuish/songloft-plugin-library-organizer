/* ============================================================
   联网检索源适配器：每个公开源一个 search 函数（fetch + 结构化解析）。
   仅收录无需签名/OAuth 的公开接口；需要签名或登录的源不支持，
   由 scrape 子任务在运行日志中说明。
   ============================================================ */

export type ScrapeSearchHit = {
  title: string
  artist: string
  album: string
  coverUrl?: string
  /** 源内歌曲 id（歌词 provider 取 LRC 用） */
  sourceSongId?: string
  /** 时长（秒）；源未提供时缺省 */
  durationSec?: number
}

export type ScrapeSourceDef = {
  id: string
  name: string
  /** 宿主无该源的免签名公开接口时缺省（运行日志标注暂不支持） */
  search?: (keyword: string, timeoutMs: number) => Promise<ScrapeSearchHit[]>
}

async function fetchJson(
  url: string,
  timeoutMs: number,
  headers?: Record<string, string>,
): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: { 'X-Fetch-Timeout-Ms': String(timeoutMs), ...headers },
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/* ---------- 网易云音乐（老版公开接口，附 Referer 降低风控概率） ---------- */

type NeteaseSong = {
  id?: unknown
  name?: unknown
  duration?: unknown
  artists?: unknown
  album?: unknown
}

async function searchNetease(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
  const url = `https://music.163.com/api/search/get?s=${encodeURIComponent(keyword)}&type=1&limit=8`
  const data = await fetchJson(url, timeoutMs, { Referer: 'https://music.163.com' })
  if (!isRecord(data) || !isRecord(data.result) || !Array.isArray(data.result.songs)) return []
  return (data.result.songs as NeteaseSong[])
    .filter(isRecord)
    .map((song) => {
      const artists = Array.isArray(song.artists)
        ? song.artists
            .filter(isRecord)
            .map((a) => asString(a.name))
            .filter(Boolean)
        : []
      const album = isRecord(song.album) ? song.album : {}
      const picUrl = asString(album.picUrl)
      const durationMs = asNumber(song.duration)
      return {
        title: asString(song.name),
        artist: artists.join('/'),
        album: asString(album.name),
        ...(picUrl ? { coverUrl: picUrl } : {}),
        ...(typeof song.id === 'number' ? { sourceSongId: String(song.id) } : {}),
        ...(durationMs && durationMs > 0 ? { durationSec: Math.round(durationMs / 1000) } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/* ---------- 酷狗音乐（mobilecdn 公开搜索） ---------- */

type KugouInfo = {
  songname?: unknown
  singername?: unknown
  albumname?: unknown
  duration?: unknown
}

async function searchKugou(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
  const url = `https://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(
    keyword,
  )}&page=1&pagesize=8`
  const data = await fetchJson(url, timeoutMs)
  if (!isRecord(data) || !isRecord(data.data) || !Array.isArray(data.data.info)) return []
  return (data.data.info as KugouInfo[])
    .filter(isRecord)
    .map((item) => {
      const duration = asNumber(item.duration)
      return {
        title: asString(item.songname),
        artist: asString(item.singername),
        album: asString(item.albumname),
        ...(duration && duration > 0 ? { durationSec: duration } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/* ---------- iTunes Search API（公开、免鉴权） ---------- */

type ItunesResult = {
  trackName?: unknown
  artistName?: unknown
  collectionName?: unknown
  artworkUrl100?: unknown
  trackTimeMillis?: unknown
}

async function searchItunes(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(keyword)}&media=music&entity=song&limit=8`
  const data = await fetchJson(url, timeoutMs)
  if (!isRecord(data) || !Array.isArray(data.results)) return []
  return (data.results as ItunesResult[])
    .filter(isRecord)
    .map((item) => {
      const artwork = asString(item.artworkUrl100).replace('100x100bb', '600x600bb')
      const durationMs = asNumber(item.trackTimeMillis)
      return {
        title: asString(item.trackName),
        artist: asString(item.artistName),
        album: asString(item.collectionName),
        ...(artwork ? { coverUrl: artwork } : {}),
        ...(durationMs && durationMs > 0 ? { durationSec: Math.round(durationMs / 1000) } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/* ---------- MusicBrainz（公开 Web Service；要求自定义 UA，限速宽松使用） ---------- */

type MusicBrainzRecording = {
  title?: unknown
  length?: unknown
  'artist-credit'?: unknown
  releases?: unknown
}

async function searchMusicBrainz(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
  const url = `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(keyword)}&fmt=json&limit=8`
  const data = await fetchJson(url, timeoutMs, {
    'User-Agent': 'SongloftLibraryOrganizer/0.1 (plugin)',
    Accept: 'application/json',
  })
  if (!isRecord(data) || !Array.isArray(data.recordings)) return []
  return (data.recordings as MusicBrainzRecording[])
    .filter(isRecord)
    .map((rec) => {
      const artists = Array.isArray(rec['artist-credit'])
        ? rec['artist-credit']
            .filter(isRecord)
            .map((a) => asString(a.name))
            .filter(Boolean)
        : []
      const release =
        Array.isArray(rec.releases) && isRecord(rec.releases[0]) ? rec.releases[0] : {}
      const lengthMs = asNumber(rec.length)
      return {
        title: asString(rec.title),
        artist: artists.join('/'),
        album: asString(release.title),
        ...(lengthMs && lengthMs > 0 ? { durationSec: Math.round(lengthMs / 1000) } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/** 检索源注册表：id 与设置页 ScrapeSource 一致；顺序无关（查询顺序由任务配置决定） */
export const SCRAPE_SOURCE_DEFS: ScrapeSourceDef[] = [
  { id: 'netease', name: '网易云音乐', search: searchNetease },
  { id: 'qq', name: 'QQ音乐' }, // 网页接口需要签名参数，暂不支持
  { id: 'kugou', name: '酷狗音乐', search: searchKugou },
  { id: 'kuwo', name: '酷我音乐' }, // 接口需要 token/签名，暂不支持
  { id: 'migu', name: '咪咕音乐' }, // 接口需要登录态，暂不支持
  { id: 'itunes', name: 'iTunes', search: searchItunes },
  { id: 'spotify', name: 'Spotify' }, // 需要 OAuth 客户端凭据，暂不支持
  { id: 'musicbrainz', name: 'MusicBrainz', search: searchMusicBrainz },
]

/** 按设置名查源定义（任务设置与设置页 ScrapeSource 均以 name 关联） */
export function findSourceDef(name: string): ScrapeSourceDef | null {
  return SCRAPE_SOURCE_DEFS.find((d) => d.name === name) ?? null
}

/** 歌词 provider 专用：按网易歌曲 id 取 LRC 文本（无歌词返回 null） */
export async function fetchNeteaseLyric(songId: string, timeoutMs: number): Promise<string | null> {
  const url = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&kv=1&tv=-1`
  const data = await fetchJson(url, timeoutMs, { Referer: 'https://music.163.com' })
  if (!isRecord(data) || !isRecord(data.lrc)) return null
  const lyric = asString(data.lrc.lyric)
  return lyric.trim() !== '' ? lyric : null
}
