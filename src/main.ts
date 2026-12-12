/* ============================================================
   插件后端入口：生命周期 + 请求分发
   ============================================================ */

import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
import { jsonResponse } from '@songloft/plugin-sdk'
import { fetchNeteaseLyric } from './lib/scrape-sources'
import { getGeneralSettings } from './lib/storage'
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
  syncProviders,
})

const handleRequest = createRouteHandler()

/* ---------- 歌词 / 封面 provider ---------- */

/** 歌词/封面 provider 注册开关：初始化与设置更新时调用，按设置值对齐注册状态 */
export async function syncProviders(): Promise<void> {
  const settings = await getGeneralSettings()
  try {
    if (settings.registerLyricsProvider) songloft.lyrics.registerProvider()
    else songloft.lyrics.unregisterProvider()
    if (settings.registerCoversProvider) songloft.covers.registerProvider()
    else songloft.covers.unregisterProvider()
    songloft.log.info(
      `providers synced (lyrics=${settings.registerLyricsProvider}, covers=${settings.registerCoversProvider})`,
    )
  } catch (err) {
    songloft.log.warn(`provider 注册失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 宿主歌词回调：POST /lyric-search body {title, artist, album?} → {lyric} | {} */
async function handleLyricSearch(req: HTTPRequest): Promise<HTTPResponse> {
  let body: { title?: unknown; artist?: unknown } = {}
  try {
    body = req.body ? (JSON.parse(String(req.body)) as typeof body) : {}
  } catch {
    return jsonResponse({}, 400)
  }
  const title = typeof body.title === 'string' ? body.title : ''
  const artist = typeof body.artist === 'string' ? body.artist : ''
  if (!title) return jsonResponse({}, 400)
  const general = await getGeneralSettings()
  const timeoutMs = Math.round(general.scrapeTimeout * 1000)
  // 先用搜索接口拿网易歌曲 id，再按 id 取 LRC
  const keyword = `${artist} ${title}`.trim()
  const searchUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(keyword)}&type=1&limit=1`
  try {
    const res = await fetch(searchUrl, {
      headers: { 'X-Fetch-Timeout-Ms': String(timeoutMs), Referer: 'https://music.163.com' },
    })
    if (res.ok) {
      const data = (await res.json()) as {
        result?: { songs?: { id?: number }[] }
      }
      const songId = data.result?.songs?.[0]?.id
      if (typeof songId === 'number') {
        const lyric = await fetchNeteaseLyric(String(songId), timeoutMs)
        return jsonResponse(lyric ? { lyric } : {})
      }
    }
  } catch {
    // 查询失败按无歌词处理
  }
  return jsonResponse({})
}

/** 宿主封面回调：POST /cover-search body {title, artist, album?} → {cover_url} | {} */
async function handleCoverSearch(req: HTTPRequest): Promise<HTTPResponse> {
  let body: { title?: unknown; artist?: unknown; album?: unknown } = {}
  try {
    body = req.body ? (JSON.parse(String(req.body)) as typeof body) : {}
  } catch {
    return jsonResponse({}, 400)
  }
  const title = typeof body.title === 'string' ? body.title : ''
  const artist = typeof body.artist === 'string' ? body.artist : ''
  const album = typeof body.album === 'string' ? body.album : ''
  if (!title) return jsonResponse({}, 400)
  const general = await getGeneralSettings()
  const timeoutMs = Math.round(general.scrapeTimeout * 1000)
  const keyword = [artist, title].filter(Boolean).join(' ')
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(keyword)}&media=music&entity=song&limit=5`
    const res = await fetch(url, { headers: { 'X-Fetch-Timeout-Ms': String(timeoutMs) } })
    if (res.ok) {
      const data = (await res.json()) as {
        results?: {
          trackName?: string
          artistName?: string
          collectionName?: string
          artworkUrl100?: string
        }[]
      }
      const hits = data.results ?? []
      const scored = hits
        .map((hit) => {
          let score = 0
          if (hit.trackName && title && hit.trackName.toLowerCase().includes(title.toLowerCase()))
            score += 2
          if (
            artist &&
            hit.artistName &&
            hit.artistName.toLowerCase().includes(artist.toLowerCase())
          )
            score += 1
          if (
            album &&
            hit.collectionName &&
            hit.collectionName.toLowerCase().includes(album.toLowerCase())
          )
            score += 1
          return score
        })
        .map((score, i) => ({ score, hit: hits[i] }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
      const best = scored[0]?.hit
      if (best?.artworkUrl100) {
        return jsonResponse({ cover_url: best.artworkUrl100.replace('100x100bb', '600x600bb') })
      }
    }
  } catch {
    // 封面查询失败按无结果处理
  }
  return jsonResponse({})
}

async function onInit(): Promise<void> {
  songloft.log.info('library-organizer initialized (P2)')
  await syncProviders()
}

async function onDeinit(): Promise<void> {
  songloft.log.info('library-organizer deinitialized')
}

async function onHTTPRequest(req: HTTPRequest): Promise<HTTPResponse> {
  const path = req.path.split('?')[0]?.replace(/\/+$/, '') || '/'
  // 宿主 provider 回调端点（宿主通过 InvokeHTTP 直接打进来）
  if (req.method === 'POST' && (path === '/lyric-search' || path === '/cover-search')) {
    return path === '/lyric-search' ? await handleLyricSearch(req) : await handleCoverSearch(req)
  }
  return await handleRequest(req)
}

globalThis.onInit = onInit
globalThis.onDeinit = onDeinit
globalThis.onHTTPRequest = onHTTPRequest
