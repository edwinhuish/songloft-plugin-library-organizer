/* ============================================================
   路由层：参数解析 + 调服务函数，薄壳不写业务
   ============================================================ */

import { jsonResponse } from '@songloft/plugin-sdk'
import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
import { verifyAcoustIdKey } from '../lib/acoustid'
import { executeActionJob, getActionCurrentRun, runBatchAction } from '../lib/actions'
import type { ActionRunPayload, BatchActionKey, RunActionRequest } from '../lib/actions'
import { enqueueRun, executeTaskJob, getCurrentRun } from '../lib/executor'
import { utf8BytesToString } from '../lib/garbled'
import { listAllHostSongs } from '../lib/host-songs'
import { retryLibrarySync } from '../lib/library-sync'
import {
  clearActivityLogs,
  initLogger,
  logActivity,
  readActivityLogs,
  readTaskRuns,
} from '../lib/logger'
import { resolveMusicRoot, isSafeLibraryRelative } from '../lib/music-root'
import type { QueueJob } from '../lib/run-queue'
import { getQueueSnapshot, registerQueueHandler } from '../lib/run-queue'
import { folderId, getOrScanLibrary, listMusicDir, scanTracksIn } from '../lib/scanner'
import { startScheduler } from '../lib/scheduler'
import { SCRAPE_SOURCE_DEFS, findSourceDefById } from '../lib/scrape-sources'
import { getLibrarySyncBatches } from '../lib/storage'
import {
  genId,
  getAcoustIdKey,
  getGeneralSettings,
  getRunHistory,
  getSourceCredentials,
  getSourceOptionsMap,
  getSources,
  getTasks,
  getTasksStrict,
  setAcoustIdKey,
  setGeneralSettings,
  setSourceOptionsMap,
  setRunHistory,
  setSourceCredentials,
  setSources,
  setTasks,
} from '../lib/storage'
import { NETEASE_LYRIC_FORMATS } from '../lib/types'
import type {
  FolderNode,
  GeneralSettings,
  LibraryStats,
  ItunesCustomOptions,
  KugouCustomOptions,
  KuwoCustomOptions,
  MusicBrainzCustomOptions,
  MiguCustomOptions,
  NeteaseCustomOptions,
  NeteaseLyricFormat,
  QQCustomOptions,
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
    getRetention: async () => (await getGeneralSettings()).logRetention,
  })
  startScheduler()
}

function parseBody(req: HTTPRequest): Record<string, unknown> {
  if (!req.body) return {}
  try {
    // SDK 约定 body 为 Uint8Array；QuickJS 无 TextDecoder，不能直接 String(bytes)
    // （那会得到 "123,34,..."）。兼容宿主直接传字符串的旧版本。
    const text = typeof req.body === 'string' ? req.body : utf8BytesToString(req.body as Uint8Array)
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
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
  coverUrl: string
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
      coverUrl: s.cover_url ?? '',
    })
  }
  return out
}

/* ---------- 曲库统计聚合 ---------- */

export function buildLibraryStats(
  tracks: {
    format: string
    orphan?: boolean
    artist: string
    album: string
    sizeBytes?: number
  }[],
  folderCount: number,
  musicPath: string | null,
): LibraryStats {
  const formatCounts: Record<string, number> = {}
  const artists = new Set<string>()
  const albums = new Set<string>()
  let orphanCount = 0
  let totalSizeBytes = 0
  for (const t of tracks) {
    formatCounts[t.format] = (formatCounts[t.format] ?? 0) + 1
    if (t.artist && t.artist !== '未知艺术家') artists.add(t.artist)
    if (t.album && t.album !== '未知专辑') albums.add(t.album)
    if (t.orphan) orphanCount++
    if (typeof t.sizeBytes === 'number' && Number.isFinite(t.sizeBytes)) {
      totalSizeBytes += t.sizeBytes
    }
  }
  return {
    trackCount: tracks.length,
    albumCount: albums.size,
    artistCount: artists.size,
    totalSizeBytes,
    folderCount,
    orphanCount,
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

/* ---------- 路由表 ---------- */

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
    // 源元信息：前端据此标注「免配置 / 需凭据」，避免前端硬编码一份清单
    sourceMeta: SCRAPE_SOURCE_DEFS.map((def) => ({ id: def.id, requires: def.requires ?? [] })),
  })
})

route('GET', '/api/stats', async () => {
  const hostSongs = await fetchHostSongs()
  const { tree, tracks } = await getOrScanLibrary(hostSongs)
  const stats = buildLibraryStats(tracks, countFolders(tree), (await resolveMusicRoot()) ?? null)
  return jsonResponse({ stats })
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
  if (!isSafeLibraryRelative(rel)) return jsonResponse({ error: '目录路径非法' }, 400)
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

/** 曲目清单：只扫描请求的目录（含子目录）；未指定目录时返回空清单 */
route('GET', '/api/library/tracks', async (req) => {
  const url = parseUrl(req)
  const rels = (url.searchParams.get('dirs') ?? '')
    .split(',')
    .map((rel) => rel.trim())
    .filter((rel) => rel !== '')
  if (rels.length === 0) return jsonResponse({ tracks: [], total: 0 })
  const excluded = (url.searchParams.get('excludeDirs') ?? '')
    .split(',')
    .map((rel) => rel.trim())
    .filter((rel) => rel !== '' && isSafeLibraryRelative(rel))
  const hostSongs = await fetchHostSongs()
  const tracks = await scanTracksIn(hostSongs, rels, excluded)
  return jsonResponse({ tracks, total: tracks.length })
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
  const body = parseBody(req) as Partial<GeneralSettings>
  const current = await getGeneralSettings()
  const next: GeneralSettings = {
    writeBackToLibrary:
      typeof body.writeBackToLibrary === 'boolean'
        ? body.writeBackToLibrary
        : current.writeBackToLibrary,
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
    logRetention:
      typeof body.logRetention === 'number' &&
      body.logRetention >= 100 &&
      body.logRetention <= 100000
        ? Math.round(body.logRetention)
        : current.logRetention,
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
    out.subtaskFlags = body.subtaskFlags as ScheduleTask['subtaskFlags']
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
  // 任务增删改都是读改写：storage 读取失败时抛错（请求返回 500），
  // 而不是把空清单 + 新任务写回抹掉全部已有任务
  const tasks = await getTasksStrict()
  tasks.push(task)
  await setTasks(tasks)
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
  const tasks = await getTasksStrict()
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return jsonResponse({ error: 'task not found' }, 404)
  tasks[idx] = { ...tasks[idx], ...patch }
  await setTasks(tasks)
  await logActivity({
    level: 'info',
    source: '刮削任务',
    runId: `task-update:${tasks[idx].id}:${Date.now()}`,
    groupId: `task:${tasks[idx].id}`,
    groupLabel: tasks[idx].name,
    action: 'update',
    taskId: tasks[idx].id,
    message: `更新任务「${tasks[idx].name}」`,
  })
  return jsonResponse({ task: tasks[idx] })
})

route('DELETE', '/api/tasks/:id', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const tasks = await getTasksStrict()
  const idx = tasks.findIndex((t) => t.id === id)
  if (idx < 0) return jsonResponse({ error: 'task not found' }, 404)
  const [removed] = tasks.splice(idx, 1)
  await setTasks(tasks)
  await logActivity({
    level: 'info',
    source: '刮削任务',
    runId: `task-delete:${removed.id}:${Date.now()}`,
    groupId: `task:${removed.id}`,
    groupLabel: removed.name,
    action: 'delete',
    taskId: removed.id,
    message: `删除任务「${removed.name}」`,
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

route('GET', '/api/tasks/:id/runs', async (req) => {
  const id = taskIdFromPath(req.path)
  if (!id) return jsonResponse({ error: 'bad id' }, 400)
  const history = await getRunHistory()
  const summaries = history[id] ?? []
  // 倒序返回（最新在前，与前端弹窗列表一致）
  return jsonResponse({ runs: [...summaries].reverse() })
})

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
      status: 'success' | 'failed' | 'running'
      trigger: 'schedule' | 'manual'
      demo: boolean
      entries: { time: string; level: string; subtask?: string; message: string }[]
    }[] = []
    for (const task of tasks) {
      const summaries = history[task.id] ?? []
      const batches = await readTaskRuns(task.id)
      const entriesByRun = new Map(batches.map((b) => [b.meta.id, b.entries]))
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
    await setRunHistory({})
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
