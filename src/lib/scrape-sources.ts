/* ============================================================
   联网检索源适配器：每个公开源一个 search 函数（fetch + 结构化解析）。
   免签名源直接可用；需要凭据的源（Spotify OAuth）在设置页配置后可用，
   缺凭据时按 requires 描述降级跳过。QQ 音乐的 Cookie 为可选项，仅用于提升稳定性。
   ============================================================ */

import type { NeteaseLyricFormat } from './types'

export type ScrapeSearchHit = {
  title: string
  artist: string
  album: string
  coverUrl?: string
  /** 源内歌曲 id（歌词 provider 取 LRC 用） */
  sourceSongId?: string
  /** 歌词直链（咪咕这类直接返回 LRC 文本的源使用） */
  lyricUrl?: string
  /** 时长（秒）；源未提供时缺省 */
  durationSec?: number
}

/** 检索源凭据（设置页配置，storage 独立键存储，key 为源 id） */
export type SourceCredentials = {
  cookie?: string
  token?: string
  clientId?: string
  clientSecret?: string
}

export type ScrapeSourceDef = {
  id: string
  name: string
  /** 需要的凭据及用途描述；无条目 = 免凭据可用 */
  requires?: string[]
  /** 宿主无该源的可用接口时缺省（运行日志标注暂不支持） */
  search?: (
    keyword: string,
    timeoutMs: number,
    creds?: SourceCredentials,
    /** 该源自有配置（结构随源而变，消费方按源 id 收窄） */
    custom?: unknown,
  ) => Promise<ScrapeSearchHit[]>
}

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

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

async function fetchPostJson(
  url: string,
  body: string,
  timeoutMs: number,
  headers?: Record<string, string>,
): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Fetch-Timeout-Ms': String(timeoutMs),
        ...headers,
      },
      body,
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

async function searchNetease(
  keyword: string,
  timeoutMs: number,
  creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  void creds
  // 搜索结果数量限制：来自设置页该源自有配置，缺省 10 并夹取到 1..50
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  const url = `https://music.163.com/api/search/get?s=${encodeURIComponent(keyword)}&type=1&limit=${limit}`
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

/* ---------- 酷狗音乐（songsearch 公开搜索；字段含 <em> 高亮需清理） ---------- */

type KugouItem = {
  SongName?: unknown
  SingerName?: unknown
  AlbumName?: unknown
  Duration?: unknown
  Image?: unknown
  MixSongID?: unknown
  FileHash?: unknown
}

/** 酷狗搜索命中的标题/歌手带 <em> 高亮标签，按标签切分取纯文本 */
function stripKugouHighlight(value: unknown): string {
  return asString(value)
    .replace(/<\/?em>/g, '')
    .trim()
}

export async function searchKugou(
  keyword: string,
  timeoutMs: number,
  _creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  // 搜索结果数量来自设置页该源自有配置，缺省 10 条（接口上限 50）
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  const url = `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(
    keyword,
  )}&page=1&pagesize=${limit}&platform=WebFilter&format=json`
  const data = await fetchJson(url, timeoutMs, { 'User-Agent': UA })
  if (!isRecord(data) || !isRecord(data.data) || !Array.isArray(data.data.lists)) return []
  return (data.data.lists as KugouItem[])
    .filter(isRecord)
    .map((item) => {
      const duration = asNumber(item.Duration)
      // 酷狗封面模板用 {size} 占位，取 480 尺寸
      const image = asString(item.Image).replace('{size}', '480')
      const songId = asString(item.MixSongID)
      return {
        title: stripKugouHighlight(item.SongName),
        artist: stripKugouHighlight(item.SingerName),
        album: stripKugouHighlight(item.AlbumName),
        ...(image ? { coverUrl: image.replace(/^http:/, 'https:') } : {}),
        ...(songId ? { sourceSongId: songId } : {}),
        ...(duration && duration > 0 ? { durationSec: duration } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/**
 * 酷狗歌词：`krcs.kugou.com/search` 需要歌曲的 FileHash 与时长才能匹配候选，
 * 因此这里先自己搜一条取这两个参数，再走 `lyrics.kugou.com/download` 取
 * base64 编码的 LRC 文本（QuickJS 无 atob，用 decodeBase64Text 手动解）。
 */
export async function fetchKugouLyric(keyword: string, timeoutMs: number): Promise<string | null> {
  const searchUrl =
    'https://songsearch.kugou.com/song_search_v2?keyword=' +
    `${encodeURIComponent(keyword)}&page=1&pagesize=1&platform=WebFilter&format=json`
  const searchData = await fetchJson(searchUrl, timeoutMs, { 'User-Agent': UA })
  if (!isRecord(searchData) || !isRecord(searchData.data)) return null
  const lists = searchData.data.lists
  if (!Array.isArray(lists) || lists.length === 0) return null
  const first = lists[0]
  if (!isRecord(first)) return null
  const hash = asString(first.FileHash)
  if (!hash) return null
  // duration 用于歌词匹配（秒），缺失时传 0 仍可命中最接近的候选
  const duration = asNumber(first.Duration) ?? 0

  const krcUrl =
    'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&' +
    `duration=${Math.round(duration)}&hash=${encodeURIComponent(hash)}`
  const krcData = await fetchJson(krcUrl, timeoutMs, { 'User-Agent': UA })
  if (!isRecord(krcData) || !Array.isArray(krcData.candidates)) return null
  const candidate = krcData.candidates[0]
  if (!isRecord(candidate)) return null
  const id = asString(candidate.id)
  const accesskey = asString(candidate.accesskey)
  if (!id || !accesskey) return null

  const dlUrl =
    'https://lyrics.kugou.com/download?ver=1&client=pc&fmt=lrc&charset=utf8' +
    `&id=${encodeURIComponent(id)}&accesskey=${encodeURIComponent(accesskey)}`
  const dlData = await fetchJson(dlUrl, timeoutMs, { 'User-Agent': UA })
  if (!isRecord(dlData)) return null
  const content = asString(dlData.content)
  if (!content) return null
  const text = decodeBase64Text(content).trim()
  return text || null
}

/* ---------- iTunes Search API（公开、免鉴权） ---------- */

type ItunesResult = {
  trackName?: unknown
  artistName?: unknown
  collectionName?: unknown
  artworkUrl100?: unknown
  trackTimeMillis?: unknown
}

async function searchItunes(
  keyword: string,
  timeoutMs: number,
  _creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  // 三项均来自设置页该源自有配置；country 影响曲库，因此必须拼在路径上
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  const rawCountry = isRecord(custom) ? asString(custom.country) : ''
  const country = /^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase() : 'US'
  const rawMedia = isRecord(custom) ? asString(custom.mediaType).trim() : ''
  const media = rawMedia || 'music'
  const url =
    `https://itunes.apple.com/${country}/search?term=${encodeURIComponent(keyword)}` +
    `&media=${encodeURIComponent(media)}&entity=song&limit=${limit}`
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

/** MusicBrainz 上次请求时间戳（毫秒），用于按「请求间隔」节流；模块级共享 */
let musicBrainzLastRequestAt = 0

async function searchMusicBrainz(
  keyword: string,
  timeoutMs: number,
  _creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  // 关键词按「歌手 曲名」传入，限定 recording 与 artist 字段做 AND 匹配，避免命中同名专辑/艺人
  const parts = keyword.trim().split(/\s+/)
  const query =
    parts.length >= 2
      ? `recording:"${parts.slice(1).join(' ')}" AND artist:"${parts[0]}"`
      : `recording:"${keyword.trim()}"`
  // 自有配置：结果数量、User Agent、请求间隔（官方限速 1 次/秒）
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  const customUa = isRecord(custom) ? asString(custom.userAgent).trim() : ''
  const rawInterval = isRecord(custom) ? asNumber(custom.requestIntervalSec) : null
  const intervalMs = Math.min(10, Math.max(0, rawInterval ?? 1)) * 1000
  // 距上次请求不足间隔时先等待，避免触发官方限流
  const wait = musicBrainzLastRequestAt + intervalMs - Date.now()
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  const url = `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&fmt=json&limit=${limit}`
  const headers = {
    'User-Agent': customUa || 'MusicTagSystem/1.0',
    Accept: 'application/json',
  }
  // 官方服务端偶发 503（busy / rate limit），失败后退避重试一次以降低空结果概率
  musicBrainzLastRequestAt = Date.now()
  let data = await fetchJson(url, timeoutMs, headers)
  if (data === null) {
    await new Promise((resolve) => setTimeout(resolve, 800))
    musicBrainzLastRequestAt = Date.now()
    data = await fetchJson(url, timeoutMs, headers)
  }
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

/* ---------- QQ 音乐（免登录可用；配 Cookie 可提升命中率与稳定性） ---------- */

type QQSong = {
  /** QQ 数字 songid；lyric 接口需要它（mid 只用于封面） */
  id?: unknown
  mid?: unknown
  name?: unknown
  interval?: unknown
  singer?: unknown
  album?: unknown
}

/** musicu 搜索 / 单曲详情共用同构字段，抽一个映射 */
function mapQQSong(song: QQSong): ScrapeSearchHit {
  const singers = Array.isArray(song.singer)
    ? song.singer
        .filter(isRecord)
        .map((s) => asString(s.name))
        .filter(Boolean)
    : []
  const album = isRecord(song.album) ? song.album : {}
  const albumMid = asString(album.mid)
  const interval = asNumber(song.interval)
  const songmid = asString(song.mid)
  return {
    title: asString(song.name),
    artist: singers.join('/'),
    album: asString(album.name),
    ...(albumMid
      ? { coverUrl: `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` }
      : {}),
    ...(songmid ? { sourceSongId: songmid } : {}),
    ...(interval && interval > 0 ? { durationSec: interval } : {}),
  }
}

/** 免登录回退链：smartbox 联想取 mid（最多 4 条）→ 单曲详情补专辑/时长
 *  musicu 桌面搜索对游客态有间歇频控（返回空列表），这条链路只读公开页面接口，无需 Cookie */
async function searchQQGuest(
  keyword: string,
  timeoutMs: number,
  limit: number,
): Promise<ScrapeSearchHit[]> {
  const headers = { Referer: 'https://y.qq.com/', 'User-Agent': UA }
  const smartUrl =
    'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg' +
    `?key=${encodeURIComponent(keyword)}&format=json&g_tk=5381&loginUin=0&hostUin=0` +
    '&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0'
  const guess = await fetchJson(smartUrl, timeoutMs, headers)
  if (!isRecord(guess) || !isRecord(guess.data) || !isRecord(guess.data.song)) return []
  const itemlist = guess.data.song.itemlist
  if (!Array.isArray(itemlist)) return []
  const mids = itemlist
    .filter(isRecord)
    .map((item) => asString(item.mid))
    .filter(Boolean)
    .slice(0, limit)
  if (mids.length === 0) return []
  const detailUrl =
    'https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg' +
    `?songmid=${encodeURIComponent(mids.join(','))}&format=json&platform=yqq&needNewCode=0`
  const detail = await fetchJson(detailUrl, timeoutMs, headers)
  if (!isRecord(detail) || !Array.isArray(detail.data)) return []
  return (detail.data as QQSong[]).map(mapQQSong).filter((hit) => hit.title !== '')
}

async function searchQQ(
  keyword: string,
  timeoutMs: number,
  creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  // 搜索结果数量限制：来自设置页该源自有配置，缺省 10 并夹取到 1..50
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  const body = JSON.stringify({
    comm: { ct: 19, cv: 1869 },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: { search_type: 0, query: keyword, page_num: 1, num_per_page: limit },
    },
  })
  const cookie = creds?.cookie?.trim()
  const headers: Record<string, string> = {
    Referer: 'https://y.qq.com/',
    'User-Agent': UA,
    ...(cookie ? { Cookie: cookie } : {}),
  }
  const data = await fetchPostJson(
    'https://u.y.qq.com/cgi-bin/musicu.fcg',
    body,
    timeoutMs,
    headers,
  )
  // body.song 在实测响应里是 { list: [...] }，历史版本是数组，两种都兼容
  const bodyData =
    isRecord(data) && isRecord(data.req) && isRecord(data.req.data) && isRecord(data.req.data.body)
      ? data.req.data.body
      : {}
  const list = Array.isArray(bodyData.song)
    ? (bodyData.song as QQSong[])
    : isRecord(bodyData.song) && Array.isArray(bodyData.song.list)
      ? (bodyData.song.list as QQSong[])
      : []
  const hits = list.map(mapQQSong).filter((hit) => hit.title !== '')
  if (hits.length > 0) return hits
  // 桌面搜索空结果（游客频控/接口变更）→ 走免登录公开接口回退
  return searchQQGuest(keyword, timeoutMs, limit)
}

/* ---------- 酷我音乐（search.kuwo.cn 老接口，免签名；响应是单引号伪 JSON） ---------- */

/** 酷我老接口返回单引号伪 JSON（Python repr 风格），逐段替换为合法 JSON 后解析 */
function parseKuwoPseudoJson(raw: string): unknown | null {
  // 剥离 `var content = ` / `(` 前缀与尾部 `;` 等 JS 包装
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  const body = raw.slice(start, end + 1).replace(/\r?\n/g, ' ')
  try {
    return JSON.parse(
      body
        // 键与值两侧的单引号 → 双引号；值内已含双引号的场景极少，解析失败则整体放弃
        .replace(/'([^'\\]*)'/g, '"$1"')
        // True/False/None 字面量（如有）
        .replace(/:\s*True\b/g, ':true')
        .replace(/:\s*False\b/g, ':false')
        .replace(/:\s*None\b/g, ':null'),
    )
  } catch {
    return null
  }
}

type KuwoSong = {
  NAME?: unknown
  SONGNAME?: unknown
  ARTIST?: unknown
  ALBUM?: unknown
  DURATION?: unknown
  MUSICRID?: unknown
  MVPIC?: unknown
  hts_MVPIC?: unknown
  web_albumpic_short?: unknown
}

/** 酷我文本字段含 HTML 实体（&nbsp; 等），做最小化解码 */
function decodeKuwoText(value: unknown): string {
  return asString(value)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
}

/**
 * 酷我封面：MVPI 类字段是「324/xx/xx/yyy.jpg」相对路径，需要拼到 img{1-4}.kuwo.cn/wmvpic；
 * 相册短图是「120/s3s94/93/211513640.jpg」，替换尺寸段即可拿大图。
 */
function buildKuwoCover(item: KuwoSong): string {
  const mvp = asString(item.hts_MVPIC) || asString(item.MVPIC)
  if (mvp) {
    if (/^https?:/.test(mvp)) return mvp.replace(/^http:/, 'https:')
    return `https://img1.kuwo.cn/wmvpic/${mvp}`
  }
  const albumShort = asString(item.web_albumpic_short)
  if (albumShort) {
    const sized = albumShort.replace(/^120\//, '500/')
    return `https://img1.kuwo.cn/star/albumcover/${sized}`
  }
  return ''
}

export async function searchKuwo(
  keyword: string,
  timeoutMs: number,
  _creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  // 搜索结果数量来自设置页该源自有配置，缺省 10 条（接口上限 50）
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  // 缺 ft/client/strategy 等参数时接口会跑到「电台/节目」库，命中与歌曲无关，必须补齐
  const query = [
    'vipver=1',
    'client=kt',
    'ft=music',
    'cluster=0',
    'strategy=2012',
    'encoding=utf8',
    'rformat=json',
    'mobi=1',
    'issubtitle=1',
    'show_copyright_off=1',
    'pn=0',
    `rn=${limit}`,
    `all=${encodeURIComponent(keyword)}`,
  ].join('&')
  const url = `https://search.kuwo.cn/r.s?${query}`
  const headers: Record<string, string> = { Referer: 'https://www.kuwo.cn/', 'User-Agent': UA }
  try {
    const res = await fetch(url, {
      headers: { 'X-Fetch-Timeout-Ms': String(timeoutMs), ...headers },
    })
    if (!res.ok) return []
    const text = await res.text()
    const data = parseKuwoPseudoJson(text)
    if (!isRecord(data) || !Array.isArray(data.abslist)) return []
    return (data.abslist as KuwoSong[])
      .filter(isRecord)
      .map((item) => {
        const musicrid = asString(item.MUSICRID)
        const cover = buildKuwoCover(item)
        const duration = asNumber(item.DURATION)
        return {
          title: decodeKuwoText(item.SONGNAME) || decodeKuwoText(item.NAME),
          artist: decodeKuwoText(item.ARTIST),
          album: decodeKuwoText(item.ALBUM),
          ...(cover ? { coverUrl: cover } : {}),
          ...(musicrid ? { sourceSongId: musicrid.replace(/^MUSIC_/, '') } : {}),
          ...(duration && duration > 0 ? { durationSec: duration } : {}),
        }
      })
      .filter((hit) => hit.title !== '')
  } catch {
    return []
  }
}

/**
 * 酷我歌词：songinfoandlrc 返回逐行 `{lineLyric, time}`（秒），
 * 这里按 LRC 规范拼成 `[mm:ss.xx]` 行，与其它源输出格式保持一致。
 */
export async function fetchKuwoLyric(rid: string, timeoutMs: number): Promise<string | null> {
  if (!rid.trim()) return null
  try {
    const res = await fetch(`https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${rid}`, {
      headers: {
        'X-Fetch-Timeout-Ms': String(timeoutMs),
        Referer: 'https://www.kuwo.cn/',
        'User-Agent': UA,
      },
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      data?: { lrclist?: { lineLyric?: unknown; time?: unknown }[] }
    }
    const list = data.data?.lrclist
    if (!Array.isArray(list) || list.length === 0) return null
    const lines = list
      .map((item) => {
        const text = asString(item.lineLyric)
        const time = asNumber(item.time)
        if (time === null || time < 0) return ''
        const minutes = Math.floor(time / 60)
        const seconds = time - minutes * 60
        const stamp = `${String(minutes).padStart(2, '0')}:${seconds.toFixed(2).padStart(5, '0')}`
        return `[${stamp}]${text}`
      })
      .filter((line) => line !== '')
    return lines.length > 0 ? lines.join('\n') : null
  } catch {
    return null
  }
}

/* ---------- 咪咕音乐（musicapp 公开搜索；免 Token，靠 ua=Ios_migu 头通过校验） ---------- */

type MiguSong = {
  name?: unknown
  singers?: unknown
  albums?: unknown
  imgItems?: unknown
  copyrightId?: unknown
  contentId?: unknown
  /** 歌词直链（返回 LRC 纯文本），无歌词时为空 */
  lyricUrl?: unknown
}

/** 从咪咕图片列表取封面，优先 imgSizeType=02（中等尺寸） */
function pickMiguCover(images: unknown): string {
  if (!Array.isArray(images)) return ''
  const records = images.filter(isRecord)
  const preferred = records.find((img) => asString(img.imgSizeType) === '02')
  return asString((preferred ?? records[0])?.img)
}

async function searchMigu(
  keyword: string,
  timeoutMs: number,
  _creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  const searchSwitch = JSON.stringify({
    song: 1,
    album: 0,
    singer: 0,
    tagSong: 1,
    mvSong: 0,
    bestShow: 1,
  })
  // 搜索结果数量来自设置页该源自有配置，缺省 10 条（接口上限 50）
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  // 该源自有「请求超时」优先于卡片基础配置的匹配超时
  const rawTimeout = isRecord(custom) ? asNumber(custom.requestTimeoutSec) : null
  const effectiveTimeoutMs =
    rawTimeout !== null && rawTimeout > 0 ? Math.round(Math.min(60, rawTimeout) * 1000) : timeoutMs
  const url =
    'https://c.musicapp.migu.cn/v1.0/content/search_all.do' +
    `?text=${encodeURIComponent(keyword)}&pageNo=1&pageSize=${limit}&isCopyright=1&sort=1` +
    `&searchSwitch=${encodeURIComponent(searchSwitch)}`
  const headers: Record<string, string> = {
    appid: 'ce',
    channel: '014X031',
    subchannel: '014X031',
    ua: 'Ios_migu',
    version: '6.8.8',
    Origin: 'https://y.migu.cn',
    Referer: 'https://y.migu.cn/app/v4/zt/2022/music/index.html',
    Accept: 'application/json, text/plain, */*',
    'User-Agent': UA,
  }
  const data = await fetchJson(url, effectiveTimeoutMs, headers)
  if (!isRecord(data) || data.code !== '000000') return []
  const songResult = isRecord(data.songResultData) ? data.songResultData : {}
  if (!Array.isArray(songResult.result)) return []
  return (songResult.result as MiguSong[])
    .filter(isRecord)
    .map((item) => {
      const singers = Array.isArray(item.singers)
        ? item.singers
            .filter(isRecord)
            .map((s) => asString(s.name))
            .filter(Boolean)
        : []
      const albums = Array.isArray(item.albums) ? item.albums.filter(isRecord) : []
      const albumName = asString(albums[0]?.name)
      const cover = pickMiguCover(item.imgItems)
      const songId = asString(item.copyrightId) || asString(item.contentId)
      const lyricUrl = asString(item.lyricUrl)
      return {
        title: asString(item.name),
        artist: singers.join('/'),
        album: albumName,
        ...(cover ? { coverUrl: cover } : {}),
        ...(songId ? { sourceSongId: songId } : {}),
        ...(lyricUrl ? { lyricUrl } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/** 咪咕歌词：按搜索返回的 lyricUrl 直接取 LRC 纯文本（无歌词返回 null） */
export async function fetchMiguLyric(lyricUrl: string, timeoutMs: number): Promise<string | null> {
  if (!lyricUrl.trim()) return null
  try {
    const res = await fetch(lyricUrl, {
      headers: { 'X-Fetch-Timeout-Ms': String(timeoutMs), Referer: 'https://y.migu.cn/' },
    })
    if (!res.ok) return null
    const text = (await res.text()).trim()
    return text || null
  } catch {
    return null
  }
}

/* ---------- Spotify（Client Credentials OAuth；凭据在设置页配置） ---------- */

let spotifyTokenCache: { token: string; expiresAt: number } | null = null

/** UTF-8 字符串 → base64（QuickJS 沙箱无 btoa/Buffer，手写字节编解码） */
function utf8ToBase64(text: string): string {
  const bytes: number[] = []
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp < 0x80) {
      bytes.push(cp)
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      const v = cp - 0x10000
      bytes.push(
        0xf0 | (v >> 18),
        0x80 | ((v >> 12) & 0x3f),
        0x80 | ((v >> 6) & 0x3f),
        0x80 | (v & 0x3f),
      )
    }
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += chars[b0 >> 2]
    out += chars[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)]
    out += b1 === undefined ? '=' : chars[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)]
    out += b2 === undefined ? '=' : chars[b2 & 0x3f]
  }
  return out
}

async function fetchSpotifyToken(
  creds: SourceCredentials,
  timeoutMs: number,
): Promise<string | null> {
  const nowMs = Date.now()
  if (spotifyTokenCache && spotifyTokenCache.expiresAt > nowMs + 60000) {
    return spotifyTokenCache.token
  }
  const basic = utf8ToBase64(`${creds.clientId}:${creds.clientSecret}`)
  try {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Fetch-Timeout-Ms': String(timeoutMs),
      },
      body: 'grant_type=client_credentials',
    })
    if (!res.ok) return null
    const data = (await res.json()) as { access_token?: unknown; expires_in?: unknown }
    const token = asString(data.access_token)
    const expiresIn = asNumber(data.expires_in) ?? 3600
    if (!token) return null
    spotifyTokenCache = { token, expiresAt: nowMs + expiresIn * 1000 }
    return token
  } catch {
    return null
  }
}

type SpotifyTrack = {
  name?: unknown
  duration_ms?: unknown
  id?: unknown
  artists?: unknown
  album?: unknown
}

async function searchSpotify(
  keyword: string,
  timeoutMs: number,
  creds?: SourceCredentials,
  custom?: unknown,
): Promise<ScrapeSearchHit[]> {
  if (!creds?.clientId?.trim() || !creds?.clientSecret?.trim()) return []
  const token = await fetchSpotifyToken(creds, timeoutMs)
  if (!token) return []
  // 搜索结果数量与市场地区来自设置页该源自有配置，缺省 10 条 / US
  const rawLimit = isRecord(custom) ? asNumber(custom.searchLimit) : null
  const limit = Math.min(50, Math.max(1, Math.round(rawLimit ?? 10)))
  const rawMarket = isRecord(custom) ? asString(custom.market).trim().toUpperCase() : ''
  const market = /^[A-Z]{2}$/.test(rawMarket) ? rawMarket : 'US'
  const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(keyword)}&type=track&limit=${limit}&market=${market}`
  const data = await fetchJson(url, timeoutMs, { Authorization: `Bearer ${token}` })
  if (!isRecord(data) || !isRecord(data.tracks) || !Array.isArray(data.tracks.items)) return []
  return (data.tracks.items as SpotifyTrack[])
    .filter(isRecord)
    .map((track) => {
      const artists = Array.isArray(track.artists)
        ? track.artists
            .filter(isRecord)
            .map((a) => asString(a.name))
            .filter(Boolean)
        : []
      const album = isRecord(track.album) ? track.album : {}
      const images = Array.isArray(album.images) ? album.images : []
      const cover = images.length > 0 && isRecord(images[0]) ? asString(images[0].url) : ''
      const durationMs = asNumber(track.duration_ms)
      return {
        title: asString(track.name),
        artist: artists.join('/'),
        album: asString(album.name),
        ...(cover ? { coverUrl: cover } : {}),
        ...(asString(track.id) ? { sourceSongId: asString(track.id) } : {}),
        ...(durationMs && durationMs > 0 ? { durationSec: Math.round(durationMs / 1000) } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
}

/** 检索源注册表：id 与设置页 ScrapeSource 一致；顺序无关（查询顺序由任务配置决定） */
export const SCRAPE_SOURCE_DEFS: ScrapeSourceDef[] = [
  { id: 'netease', name: '网易云音乐', search: searchNetease },
  { id: 'qq', name: 'QQ音乐', search: searchQQ },
  { id: 'kugou', name: '酷狗音乐', search: searchKugou },
  { id: 'kuwo', name: '酷我音乐', search: searchKuwo },
  { id: 'migu', name: '咪咕音乐', search: searchMigu },
  { id: 'itunes', name: 'iTunes', search: searchItunes },
  { id: 'spotify', name: 'Spotify', requires: ['clientId', 'clientSecret'], search: searchSpotify },
  { id: 'musicbrainz', name: 'MusicBrainz', search: searchMusicBrainz },
]

/** 按设置名查源定义（任务设置与设置页 ScrapeSource 均以 name 关联） */
export function findSourceDef(name: string): ScrapeSourceDef | null {
  return SCRAPE_SOURCE_DEFS.find((d) => d.name === name) ?? null
}

/** 按源 id 查定义（storage / 路由里的 ScrapeSource 以 id 关联） */
export function findSourceDefById(id: string): ScrapeSourceDef | null {
  return SCRAPE_SOURCE_DEFS.find((d) => d.id === id) ?? null
}

/** 歌词 provider 专用：按网易歌曲 id 取 LRC 文本（无歌词返回 null）
 *  formats 为设置页「歌词格式优先级」，按顺序取第一个有内容的；缺省仅基础歌词 */
export async function fetchNeteaseLyric(
  songId: string,
  timeoutMs: number,
  formats: readonly NeteaseLyricFormat[] = ['基础歌词'],
): Promise<string | null> {
  // lv=原词，kv=翻译（klyric），tv=罗马音（romalrc），yv=逐字（yrc）
  const url = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&kv=1&tv=-1&yv=1`
  const data = await fetchJson(url, timeoutMs, { Referer: 'https://music.163.com' })
  if (!isRecord(data)) return null
  const pickText = (key: string): string => {
    const node = data[key]
    return isRecord(node) ? asString(node.lyric).trim() : ''
  }
  const base = pickText('lrc')
  const trans = pickText('klyric')
  const roma = pickText('romalrc')
  const verbatim = pickText('yrc')
  // 按优先级取第一个可用项；基础+翻译需两者都在，取交集部分合并
  for (const format of formats) {
    if (format === '基础歌词' && base) return base
    if (format === '翻译歌词' && trans) return trans
    if (format === '基础歌词+翻译歌词' && base && trans)
      return mergeLyricWithTranslation(base, trans)
    if (format === '罗马音歌词' && roma) return roma
    if (format === '逐字歌词' && verbatim) return verbatim
  }
  // 优先级都没命中时回退基础歌词，避免明明有词却返回空
  return base || null
}

/** 歌词 provider 专用：按 QQ 歌曲 mid 取 LRC 文本（无歌词返回 null）
 *  QQ 的 lyric 接口走 musicu.fcg，返回 base64 编码的 LRC；带 Cookie 时命中率更高 */
export async function fetchQQLyric(
  songmid: string,
  timeoutMs: number,
  cookie?: string,
): Promise<string | null> {
  const body = JSON.stringify({
    comm: { ct: 24, cv: 0 },
    req: {
      module: 'music.musichallSong.PlayLyricInfo',
      method: 'GetPlayLyricInfo',
      param: { songMID: songmid, songID: 0 },
    },
  })
  const trimmed = cookie?.trim()
  const data = await fetchPostJson('https://u.y.qq.com/cgi-bin/musicu.fcg', body, timeoutMs, {
    Referer: 'https://y.qq.com/',
    'User-Agent': UA,
    ...(trimmed ? { Cookie: trimmed } : {}),
  })
  if (!isRecord(data) || !isRecord(data.req) || !isRecord(data.req.data)) return null
  const lyric = asString(data.req.data.lyric).trim()
  if (!lyric) return null
  const decoded = decodeBase64Text(lyric)
  return decoded.trim() || null
}

/** base64 → UTF-8 文本（QuickJS 无 atob/TextDecoder，手写解码） */
export function decodeBase64Text(input: string): string {
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const clean = input.replace(/[^A-Za-z0-9+/]/g, '')
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (let i = 0; i < clean.length; i++) {
    buffer = (buffer << 6) | table.indexOf(clean[i])
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  // 按 UTF-8 还原码点
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    if (byte < 0x80) {
      out += String.fromCharCode(byte)
    } else if (byte >= 0xc0 && byte < 0xe0 && i + 1 < bytes.length) {
      out += String.fromCharCode(((byte & 0x1f) << 6) | (bytes[++i] & 0x3f))
    } else if (byte >= 0xe0 && byte < 0xf0 && i + 2 < bytes.length) {
      out += String.fromCharCode(
        ((byte & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f),
      )
    } else if (byte >= 0xf0 && i + 3 < bytes.length) {
      const cp =
        ((byte & 0x07) << 18) |
        ((bytes[++i] & 0x3f) << 12) |
        ((bytes[++i] & 0x3f) << 6) |
        (bytes[++i] & 0x3f)
      out += String.fromCodePoint(cp)
    }
  }
  return out
}

/** 把翻译按时间戳合并到原始歌词下一行（同时间戳对齐；无对应翻译则跳过） */
function mergeLyricWithTranslation(base: string, trans: string): string {
  const lines = trans.split('\n')
  const map = new Map<string, string>()
  for (const line of lines) {
    const match = line.match(/^\[([\d.:]+)\](.*)$/)
    if (match && match[2].trim()) map.set(match[1], match[2].trim())
  }
  return base
    .split('\n')
    .flatMap((line) => {
      const match = line.match(/^\[([\d.:]+)\](.*)$/)
      const extra = match ? map.get(match[1]) : undefined
      return extra ? [line, `[${match?.[1]}]${extra}`] : [line]
    })
    .join('\n')
}
