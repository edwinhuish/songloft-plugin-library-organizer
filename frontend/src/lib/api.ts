/* ============================================================
   前端 API 层：宿主 WebView 桥接 / 本地后端联调 / 开发期 mock

   - 宿主环境（插件页面在 WebView 内运行）：window.SongloftPlugin.apiGet/apiPost
     由宿主注入 common.js 提供，路径相对插件根（/api/...），自动带鉴权。
   - local 模式（浏览器直接打开 Vite dev server 联调后端）：
     VITE_API_BASE 指向插件后端（如 http://127.0.0.1:8080/api/v1/jsplugin/library-organizer），
     直连 fetch；鉴权由联调者自行处理（宿主 token 或后端白名单）。
   - mock 模式：**仅开发构建可用**，数据来自 data/mock-data.ts，无网络请求。
     生产构建里 `import.meta.env.DEV` 被替换为 false 字面量，MOCK_ENABLED 折叠为
     false，全部 mock 分支与对 mock-data 的引用随之被 tree-shaking 剔除，
     演示数据不进产物（构建后由 scripts/verify-frontend-dist.cjs 断言）。

   判定顺序：生产构建直接按宿主桥接判定（无 mock 出口）；开发构建下
   VITE_USE_MOCK=true 优先，其次显式 VITE_API_MODE，最后按宿主桥接存在与否。
   ============================================================ */

import type { FolderNode, Track } from '@/data/library'
import { activityLogs as mockActivityLogs, taskRunLogs as mockTaskRunLogs } from '@/data/mock-data'
import type { ActivityLogEntry, RunLogLevel, ScheduleTask, TaskRunLog } from '@/data/mock-data'

export type ApiMode = 'host' | 'local' | 'mock'

type HostBridge = {
  apiGet: (path: string) => Promise<unknown>
  apiPost: (path: string, body?: unknown) => Promise<unknown>
  apiPut: (path: string, body?: unknown) => Promise<unknown>
  apiDelete: (path: string) => Promise<unknown>
  /** 宿主注入的当前用户 token（拼 <img> 的 access_token 用） */
  getAuthToken?: () => string
}

/**
 * mock 模式总开关：仅「开发构建 + VITE_USE_MOCK=true」时为 true。
 *
 * 必须是顶层常量字面量表达式：生产构建里 vite define 把 `import.meta.env.DEV`
 * 替换为 false，`false && …` 被 rollup 短路折叠为 false，所有 `if (MOCK_ENABLED)`
 * 分支连同对 mock-data 的静态/动态引用一并剔除，演示数据不进产物。
 * 之前用 `apiMode === 'mock'` 判定：apiMode 是 detectMode() 的调用结果，
 * rollup 无法常量折叠，mock 分支和演示数据曾整体留在生产包里。
 */
export const MOCK_ENABLED: boolean = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK === 'true'

function detectMode(): ApiMode {
  if (MOCK_ENABLED) return 'mock'
  if (import.meta.env.DEV) {
    // 联调模式也是开发期专属：生产构建不允许把请求指向任意外部地址
    if (import.meta.env.VITE_API_MODE === 'local') return 'local'
  }

  // 生产环境只有宿主桥接一条路：桥接缺失时仍按 host 处理，请求会明确报错
  // （不再静默降级到假数据，避免把 mock 曲库当成用户真实曲库展示）
  return 'host'
}

export const apiMode: ApiMode = detectMode()

const API_BASE: string = import.meta.env.VITE_API_BASE ?? ''

function bridge(): HostBridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { SongloftPlugin?: HostBridge }).SongloftPlugin ?? null
}

async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (apiMode === 'host') {
    // 宿主桥不接受 signal（宿主侧 InvokeHTTP 无取消语义），signal 只在
    // fetch 分支生效；宿主模式下靠调用方丢弃结果 + 轮询停止兜底
    void signal
    const b = bridge()
    if (!b) throw new Error('宿主桥接不可用')
    try {
      switch (method) {
        case 'GET':
          return (await b.apiGet(path)) as T
        case 'POST':
          return (await b.apiPost(path, body)) as T
        case 'PUT':
          return (await b.apiPut(path, body)) as T
        case 'DELETE':
          return (await b.apiDelete(path)) as T
      }
    } catch (err) {
      throw new Error(extractBridgeError(err, method, path))
    }
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    signal,
    ...(body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  if (!res.ok) {
    let detail = ''
    try {
      const data = (await res.json()) as { message?: string; error?: string }
      detail = data.message || data.error || ''
    } catch {
      // 非 JSON 错误响应（网关/鉴权层）忽略正文
    }
    throw new Error(`${method} ${path} → ${res.status}${detail ? `：${detail}` : ''}`)
  }
  return (await res.json()) as T
}

/** 宿主桥接抛错可能是 Error、字符串或 { message, ... }，统一提取可读信息 */
function extractBridgeError(err: unknown, method: string, path: string): string {
  const fallback = `${method} ${path} 请求失败`
  if (err instanceof Error) return err.message || fallback
  if (typeof err === 'string' && err) return err
  if (err && typeof err === 'object') {
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
    const error = (err as { error?: unknown }).error
    if (typeof error === 'string' && error) return error
  }
  return fallback
}

/* ============================================================
   后端响应类型（与 src/routes/index.ts 的 jsonResponse 对齐）
   ============================================================ */

export type BootstrapResponse = {
  pluginVersion: string
  serverVersion: string
  ffmpegVersion: string
  settings: {
    registerLyricsProvider: boolean
    registerCoversProvider: boolean
    demoByDefault: boolean
    logRetentionDays: number
    scrapeTimeout: number
    /** 声纹识别的全局默认参数（任务级 subtaskSettings.voiceprint 缺省时回退） */
    voiceprint: { threshold: number }
  }
  sources: { id: string; name: string; enabled: boolean }[]
  /** 检索源凭据（key=源 id；仅配置过的源有键） */
  credentials: Record<string, SourceCredentials>
  /** AcoustID client key（声纹反查歌名歌手用；空串表示未配置） */
  acoustidKey?: string
  /** 每源基础配置（超时/重试/缓存）；声纹以 'voiceprint' 为键同表 */
  sourceOptions?: Record<string, SourceOptions>
  /** 源元信息（requires 为空即免凭据；后端注册表推导，前端不硬编码） */
  sourceMeta?: SourceMeta[]
  /** 未完成的文件变更同步批次（扫描通知/延迟删源） */
  librarySync?: LibrarySyncBatch[]
}

/** 曲库统计（轻量）：全部字段来自宿主歌曲表聚合，/api/stats 不遍历磁盘 */
export type LibraryStatsSummary = {
  trackCount: number
  albumCount: number
  artistCount: number
  totalSizeBytes: number
  formatCounts: Record<string, number>
  musicPath: string | null
}

/** 磁盘概况：文件夹数与未入库文件数需要整库遍历，由 /api/stats/disk 单独返回 */
export type LibraryDiskStats = {
  /** 磁盘目录总数；后台扫描未完成时为 null */
  folderCount: number | null
  /** 待整理文件数；后台扫描未完成时为 null */
  orphanCount: number | null
  /** true 表示后台扫描进行中：数字可能为空或即将刷新 */
  pending: boolean
}

export type LibrarySyncBatch = {
  id: string
  createdAt: string
  updatedAt: string
  directories: string[]
  status: 'pending' | 'scanning' | 'waiting' | 'done' | 'error'
  scanRequested: boolean
  message: string
  deferredDeletes?: { newPaths: string[]; oldPath: string }[]
  confirmedDeletes?: number
  attempts: number
  lastError?: string
}

export async function retryLibrarySyncApi(id: string): Promise<LibrarySyncBatch> {
  const data = await request<{ batch: LibrarySyncBatch }>(
    'POST',
    `/api/library/sync/${encodeURIComponent(id)}/retry`,
    {},
  )
  return data.batch
}

/** 洗版回收区（_washed）概况 */
export type WashedSummary = {
  exists: boolean
  files: number
  dirs: number
  bytes: number
}

export type WashedPurgeResult = {
  removedFiles: number
  removedDirs: number
  failed: number
}

export async function fetchWashedSummaryApi(): Promise<WashedSummary> {
  return await request<WashedSummary>('GET', '/api/washed')
}

/** 清空 _washed；demo=true 只统计不删除 */
export async function purgeWashedApi(demo?: boolean): Promise<WashedPurgeResult> {
  return await request<WashedPurgeResult>('POST', '/api/washed/purge', { demo: demo ?? false })
}

export type SourceCredentials = {
  cookie?: string
  clientId?: string
  clientSecret?: string
}

/** 网易云音乐自有配置 */
export type NeteaseCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 歌词格式优先级（多选，按顺序取第一个有内容的） */
  lyricFormats?: string[]
}

/** QQ 音乐自有配置 */
export type QQCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 是否启用歌词功能 */
  lyricEnabled?: boolean
}

/** Spotify 自有配置 */
export type SpotifyCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 市场地区代码（ISO 3166-1 alpha-2） */
  market?: string
}

/** MusicBrainz 自有配置 */
export type MusicBrainzCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** User Agent 字符串 */
  userAgent?: string
  /** 请求间隔（秒） */
  requestIntervalSec?: number
}

/** 咪咕音乐自有配置 */
export type MiguCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 该源请求超时（秒） */
  requestTimeoutSec?: number
  /** 是否启用歌词功能 */
  lyricEnabled?: boolean
}

/** 酷我音乐自有配置 */
export type KuwoCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 是否启用歌词功能 */
  lyricEnabled?: boolean
}

/** 酷狗音乐自有配置 */
export type KugouCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 是否启用歌词功能 */
  lyricEnabled?: boolean
}

/** iTunes Search API 自有配置 */
export type ItunesCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** iTunes Store 国家代码（两位） */
  country?: string
  /** 媒体类型过滤 */
  mediaType?: string
}

/** 单源基础配置（设置页每张卡片的三项通用配置 + 该源自有配置） */
export type SourceOptions = {
  timeoutSec?: number
  retries?: number
  cache?: boolean
  /** 该源自有配置：各源字段不同，按源 id 收窄 */
  custom?: NeteaseCustomOptions &
    QQCustomOptions &
    SpotifyCustomOptions &
    MusicBrainzCustomOptions &
    MiguCustomOptions &
    KuwoCustomOptions &
    KugouCustomOptions &
    ItunesCustomOptions
}

/** 检索源连通性测试结果（后端 POST /api/credentials/test） */
export type SourceTestResult = {
  ok: boolean
  /** 缺失凭据字段（reason=missing-credentials 时有值） */
  missing?: string[]
  reason?: 'missing-credentials' | 'error'
  message?: string
  count?: number
  elapsedMs?: number
  keyword?: string
  sample?: { title: string; artist: string; album: string } | null
}

/** 设置页展示的源元信息（免凭据 / 需凭据），由后端 scrape 源注册表推导 */
export type SourceMeta = { id: string; requires: string[] }

export type LogsResponse = {
  logs: ActivityLogEntry[]
  total: number
}

/** GET /api/library/tree 响应（music:// 根即音乐目录，无容器前缀） */
export type LibraryTreeResponse = {
  tree: FolderNode
  trackCount: number
}

/** GET /api/library/dirs 响应：某目录的直接子目录 */
export type LibraryDirsResponse = {
  dirs: Array<{
    id: string
    name: string
    path: string
    relPath: string
  }>
}

/** GET /api/library/tracks 响应：done=结果就绪；pending=后台扫描中，稍后重试 */
export type LibraryTracksResponse = {
  status: 'done' | 'pending'
  tracks?: Track[]
  total?: number
}

/* ============================================================
   各端点封装（mock 模式直接回本地假数据）
   ============================================================ */

export async function fetchBootstrap(): Promise<BootstrapResponse> {
  if (MOCK_ENABLED) return mockBootstrap()
  return request<BootstrapResponse>('GET', '/api/bootstrap')
}

/** 曲库统计（轻量）：只聚合宿主歌曲表，响应恒快；失败只影响统计卡 */
export async function fetchLibraryStats(): Promise<LibraryStatsSummary> {
  if (MOCK_ENABLED) return await mockLibraryStats()
  const data = await request<{ stats: LibraryStatsSummary }>('GET', '/api/stats')
  return data.stats
}

/** 磁盘概况（文件夹数 / 未入库文件数）：需要整库遍历，与轻量统计分开拉取 */
export async function fetchDiskStats(
  options: { refresh?: boolean } = {},
): Promise<LibraryDiskStats> {
  if (MOCK_ENABLED) return await mockDiskStats()
  const path = options.refresh ? '/api/stats/disk?refresh=1' : '/api/stats/disk'
  return await request<LibraryDiskStats>('GET', path)
}

/** mock 模式下的 bootstrap：由演示曲库即时汇总，形状与后端返回保持一致 */
async function mockBootstrap(): Promise<BootstrapResponse> {
  const { SCRAPE_SOURCES, PLUGIN_VERSION, SERVER_VERSION, FFMPEG_VERSION } =
    await import('@/data/mock-data')
  return {
    pluginVersion: PLUGIN_VERSION,
    serverVersion: SERVER_VERSION,
    ffmpegVersion: FFMPEG_VERSION,
    settings: {
      registerLyricsProvider: true,
      registerCoversProvider: true,
      demoByDefault: true,
      logRetentionDays: 7,
      scrapeTimeout: 15,
      voiceprint: { threshold: 0.9 },
    },
    sources: SCRAPE_SOURCES,
    credentials: {},
    acoustidKey: '',
    sourceOptions: {},
    sourceMeta: [{ id: 'spotify', requires: ['clientId', 'clientSecret'] }],
  }
}

/** mock 曲库统计（轻量）：由演示曲库即时汇总 */
async function mockLibraryStats(): Promise<LibraryStatsSummary> {
  const { tracks, folderTree } = await import('@/data/mock-data')
  const formatCounts: Record<string, number> = {}
  const artists = new Set<string>()
  const albums = new Set<string>()
  for (const track of tracks) {
    formatCounts[track.format] = (formatCounts[track.format] ?? 0) + 1
    if (track.artist && track.artist !== '未知艺术家') artists.add(track.artist)
    if (track.album && track.album !== '未知专辑') albums.add(track.album)
  }
  return {
    trackCount: tracks.length,
    albumCount: albums.size,
    artistCount: artists.size,
    // 演示数据没有真实文件大小，与后端 P0 一样留 0
    totalSizeBytes: 0,
    formatCounts,
    musicPath: folderTree.path,
  }
}

/** mock 磁盘概况：演示数据全部已入库，待整理恒为 0 */
async function mockDiskStats(): Promise<LibraryDiskStats> {
  const { folderTree } = await import('@/data/mock-data')
  const { flattenFolders } = await import('@/lib/library')
  return {
    folderCount: Math.max(flattenFolders(folderTree).length - 1, 0),
    orphanCount: 0,
    pending: false,
  }
}

/** 曲库文件夹树（只含一级子目录，其余层级按需加载） */
export async function fetchLibraryTree(): Promise<LibraryTreeResponse> {
  if (MOCK_ENABLED) {
    const { folderTree, tracks } = await import('@/data/mock-data')
    return { tree: folderTree, trackCount: tracks.length }
  }
  return request<LibraryTreeResponse>('GET', '/api/library/tree')
}

/** 某目录的直接子目录（目录树逐层展开时调用，避免整棵树一次性递归） */
export async function fetchLibraryDirs(relPath: string): Promise<LibraryDirsResponse> {
  if (MOCK_ENABLED) {
    const { folderTree } = await import('@/data/mock-data')
    const node = flattenMockFolder(folderTree, relPath)
    const dirs = (node?.children ?? []).map((child) => ({
      id: child.id,
      name: child.name,
      path: child.path,
      relPath: toMockRelPath(child.path, folderTree.path),
    }))
    return { dirs }
  }
  const search = new URLSearchParams()
  if (relPath) search.set('path', relPath)
  const query = search.toString()
  return request<LibraryDirsResponse>('GET', `/api/library/dirs${query ? `?${query}` : ''}`)
}

/** pending 轮询间隔与上限：大子树后台扫描可达分钟级，上限只防接口异常死循环 */
const TRACKS_POLL_INTERVAL_MS = 1_000
const TRACKS_POLL_MAX = 240

/** 只扫描指定目录（含子目录）下的曲目；未勾选任何目录时前端不会调用。
 *  后端为三态协议：缓存命中直接 done，否则回 pending 且后台扫描，
 *  这里按 1s 间隔轮询直到 done（上限 240 次 = 4 分钟，超出视为失败）。
 *  signal 中止时立即停止轮询并抛 AbortError——组件销毁/勾选变更后
 *  不能再白白轮询 4 分钟占用宿主桥并发额度。 */
export async function fetchLibraryTracks(
  relPaths: string[],
  excludedRelPaths: string[] = [],
  signal?: AbortSignal,
): Promise<LibraryTracksResponse> {
  if (MOCK_ENABLED) {
    const { tracks } = await import('@/data/mock-data')
    if (relPaths.length === 0) return { status: 'done', tracks: [], total: 0 }
    return { status: 'done', tracks, total: tracks.length }
  }
  const search = new URLSearchParams()
  if (relPaths.length > 0) search.set('dirs', relPaths.join(','))
  if (excludedRelPaths.length > 0) search.set('excludeDirs', excludedRelPaths.join(','))
  const query = search.toString()
  const path = `/api/library/tracks${query ? `?${query}` : ''}`
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    const res = await request<LibraryTracksResponse>('GET', path, undefined, signal)
    if (res.status === 'done') return res
    if (attempt >= TRACKS_POLL_MAX) {
      throw new Error('曲目扫描超时（超过 4 分钟未完成），请稍后重试')
    }
    // 分段 sleep：长 sleep 无法响应中途的中止，100ms 粒度保证销毁后
    // 至多 100ms 内退出轮询
    for (let waited = 0; waited < TRACKS_POLL_INTERVAL_MS; waited += 100) {
      signal?.throwIfAborted()
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

/** mock 模式下按绝对路径在演示树中定位目录节点 */
function flattenMockFolder(node: FolderNode, relPath: string): FolderNode | null {
  if (toMockRelPath(node.path, '') === relPath) return node
  for (const child of node.children ?? []) {
    const hit = flattenMockFolder(child, relPath)
    if (hit) return hit
  }
  return null
}

/** 绝对路径 → 相对曲库根的路径（演示数据与后端同口径） */
function toMockRelPath(path: string, rootPath: string): string {
  if (!rootPath) return path
  return path.startsWith(`${rootPath}/`) ? path.slice(rootPath.length + 1) : path
}

export async function fetchActivityLogs(params?: {
  level?: RunLogLevel[]
  q?: string
}): Promise<LogsResponse> {
  if (MOCK_ENABLED) {
    let logs = [...mockActivityLogs]
    if (params?.level?.length) {
      const levels = new Set(params.level)
      logs = logs.filter((l) => levels.has(l.level))
    }
    if (params?.q) {
      const needle = params.q.toLowerCase()
      logs = logs.filter(
        (l) =>
          l.message.toLowerCase().includes(needle) ||
          l.source.toLowerCase().includes(needle) ||
          (l.detail ?? '').toLowerCase().includes(needle),
      )
    }
    return { logs, total: logs.length }
  }
  const search = new URLSearchParams({ type: 'activity' })
  if (params?.level?.length) search.set('level', params.level.join(','))
  if (params?.q) search.set('q', params.q)
  return request<LogsResponse>('GET', `/api/logs?${search.toString()}`)
}

export async function clearActivityLogsApi(): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('DELETE', '/api/logs?type=activity')
}

export async function saveSettingsApi(settings: BootstrapResponse['settings']): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('PUT', '/api/settings', settings)
}

export async function saveSourcesApi(sources: BootstrapResponse['sources']): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('PUT', '/api/sources', { sources })
}

export async function saveCredentialsApi(
  credentials: Record<string, SourceCredentials>,
): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('PUT', '/api/credentials', { credentials })
}

/** 保存 AcoustID client key（声纹反查歌名歌手用） */
export async function saveAcoustIdKeyApi(key: string): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('PUT', '/api/acoustid-key', { key })
}

/** AcoustID 密钥连通性测试结果（POST /api/acoustid-key/test） */
export type AcoustIdTestResult = {
  ok: boolean
  message?: string
  elapsedMs?: number
}

/** 用草稿密钥真实探一次 AcoustID（该服务无专门校验接口，靠错误码区分 key 是否被接受） */
export async function testAcoustIdKeyApi(key: string): Promise<AcoustIdTestResult> {
  if (MOCK_ENABLED) {
    return { ok: true, message: 'API 密钥有效', elapsedMs: 210 }
  }
  return request<AcoustIdTestResult>('POST', '/api/acoustid-key/test', { key })
}

/** 保存每源基础配置（超时/重试/缓存）；声纹以 'voiceprint' 为键 */
export async function saveSourceOptionsApi(options: Record<string, SourceOptions>): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('PUT', '/api/source-options', { options })
}

/** 单源连通性测试（用当前输入框的草稿凭据实测一次，不落库） */
export async function testSourceApi(
  sourceId: string,
  credentials?: SourceCredentials,
): Promise<SourceTestResult> {
  if (MOCK_ENABLED) {
    // 演示模式：给一个固定成功响应，避免设置页在无后端时按钮失效
    return {
      ok: true,
      keyword: '周杰伦 东风破',
      count: 8,
      elapsedMs: 320,
      sample: { title: '东风破', artist: '周杰伦', album: '叶惠美' },
    }
  }
  return request<SourceTestResult>('POST', '/api/credentials/test', { sourceId, credentials })
}

/* ============================================================
   任务端点封装（P1）：后端 ScheduleTask.lastRunAt ↔ 前端 lastRun 展示文案；
   运行批次含 trigger/demo 元数据（前端 TaskRunLog 只展示，字段并入 startedAt 文案）
   ============================================================ */

/** 后端任务形状（与 src/lib/types.ts 对齐） */
type RemoteTask = Omit<ScheduleTask, 'lastRun'> & { demo: boolean; lastRunAt: string | null }

/** CurrentRun（执行器 / 批量操作当前运行状态） */
export type CurrentRun = {
  taskId: string
  runId: string
  demo: boolean
  /** 当前子任务是否演练（任务运行时可能逐子任务不同） */
  subtaskDemo?: boolean
  trigger: 'schedule' | 'manual'
  subtaskIndex: number
  /** 本次运行启用的子任务总数（整体进度分母）；批量操作缺省 */
  stepCount?: number
  subtask: string | null
  processed: number
  total: number
  startedAt: string
  /** 批量操作展示名（如「乱码修复 · 12 首」）；任务运行为空 */
  label?: string
  /** 批量操作类型 key（与工作台操作 key 对应） */
  actionKey?: string
  queuePosition?: number
  queuedAt?: string
  /** 关联的队列作业 id；供取消接口按作业寻址 */
  queueId?: string
  /** 用户已请求取消；运行器在检查点响应后以「已取消」收尾 */
  cancelRequested?: boolean
}

export type QueuedRun = {
  queueId: string
  taskId: string
  dedupeKey: string
  kind: 'task' | 'action'
  label: string
  demo: boolean
  trigger: 'schedule' | 'manual'
  queuedAt: string
  position: number
  actionKey?: string
}

export type QueueSnapshot = {
  current: CurrentRun | null
  pending: QueuedRun[]
  running: boolean
}

export type TasksResponse = {
  tasks: ScheduleTask[]
  current: CurrentRun | null
  enabledCount: number
}

/** ISO 时间 → 「上次执行」展示文案（与 mock 数据风格一致） */
function describeLastRun(lastRunAt: string | null): string {
  if (!lastRunAt) return '尚未执行'
  const date = new Date(lastRunAt)
  if (Number.isNaN(date.getTime())) return '尚未执行'
  const pad = (value: number) => String(value).padStart(2, '0')
  const startOfDay = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000)
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (dayDiff === 0) return `今天 ${clock}`
  if (dayDiff === 1) return `昨天 ${clock}`
  if (date.getFullYear() === new Date().getFullYear())
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

function remoteTaskToLocal(remote: RemoteTask): ScheduleTask {
  const lastRun = describeLastRun(remote.lastRunAt)
  return { ...remote, lastRun }
}

/** 前端任务体 → 后端（lastRun 文案不上传；演练模式是任务级 demo；子任务运行开关只保留出错停止） */
function localTaskToRemote(value: Omit<ScheduleTask, 'id' | 'lastRun'>): Record<string, unknown> {
  const flags: Record<string, { stopOnError: boolean }> = {}
  for (const [type, flag] of Object.entries(value.subtaskFlags ?? {})) {
    if (flag) flags[type] = { stopOnError: flag.stopOnError === true }
  }
  return { ...value, subtaskFlags: flags, demo: value.demo === true }
}

/** 后端运行批次 → 前端 TaskRunLog（trigger/demo 并入批次时间文案） */
function remoteRunToLocal(run: {
  id: string
  startedAt: string
  finishedAt?: string
  duration: string
  status: TaskRunLog['status']
  trigger: 'schedule' | 'manual'
  demo: boolean
  entries: TaskRunLog['entries']
}): TaskRunLog {
  const pad = (value: number) => String(value).padStart(2, '0')
  const started = new Date(run.startedAt)
  const clock = Number.isNaN(started.getTime())
    ? run.startedAt
    : `${pad(started.getMonth() + 1)}-${pad(started.getDate())} ${pad(started.getHours())}:${pad(started.getMinutes())}`
  const tags = [run.demo ? '演练' : '正式', run.trigger === 'manual' ? '手动' : '定时']
  return {
    id: run.id,
    startedAt: `${clock} · ${tags.join('/')}`,
    ...(run.finishedAt ? { finishedAt: clock } : {}),
    duration: run.duration,
    status: run.status,
    entries: run.entries,
  }
}

/** 后端 /api/logs?type=task 行 → 前端日志行（任务名已由后端拼好） */
export type TaskLogRun = {
  id: string
  taskId: string
  taskName: string
  startedAt: string
  finishedAt?: string
  duration: string
  status: TaskRunLog['status']
  trigger: 'schedule' | 'manual'
  demo: boolean
  entries: TaskRunLog['entries']
}

export async function fetchTasks(): Promise<TasksResponse> {
  if (MOCK_ENABLED) {
    const tasks = await mockTasks()
    return {
      tasks,
      current: mockCurrentRun,
      enabledCount: tasks.filter((task) => task.enabled).length,
    }
  }
  const data = await request<{
    tasks: RemoteTask[]
    current: CurrentRun | null
    enabledCount: number
  }>('GET', '/api/tasks')
  return { ...data, tasks: data.tasks.map(remoteTaskToLocal) }
}

/** 当前运行状态（供进度条轮询；无任务运行时返回 null） */
export async function fetchCurrentRun(): Promise<CurrentRun | null> {
  if (MOCK_ENABLED) return mockCurrentRun
  const data = await request<{ current: CurrentRun | null }>('GET', '/api/tasks/current')
  return data.current
}

/** 全局队列快照：当前执行项 + 所有等待中的任务和工作台操作 */
export async function fetchQueue(): Promise<QueueSnapshot> {
  if (MOCK_ENABLED) {
    return { current: mockActionRun ?? mockCurrentRun, pending: [], running: false }
  }
  return request<QueueSnapshot>('GET', '/api/queue')
}

/**
 * 取消队列运行：queueId 命中等待项 → 直接出队；否则对执行中的运行请求协作取消
 * （运行器在进度上报 / 子任务边界响应，结束后批次状态为「已取消」）。
 */
export async function cancelQueueRun(target: { queueId?: string; runId?: string }): Promise<void> {
  if (MOCK_ENABLED) {
    // 开发预览：直接清空演示运行态，队列回到空闲
    mockActionRun = null
    mockCurrentRun = null
    return
  }
  await request<{ cancelled: 'queued' | 'current' }>('POST', '/api/queue/cancel', target)
}

export async function createTask(
  value: Omit<ScheduleTask, 'id' | 'lastRun'>,
): Promise<ScheduleTask> {
  if (MOCK_ENABLED) {
    const created: ScheduleTask = { ...value, id: `task-${Date.now()}`, lastRun: '尚未执行' }
    ;(await mockTasks()).unshift(created)
    return created
  }
  const data = await request<{ task: RemoteTask }>('POST', '/api/tasks', localTaskToRemote(value))
  return remoteTaskToLocal(data.task)
}

export async function updateTask(
  id: string,
  value: Omit<ScheduleTask, 'id' | 'lastRun'>,
): Promise<ScheduleTask> {
  if (MOCK_ENABLED) {
    const tasks = await mockTasks()
    const index = tasks.findIndex((item) => item.id === id)
    if (index < 0) throw new Error(`任务不存在：${id}`)
    // 保留后端维护的 lastRun，只覆盖用户可编辑字段
    const updated: ScheduleTask = { ...value, id, lastRun: tasks[index].lastRun }
    tasks[index] = updated
    return updated
  }
  const data = await request<{ task: RemoteTask }>(
    'PUT',
    `/api/tasks/${id}`,
    localTaskToRemote(value),
  )
  return remoteTaskToLocal(data.task)
}

/** 启停/删除等轻量操作只需要发送差异字段 */
export async function patchTask(id: string, patch: { enabled?: boolean }): Promise<ScheduleTask> {
  if (MOCK_ENABLED) {
    const tasks = await mockTasks()
    const index = tasks.findIndex((item) => item.id === id)
    if (index < 0) throw new Error(`任务不存在：${id}`)
    const updated = { ...tasks[index], ...patch }
    tasks[index] = updated
    return updated
  }
  const data = await request<{ task: RemoteTask }>('PUT', `/api/tasks/${id}`, patch)
  return remoteTaskToLocal(data.task)
}

export async function deleteTask(id: string): Promise<void> {
  if (MOCK_ENABLED) {
    const tasks = await mockTasks()
    const index = tasks.findIndex((item) => item.id === id)
    if (index >= 0) tasks.splice(index, 1)
    return
  }
  await request<unknown>('DELETE', `/api/tasks/${id}`)
}

export type RunTaskResult = {
  current: CurrentRun | null
  queued: boolean
  duplicate: boolean
  position: number
  queueId?: string
}

export async function runTaskApi(id: string, demo?: boolean): Promise<RunTaskResult> {
  if (MOCK_ENABLED) {
    // mock 模式没有后端调度器，只把当前运行状态置为「运行中」供页面展示
    const task = (await mockTasks()).find((item) => item.id === id)
    if (!task) throw new Error(`任务不存在：${id}`)
    mockCurrentRun = {
      taskId: task.id,
      runId: `mock-run-${Date.now()}`,
      demo: demo ?? false,
      trigger: 'manual',
      subtaskIndex: 0,
      subtask: null,
      processed: 0,
      total: 0,
      startedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
    }
    return { current: mockCurrentRun, queued: true, duplicate: false, position: 0 }
  }
  const data = await request<{
    success: boolean
    current: CurrentRun | null
    queued?: boolean
    duplicate?: boolean
    position?: number
    queueId?: string
  }>('POST', `/api/tasks/${id}/run`, demo === undefined ? {} : { demo })
  return {
    current: data.current,
    queued: data.queued !== false,
    duplicate: data.duplicate === true,
    position: data.position ?? 0,
    queueId: data.queueId,
  }
}

/* ---------- mock 模式的任务演示存储 ---------- */

/**
 * mock 模式没有后端，写操作就地改这份内存表，让新建/编辑/启停/删除在
 * 开发预览里也能闭环（刷新页面即回到演示初始值）。
 */
let mockTaskStore: ScheduleTask[] | null = null

async function mockTasks(): Promise<ScheduleTask[]> {
  if (!mockTaskStore) {
    const { initialTasks } = await import('@/data/mock-data')
    mockTaskStore = [...initialTasks]
  }
  return mockTaskStore
}

/** mock 模式的当前运行状态（手动触发后置为运行中，供页面展示） */
let mockCurrentRun: CurrentRun | null = null

/** 单任务的运行批次列表（最新在前）；mock 回假数据 */
export async function fetchTaskRuns(taskId: string): Promise<TaskRunLog[]> {
  if (MOCK_ENABLED) return mockTaskRunLogs[taskId] ?? []
  const data = await request<{ runs: Parameters<typeof remoteRunToLocal>[0][] }>(
    'GET',
    `/api/tasks/${taskId}/runs`,
  )
  return data.runs.map(remoteRunToLocal)
}

/** 定时任务日志（日志页 schedule 分区）：摊平行的原始批次 */
export async function fetchTaskLogs(): Promise<TaskLogRun[]> {
  if (MOCK_ENABLED) {
    const runs: TaskLogRun[] = []
    // 用同一份内存任务表，开发预览里新建的任务也能在日志页看到归属
    for (const task of await mockTasks()) {
      for (const batch of mockTaskRunLogs[task.id] ?? []) {
        runs.push({
          id: batch.id,
          taskId: task.id,
          taskName: task.name,
          startedAt: batch.startedAt,
          ...(batch.finishedAt ? { finishedAt: batch.finishedAt } : {}),
          duration: batch.duration,
          status: batch.status,
          trigger: batch.entries.some((e) => e.message.includes('手动')) ? 'manual' : 'schedule',
          demo: false,
          entries: batch.entries,
        })
      }
    }
    return runs
  }
  const data = await request<{ runs: TaskLogRun[]; total: number }>('GET', '/api/logs?type=task')
  return data.runs
}

export async function clearTaskLogs(): Promise<void> {
  if (MOCK_ENABLED) return
  await request<unknown>('DELETE', '/api/logs?type=task')
}

/* ============================================================
   批量操作（曲库工作台 → POST /api/actions）
   ============================================================ */

/** 工作台操作 key（split/zh 与后端子任务名不同，提交时由调用方映射） */
export type BatchActionRequestKey =
  | 'garbled'
  | 'split-cue'
  | 'zh-convert'
  | 'voiceprint'
  | 'scrape'
  | 'organize'
  | 'duplicate'
  | 'clean'
  | 'convert'
  | 'replace'
  | 'index'
  | 'loudness'
export type RunActionResponse = {
  ok: boolean
  started: boolean
  runId?: string
  queueId?: string
  position?: number
  queued?: boolean
  duplicate?: boolean
  message?: string
}

/** mock 模式的批量运行态：仅用于开发预览进度条 */
let mockActionRun: CurrentRun | null = null

export async function runBatchActionApi(input: {
  action: BatchActionRequestKey
  trackPaths: string[]
  demo?: boolean
  params?: Record<string, unknown>
}): Promise<RunActionResponse> {
  if (MOCK_ENABLED) {
    if (mockActionRun) return { ok: false, started: false, message: '已有批量操作在执行' }
    if (
      input.trackPaths.length === 0 &&
      !(input.params as { folderPaths?: string[] } | undefined)?.folderPaths?.length
    ) {
      return { ok: true, started: false, message: '未选择任何曲目或文件夹' }
    }
    const ACTION_LABELS: Record<BatchActionRequestKey, string> = {
      garbled: '乱码修复',
      'split-cue': '切割 CUE 音轨',
      'zh-convert': '简繁转换',
      voiceprint: '声纹识别',
      scrape: '联网检索',
      organize: '整理文件',
      duplicate: '重复文件检查',
      clean: '清理空文件夹',
      convert: '格式转换',
      replace: '替换文本',
      index: '同步曲库',
      loudness: '响度归一化',
    }
    mockActionRun = {
      taskId: `action-${input.action}`,
      runId: `mock-act-${Date.now()}`,
      demo: input.demo ?? false,
      trigger: 'manual',
      subtaskIndex: 0,
      subtask: input.action,
      processed: 0,
      total: input.trackPaths.length,
      startedAt: new Date().toISOString(),
      label: `${ACTION_LABELS[input.action]} · ${input.trackPaths.length} 首`,
      actionKey: input.action,
    }
    return { ok: true, started: true, runId: mockActionRun.runId }
  }
  return request<RunActionResponse>('POST', '/api/actions', input)
}

/** 批量操作当前运行状态（无操作时为 null） */
export async function fetchActionCurrentRun(): Promise<CurrentRun | null> {
  if (MOCK_ENABLED) {
    // 开发预览：轮询时推进进度，跑完自动清空
    if (!mockActionRun) return null
    mockActionRun.processed += Math.max(1, Math.ceil(mockActionRun.total / 10))
    if (mockActionRun.processed >= mockActionRun.total) {
      mockActionRun = null
      return null
    }
    return mockActionRun
  }
  const data = await request<{ current: CurrentRun | null }>('GET', '/api/actions/current')
  return data.current
}

/* ============================================================
   歌曲元数据编辑（曲库工作台抽屉 → PUT /api/songs/:id）

   宿主 songs.update 仅开放 title/artist/album/coverUrl/duration/isVideo，
   前端编辑范围收窄到标题/艺术家/专辑/视频标记；year/genre/isrc 等字段
   宿主不开放更新，抽屉内保持只读。
   ============================================================ */

/** 抽屉编辑提交的字段（hostSongId 为必填锚点，由调用方单独传） */
export type TrackMetaPatch = {
  title: string
  artist: string
  album: string
}

/** 更新后的时间戳（宿主返回 updated_at 时用于刷新「入库/更新时间」展示） */
export async function updateTrackMetaApi(
  hostSongId: number,
  patch: TrackMetaPatch,
): Promise<{ updatedAt?: string }> {
  if (MOCK_ENABLED) {
    const { tracks } = await import('@/data/mock-data')
    const target = tracks.find((t) => t.hostSongId === hostSongId)
    if (!target) throw new Error('演示曲目不存在')
    target.title = patch.title
    target.artist = patch.artist
    target.album = patch.album
    target.updatedAt = new Date().toISOString()
    return { updatedAt: target.updatedAt }
  }
  const data = await request<{ song: { updatedAt?: string } }>(
    'PUT',
    `/api/songs/${hostSongId}`,
    patch,
  )
  return { updatedAt: data.song?.updatedAt }
}

/** 歌词种类：api=songloft 宿主歌词链路；file=音频同目录同名 .lrc 文件 */
export type LyricKind = 'api' | 'file'

/** 歌曲扩展元数据（插件 storage；宿主 songs 表未覆盖的字段，按 hostSongId 索引） */
export type SongMeta = {
  artists?: string[]
  albumArtist?: string
  year?: number
  genre?: string
  language?: string
  albumType?: string
  intro?: string
  description?: string
  discNumber?: number
  trackNumber?: number
  totalTracks?: number
  totalDiscs?: number
}

/** 读取歌曲扩展元数据（无记录时返回空对象） */
export async function fetchSongMetaApi(hostSongId: number): Promise<SongMeta> {
  if (MOCK_ENABLED) return {}
  const data = await request<{ meta: SongMeta }>(`GET`, `/api/songs/${hostSongId}/meta`)
  return data.meta ?? {}
}

/** 保存歌曲扩展元数据（整体覆盖；字段白名单在后端过滤） */
export async function saveSongMetaApi(hostSongId: number, meta: SongMeta): Promise<SongMeta> {
  if (MOCK_ENABLED) return meta
  const data = await request<{ meta: SongMeta }>('PUT', `/api/songs/${hostSongId}/meta`, { meta })
  return data.meta ?? meta
}

/**
 * 音频免鉴权下载地址（publicPaths 前缀匹配）：插件 302 到宿主 play 端点
 * （附插件 token），浏览器 <a download> 直接触发保存。
 */
export function songDownloadUrl(hostSongId: number): string {
  if (apiMode === 'local') return `${API_BASE}/api/download/${hostSongId}`
  return `${window.location.origin}/api/v1/jsplugin/${PLUGIN_ENTRY_PATH}/api/download/${hostSongId}`
}

/**
 * 上传/替换自定义封面：提交图片 dataURL（png/jpeg/webp/gif，≤8MB）。
 * 宿主桥 apiPut 会把参数 JSON.stringify，所以这里统一传对象 { dataUrl }，
 * 后端按同一结构解析；只有 local 联调模式直接发裸文本。
 */
export async function uploadCoverApi(hostSongId: number, dataUrl: string): Promise<void> {
  if (MOCK_ENABLED) return
  if (apiMode === 'host') {
    const b = bridge()
    if (!b) throw new Error('宿主桥接不可用')
    try {
      await b.apiPut(`/api/covers/${hostSongId}`, { dataUrl })
      return
    } catch (err) {
      throw new Error(extractBridgeError(err, 'PUT', `/api/covers/${hostSongId}`))
    }
  }
  const res = await fetch(`${API_BASE}/api/covers/${hostSongId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl }),
  })
  if (!res.ok) throw new Error(`封面上传失败（HTTP ${res.status}）`)
  await res.json().catch(() => undefined)
}

/** 读取歌词（kind=file 不存在时 lyric 为空串且 exists=false） */
export async function fetchLyricApi(
  hostSongId: number,
  kind: LyricKind,
): Promise<{ lyric: string; exists?: boolean }> {
  if (MOCK_ENABLED) {
    const { tracks } = await import('@/data/mock-data')
    const target = tracks.find((t) => t.hostSongId === hostSongId)
    return {
      lyric: kind === 'file' ? (target ? `[00:01.00]${target.title} 演示歌词` : '') : '',
      exists: kind === 'file',
    }
  }
  return request<{ lyric: string; exists?: boolean }>(
    'GET',
    `/api/songs/${hostSongId}/lyric?kind=${kind}`,
  )
}

/** 保存歌词；失败抛错由调用方提示 */
export async function saveLyricApi(
  hostSongId: number,
  kind: LyricKind,
  lyric: string,
): Promise<void> {
  if (MOCK_ENABLED) return
  await request('PUT', `/api/songs/${hostSongId}/lyric?kind=${kind}`, { lyric })
}

/** 插件在宿主的 entry_path（与 plugin.json 保持一致），用于拼插件 API 绝对前缀 */
const PLUGIN_ENTRY_PATH = 'library-organizer'

/** 宿主当前用户 token：优先宿主桥导出，HarmonyOS WebView 走 localStorage/URL 兜底 */
function hostAuthToken(): string {
  const b = bridge()
  if (b?.getAuthToken) {
    try {
      const token = b.getAuthToken()
      if (token) return token
    } catch {
      // 桥接实现异常时继续走兜底
    }
  }
  try {
    const raw = localStorage.getItem('songloft-auth')
    if (raw) {
      const token = (JSON.parse(raw) as { accessToken?: string }).accessToken
      if (token) return token
    }
  } catch {
    // 忽略 localStorage 不可用
  }
  try {
    return new URLSearchParams(window.location.search).get('access_token') ?? ''
  } catch {
    return ''
  }
}

/** local 联调模式下从 VITE_API_BASE 剥掉插件前缀，得到宿主基址 */
function hostBaseForLocal(): string {
  const suffix = `/api/v1/jsplugin/${PLUGIN_ENTRY_PATH}`
  return API_BASE.endsWith(suffix) ? API_BASE.slice(0, -suffix.length) : API_BASE
}

/**
 * 宿主 origin + 可能的子路径前缀。
 * 宿主可能把整个站点挂在反代子路径下（如 /songloft/api/v1/jsplugin/...），
 * 此时 location.origin 不含前缀，宿主自己的桥接 shim 也是从 pathname 里截取的。
 */
function hostOriginBase(): string {
  const prefix = window.location.pathname.match(/^(.*?)\/api\/v1\/jsplugin\//)?.[1] ?? ''
  return `${window.location.origin}${prefix}`
}

/**
 * 封面 <img> 可直接使用的地址。
 *
 * 后端下发的是宿主自己的封面端点（/api/v1/songs/{id}/cover?v=<updated_at>）
 * 或第三方 CDN 绝对地址。宿主封面端点需要鉴权，而 <img> 无法自定义请求头，
 * 因此改用宿主鉴权中间件同样支持的 ?access_token= query 形式直连：
 * - data:/http(s): 原样（mock 演示数据、第三方 CDN）
 * - 宿主端点路径：补宿主 origin + access_token
 *   - host 模式：页面本身运行在宿主 origin 下，用 location.origin（含子路径前缀）
 *   - local 联调模式：剥掉 VITE_API_BASE 的插件前缀得到宿主基址
 */
export function coverSrcUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  if (/^(data|https?):/i.test(url)) return url
  const path = url.startsWith('/') ? url : `/${url}`
  const base = apiMode === 'local' ? hostBaseForLocal() : hostOriginBase()
  const token = hostAuthToken()
  // 拿不到 token 时不追加空参数（请求会 401，但至少不会掩盖真正原因）
  if (!token) return `${base}${path}`
  return `${base}${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`
}
