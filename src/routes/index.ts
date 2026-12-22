/* ============================================================
   路由层：参数解析 + 调服务函数，薄壳不写业务
   ============================================================ */

import { jsonResponse } from '@songloft/plugin-sdk'
import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
import { verifyAcoustIdKey } from '../lib/acoustid'
import { executeActionJob, getActionCurrentRun, runBatchAction } from '../lib/actions'
import type { ActionRunPayload, BatchActionKey, RunActionRequest } from '../lib/actions'
import { enqueueRun, executeTaskJob, getCurrentRun } from '../lib/executor'
import { fsReadFile, fsWriteFile, FsTimeoutError } from '../lib/fs-guard'
import { utf8BytesToString } from '../lib/garbled'
import { invalidateHostSongsCache, listAllHostSongs } from '../lib/host-songs'
import { retryLibrarySync } from '../lib/library-sync'
import {
  clearActivityLogs,
  clearAllTaskRunLogs,
  clearTaskRunLogs,
  initLogger,
  logActivity,
  readActivityLogs,
  readTaskRuns,
} from '../lib/logger'
import { resolveMusicRoot, isSafeLibraryRelative, pathBasename } from '../lib/music-root'
import type { QueueJob } from '../lib/run-queue'
import {
  cancelQueuedJob,
  getQueueSnapshot,
  registerQueueHandler,
  requestCancelCurrentRun,
} from '../lib/run-queue'
import { folderId, getLibraryDiskScan, getScopedTracks, listMusicDir } from '../lib/scanner'
import { startScheduler } from '../lib/scheduler'
import { SCRAPE_SOURCE_DEFS, findSourceDefById } from '../lib/scrape-sources'
import {
  genId,
  getAcoustIdKey,
  getGeneralSettings,
  getLibrarySyncBatches,
  getRunHistory,
  getSongMeta,
  getSourceCredentials,
  getSourceOptionsMap,
  getSources,
  getTasks,
  setAcoustIdKey,
  setGeneralSettings,
  setSongMeta,
  setSourceOptionsMap,
  setRunHistory,
  setSourceCredentials,
  setSources,
  mutateTasks,
} from '../lib/storage'
import type { SongMeta } from '../lib/storage'
import { NETEASE_LYRIC_FORMATS, formatFromFilename } from '../lib/types'
import type {
  FolderNode,
  GeneralSettings,
  LibraryDiskStats,
  LibraryStats,
  ItunesCustomOptions,
  KugouCustomOptions,
  KuwoCustomOptions,
  MusicBrainzCustomOptions,
  MiguCustomOptions,
  NeteaseCustomOptions,
  NeteaseLyricFormat,
  QQCustomOptions,
  RunLogEntry,
  SpotifyCustomOptions,
  ScheduleSpec,
  ScheduleTask,
  ScrapeSource,
  SourceCredentials,
  SourceCredentialsMap,
  SourceOptions,
  SourceOptionsMap,
  VoiceprintSettings,
} from '../lib/types'
import { purgeWashed, scanWashed } from '../lib/washed'

/** 路由依赖（main.ts 注入探测函数与 provider 同步，避免循环依赖） */
export type RouteDeps = {
  probeFfmpegVersion: () => Promise<string>
  probeServerVersion: () => Promise<string>
  syncProviders: () => Promise<void>
}

let deps: RouteDeps = {
  probeFfmpegVersion: async () => 'unknown',
  probeServerVersion: async () => 'unknown',
  syncProviders: async () => {},
}

export function registerRoutes(d: RouteDeps): void {
  deps = d
  registerQueueHandler(async (job: QueueJob<unknown>) => {
    if (job.kind === 'action') {
      await executeActionJob(job as QueueJob<ActionRunPayload>)
      return
    }
    await executeTaskJob(job as QueueJob<Parameters<typeof executeTaskJob>[0]['payload']>)
  })
  void initLogger({
    getRetentionDays: async () => (await getGeneralSettings()).logRetentionDays,
  })
  startScheduler()
}

function parseBody(req: HTTPRequest): Record<string, unknown> {
  if (!req.body) return {}
  // SDK 约定 body 为 Uint8Array；QuickJS 无 TextDecoder，不能直接 String(bytes)
  // （那会得到 "123,34,..."）。兼容宿主直接传字符串的旧版本。
  const text = typeof req.body === 'string' ? req.body : utf8BytesToString(req.body as Uint8Array)
  return JSON.parse(text) as Record<string, unknown>
}

/** 与 parseBody 相同，但 body 非法 JSON 时返回 400（带 body 的写入类请求用它） */
function parseBodyStrict(req: HTTPRequest): Record<string, unknown> | null {
  if (!req.body) return {}
  try {
    return parseBody(req)
  } catch {
    return null
  }
}

/** req.path 与 query 的解析（SDK 只给原始串） */
function parseUrl(req: HTTPRequest): URL {
  const raw = req.path.startsWith('http')
    ? req.path
    : `http://x${req.path}${req.query ? `?${req.query}` : ''}`
  return new URL(raw)
}

/* ---------- 宿主歌曲读取 ---------- */

export type HostSong = {
  id: number
  title: string
  artist: string
  album: string
  duration: number
  filePath: string
  fileSize: number
  bitRate: number
  sampleRate: number
  /** 封面地址：宿主封面端点（/api/v1/songs/{id}/cover?v=…），无封面时为空串 */
  coverUrl: string
  /** 入库时间（宿主 added_at，ISO 字符串） */
  addedAt: string
  /** 元数据最近更新时间（宿主 updated_at） */
  updatedAt: string
  /** 音频文件最后修改时间（宿主未探测时省略） */
  fileModifiedAt?: string
  /** 发行年份（未知为 0） */
  year: number
  /** 流派（未知为空串） */
  genre: string
  /** 是否含视频画面 */
  isVideo: boolean
  /** ISRC 编码（宿主未记录为空串） */
  isrc: string
  /** 本地歌词文件地址（宿主未关联为空串） */
  lyricUrl: string
  /** 远程歌词地址（宿主未关联为空串） */
  lyricRemoteUrl: string
}

/** 拉取全部本地歌曲；完整分页由 host-songs 统一处理 */
async function fetchHostSongs(): Promise<HostSong[]> {
  const songs = await listAllHostSongs()
  const out: HostSong[] = []
  for (const s of songs) {
    if (s.type !== 'local' || !s.file_path) continue
    out.push({
      id: s.id,
      title: s.title,
      artist: s.artist ?? '',
      album: s.album ?? '',
      duration: s.duration ?? 0,
      filePath: s.file_path,
      fileSize: s.file_size ?? 0,
      bitRate: s.bit_rate ?? 0,
      sampleRate: s.sample_rate ?? 0,
      // 宿主下发的 cover_url 形如 /api/v1/songs/{id}/cover?v=<updated_at>，其
      // ?v= 由 updated_at 派生，换封面即自动换 URL。前端把它拼成带 access_token
      // 的宿主绝对地址直连（宿主鉴权中间件支持 query token），不再经插件代理转发。
      coverUrl: s.cover_url ?? '',
      addedAt: s.added_at ?? '',
      updatedAt: s.updated_at ?? '',
      ...(s.file_modified_at ? { fileModifiedAt: s.file_modified_at } : {}),
      year: s.year ?? 0,
      genre: s.genre ?? '',
      isVideo: s.is_video ?? false,
      isrc: s.isrc ?? '',
      lyricUrl: s.lyric_url ?? '',
      lyricRemoteUrl: s.lyric_remote_url ?? '',
    })
  }
  return out
}

/* ---------- 路由表基础设施（必须先于任何顶层 route(...) 调用） ----------
   jsc 字节码按源码顺序执行顶层语句：route 是函数声明会提升，但 routes
   是 const 不会提升。若有 route(...) 调用写在本定义之前，eval 字节码时
   routes 仍是 undefined，宿主报 "cannot read property 'push' of
   undefined"，runtime 启动失败，所有请求 503。 */

type RouteHandler = (req: HTTPRequest) => Promise<HTTPResponse>

const routes: { method: string; test: RegExp; handler: RouteHandler }[] = []

function route(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  handler: RouteHandler,
): void {
  const pattern = new RegExp(`^${path.replace(/:[^/]+/g, '[^/]+')}$`)
  routes.push({ method, test: pattern, handler })
}

/* ---------- 自定义封面 / 歌曲元数据更新 ---------- */

/** 宿主 songs.update 的字段类型（SDK 未导出该 interface，从方法签名反推） */
type SongUpdateFields = Parameters<typeof songloft.songs.update>[1]

/**
 * 自定义封面上传/替换：body 可以是 JSON `{ dataUrl }`（宿主桥 apiPut 会把
 * 对象 JSON 序列化），也可以是裸 data:<mime>;base64,<payload> 文本（local 模式）。
 *
 * 图片字节直接提交宿主 `PUT /api/v1/songs/{id}/tags` 的 `cover_data`：
 * 宿主会按内容哈希落盘封面、真正写进音频文件标签，并把 updated_at 刷新，
 * 歌曲 cover_url 上的 `?v=` 随之变化，浏览器缓存自然失效。插件不再保存任何
 * 图片文件，也不再维护封面代理。
 */
const MAX_COVER_BYTES = 8 * 1024 * 1024

route('PUT', '/api/covers/:id', async (req) => {
  const match = req.path.match(/^\/api\/covers\/([^/]+)$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  const song = await songloft.songs.getById(id).catch(() => null)
  if (!song) return jsonResponse({ error: 'song not found' }, 404)
  const raw =
    typeof req.body === 'string'
      ? req.body
      : req.body
        ? utf8BytesToString(req.body as Uint8Array)
        : ''
  let bodyText = raw
  // 宿主桥 apiPut 会把参数 JSON.stringify；后端先尝试按 JSON 解出 dataUrl 字段
  if (raw.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { dataUrl?: unknown }
      bodyText = typeof parsed.dataUrl === 'string' ? parsed.dataUrl : ''
    } catch {
      bodyText = ''
    }
  }
  const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
    bodyText.trim(),
  )
  if (!m) return jsonResponse({ error: '仅支持 png/jpeg/webp/gif 图片 dataURL' }, 400)
  // base64 长度近似换算原始字节数，超限拒绝
  if (Math.floor((m[2].length * 3) / 4) > MAX_COVER_BYTES) {
    return jsonResponse({ error: '封面图片不能超过 8MB' }, 413)
  }
  const res = await fetch(await hostApiUrl(`/api/v1/songs/${id}/tags`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    // cover_data 只收裸 base64，不含 data: 前缀
    body: JSON.stringify({ cover_data: m[2] }),
  })
  if (!res.ok) return jsonResponse({ error: `宿主封面写入失败（${res.status}）` }, 502)
  invalidateHostSongsCache()
  await logActivity({
    level: 'info',
    source: '曲库工作台',
    message: `替换歌曲封面「${song.title}」`,
  })
  return jsonResponse({ ok: true })
})

/** 宿主 songs.update 支持的字段中开放给前端的白名单（year/genre/isrc 宿主不开放更新） */
route('PUT', '/api/songs/:id', async (req) => {
  const match = req.path.match(/^\/api\/songs\/([^/]+)$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  const body = parseBody(req)
  const fields: SongUpdateFields = {}
  if (typeof body.title === 'string') {
    const title = body.title.trim()
    if (!title) return jsonResponse({ error: '标题不能为空' }, 400)
    fields.title = title
  }
  if (typeof body.artist === 'string') fields.artist = body.artist.trim()
  // 多艺术家：前端 tag 编辑后的字符串数组，宿主 artist 为单字符串，按 ' / ' 连接
  if (Array.isArray(body.artists)) {
    const list = body.artists
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim())
      .filter((a) => a !== '')
    fields.artist = list.join(' / ')
  }
  if (typeof body.album === 'string') fields.album = body.album.trim()
  if (typeof body.isVideo === 'boolean') fields.isVideo = body.isVideo
  if (Object.keys(fields).length === 0) return jsonResponse({ error: '没有可更新的字段' }, 400)

  const song = await songloft.songs.update(id, fields)
  invalidateHostSongsCache()
  await logActivity({
    level: 'info',
    source: '曲库工作台',
    message: `更新歌曲元数据「${song.title}」`,
    detail: Object.keys(fields).join('、'),
  })
  return jsonResponse({
    song: {
      id: song.id,
      title: song.title,
      artist: song.artist ?? '',
      album: song.album ?? '',
      isVideo: song.is_video ?? false,
      updatedAt: song.updated_at ?? '',
    },
  })
})

/* ---------- 歌词读写（API 歌词 / 歌词文件） ---------- */

/** 宿主歌词 payload（GET /api/v1/songs/{id}/lyric 返回的 LyricPayload） */
type HostLyricPayload = { lyric?: string; tlyric?: string; rlyric?: string; lxlyric?: string }

/** 带插件 token 的宿主 API URL（宿主端点只认 query 形式的 access_token） */
async function hostApiUrl(path: string): Promise<string> {
  const [host, token] = await Promise.all([
    songloft.plugin.getHostUrl(),
    songloft.plugin.getToken(),
  ])
  // 宿主 polyfill 的 URL.searchParams.set() 不回写 href，toString() 会丢参数，
  // 这里手工拼串（与 src/main.ts 的写法一致）
  const base = `${host.replace(/\/+$/, '')}${path}`
  return `${base}${base.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`
}

/** 读取宿主 API 歌词（songloft 歌词链路：DB payload / url 拉取 / 旁挂 .lrc 汇总） */
async function fetchHostLyric(id: number): Promise<HostLyricPayload> {
  const res = await fetch(await hostApiUrl(`/api/v1/songs/${id}/lyric`))
  if (!res.ok) throw new Error(`宿主歌词接口 ${res.status}`)
  return (await res.json()) as HostLyricPayload
}

/** 写回宿主 API 歌词：lyric_source=manual 标记手动编辑，扫描器不会覆盖 */
async function putHostLyric(id: number, lyric: string): Promise<string> {
  const res = await fetch(await hostApiUrl(`/api/v1/songs/${id}/lyrics`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lyric_source: 'manual', lyric }),
  })
  if (!res.ok) throw new Error(`宿主歌词保存接口 ${res.status}`)
  const data = (await res.json()) as { file_write_status?: string }
  return data.file_write_status ?? ''
}

/** 歌词文件路径：与音频同目录同名的 .lrc（宿主 sidecar 规则） */
function sidecarLyricUri(filePath: string): string | null {
  const idx = filePath.lastIndexOf('/')
  if (idx <= 0) return null
  const dir = filePath.slice(0, idx)
  const base = filePath.slice(idx + 1)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  return `music://${dir}/${stem}.lrc`
}

route('GET', '/api/songs/:id/lyric', async (req) => {
  const match = req.path.match(/^\/api\/songs\/([^/]+)\/lyric$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  const kind = new URL(`http://x${req.path}${req.query ? `?${req.query}` : ''}`).searchParams.get(
    'kind',
  )
  if (kind === 'file') {
    // 歌词文件：音频同目录同名 .lrc，经宿主 fs（music://）读取
    const song = await songloft.songs.getById(id)
    if (!song?.file_path) return jsonResponse({ error: 'not a local song' }, 404)
    const uri = sidecarLyricUri(song.file_path)
    if (!uri) return jsonResponse({ error: 'no sidecar path' }, 404)
    let content = ''
    try {
      content = await fsReadFile(uri, { encoding: 'utf8' })
    } catch (err) {
      // 超时必须向上抛成 500 的可行动错误，而不是静默回「无歌词」
      if (err instanceof FsTimeoutError) throw err
      return jsonResponse({ lyric: '', exists: false })
    }
    return jsonResponse({ lyric: content, exists: true })
  }
  // 默认 API 歌词：songloft 宿主歌词链路
  try {
    const payload = await fetchHostLyric(id)
    return jsonResponse({ lyric: payload.lyric ?? '' })
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : '歌词读取失败' }, 502)
  }
})

route('PUT', '/api/songs/:id/lyric', async (req) => {
  const match = req.path.match(/^\/api\/songs\/([^/]+)\/lyric$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  const body = parseBody(req)
  if (typeof body.lyric !== 'string') return jsonResponse({ error: '缺少歌词内容' }, 400)
  const song = await songloft.songs.getById(id).catch(() => null)
  const title = song?.title ?? `#${id}`
  const kind = new URL(`http://x${req.path}${req.query ? `?${req.query}` : ''}`).searchParams.get(
    'kind',
  )
  if (kind === 'file') {
    if (!song?.file_path) return jsonResponse({ error: 'not a local song' }, 404)
    const uri = sidecarLyricUri(song.file_path)
    if (!uri) return jsonResponse({ error: 'no sidecar path' }, 404)
    await fsWriteFile(uri, body.lyric, { encoding: 'utf8' })
  } else {
    try {
      const status = await putHostLyric(id, body.lyric)
      if (status === 'failed') return jsonResponse({ error: '歌词已入库但文件回写失败' }, 207)
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : '歌词保存失败' }, 502)
    }
  }
  invalidateHostSongsCache()
  await logActivity({
    level: 'info',
    source: '曲库工作台',
    message: `更新歌词（${kind === 'file' ? '歌词文件' : 'API 歌词'}）「${title}」`,
  })
  return jsonResponse({ ok: true })
})

/* ---------- 歌曲扩展元数据（插件 storage：宿主 songs 表未覆盖的字段） ---------- */

/** 数字字段白名单：非负整数校验，非法值丢弃 */
function sanitizeInt(value: unknown, max = 100000): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(max, Math.round(value))
}

/** 字符串字段白名单：限长防 storage 膨胀 */
function sanitizeStr(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.slice(0, maxLen)
}

/** GET /api/songs/:id/meta：返回插件侧扩展元数据（albumArtist/分类/光盘音轨等） */
route('GET', '/api/songs/:id/meta', async (req) => {
  const match = req.path.match(/^\/api\/songs\/([^/]+)\/meta$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  const meta = await getSongMeta(id)
  return jsonResponse({ meta })
})

/** PUT /api/songs/:id/meta：整体保存扩展元数据（字段白名单过滤，未知字段丢弃） */
route('PUT', '/api/songs/:id/meta', async (req) => {
  const match = req.path.match(/^\/api\/songs\/([^/]+)\/meta$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  const song = await songloft.songs.getById(id).catch(() => null)
  if (!song) return jsonResponse({ error: 'song not found' }, 404)
  const body = (parseBody(req).meta ?? {}) as Record<string, unknown>
  const next: SongMeta = {}
  if (Array.isArray(body.artists)) {
    next.artists = body.artists
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim().slice(0, 80))
      .filter((a) => a !== '')
  }
  const albumArtist = sanitizeStr(body.albumArtist, 120)
  if (albumArtist !== undefined) next.albumArtist = albumArtist
  const year = sanitizeInt(body.year, 3000)
  if (year !== undefined) next.year = year
  const genre = sanitizeStr(body.genre, 40)
  if (genre !== undefined) next.genre = genre
  const language = sanitizeStr(body.language, 20)
  if (language !== undefined) next.language = language
  const albumType = sanitizeStr(body.albumType, 20)
  if (albumType !== undefined) next.albumType = albumType
  const intro = sanitizeStr(body.intro, 4000)
  if (intro !== undefined) next.intro = intro
  const description = sanitizeStr(body.description, 4000)
  if (description !== undefined) next.description = description
  const discNumber = sanitizeInt(body.discNumber, 999)
  if (discNumber !== undefined) next.discNumber = discNumber
  const trackNumber = sanitizeInt(body.trackNumber, 9999)
  if (trackNumber !== undefined) next.trackNumber = trackNumber
  const totalTracks = sanitizeInt(body.totalTracks, 9999)
  if (totalTracks !== undefined) next.totalTracks = totalTracks
  const totalDiscs = sanitizeInt(body.totalDiscs, 999)
  if (totalDiscs !== undefined) next.totalDiscs = totalDiscs
  await setSongMeta(id, next)
  invalidateHostSongsCache()
  await logActivity({
    level: 'info',
    source: '曲库工作台',
    message: `更新歌曲扩展信息「${song.title}」`,
    detail: Object.keys(next).join('、'),
  })
  return jsonResponse({ meta: next })
})

/**
 * 音频下载：宿主文件端点需鉴权，浏览器 <a download> 无法带 Authorization 头
 * （401）。这里改用 serveFile 指令让宿主 Go 层直接按路径下发文件（支持
 * Range），不再 302 到带 access_token 的 play 地址：插件 token 有效期极长，
 * 放进 Location 会被浏览器历史、代理日志和 Referer 反复带走。
 * publicPaths 免 JWT，路径本身即下载凭据，故只允许本地歌曲。
 */
route('GET', '/api/download/:id', async (req) => {
  const match = req.path.match(/^\/api\/download\/([^/]+)$/)
  const id = match ? Number.parseInt(match[1] ?? '', 10) : NaN
  if (!Number.isFinite(id)) return jsonResponse({ error: 'bad id' }, 400)
  try {
    const song = await songloft.songs.getById(id)
    if (!song?.file_path) return jsonResponse({ error: 'not a local song' }, 404)
    return {
      statusCode: 200,
      headers: { 'Content-Disposition': 'attachment' },
      serveFile: { songId: id },
    }
  } catch {
    return jsonResponse({ error: 'not a local song' }, 404)
  }
})

/* ---------- 曲库统计聚合 ---------- */

/**
 * 轻量曲库统计：全部字段来自宿主歌曲表（一次分页读取，不碰磁盘）。
 * 整库 readdir 遍历曾把同 VM 的设置页配置请求拖到十余秒后才响应
 * （见 scanner.ts 的让出点说明），因此 /api/stats 不做任何遍历；
 * 文件夹数与未入库文件数必须遍历才能得知，由 /api/stats/disk 单独返回。
 */
export function buildLibraryStats(hostSongs: HostSong[], musicPath: string | null): LibraryStats {
  const formatCounts: Record<string, number> = {}
  const artists = new Set<string>()
  const albums = new Set<string>()
  let totalSizeBytes = 0
  for (const s of hostSongs) {
    // 格式取自文件名扩展名（跨平台分隔符）；宿主记录的异常路径不计入分布
    const format = formatFromFilename(pathBasename(s.filePath))
    if (format) formatCounts[format] = (formatCounts[format] ?? 0) + 1
    if (s.artist && s.artist !== '未知艺术家') artists.add(s.artist)
    if (s.album && s.album !== '未知专辑') albums.add(s.album)
    if (typeof s.fileSize === 'number' && Number.isFinite(s.fileSize) && s.fileSize > 0) {
      totalSizeBytes += s.fileSize
    }
  }
  return {
    trackCount: hostSongs.length,
    albumCount: albums.size,
    artistCount: artists.size,
    totalSizeBytes,
    formatCounts: formatCounts as LibraryStats['formatCounts'],
    musicPath,
  }
}

function countFolders(node: { children?: unknown[] }): number {
  let n = 0
  for (const c of node.children ?? []) {
    n += 1 + countFolders(c as { children?: unknown[] })
  }
  return n
}

/** 声纹设置白名单校验：非法值保留旧值（与其它设置项同策略） */
function normalizeVoiceprintSettings(
  raw: unknown,
  current: VoiceprintSettings,
): VoiceprintSettings {
  if (!raw || typeof raw !== 'object') return current
  const body = raw as Partial<VoiceprintSettings>
  return {
    threshold:
      typeof body.threshold === 'number' && body.threshold >= 0 && body.threshold <= 1
        ? body.threshold
        : current.threshold,
  }
}

route('GET', '/api/bootstrap', async () => {
  const [settings, sources, credentials, acoustidKey, sourceOptions] = await Promise.all([
    getGeneralSettings(),
    getSources(),
    getSourceCredentials(),
    getAcoustIdKey(),
    getSourceOptionsMap(),
  ])
  const [ffmpegVersion, serverVersion] = await Promise.all([
    deps.probeFfmpegVersion(),
    deps.probeServerVersion(),
  ])
  // 不做曲库扫描：设置页首屏只需配置与版本信息；统计由前端另行请求 /api/stats，
  // 避免冷启动全库扫描超时把 sources 一起拖死
  return jsonResponse({
    pluginVersion: pluginVersion(),
    serverVersion,
    ffmpegVersion,
    settings,
    sources,
    credentials,
    acoustidKey: acoustidKey ?? '',
    librarySync: (await getLibrarySyncBatches())
      .filter((batch) => batch.status !== 'done')
      .slice(-10)
      .reverse(),
    // 每源基础配置（超时/重试/缓存）；声纹以 'voiceprint' 为键同表
    sourceOptions,
    // 源元信息：必填凭据字段以后端注册表为权威；前端仅用本地 SCRAPE_SOURCES 目录渲染卡片外壳（id+name），清单状态仍以此响应为准
    sourceMeta: SCRAPE_SOURCE_DEFS.map((def) => ({ id: def.id, requires: def.requires ?? [] })),
  })
})

/** 曲库统计（轻量）：只聚合宿主歌曲表，响应恒快，不与磁盘遍历竞争 */
route('GET', '/api/stats', async () => {
  const hostSongs = await fetchHostSongs()
  const stats = buildLibraryStats(hostSongs, (await resolveMusicRoot()) ?? null)
  return jsonResponse({ stats })
})

/**
 * 磁盘概况：文件夹数与未入库文件数必须整库遍历才能得知。NAS 曲库上一次遍历
 * 可达数分钟，同步等待会撞宿主 30s 超时（实测 504），遍历本身还会占住宿主
 * fs 桥，把目录树懒加载的 readdir 排队到 30s——所以走「缓存 + 后台刷新 +
 * pending 首响应」（见 scanner.ts getLibraryDiskScan）：pending=true 表示
 * 后台扫描进行中，数字为空或即将刷新，前端按 pending 轮询直到落地。
 * ?refresh=1 跳过缓存 TTL 强制重扫（「重新扫描曲库」按钮）。
 */
route('GET', '/api/stats/disk', async (req) => {
  const forceRefresh = parseUrl(req).searchParams.get('refresh') === '1'
  const outcome = getLibraryDiskScan(fetchHostSongs, { forceRefresh })
  if (outcome.kind === 'pending') {
    const disk: LibraryDiskStats = { folderCount: null, orphanCount: null, pending: true }
    return jsonResponse(disk)
  }
  let orphanCount = 0
  for (const t of outcome.result.tracks) {
    if (t.orphan) orphanCount++
  }
  const disk: LibraryDiskStats = {
    folderCount: countFolders(outcome.result.tree),
    orphanCount,
    pending: outcome.kind === 'stale',
  }
  return jsonResponse(disk)
})

/**
 * 目录树按层懒加载：只 readdir 一层，前端展开哪个目录再请求哪个。
 * 完整递归遍历 music:// 需要遍历数万个目录，是全库扫描耗时的主要来源。
 * 不做 hasChildren 预读：展开无子目录的目录时前端移除展开箭头即可。
 *
 * music:// 根就是音乐目录本身；path 为空列根，否则列对应子目录。
 */
route('GET', '/api/library/dirs', async (req) => {
  const url = parseUrl(req)
  const rel = url.searchParams.get('path') ?? ''
  // 根目录（空 rel）是合法请求：isSafeLibraryRelative 只校验子路径
  if (rel !== '' && !isSafeLibraryRelative(rel)) return jsonResponse({ error: '目录路径非法' }, 400)
  const entries = await listMusicDir(rel)
  const dirs = entries
    .filter((e) => e.isDir)
    .map((e) => ({
      id: folderId(rel === '' ? e.name : `${rel}/${e.name}`),
      name: e.name,
      path: `music://${rel === '' ? e.name : `${rel}/${e.name}`}`,
      relPath: rel === '' ? e.name : `${rel}/${e.name}`,
    }))
  return jsonResponse({ dirs })
})

route('GET', '/api/library/tree', async () => {
  // 首屏只列 music:// 根（音乐目录）的一级子目录：music、downloads 等
  const dirs = (await listMusicDir('')).filter((e) => e.isDir)
  const tree: FolderNode = {
    id: 'root',
    name: '音乐',
    path: 'music://',
    children: dirs.map((e) => ({
      id: folderId(e.name),
      name: e.name,
      path: `music://${e.name}`,
      relPath: e.name,
      children: [],
    })),
  }
  return jsonResponse({ tree })
})

/** 曲目清单：只扫描请求的目录（含子目录）；未指定目录时返回空清单。
 *  大子树的一次范围遍历在 NAS 上可达分钟级，同步等待会撞宿主 30s 超时
 *  （实测 504），因此复刻 /api/stats/disk 的三态模式：结果已缓存直接回
 *  done，否则立即回 pending 并在后台扫描，前端按 pending 轮询收敛。
 *  rels 与 excluded 同样按路径段校验：宿主 fs 桥按子串拒绝 ..，
 *  一个非法段会让整批 readdir 直接失败。 */
route('GET', '/api/library/tracks', async (req) => {
  const url = parseUrl(req)
  const rels = (url.searchParams.get('dirs') ?? '')
    .split(',')
    .map((rel) => rel.trim())
    .filter((rel) => rel !== '' && isSafeLibraryRelative(rel))
  if (rels.length === 0) return jsonResponse({ status: 'done', tracks: [], total: 0 })
  const excluded = (url.searchParams.get('excludeDirs') ?? '')
    .split(',')
    .map((rel) => rel.trim())
    .filter((rel) => rel !== '' && isSafeLibraryRelative(rel))
  const outcome = getScopedTracks(fetchHostSongs, rels, excluded)
  if (outcome.kind === 'done') {
    return jsonResponse({ status: 'done', tracks: outcome.tracks, total: outcome.tracks.length })
  }
  return jsonResponse({ status: 'pending' })
})

route('GET', '/api/settings', async () => {
  return jsonResponse(await getGeneralSettings())
})

route('POST', '/api/library/sync/:id/retry', async (req) => {
  const match = req.path.match(/^\/api\/library\/sync\/([^/]+)\/retry$/)
  const id = match ? decodeURIComponent(match[1]) : ''
  if (!id) return jsonResponse({ error: '缺少同步批次 ID' }, 400)
  const batch = await retryLibrarySync(id)
  return jsonResponse({ batch })
})

route('PUT', '/api/settings', async (req) => {
  const parsed = parseBodyStrict(req)
  if (!parsed) return jsonResponse({ error: '请求体不是合法 JSON' }, 400)
  const body = parsed as Partial<GeneralSettings>
  const current = await getGeneralSettings()
  const next: GeneralSettings = {
    registerLyricsProvider:
      typeof body.registerLyricsProvider === 'boolean'
        ? body.registerLyricsProvider
        : current.registerLyricsProvider,
    registerCoversProvider:
      typeof body.registerCoversProvider === 'boolean'
        ? body.registerCoversProvider
        : current.registerCoversProvider,
    demoByDefault:
      typeof body.demoByDefault === 'boolean' ? body.demoByDefault : current.demoByDefault,
    logRetentionDays:
      typeof body.logRetentionDays === 'number' &&
      body.logRetentionDays >= 0 &&
      body.logRetentionDays <= 3650
        ? Math.round(body.logRetentionDays)
        : current.logRetentionDays,
    scrapeTimeout:
      typeof body.scrapeTimeout === 'number' && body.scrapeTimeout >= 3 && body.scrapeTimeout <= 30
        ? Math.round(body.scrapeTimeout)
        : current.scrapeTimeout,
    voiceprint: normalizeVoiceprintSettings(body.voiceprint, current.voiceprint),
  }
  await setGeneralSettings(next)
  await deps.syncProviders() // 歌词/封面 provider 开关可能变化
  await logActivity({ level: 'info', source: '系统', message: '通用设置已更新' })
  return jsonResponse(next)
})

route('GET', '/api/sources', async () => {
  return jsonResponse({ sources: await getSources() })
})

route('PUT', '/api/sources', async (req) => {
  const body = parseBody(req) as { sources?: ScrapeSource[] }
  if (!Array.isArray(body.sources)) return jsonResponse({ error: 'sources 数组缺失' }, 400)
  // 缺必需凭据的源不允许被启用（前端也会禁用开关，这里是最后一道闸）
  const credentials = await getSourceCredentials()
  const blocked = body.sources
    .filter((s) => s.enabled)
    .map((s) => {
      const def = findSourceDefById(s.id)
      const cred = credentials[s.id] ?? {}
      const missing = (def?.requires ?? []).filter((field) => {
        const value = cred[field as keyof SourceCredentials]
        return typeof value !== 'string' || value.trim() === ''
      })
      return { id: s.id, name: s.name, missing }
    })
    .filter((item) => item.missing.length > 0)
  if (blocked.length > 0) {
    return jsonResponse({ error: '缺少必需凭据，无法启用这些检索源', blocked }, 400)
  }
  await setSources(body.sources)
  await logActivity({
    level: 'info',
    source: '系统',
    message: '检索源配置已更新',
    detail:
      body.sources
        .filter((s) => s.enabled)
        .map((s) => s.name)
        .join('、') || '全部停用',
  })
  return jsonResponse({ sources: body.sources })
})

/* ---------- 检索源凭据（QQ Cookie / Spotify OAuth） ---------- */

/** 白名单：只允许已知源的已知凭据字段，杜绝任意键写入 */
const CREDENTIAL_FIELDS: Record<string, readonly string[]> = {
  qq: ['cookie'],
  spotify: ['clientId', 'clientSecret'],
}

function sanitizeCredentials(body: Record<string, unknown>): SourceCredentialsMap {
  const out: SourceCredentialsMap = {}
  if (typeof body !== 'object' || body === null) return out
  for (const [sourceId, fields] of Object.entries(CREDENTIAL_FIELDS)) {
    const raw = body[sourceId]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const cred: SourceCredentials = {}
    let hasAny = false
    for (const field of fields) {
      const value = (raw as Record<string, unknown>)[field]
      if (typeof value === 'string' && value.trim() !== '') {
        cred[field as keyof SourceCredentials] = value.trim()
        hasAny = true
      }
    }
    if (hasAny) out[sourceId] = cred
  }
  return out
}

route('GET', '/api/credentials', async () => {
  return jsonResponse({ credentials: await getSourceCredentials() })
})

route('PUT', '/api/credentials', async (req) => {
  const body = parseBody(req) as { credentials?: Record<string, unknown> }
  if (!body.credentials || typeof body.credentials !== 'object') {
    return jsonResponse({ error: 'credentials 对象缺失' }, 400)
  }
  const next = sanitizeCredentials(body.credentials)
  await setSourceCredentials(next)
  await logActivity({ level: 'info', source: '系统', message: '检索源凭据已更新' })
  return jsonResponse({ credentials: next })
})

/** AcoustID client key（声纹反查用；单独一个键，与检索源凭据分开） */
route('PUT', '/api/acoustid-key', async (req) => {
  const body = parseBody(req) as { key?: unknown }
  const key = typeof body.key === 'string' ? body.key.trim() : ''
  await setAcoustIdKey(key)
  await logActivity({
    level: 'info',
    source: '系统',
    message: key ? 'AcoustID API key 已更新' : 'AcoustID API key 已清空',
  })
  return jsonResponse({ key })
})

/** AcoustID key 连通性测试：草稿 key 优先，探一次看服务端是否接受 */
route('POST', '/api/acoustid-key/test', async (req) => {
  const body = parseBody(req) as { key?: unknown }
  const key =
    typeof body.key === 'string' ? body.key.trim() : (((await getAcoustIdKey()) ?? '') as string)
  const timeoutMs = Math.round((await getGeneralSettings()).scrapeTimeout * 1000)
  const startedAt = Date.now()
  const result = await verifyAcoustIdKey(key, timeoutMs)
  await logActivity({
    level: result.ok ? 'info' : 'warn',
    source: '系统',
    message: result.ok ? 'AcoustID 密钥测试通过' : `AcoustID 密钥测试失败：${result.message}`,
  })
  return jsonResponse({ ...result, elapsedMs: Date.now() - startedAt })
})

/** 每源基础配置（超时/重试/缓存）；声纹以 'voiceprint' 为键共用同一张表 */
route('PUT', '/api/source-options', async (req) => {
  const body = parseBody(req) as { options?: Record<string, unknown> }
  if (!body.options || typeof body.options !== 'object') {
    return jsonResponse({ error: 'options 对象缺失' }, 400)
  }
  const next: SourceOptionsMap = {}
  for (const [id, raw] of Object.entries(body.options)) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const entryOptions: SourceOptions = {}
    if (typeof item.timeoutSec === 'number' && item.timeoutSec > 0) {
      // 上限 300 秒：再长也已超出用户可接受的单次等待
      entryOptions.timeoutSec = Math.min(300, Math.round(item.timeoutSec))
    }
    if (typeof item.retries === 'number' && item.retries >= 0) {
      entryOptions.retries = Math.min(5, Math.floor(item.retries))
    }
    if (typeof item.cache === 'boolean') entryOptions.cache = item.cache
    // 该源自有配置：按源 id 走各自的字段白名单，未知字段丢弃
    if (item.custom && typeof item.custom === 'object') {
      const rawCustom = item.custom as Record<string, unknown>
      const searchLimit =
        typeof rawCustom.searchLimit === 'number' && rawCustom.searchLimit > 0
          ? Math.min(50, Math.round(rawCustom.searchLimit))
          : undefined
      if (id === 'netease') {
        const custom: NeteaseCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        if (Array.isArray(rawCustom.lyricFormats)) {
          const valid = rawCustom.lyricFormats.filter(
            (f): f is NeteaseLyricFormat =>
              typeof f === 'string' && (NETEASE_LYRIC_FORMATS as readonly string[]).includes(f),
          )
          // 空数组视为「未配置」，回退默认基础歌词
          if (valid.length > 0) custom.lyricFormats = valid
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'qq') {
        const custom: QQCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        if (typeof rawCustom.lyricEnabled === 'boolean') {
          custom.lyricEnabled = rawCustom.lyricEnabled
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'spotify') {
        const custom: SpotifyCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        // 市场代码按 ISO 3166-1 alpha-2 收口，非法值丢弃
        const market =
          typeof rawCustom.market === 'string' ? rawCustom.market.trim().toUpperCase() : ''
        if (/^[A-Z]{2}$/.test(market)) custom.market = market
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'musicbrainz') {
        const custom: MusicBrainzCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        const userAgent = typeof rawCustom.userAgent === 'string' ? rawCustom.userAgent.trim() : ''
        if (userAgent) custom.userAgent = userAgent.slice(0, 200)
        if (typeof rawCustom.requestIntervalSec === 'number' && rawCustom.requestIntervalSec >= 0) {
          // 官方限速 1 次/秒，允许配置但夹到 0..10 秒避免滥用
          custom.requestIntervalSec = Math.min(10, Math.round(rawCustom.requestIntervalSec))
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'migu') {
        const custom: MiguCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        if (typeof rawCustom.requestTimeoutSec === 'number' && rawCustom.requestTimeoutSec > 0) {
          // 与基础配置的匹配超时同样夹到 1..60 秒
          custom.requestTimeoutSec = Math.min(60, Math.round(rawCustom.requestTimeoutSec))
        }
        if (typeof rawCustom.lyricEnabled === 'boolean') {
          custom.lyricEnabled = rawCustom.lyricEnabled
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'kuwo') {
        const custom: KuwoCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        if (typeof rawCustom.lyricEnabled === 'boolean') {
          custom.lyricEnabled = rawCustom.lyricEnabled
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'kugou') {
        const custom: KugouCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        if (typeof rawCustom.lyricEnabled === 'boolean') {
          custom.lyricEnabled = rawCustom.lyricEnabled
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      } else if (id === 'itunes') {
        const custom: ItunesCustomOptions = {}
        if (searchLimit !== undefined) custom.searchLimit = searchLimit
        if (typeof rawCustom.country === 'string' && /^[A-Za-z]{2}$/.test(rawCustom.country)) {
          custom.country = rawCustom.country.toUpperCase()
        }
        if (typeof rawCustom.mediaType === 'string') {
          // 媒体类型是 URL 参数，限制为字母/数字，避免拼接出意外查询串
          const media = rawCustom.mediaType.trim()
          if (/^[A-Za-z]{1,20}$/.test(media)) custom.mediaType = media.toLowerCase()
        }
        if (Object.keys(custom).length > 0) entryOptions.custom = custom
      }
    }
    next[id] = entryOptions
  }
  await setSourceOptionsMap(next)
  return jsonResponse({ options: next })
})

/** 连通性测试统一用的探针关键词（中文曲目覆盖广，各源都能命中） */
const TEST_KEYWORD = '周杰伦 东风破'

/**
 * 单源连通性测试：用「当前输入框里的草稿凭据」（不传则用已存凭据）真实请求一次。
 * 让用户在保存前就能确认 Cookie / OAuth 是否有效，不必等任务跑完看日志。
 */
route('POST', '/api/credentials/test', async (req) => {
  const body = parseBody(req) as {
    sourceId?: unknown
    credentials?: Record<string, unknown>
    keyword?: unknown
  }
  const sourceId = typeof body.sourceId === 'string' ? body.sourceId : ''
  const def = findSourceDefById(sourceId)
  if (!def) return jsonResponse({ error: '未知检索源' }, 400)
  if (!def.search) return jsonResponse({ error: '该源暂无可用检索接口' }, 400)

  const keyword =
    typeof body.keyword === 'string' && body.keyword.trim() ? body.keyword.trim() : TEST_KEYWORD
  // 草稿凭据优先：只接受白名单字段，其余丢弃
  const draft = body.credentials
  const creds =
    draft && typeof draft === 'object'
      ? (sanitizeCredentials({ [sourceId]: draft })[sourceId] ?? {})
      : ((await getSourceCredentials())[sourceId] ?? {})

  const requires = def.requires ?? []
  const missing = requires.filter((field) => {
    const value = creds[field as keyof SourceCredentials]
    return typeof value !== 'string' || value.trim() === ''
  })
  if (missing.length === requires.length && requires.length > 0) {
    return jsonResponse({ ok: false, reason: 'missing-credentials', missing })
  }

  const timeoutMs = Math.round((await getGeneralSettings()).scrapeTimeout * 1000)
  const startedAt = Date.now()
  try {
    const hits = await def.search(keyword, timeoutMs, creds)
    const elapsedMs = Date.now() - startedAt
    const first = hits[0]
    // 需凭据的源返回空，通常是凭据失效/被风控，措辞要能指向排查方向
    const emptyHint =
      requires.length > 0
        ? '请求已发出但无结果，凭据可能已失效或被风控拦截'
        : '请求成功但无命中结果，可能是网络被拦截或接口变更'
    return jsonResponse({
      ok: hits.length > 0,
      keyword,
      count: hits.length,
      elapsedMs,
      sample: first ? { title: first.title, artist: first.artist, album: first.album } : null,
      ...(hits.length === 0 ? { reason: 'error', message: emptyHint } : {}),
    })
  } catch (err) {
    return jsonResponse({
      ok: false,
      reason: 'error',
      keyword,
      elapsedMs: Date.now() - startedAt,
      message: err instanceof Error ? err.message : String(err),
    })
  }
})

/* ---------- 任务 CRUD（P1） ---------- */

/** 校验并归一化任务体（POST/PUT 共用）；非法字段回退默认或拒绝 */
function sanitizeTaskBody(body: Record<string, unknown>): Partial<ScheduleTask> {
  const out: Partial<ScheduleTask> = {}
  if (typeof body.name === 'string' && body.name.trim()) out.name = body.name.trim().slice(0, 60)
  if (typeof body.enabled === 'boolean') out.enabled = body.enabled
  if (typeof body.demo === 'boolean') out.demo = body.demo
  if (typeof body.directory === 'string') out.directory = body.directory
  if (Array.isArray(body.subtasks)) out.subtasks = body.subtasks as ScheduleTask['subtasks']
  if (Array.isArray(body.subtaskOrder))
    out.subtaskOrder = body.subtaskOrder as ScheduleTask['subtaskOrder']
  if (body.subtaskSettings && typeof body.subtaskSettings === 'object') {
    out.subtaskSettings = body.subtaskSettings as ScheduleTask['subtaskSettings']
  }
  if (body.subtaskFlags && typeof body.subtaskFlags === 'object') {
    // 子任务运行开关只保留出错停止：演练模式已提升为任务级 demo，旧数据遗留的 flags.demo 在此剥离
    const flags: ScheduleTask['subtaskFlags'] = {}
    for (const [type, flag] of Object.entries(
      body.subtaskFlags as Record<string, { stopOnError?: unknown; demo?: unknown }>,
    )) {
      flags[type as ScheduleTask['subtasks'][number]] = {
        stopOnError: flag?.stopOnError === true,
      }
    }
    out.subtaskFlags = flags
  }
  if (body.schedule && typeof body.schedule === 'object') {
    const spec = body.schedule as Partial<ScheduleSpec> & { kind?: string }
    if (spec.kind === 'interval' && typeof spec.every === 'number' && spec.every >= 1) {
      out.schedule = { kind: 'interval', every: Math.round(spec.every), unit: spec.unit ?? 'hour' }
    } else if (spec.kind === 'daily' && typeof spec.time === 'string') {
      out.schedule = { kind: 'daily', time: spec.time }
    } else if (
      spec.kind === 'weekly' &&
      Array.isArray(spec.weekdays) &&
      typeof spec.time === 'string'
    ) {
      out.schedule = { kind: 'weekly', weekdays: spec.weekdays, time: spec.time }
    } else if (
      spec.kind === 'monthly' &&
      Array.isArray(spec.days) &&
      typeof spec.time === 'string'
    ) {
      out.schedule = { kind: 'monthly', days: spec.days, time: spec.time }
    } else if (spec.kind === 'once' && typeof spec.datetime === 'string') {
      out.schedule = { kind: 'once', datetime: spec.datetime }
    }
  }
  return out
}

function taskIdFromPath(path: string): string | null {
  const m = /\/api\/tasks\/([^/]+)(\/.*)?$/.exec(path)
  return m ? decodeURIComponent(m[1]) : null
}

route('GET', '/api/tasks', async () => {
  const tasks = await getTasks()
  const current = getCurrentRun()
  return jsonResponse({ tasks, current, enabledCount: tasks.filter((t) => t.enabled).length })
})

route('POST', '/api/tasks', async (req) => {
  const body = parseBody(req)
  const patch = sanitizeTaskBody(body)
  if (!patch.name) return jsonResponse({ error: '任务名称必填' }, 400)
  const task: ScheduleTask = {
    id: genId('task'),
    name: patch.name,
    enabled: patch.enabled ?? false,
    directory: patch.directory ?? '',
    demo: patch.demo ?? false,
    subtasks: patch.subtasks ?? [],
    subtaskOrder: patch.subtaskOrder ?? patch.subtasks ?? [],
    ...(patch.subtaskSettings ? { subtaskSettings: patch.subtaskSettings } : {}),
    ...(patch.subtaskFlags ? { subtaskFlags: patch.subtaskFlags } : {}),
    schedule: patch.schedule ?? { kind: 'daily', time: '02:00' },
    lastRunAt: null,
  }
  // 任务增删改都是读改写：走 storage 的串行链，避免与调度器/执行器的状态回写互相覆盖
  await mutateTasks((tasks) => {
    tasks.push(task)
  })
  await logActivity({
    level: 'info',
    source: '刮削任务',
    runId: `task-create:${task.id}:${Date.now()}`,
    groupId: `task:${task.id}`,
    groupLabel: task.name,
    action: 'create',
    taskId: task.id,
    message: `创建任务「${task.name}」`,
  })
  return jsonResponse({ task }, 201)
})

// 必须注册在 /api/tasks/:id 之前：:id 的正则 [^/]+ 会把 "current" 当任务 id 截获
route('GET', '/api/queue', async () => {
  return jsonResponse(getQueueSnapshot())
})

// 取消运行：body.queueId 命中等待项 → 直接出队；否则若指定/当前运行执行中 → 打取消标记
route('POST', '/api/queue/cancel', async (req) => {
  let body: Record<string, unknown> = {}
  try {
    body = parseBody(req)
  } catch {
    body = {}
  }
  const queueId = typeof body.queueId === 'string' ? body.queueId : null
  const runId = typeof body.runId === 'string' ? body.runId : null
  if (!queueId && !runId) return jsonResponse({ error: 'queueId or runId required' }, 400)
  const current = getCurrentRun()
  if (runId && (!current || current.runId !== runId)) {
    return jsonResponse({ error: 'run not active' }, 404)
  }
  if (queueId && cancelQueuedJob(queueId)) {
    return jsonResponse({ cancelled: 'queued' })
  }
  if (!current) return jsonResponse({ error: 'run not active' }, 404)
  if (queueId && queueId !== current.queueId) {
    return jsonResponse({ error: 'queue item not found' }, 404)
  }
  if (runId && runId !== current.runId) return jsonResponse({ error: 'run not active' }, 404)
  if (queueId && !runId && current.queueId !== queueId) {
    return jsonResponse({ error: 'queue item not found' }, 404)
  }
  if (requestCancelCurrentRun()) return jsonResponse({ cancelled: 'current' })
  return jsonResponse({ error: 'run not active' }, 404)
})

route('GET', '/api/tasks/current', async () => {
  const current = getCurrentRun()
  return jsonResponse({ current: current && !current.actionKey ? current : null })
})

route('GET', '/api/tasks/:id', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const tasks = await getTasks()
  const task = tasks.find((t) => t.id === id)
  if (!task) return jsonResponse({ error: 'task not found' }, 404)
  return jsonResponse({ task, current: getCurrentRun() })
})

route('PUT', '/api/tasks/:id', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const body = parseBody(req)
  const patch = sanitizeTaskBody(body)
  // 读改写走 storage 串行链：只改指定任务，不覆盖期间的新增/删除
  const updated: ScheduleTask[] = []
  await mutateTasks((tasks) => {
    const idx = tasks.findIndex((t) => t.id === id)
    if (idx < 0) return
    tasks[idx] = { ...tasks[idx], ...patch }
    updated.push(tasks[idx])
  })
  const current = updated[0]
  if (!current) return jsonResponse({ error: 'task not found' }, 404)
  await logActivity({
    level: 'info',
    source: '刮削任务',
    runId: `task-update:${current.id}:${Date.now()}`,
    groupId: `task:${current.id}`,
    groupLabel: current.name,
    action: 'update',
    taskId: current.id,
    message: `更新任务「${current.name}」`,
  })
  return jsonResponse({ task: current })
})

route('DELETE', '/api/tasks/:id', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const removed: ScheduleTask[] = []
  await mutateTasks((tasks) => {
    const idx = tasks.findIndex((t) => t.id === id)
    if (idx < 0) return
    removed.push(...tasks.splice(idx, 1))
  })
  const target = removed[0]
  if (!target) return jsonResponse({ error: 'task not found' }, 404)
  // 任务删除后其运行日志文件不再有归属，同步清理避免残留孤儿 JSONL
  await clearTaskRunLogs(target.id)
  await logActivity({
    level: 'info',
    source: '刮削任务',
    runId: `task-delete:${target.id}:${Date.now()}`,
    groupId: `task:${target.id}`,
    groupLabel: target.name,
    action: 'delete',
    taskId: target.id,
    message: `删除任务「${target.name}」`,
  })
  return jsonResponse({ success: true })
})

route('POST', '/api/tasks/:id/run', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const body = parseBody(req)
  const demo = typeof body.demo === 'boolean' ? body.demo : undefined
  const result = await enqueueRun(id, 'manual', demo)
  if (result.status === 'not-found') return jsonResponse({ error: 'task not found' }, 404)
  return jsonResponse({
    success: true,
    queued: result.status === 'queued',
    duplicate: result.status === 'duplicate',
    position: result.position,
    queueId: result.queueId,
    current: getCurrentRun(),
  })
})

/** 运行日志 API 载荷每次运行的 entries 上限：文件保留全量，响应截尾压缩传输 */
const RUNS_API_ENTRY_LIMIT = 2000

route('GET', '/api/tasks/:id/runs', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const history = await getRunHistory()
  const summaries = history[id] ?? []
  // 逐条日志在「每运行一文件」的 JSONL 里，按批次 id 对齐后随摘要一起返回（弹窗详情依赖
  // entries）。entryCount 返回真实值，entries 载荷截尾。
  const batches = await readTaskRuns(id)
  const entriesByRun = new Map(
    batches.map((b) => [b.meta.id, b.entries.slice(-RUNS_API_ENTRY_LIMIT)]),
  )
  // 倒序返回（最新在前，与前端弹窗列表一致）
  const runs = [...summaries].reverse().map((summary) => ({
    ...summary,
    status: summary.status,
    entries: (entriesByRun.get(summary.id) ?? []).map(toRunLogPayload),
  }))
  // 执行中批次（status 'running'）摘要尚未落库：直接用 JSONL 批次头补进列表，
  // 队列弹窗轮询才能在运行期间拿到实时日志。
  const summarized = new Set(summaries.map((s) => s.id))
  for (let i = batches.length - 1; i >= 0; i--) {
    const batch = batches[i]
    if (batch.meta.status !== 'running' || summarized.has(batch.meta.id)) continue
    runs.unshift({
      ...batch.meta,
      entryCount: batch.entries.length,
      entries: batch.entries.slice(-RUNS_API_ENTRY_LIMIT).map(toRunLogPayload),
    })
  }
  return jsonResponse({ runs })
})

/** JSONL 里的 RunLogEntry → API 载荷：仅保留前端运行日志消费的字段 */
function toRunLogPayload(e: RunLogEntry) {
  return {
    time: e.time,
    level: e.level,
    ...(e.subtask ? { subtask: e.subtask } : {}),
    message: e.message,
  }
}

/* ---------- 批量操作（曲库工作台选中曲目 → 独立于任务的执行通道） ---------- */

route('POST', '/api/actions', async (req) => {
  const body = parseBody(req) as Partial<RunActionRequest>
  if (typeof body.action !== 'string') return jsonResponse({ error: 'action 字段缺失' }, 400)
  if (!Array.isArray(body.trackPaths) || body.trackPaths.some((p) => typeof p !== 'string')) {
    return jsonResponse({ error: 'trackPaths 必须是字符串数组' }, 400)
  }
  const result = await runBatchAction({
    action: body.action as BatchActionKey,
    trackPaths: body.trackPaths,
    ...(typeof body.demo === 'boolean' ? { demo: body.demo } : {}),
    ...(body.params && typeof body.params === 'object'
      ? { params: body.params as Record<string, unknown> }
      : {}),
  })
  // started=false 表示拒绝并发或空清单，业务结果在 body 里，不占用 HTTP 错误码
  return jsonResponse(result)
})

route('GET', '/api/actions/current', async () => {
  return jsonResponse({ current: getActionCurrentRun() })
})

/* ---------- 洗版回收区（_washed） ---------- */

route('GET', '/api/washed', async () => {
  return jsonResponse(await scanWashed())
})

route('POST', '/api/washed/purge', async (req) => {
  const body = parseBody(req) as { demo?: unknown }
  const demo = body.demo === true
  const result = await purgeWashed({ demo })
  if (!demo) {
    await logActivity({
      level: result.failed > 0 ? 'warn' : 'success',
      source: '系统',
      message:
        result.failed > 0
          ? `清空 _washed 回收区：删除 ${result.removedFiles} 个文件、${result.removedDirs} 个目录，${result.failed} 项失败`
          : `清空 _washed 回收区：删除 ${result.removedFiles} 个文件、${result.removedDirs} 个目录`,
    })
  }
  return jsonResponse(result)
})

route('GET', '/api/logs', async (req) => {
  const url = parseUrl(req)
  const type = url.searchParams.get('type') ?? 'activity'
  const level = url.searchParams.get('level')
  const q = url.searchParams.get('q')

  if (type === 'task') {
    // 定时任务日志：摊平全部任务的最近一次运行批次（按开始时间倒序）
    const tasks = await getTasks()
    const history = await getRunHistory()
    const runs: {
      id: string
      taskId: string
      taskName: string
      startedAt: string
      finishedAt?: string
      duration: string
      status: 'success' | 'failed' | 'running' | 'cancelled'
      trigger: 'schedule' | 'manual'
      demo: boolean
      entries: { time: string; level: string; subtask?: string; message: string }[]
    }[] = []
    for (const task of tasks) {
      const summaries = history[task.id] ?? []
      const batches = await readTaskRuns(task.id)
      // 日志页摊平最近 10 个批次，每次运行的 entries 载荷同样截尾（最新 2000 条）
      const entriesByRun = new Map(
        batches.map((b) => [b.meta.id, b.entries.slice(-RUNS_API_ENTRY_LIMIT)]),
      )
      for (const summary of summaries.slice(-10)) {
        runs.push({
          id: summary.id,
          taskId: task.id,
          taskName: task.name,
          startedAt: summary.startedAt,
          ...(summary.finishedAt ? { finishedAt: summary.finishedAt } : {}),
          duration: summary.duration,
          status: summary.status,
          trigger: summary.trigger,
          demo: summary.demo,
          entries: (entriesByRun.get(summary.id) ?? []).map((e) => ({
            time: e.time,
            level: e.level,
            ...(e.subtask ? { subtask: e.subtask } : {}),
            message: e.message,
          })),
        })
      }
    }
    runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    let filtered = runs
    if (level) {
      const levels = new Set(level.split(','))
      filtered = filtered.filter((run) => run.entries.some((e) => levels.has(e.level)))
    }
    if (q) {
      const needle = q.toLowerCase()
      filtered = filtered.filter(
        (run) =>
          run.taskName.toLowerCase().includes(needle) ||
          run.entries.some(
            (e) => e.message.toLowerCase().includes(needle) || (e.subtask ?? '').includes(needle),
          ),
      )
    }
    return jsonResponse({ runs: filtered, total: filtered.length })
  }

  if (type !== 'activity') {
    return jsonResponse({ error: 'type 仅支持 activity | task' }, 400)
  }
  let logs = await readActivityLogs()
  if (level) {
    const levels = new Set(level.split(','))
    logs = logs.filter((l) => levels.has(l.level))
  }
  if (q) {
    const needle = q.toLowerCase()
    logs = logs.filter(
      (l) =>
        l.message.toLowerCase().includes(needle) ||
        l.source.toLowerCase().includes(needle) ||
        (l.detail ?? '').toLowerCase().includes(needle),
    )
  }
  return jsonResponse({ logs, total: logs.length })
})

route('DELETE', '/api/logs', async (req) => {
  const url = parseUrl(req)
  const type = url.searchParams.get('type') ?? 'activity'
  if (type === 'task') {
    // 同时清运行历史索引与各任务 JSONL 文件，只清索引会让日志页读回旧运行
    await setRunHistory({})
    await clearAllTaskRunLogs()
    return jsonResponse({ success: true })
  }
  if (type !== 'activity') {
    return jsonResponse({ error: 'type 仅支持 activity | task' }, 400)
  }
  await clearActivityLogs()
  await logActivity({ level: 'info', source: '系统', message: '操作日志已清空' })
  return jsonResponse({ success: true })
})

/** 分发入口（main.ts 每个请求调用） */
export function createRouteHandler(): (req: HTTPRequest) => Promise<HTTPResponse> {
  return async (req: HTTPRequest) => {
    const path = (req.path.split('?')[0] ?? '/').replace(/\/+$/, '') || '/'
    for (const r of routes) {
      if (r.method === req.method && r.test.test(path)) {
        try {
          return await r.handler(req)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          songloft.log.error(`API ${req.method} ${path} failed: ${message}`)
          return jsonResponse({ error: 'internal error', message }, 500)
        }
      }
    }
    return jsonResponse({ error: 'not found', path }, 404)
  }
}

/** 构建期注入的插件版本（无注入时读取运行时全局；两者都没有则 unknown） */
declare const PLUGIN_VERSION: string | undefined

function pluginVersion(): string {
  try {
    if (typeof PLUGIN_VERSION === 'string') return PLUGIN_VERSION
  } catch {
    // define 未注入
  }
  return '0.1.0'
}
