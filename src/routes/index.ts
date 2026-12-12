/* ============================================================
   路由层：参数解析 + 调服务函数，薄壳不写业务
   ============================================================ */

import { jsonResponse } from '@songloft/plugin-sdk'
import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
import { clearActivityLogs, initLogger, logActivity, readActivityLogs } from '../lib/logger'
import { resolveMusicRoot } from '../lib/music-root'
import { scanLibrary } from '../lib/scanner'
import { getGeneralSettings, getSources, setGeneralSettings, setSources } from '../lib/storage'
import type { GeneralSettings, LibraryStats, ScrapeSource } from '../lib/types'

/** 路由依赖（main.ts 注入探测函数，避免循环依赖） */
export type RouteDeps = {
  probeFfmpegVersion: () => Promise<string>
  probeServerVersion: () => Promise<string>
}

let deps: RouteDeps = {
  probeFfmpegVersion: async () => 'unknown',
  probeServerVersion: async () => 'unknown',
}

export function registerRoutes(d: RouteDeps): void {
  deps = d
  void initLogger({
    getRetention: async () => (await getGeneralSettings()).logRetention,
  })
}

function parseBody(req: HTTPRequest): Record<string, unknown> {
  if (!req.body) return {}
  try {
    return JSON.parse(String(req.body)) as Record<string, unknown>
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
}

async function fetchHostSongs(): Promise<HostSong[]> {
  const songs = await songloft.songs.list({ limit: 10000 })
  return songs
    .filter((s) => s.type === 'local' && s.file_path)
    .map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist ?? '',
      album: s.album ?? '',
      duration: s.duration ?? 0,
      filePath: s.file_path,
    }))
}

/* ---------- 曲库统计聚合 ---------- */

export function buildLibraryStats(
  tracks: { format: string; garbled?: boolean; orphan?: boolean; artist: string; album: string }[],
  folderCount: number,
  musicPath: string | null,
): LibraryStats {
  const formatCounts: Record<string, number> = {}
  const artists = new Set<string>()
  const albums = new Set<string>()
  let garbledCount = 0
  let orphanCount = 0
  for (const t of tracks) {
    formatCounts[t.format] = (formatCounts[t.format] ?? 0) + 1
    if (t.artist && t.artist !== '未知艺术家') artists.add(t.artist)
    if (t.album && t.album !== '未知专辑') albums.add(t.album)
    if (t.garbled) garbledCount++
    if (t.orphan) orphanCount++
  }
  return {
    trackCount: tracks.length,
    albumCount: albums.size,
    artistCount: artists.size,
    totalSizeBytes: 0, // P0 不逐文件 stat（10k 次 stat 会阻塞 VM）；目录同步时补
    folderCount,
    orphanCount,
    garbledCount,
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
  const [settings, sources] = await Promise.all([getGeneralSettings(), getSources()])
  const hostSongs = await fetchHostSongs()
  const { tree, tracks } = await scanLibrary(hostSongs)
  const stats = buildLibraryStats(
    tracks,
    countFolders(tree),
    tree.path === 'music://' ? null : tree.path,
  )
  const [ffmpegVersion, serverVersion] = await Promise.all([
    deps.probeFfmpegVersion(),
    deps.probeServerVersion(),
  ])
  return jsonResponse({
    pluginVersion: pluginVersion(),
    serverVersion,
    ffmpegVersion,
    stats,
    settings,
    sources,
  })
})

route('GET', '/api/library/tree', async () => {
  const hostSongs = await fetchHostSongs()
  const { tree, tracks } = await scanLibrary(hostSongs)
  return jsonResponse({ tree, trackCount: tracks.length, musicPath: await resolveMusicRoot() })
})

route('GET', '/api/library/tracks', async () => {
  const hostSongs = await fetchHostSongs()
  const { tracks } = await scanLibrary(hostSongs)
  return jsonResponse({ tracks, total: tracks.length })
})

route('GET', '/api/settings', async () => {
  return jsonResponse(await getGeneralSettings())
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
  }
  await setGeneralSettings(next)
  await logActivity({ level: 'info', source: '系统', message: '通用设置已更新' })
  return jsonResponse(next)
})

route('GET', '/api/sources', async () => {
  return jsonResponse({ sources: await getSources() })
})

route('PUT', '/api/sources', async (req) => {
  const body = parseBody(req) as { sources?: ScrapeSource[] }
  if (!Array.isArray(body.sources)) return jsonResponse({ error: 'sources 数组缺失' }, 400)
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

route('GET', '/api/logs', async (req) => {
  const url = parseUrl(req)
  const type = url.searchParams.get('type') ?? 'activity'
  const level = url.searchParams.get('level')
  const q = url.searchParams.get('q')
  if (type !== 'activity') {
    return jsonResponse({ error: 'type 仅支持 activity（任务运行日志在 P1 提供）' }, 400)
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
  if (type !== 'activity') {
    return jsonResponse({ error: 'type 仅支持 activity' }, 400)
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
        return r.handler(req)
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
