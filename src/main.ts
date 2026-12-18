/* ============================================================
   插件后端入口：生命周期 + 请求分发
   ============================================================ */

import type { HTTPRequest, HTTPResponse } from '@songloft/plugin-sdk'
import { jsonResponse } from '@songloft/plugin-sdk'
import { utf8BytesToString } from './lib/garbled'
import {
  fetchKugouLyric,
  fetchKuwoLyric,
  fetchMiguLyric,
  fetchNeteaseLyric,
  fetchQQLyric,
  searchKuwo,
} from './lib/scrape-sources'
import { getGeneralSettings, getSourceCredentials, getSourceOptions } from './lib/storage'
import type {
  KugouCustomOptions,
  KuwoCustomOptions,
  MiguCustomOptions,
  NeteaseCustomOptions,
  QQCustomOptions,
} from './lib/types'
import { prebuildConverters } from './lib/zh-convert'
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

/** 探测宿主服务版本；/health 只有 status，版本在 /api/v1/version */
async function probeServerVersion(): Promise<string> {
  try {
    const token = await songloft.plugin.getToken()
    const host = await songloft.plugin.getHostUrl()
    const res = await fetch(`${host}/api/v1/version?access_token=${token}`, {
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
    body = req.body
      ? (JSON.parse(
          typeof req.body === 'string' ? req.body : utf8BytesToString(req.body as Uint8Array),
        ) as typeof body)
      : {}
  } catch {
    return jsonResponse({}, 400)
  }
  const title = typeof body.title === 'string' ? body.title : ''
  const artist = typeof body.artist === 'string' ? body.artist : ''
  if (!title) return jsonResponse({}, 400)

  // 整体 deadline 预算：宿主回调链路有自身的超时上限，五源串行退化
  // 最坏 150s 会让宿主侧早已超时、结果白算。给整条链 60s 预算，每源
  // 开始前检查剩余时间，不足时跳过后续源（当前源的源内 timeoutSec 仍
  // 生效，deadline 只做跨源的粗粒度闸门）。
  const DEADLINE_MS = 60_000
  const deadline = Date.now() + DEADLINE_MS
  const budgetLeft = () => deadline - Date.now()

  const neteaseLyric = await searchNeteaseLyric(title, artist)
  if (neteaseLyric) return jsonResponse({ lyric: neteaseLyric })

  // 网易云未命中时依次退化到 QQ / 咪咕 / 酷我，每个源都可按自己的
  // custom.lyricEnabled 单独关闭（未设置视为开启）
  const qq = await getSourceOptions('qq')
  if (budgetLeft() > 0 && ((qq.custom ?? {}) as QQCustomOptions).lyricEnabled !== false) {
    const qqLyric = await searchQQLyric(title, artist)
    if (qqLyric) return jsonResponse({ lyric: qqLyric })
  }

  const migu = await getSourceOptions('migu')
  if (budgetLeft() > 0 && ((migu.custom ?? {}) as MiguCustomOptions).lyricEnabled !== false) {
    const miguLyric = await searchMiguLyric(title, artist)
    if (miguLyric) return jsonResponse({ lyric: miguLyric })
  }

  const kuwo = await getSourceOptions('kuwo')
  if (budgetLeft() > 0 && ((kuwo.custom ?? {}) as KuwoCustomOptions).lyricEnabled !== false) {
    const kuwoLyric = await searchKuwoLyric(title, artist)
    if (kuwoLyric) return jsonResponse({ lyric: kuwoLyric })
  }

  const kugou = await getSourceOptions('kugou')
  if (budgetLeft() > 0 && ((kugou.custom ?? {}) as KugouCustomOptions).lyricEnabled !== false) {
    const kugouLyric = await fetchKugouLyric(
      [artist, title].filter(Boolean).join(' '),
      Math.min(Math.round(kugou.timeoutSec * 1000), Math.max(budgetLeft(), 0) || 1),
    )
    if (kugouLyric) return jsonResponse({ lyric: kugouLyric })
  }
  return jsonResponse({})
}

/** 网易云歌词：搜索取 id → 按「歌词格式优先级」取歌词 */
async function searchNeteaseLyric(title: string, artist: string): Promise<string | null> {
  // 网易云自有配置：搜索结果数量（用于取 id）与歌词格式优先级
  const netease = await getSourceOptions('netease')
  const neteaseCustom = (netease.custom ?? {}) as NeteaseCustomOptions
  const timeoutMs = Math.round(netease.timeoutSec * 1000)
  // 先用搜索接口拿网易歌曲 id，再按 id 取 LRC
  const keyword = `${artist} ${title}`.trim()
  const limit = Math.min(50, Math.max(1, Math.round(neteaseCustom.searchLimit ?? 10)))
  const searchUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(keyword)}&type=1&limit=${limit}`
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
        return await fetchNeteaseLyric(
          String(songId),
          timeoutMs,
          neteaseCustom.lyricFormats ?? ['基础歌词'],
        )
      }
    }
  } catch {
    // 查询失败按无歌词处理
  }
  return null
}

/** QQ 音乐歌词：搜索取 mid → lyric 接口取 base64 LRC */
async function searchQQLyric(title: string, artist: string): Promise<string | null> {
  const qq = await getSourceOptions('qq')
  const qqCustom = (qq.custom ?? {}) as QQCustomOptions
  const timeoutMs = Math.round(qq.timeoutSec * 1000)
  const cookie = (await getSourceCredentials()).qq?.cookie
  const keyword = [artist, title].filter(Boolean).join(' ')
  const body = JSON.stringify({
    comm: { ct: 19, cv: 1869 },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        search_type: 0,
        query: keyword,
        page_num: 1,
        num_per_page: Math.min(50, Math.max(1, Math.round(qqCustom.searchLimit ?? 10))),
      },
    },
  })
  const trimmed = cookie?.trim()
  try {
    const res = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Fetch-Timeout-Ms': String(timeoutMs),
        Referer: 'https://y.qq.com/',
        ...(trimmed ? { Cookie: trimmed } : {}),
      },
      body,
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      req?: { data?: { body?: { song?: { mid?: string }[] } } }
    }
    const mid = data.req?.data?.body?.song?.[0]?.mid
    if (!mid) return null
    return await fetchQQLyric(mid, timeoutMs, trimmed)
  } catch {
    return null
  }
}

/** 咪咕音乐歌词：搜索取 lyricUrl → 直接拉取 LRC 文本 */
async function searchMiguLyric(title: string, artist: string): Promise<string | null> {
  const migu = await getSourceOptions('migu')
  const miguCustom = (migu.custom ?? {}) as MiguCustomOptions
  // 该源自有「请求超时」优先于基础配置
  const timeoutMs = Math.round((miguCustom.requestTimeoutSec ?? migu.timeoutSec) * 1000)
  const keyword = [artist, title].filter(Boolean).join(' ')
  const searchSwitch = JSON.stringify({
    song: 1,
    album: 0,
    singer: 0,
    tagSong: 1,
    mvSong: 0,
    bestShow: 1,
  })
  const limit = Math.min(50, Math.max(1, Math.round(miguCustom.searchLimit ?? 10)))
  const url =
    'https://c.musicapp.migu.cn/v1.0/content/search_all.do' +
    `?text=${encodeURIComponent(keyword)}&pageNo=1&pageSize=${limit}&isCopyright=1&sort=1` +
    `&searchSwitch=${encodeURIComponent(searchSwitch)}`
  try {
    const res = await fetch(url, {
      headers: {
        'X-Fetch-Timeout-Ms': String(timeoutMs),
        appid: 'ce',
        channel: '014X031',
        subchannel: '014X031',
        ua: 'Ios_migu',
        version: '6.8.8',
        Origin: 'https://y.migu.cn',
        Referer: 'https://y.migu.cn/app/v4/zt/2022/music/index.html',
        Accept: 'application/json, text/plain, */*',
      },
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      code?: string
      songResultData?: { result?: { lyricUrl?: string }[] }
    }
    if (data.code !== '000000') return null
    const lyricUrl = data.songResultData?.result?.[0]?.lyricUrl
    if (!lyricUrl) return null
    return await fetchMiguLyric(lyricUrl, timeoutMs)
  } catch {
    return null
  }
}

/** 酷我音乐歌词：复用搜索拿 rid → songinfoandlrc 取逐行歌词拼成 LRC */
async function searchKuwoLyric(title: string, artist: string): Promise<string | null> {
  const kuwo = await getSourceOptions('kuwo')
  const timeoutMs = Math.round(kuwo.timeoutSec * 1000)
  const keyword = [artist, title].filter(Boolean).join(' ')
  // 歌词只要首条结果，固定取 1 条，避免按搜索数量配置浪费流量
  const hits = await searchKuwo(keyword, timeoutMs, undefined, { searchLimit: 1 })
  const rid = hits[0]?.sourceSongId
  if (!rid) return null
  return fetchKuwoLyric(rid, timeoutMs)
}

/** 宿主封面回调：POST /cover-search body {title, artist, album?} → {cover_url} | {} */
async function handleCoverSearch(req: HTTPRequest): Promise<HTTPResponse> {
  let body: { title?: unknown; artist?: unknown; album?: unknown } = {}
  try {
    body = req.body
      ? (JSON.parse(
          typeof req.body === 'string' ? req.body : utf8BytesToString(req.body as Uint8Array),
        ) as typeof body)
      : {}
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
  // 简繁转换字典 Trie 预构建：CPU 密集同步操作提前到初始化，避免首个
  // zh-convert 请求被秒级构建卡住事件循环
  prebuildConverters()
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
