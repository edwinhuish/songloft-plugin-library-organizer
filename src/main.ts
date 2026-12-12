/* ============================================================
   插件后端入口：生命周期 + 请求分发
   ============================================================ */

import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
import { createRouteHandler, registerRoutes } from './routes'

/** 探测宿主机 ffmpeg 版本（command.exec 5s 超时） */
async function probeFfmpegVersion(): Promise<string> {
  try {
    const r = await songloft.command.exec('ffmpeg', ['-version'], { timeout: 5000 })
    if (r.exitCode === 0) {
      const m = r.stdout.match(/ffmpeg version (\S+)/)
      return m ? m[1] : 'unknown'
    }
    return '未检测到'
  } catch {
    return '未检测到'
  }
}

/** 探测宿主服务版本（health 端点） */
async function probeServerVersion(): Promise<string> {
  try {
    const token = await songloft.plugin.getToken()
    const host = await songloft.plugin.getHostUrl()
    const res = await fetch(`${host}/api/v1/health?access_token=${token}`, {
      headers: { 'X-Fetch-Timeout-Ms': '5000' },
    })
    if (res.ok) {
      const data = (await res.json()) as { version?: string }
      return data.version ?? 'unknown'
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

registerRoutes({
  probeFfmpegVersion,
  probeServerVersion,
})

const handleRequest = createRouteHandler()

async function onInit(): Promise<void> {
  songloft.log.info('library-organizer initialized (P0)')
}

async function onDeinit(): Promise<void> {
  songloft.log.info('library-organizer deinitialized')
}

async function onHTTPRequest(req: HTTPRequest): Promise<HTTPResponse> {
  return await handleRequest(req)
}

globalThis.onInit = onInit
globalThis.onDeinit = onDeinit
globalThis.onHTTPRequest = onHTTPRequest
