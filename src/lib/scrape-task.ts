/* ============================================================
   联网检索子任务：按启用源顺序查询 → 匹配评分 → songs.update 写入。
   已入库歌曲为处理单位（songs.update 需要歌曲 id）；
   匹配三指标：标题/艺术家/专辑，按 matchMode 决定严格程度。
   ============================================================ */

import { findSourceDef } from './scrape-sources'
import type { ScrapeSearchHit, SourceCredentials } from './scrape-sources'
import type { RunLogEntry, SubtaskType } from './types'

/** 源 id → 凭据（与 types.ts SourceCredentialsMap 同形，这里本地别名避免循环导入） */
type CredentialsMap = Record<string, SourceCredentials>

export type ScrapeSettings = {
  matchMode: '宽松模式' | '标准模式' | '严格模式'
  sources: string[]
  fields: string[]
  skipMatched: boolean
  sameDirAsAlbum: boolean
}

type PendingSong = {
  id: number
  title: string
  artist: string
  album: string
  duration: number
}

/** 单源基础配置（设置页每张卡片的通用三项 + 该源自有配置） */
export type PerSourceOptions = {
  timeoutSec: number
  retries: number
  cache: boolean
  /** 该源自有配置（网易云：搜索结果数量 / 歌词格式优先级） */
  custom?: unknown
}
export type PerSourceOptionsMap = Record<string, PerSourceOptions>

export type ScrapeOutcome = {
  entries: RunLogEntry[]
  failed: boolean
}

const now = () => new Date().toISOString().slice(11, 19)

function entry(level: RunLogEntry['level'], message: string): RunLogEntry {
  return { time: now(), level, subtask: 'scrape' as SubtaskType, message }
}

/** 设置解析（空配置回退默认：标准模式、全部启用源、全部可写字段） */
function parseSettings(raw: Record<string, unknown>, enabledSourceNames: string[]): ScrapeSettings {
  const matchMode =
    raw.matchMode === '宽松模式' || raw.matchMode === '严格模式' ? raw.matchMode : '标准模式'
  const sourceList = Array.isArray(raw.sources)
    ? raw.sources.filter((s): s is string => typeof s === 'string')
    : enabledSourceNames
  const fields = Array.isArray(raw.fields)
    ? raw.fields.filter((f): f is string => typeof f === 'string')
    : ['标题', '艺术家', '专辑', '专辑艺术家', '专辑封面']
  return {
    matchMode,
    sources: sourceList,
    fields,
    skipMatched: raw.skipMatched === true,
    sameDirAsAlbum: raw.sameDirAsAlbum === true,
  }
}

/** 规范化文本：去括号注释、空白折叠、简繁/全半角不区分（交给包含判断） */
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s*[（(].*?[)）]\s*/g, ' ') // 去括号注释（Live 版、feat. 等）
    .replace(/\s+/g, ' ')
    .trim()
}

/** 单指标匹配等级：0=完全一致 1=包含 2=不匹配 */
function matchLevel(haystack: string, needle: string): number {
  const h = normalizeText(haystack)
  const n = normalizeText(needle)
  if (n === '') return 1 // 待匹配侧缺失视为不阻断（宽松处理）
  if (h === n) return 0
  if (h.includes(n) || n.includes(h)) return 1
  return 2
}

/** 按 matchMode 判定命中；总等级越小越优先 */
function isMatch(
  hit: ScrapeSearchHit,
  song: PendingSong,
  mode: ScrapeSettings['matchMode'],
): number | null {
  const title = matchLevel(hit.title, song.title)
  if (title === 2) return null
  const artist = matchLevel(hit.artist, song.artist)
  const album = matchLevel(hit.album, song.album)
  const threshold = mode === '宽松模式' ? 2 : mode === '标准模式' ? 1 : 0
  if (title > threshold || artist > threshold || album > threshold) return null
  return title + artist + album
}

/** 凭据字段的中文说明（缺凭据日志用） */
const CRED_FIELD_LABEL: Record<string, string> = {
  cookie: 'Cookie',
  clientId: 'Client ID',
  clientSecret: 'Client Secret',
}

/** 缺凭据的源及其缺失字段名列表 */
function missingCredentialFields(
  def: NonNullable<ReturnType<typeof findSourceDef>>,
  credentials: CredentialsMap,
): string[] {
  const cred = credentials[def.id] ?? {}
  return (def.requires ?? []).filter((field) => {
    const value = cred[field as keyof typeof cred]
    return typeof value !== 'string' || value.trim() === ''
  })
}

/** 本次运行的检索结果缓存（key=源 id|关键词）；缓存开关关闭时直接穿透 */
const hitCache = new Map<string, ScrapeSearchHit[]>()

/** 带重试的检索调用：失败按源配置重试，全部失败返回空数组 */
async function searchWithRetry(
  def: NonNullable<ReturnType<typeof findSourceDef>>,
  keyword: string,
  options: PerSourceOptions,
  credentials: CredentialsMap,
): Promise<ScrapeSearchHit[]> {
  const cacheKey = `${def.id}|${keyword}`
  if (options.cache) {
    const cached = hitCache.get(cacheKey)
    if (cached) return cached
  }
  if (!def.search) return []
  const timeoutMs = Math.max(1, Math.round(options.timeoutSec * 1000))
  const attempts = Math.max(0, Math.floor(options.retries)) + 1
  for (let i = 0; i < attempts; i++) {
    try {
      const hits = await def.search(keyword, timeoutMs, credentials[def.id], options.custom)
      if (options.cache) hitCache.set(cacheKey, hits)
      return hits
    } catch {
      // 最后一次仍失败则交给上层按「未命中」处理
      if (i === attempts - 1) return []
      await new Promise<void>((resolve) => setTimeout(resolve, 300 * (i + 1)))
    }
  }
  return []
}

/** 一首歌的检索与写入；返回写入的日志条目 */
async function scrapeOne(
  song: PendingSong,
  settings: ScrapeSettings,
  sourceOptions: PerSourceOptionsMap,
  demo: boolean,
  credentials: CredentialsMap,
): Promise<{ ok: boolean; message: string; applied: string[] }> {
  const keyword = `${song.artist} ${song.title}`.trim()
  for (const sourceName of settings.sources) {
    const def = findSourceDef(sourceName)
    if (!def?.search) continue // 宿主无可用接口的源（运行日志统一说明）
    const options: PerSourceOptions = sourceOptions[def.id] ?? {
      timeoutSec: 15,
      retries: 1,
      cache: true,
    }
    const hits = await searchWithRetry(def, keyword, options, credentials)
    let best: { hit: ScrapeSearchHit; score: number } | null = null
    for (const hit of hits) {
      const score = isMatch(hit, song, settings.matchMode)
      if (score !== null && (best === null || score < best.score)) {
        best = { hit, score }
      }
    }
    if (!best) continue

    const applied: string[] = []
    const fields = settings.fields
    const update: { title?: string; artist?: string; album?: string; coverUrl?: string } = {}
    if (fields.includes('标题') && best.hit.title) {
      update.title = best.hit.title
      applied.push(`标题=${best.hit.title}`)
    }
    if (fields.includes('艺术家') && best.hit.artist) {
      update.artist = best.hit.artist
      applied.push(`艺术家=${best.hit.artist}`)
    }
    if (fields.includes('专辑')) {
      update.album = best.hit.album || song.album
      if (best.hit.album) applied.push(`专辑=${best.hit.album}`)
    }
    if (fields.includes('专辑封面') && best.hit.coverUrl) {
      update.coverUrl = best.hit.coverUrl
      applied.push('封面')
    }
    if (Object.keys(update).length === 0) {
      return { ok: false, message: `「${song.title}」命中但无可写字段`, applied: [] }
    }
    if (!demo) {
      try {
        await songloft.songs.update(song.id, update)
      } catch (err) {
        return {
          ok: false,
          message: `「${song.title}」写入失败：${err instanceof Error ? err.message : String(err)}`,
          applied: [],
        }
      }
    }
    return { ok: true, message: `「${song.title}」← ${def.name}（${applied.join('，')}）`, applied }
  }
  return { ok: false, message: `「${song.title}」全部源未匹配`, applied: [] }
}

/** scrape 子任务主体（subtasks.ts 调用） */
export async function runScrapeSubtask(
  songs: PendingSong[],
  rawSettings: Record<string, unknown>,
  sourceOptions: PerSourceOptionsMap,
  demo: boolean,
  enabledSourceNames: string[],
  credentials: CredentialsMap = {},
  /** 逐首日志出口：任务运行时实时流入批次（executor 节流落盘）；缺省回落本地收集 */
  onLog?: (e: RunLogEntry) => void,
): Promise<ScrapeOutcome> {
  const entries: RunLogEntry[] = []
  const emit = onLog ?? ((e: RunLogEntry) => entries.push(e))
  const settings = parseSettings(rawSettings, enabledSourceNames)
  const unsupported = settings.sources
    .map((name) => findSourceDef(name))
    .filter((d) => d && !d.search)
    .map((d) => d!.name)
  if (unsupported.length > 0) {
    entries.push(entry('warn', `以下源暂无可用检索接口，已跳过：${unsupported.join('、')}`))
  }
  // 缺凭据的源：跳过并提示去设置页配置（咪咕无 Token 必 403、Spotify 无凭据无法认证）
  const missingCreds: string[] = []
  for (const name of settings.sources) {
    const def = findSourceDef(name)
    if (!def?.requires?.length) continue
    const missing = missingCredentialFields(def, credentials)
    if (missing.length === def.requires.length) {
      missingCreds.push(
        `${def.name}（缺 ${missing.map((f) => CRED_FIELD_LABEL[f] ?? f).join('、')}）`,
      )
    }
  }
  if (missingCreds.length > 0) {
    entries.push(
      entry(
        'warn',
        `以下源未配置凭据，已跳过（在设置页 → 网络检索源里配置）：${missingCreds.join('、')}`,
      ),
    )
  }
  // sameDirAsAlbum：按文件夹整批匹配需要宿主按目录分组查询接口，本版逐首匹配
  if (settings.sameDirAsAlbum) {
    entries.push(entry('info', '「同目录解释为同个专辑」本版按逐首匹配执行'))
  }
  const supported = settings.sources.filter((name) => findSourceDef(name)?.search)
  if (supported.length === 0) {
    return {
      entries: [...entries, entry('warn', '无可用检索源，跳过')],
      failed: false,
    }
  }

  // skipMatched：标题+艺术家+专辑齐全的曲目不再查询
  const pendingList = settings.skipMatched
    ? songs.filter((s) => !(s.title !== '' && s.artist !== '' && s.album !== ''))
    : songs
  if (settings.skipMatched) {
    entries.push(
      entry('info', `跳过匹配：${songs.length - pendingList.length} 首标签齐全，不再查询`),
    )
  }
  if (pendingList.length === 0) {
    entries.push(entry('success', '全部曲目标签齐全，无需检索'))
    return { entries, failed: false }
  }

  entries.push(
    entry(
      'info',
      `待检索 ${pendingList.length} 首（${settings.matchMode}，源：${supported.join(' → ')}）`,
    ),
  )
  let matched = 0
  let missed = 0
  let writeFailed = 0
  for (const song of pendingList) {
    const outcome = await scrapeOne(song, settings, sourceOptions, demo, credentials)
    if (outcome.ok) matched++
    else if (outcome.message.includes('写入失败')) writeFailed++
    else missed++
    emit(entry(outcome.ok ? 'success' : 'warn', outcome.message))
    await new Promise<void>((resolve) => setTimeout(resolve, 0)) // 让出事件循环
  }
  const summary = demo
    ? `演练：命中 ${matched}，未匹配 ${missed}`
    : `检索完成：${matched} 更新，${missed} 未匹配${writeFailed > 0 ? `，${writeFailed} 写入失败` : ''}`
  entries.push(entry(matched > 0 || missed === 0 ? 'success' : 'warn', summary))
  return { entries, failed: false }
}
