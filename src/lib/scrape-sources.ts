/* ============================================================
   联网检索源适配器：每个公开源一个 search 函数（fetch + 结构化解析）。
   免签名源直接可用；需要凭据的源（QQ Cookie / Spotify OAuth）
   在设置页配置后可用，缺凭据时按 requires 描述降级跳过。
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

/* ---------- 酷狗音乐（songsearch 公开搜索；字段含 <em> 高亮需清理） ---------- */

type KugouItem = {
  SongName?: unknown
  SingerName?: unknown
  AlbumName?: unknown
  Duration?: unknown
  Image?: unknown
  MixSongID?: unknown
}

/** 酷狗搜索命中的标题/歌手带 <em> 高亮标签，按标签切分取纯文本 */
function stripKugouHighlight(value: unknown): string {
  return asString(value)
    .replace(/<\/?em>/g, '')
    .trim()
}

async function searchKugou(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
  const url = `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(
    keyword,
  )}&page=1&pagesize=8&platform=WebFilter&format=json`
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
  // 关键词按「歌手 曲名」传入，限定 recording 与 artist 字段做 AND 匹配，避免命中同名专辑/艺人
  const parts = keyword.trim().split(/\s+/)
  const query =
    parts.length >= 2
      ? `recording:"${parts.slice(1).join(' ')}" AND artist:"${parts[0]}"`
      : `recording:"${keyword.trim()}"`
  const url = `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&fmt=json&limit=8`
  const headers = {
    'User-Agent': 'SongloftLibraryOrganizer/0.1 (plugin)',
    Accept: 'application/json',
  }
  // 官方服务端偶发 503（busy / rate limit），失败后退避重试一次以降低空结果概率
  let data = await fetchJson(url, timeoutMs, headers)
  if (data === null) {
    await new Promise((resolve) => setTimeout(resolve, 800))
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

/* ---------- QQ 音乐（musicu.fcg POST；免 Cookie 间歇风控，配 Cookie 稳定） ---------- */

type QQSong = {
  name?: unknown
  interval?: unknown
  singer?: unknown
  album?: unknown
}

async function searchQQ(
  keyword: string,
  timeoutMs: number,
  creds?: SourceCredentials,
): Promise<ScrapeSearchHit[]> {
  const body = JSON.stringify({
    comm: { ct: 19, cv: 1869 },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: { search_type: 0, query: keyword, page_num: 1, num_per_page: 8 },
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
  if (!isRecord(data) || !isRecord(data.req) || !isRecord(data.req.data)) return []
  const bodyData = isRecord(data.req.data.body) ? data.req.data.body : {}
  if (!Array.isArray(bodyData.song)) return []
  return (bodyData.song as QQSong[])
    .filter(isRecord)
    .map((song) => {
      const singers = Array.isArray(song.singer)
        ? song.singer
            .filter(isRecord)
            .map((s) => asString(s.name))
            .filter(Boolean)
        : []
      const album = isRecord(song.album) ? song.album : {}
      const albumMid = asString(album.mid)
      const interval = asNumber(song.interval)
      return {
        title: asString(song.name),
        artist: singers.join('/'),
        album: asString(album.name),
        ...(albumMid
          ? { coverUrl: `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` }
          : {}),
        ...(interval && interval > 0 ? { durationSec: interval } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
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

async function searchKuwo(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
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
    'rn=8',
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

/* ---------- 咪咕音乐（musicapp 公开搜索；免 Token，靠 ua=Ios_migu 头通过校验） ---------- */

type MiguSong = {
  name?: unknown
  singers?: unknown
  albums?: unknown
  imgItems?: unknown
  copyrightId?: unknown
  contentId?: unknown
}

/** 从咪咕图片列表取封面，优先 imgSizeType=02（中等尺寸） */
function pickMiguCover(images: unknown): string {
  if (!Array.isArray(images)) return ''
  const records = images.filter(isRecord)
  const preferred = records.find((img) => asString(img.imgSizeType) === '02')
  return asString((preferred ?? records[0])?.img)
}

async function searchMigu(keyword: string, timeoutMs: number): Promise<ScrapeSearchHit[]> {
  const searchSwitch = JSON.stringify({
    song: 1,
    album: 0,
    singer: 0,
    tagSong: 1,
    mvSong: 0,
    bestShow: 1,
  })
  const url =
    'https://c.musicapp.migu.cn/v1.0/content/search_all.do' +
    `?text=${encodeURIComponent(keyword)}&pageNo=1&pageSize=8&isCopyright=1&sort=1` +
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
  const data = await fetchJson(url, timeoutMs, headers)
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
      return {
        title: asString(item.name),
        artist: singers.join('/'),
        album: albumName,
        ...(cover ? { coverUrl: cover } : {}),
        ...(songId ? { sourceSongId: songId } : {}),
      }
    })
    .filter((hit) => hit.title !== '')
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
): Promise<ScrapeSearchHit[]> {
  if (!creds?.clientId?.trim() || !creds?.clientSecret?.trim()) return []
  const token = await fetchSpotifyToken(creds, timeoutMs)
  if (!token) return []
  const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(keyword)}&type=track&limit=8`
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
  { id: 'qq', name: 'QQ音乐', requires: ['cookie'], search: searchQQ },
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

/** 歌词 provider 专用：按网易歌曲 id 取 LRC 文本（无歌词返回 null） */
export async function fetchNeteaseLyric(songId: string, timeoutMs: number): Promise<string | null> {
  const url = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&kv=1&tv=-1`
  const data = await fetchJson(url, timeoutMs, { Referer: 'https://music.163.com' })
  if (!isRecord(data) || !isRecord(data.lrc)) return null
  const lyric = asString(data.lrc.lyric)
  return lyric.trim() !== '' ? lyric : null
}
