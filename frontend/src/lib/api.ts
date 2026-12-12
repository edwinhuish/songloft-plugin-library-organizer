/* ============================================================
   前端 API 层：三模式数据源（宿主 WebView / 本地后端联调 / mock）

   - 宿主环境（插件页面在 WebView 内运行）：window.SongloftPlugin.apiGet/apiPost
     由宿主注入 common.js 提供，路径相对插件根（/api/...），自动带鉴权。
   - local 模式（浏览器直接打开 Vite dev server 联调后端）：
     VITE_API_BASE 指向插件后端（如 http://127.0.0.1:8080/api/v1/jsplugin/library-organizer），
     直连 fetch；鉴权由联调者自行处理（宿主 token 或后端白名单）。
   - mock 模式（默认）：全部数据来自 data/mock-data.ts，无网络请求。
     判定顺序：显式 VITE_API_MODE > window.SongloftPlugin 存在与否 > mock。
   ============================================================ */

import { activityLogs as mockActivityLogs } from '@/data/mock-data'
import type { ActivityLogEntry, RunLogLevel } from '@/data/mock-data'

export type ApiMode = 'host' | 'local' | 'mock'

type HostBridge = {
  apiGet: (path: string) => Promise<unknown>
  apiPost: (path: string, body?: unknown) => Promise<unknown>
  apiPut: (path: string, body?: unknown) => Promise<unknown>
  apiDelete: (path: string) => Promise<unknown>
}

function detectMode(): ApiMode {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
  const mode = env?.VITE_API_MODE as ApiMode | undefined
  if (mode === 'host' || mode === 'local' || mode === 'mock') return mode
  if (typeof window !== 'undefined' && 'SongloftPlugin' in window) return 'host'
  return 'mock'
}

export const apiMode: ApiMode = detectMode()

const API_BASE: string =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE ?? ''

function bridge(): HostBridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { SongloftPlugin?: HostBridge }).SongloftPlugin ?? null
}

async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  if (apiMode === 'host') {
    const b = bridge()
    if (!b) throw new Error('宿主桥接不可用')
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
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`)
  return (await res.json()) as T
}

/* ============================================================
   后端响应类型（与 src/routes/index.ts 的 jsonResponse 对齐）
   ============================================================ */

export type BootstrapResponse = {
  pluginVersion: string
  serverVersion: string
  ffmpegVersion: string
  stats: {
    trackCount: number
    albumCount: number
    artistCount: number
    totalSizeBytes: number
    folderCount: number
    orphanCount: number
    garbledCount: number
    formatCounts: Record<string, number>
    musicPath: string | null
  }
  settings: {
    writeBackToLibrary: boolean
    registerLyricsProvider: boolean
    registerCoversProvider: boolean
    demoByDefault: boolean
    logRetention: number
    scrapeTimeout: number
  }
  sources: { id: string; name: string; enabled: boolean }[]
}

export type LogsResponse = {
  logs: ActivityLogEntry[]
  total: number
}

/* ============================================================
   各端点封装（mock 模式直接回本地假数据）
   ============================================================ */

export async function fetchBootstrap(): Promise<BootstrapResponse> {
  if (apiMode === 'mock') {
    // mock 模式下设置页已直接读 mock-data，这里只为类型占位
    throw new Error('mock 模式无 bootstrap')
  }
  return request<BootstrapResponse>('GET', '/api/bootstrap')
}

export async function fetchActivityLogs(params?: {
  level?: RunLogLevel[]
  q?: string
}): Promise<LogsResponse> {
  if (apiMode === 'mock') {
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
  if (apiMode === 'mock') return
  await request<unknown>('DELETE', '/api/logs?type=activity')
}

export async function saveSettingsApi(settings: BootstrapResponse['settings']): Promise<void> {
  if (apiMode === 'mock') return
  await request<unknown>('PUT', '/api/settings', settings)
}

export async function saveSourcesApi(sources: BootstrapResponse['sources']): Promise<void> {
  if (apiMode === 'mock') return
  await request<unknown>('PUT', '/api/sources', { sources })
}
