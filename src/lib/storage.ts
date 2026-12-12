/* ============================================================
   配置持久化封装：songloft.storage 之上的 schema 化读写
   ============================================================ */

import { findSourceDefById } from './scrape-sources'
import {
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_SOURCE_OPTIONS,
  DEFAULT_VOICEPRINT_SETTINGS,
} from './types'
import type {
  GeneralSettings,
  ScheduleTask,
  ScrapeSource,
  SourceCredentials,
  SourceCredentialsMap,
  SourceOptions,
  SourceOptionsMap,
} from './types'

/** storage 键名常量（集中管理，避免散落字符串） */
export const STORAGE_KEYS = {
  general: 'settings/general',
  sources: 'settings/sources',
  credentials: 'settings/credentials',
  acoustid: 'settings/acoustid-key',
  sourceOptions: 'settings/source-options',
  tasks: 'tasks/definitions',
  runHistory: 'tasks/run-history',
} as const

/** 任务定义的形状校验（storage 里的旧数据可能不完整） */
export function normalizeTask(raw: Partial<ScheduleTask> & { id?: string }): ScheduleTask | null {
  if (!raw.id || typeof raw.name !== 'string') return null
  const order = Array.isArray(raw.subtaskOrder) ? raw.subtaskOrder : []
  const enabled = Array.isArray(raw.subtasks) ? raw.subtasks : order
  return {
    id: raw.id,
    name: raw.name,
    enabled: raw.enabled === true,
    directory: typeof raw.directory === 'string' ? raw.directory : '',
    demo: raw.demo === true,
    subtasks: enabled,
    subtaskOrder: order.length > 0 ? order : enabled,
    ...(raw.subtaskSettings ? { subtaskSettings: raw.subtaskSettings } : {}),
    ...(raw.subtaskFlags ? { subtaskFlags: raw.subtaskFlags } : {}),
    schedule: raw.schedule ?? { kind: 'daily', time: '02:00' },
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null,
  }
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = (await songloft.storage.get(key)) as T | null
    return value === null || value === undefined ? fallback : value
  } catch {
    return fallback
  }
}

async function writeJson(key: string, value: unknown): Promise<void> {
  await songloft.storage.set(key, value)
}

/** 读通用设置；缺失字段回退默认值（版本升级友好） */
export async function getGeneralSettings(): Promise<GeneralSettings> {
  const stored = await readJson<Partial<GeneralSettings>>(STORAGE_KEYS.general, {})
  return {
    ...DEFAULT_GENERAL_SETTINGS,
    ...stored,
    // 旧版本存的 voiceprint 可能缺字段，逐项合并避免整体被覆盖
    voiceprint: { ...DEFAULT_VOICEPRINT_SETTINGS, ...stored.voiceprint },
  }
}

export async function setGeneralSettings(value: GeneralSettings): Promise<void> {
  await writeJson(STORAGE_KEYS.general, value)
}

/** 默认检索源清单（id 顺序即「联网检索」的查询顺序；需凭据的源默认关闭） */
export const DEFAULT_SOURCES: ScrapeSource[] = [
  { id: 'netease', name: '网易云音乐', enabled: true },
  { id: 'qq', name: 'QQ音乐', enabled: false },
  { id: 'kugou', name: '酷狗音乐', enabled: false },
  { id: 'kuwo', name: '酷我音乐', enabled: false },
  { id: 'migu', name: '咪咕音乐', enabled: false },
  { id: 'itunes', name: 'iTunes', enabled: false },
  { id: 'spotify', name: 'Spotify', enabled: false },
  { id: 'musicbrainz', name: 'MusicBrainz', enabled: false },
]

/** 该源还缺哪些必需凭据（无 requires 的源恒为空） */
export function missingCredentialFields(
  sourceId: string,
  credentials: SourceCredentialsMap,
): string[] {
  const def = findSourceDefById(sourceId)
  const cred = credentials[sourceId] ?? {}
  return (def?.requires ?? []).filter((field) => {
    const value = cred[field as keyof SourceCredentials]
    return typeof value !== 'string' || value.trim() === ''
  })
}

/** 读检索源配置；免凭据源恒为启用，需凭据源在凭据补齐前落为停用（不出现「已启用但永远被跳过」） */
export async function getSources(): Promise<ScrapeSource[]> {
  const stored = await readJson<ScrapeSource[] | null>(STORAGE_KEYS.sources, null)
  const base: ScrapeSource[] =
    !stored || !Array.isArray(stored)
      ? DEFAULT_SOURCES.map((s) => ({ ...s }))
      : (() => {
          // 保留用户调整过的顺序；新增的默认源补到末尾，已不在注册表里的源丢弃
          const known = new Set(DEFAULT_SOURCES.map((d) => d.id))
          const kept = stored
            .filter((s) => known.has(s.id))
            .map((s) => ({ id: s.id, name: s.name, enabled: s.enabled === true }))
          const seen = new Set(kept.map((s) => s.id))
          return [...kept, ...DEFAULT_SOURCES.filter((d) => !seen.has(d.id)).map((d) => ({ ...d }))]
        })()
  const credentials = await getSourceCredentials()
  return base.map((s) => ({
    ...s,
    // 启用与否完全由凭据是否齐全决定：免凭据源（requires 为空）恒可用
    enabled: missingCredentialFields(s.id, credentials).length === 0,
  }))
}

export async function setSources(value: ScrapeSource[]): Promise<void> {
  await writeJson(STORAGE_KEYS.sources, value)
}

/** 读检索源凭据（key=源 id；空 map 表示全部未配置） */
export async function getSourceCredentials(): Promise<SourceCredentialsMap> {
  const stored = await readJson<SourceCredentialsMap | null>(STORAGE_KEYS.credentials, null)
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return stored
}

export async function setSourceCredentials(value: SourceCredentialsMap): Promise<void> {
  await writeJson(STORAGE_KEYS.credentials, value)
}

/** AcoustID client key（声纹反查用；与检索源凭据分开存，key 不属于任何检索源） */
export async function getAcoustIdKey(): Promise<string | null> {
  return readJson<string | null>(STORAGE_KEYS.acoustid, null)
}

export async function setAcoustIdKey(value: string): Promise<void> {
  await writeJson(STORAGE_KEYS.acoustid, value)
}

/** 读每源基础配置（key=源 id，声纹用 'voiceprint'）；缺项由 getSourceOptions 补默认 */
export async function getSourceOptionsMap(): Promise<SourceOptionsMap> {
  const stored = await readJson<SourceOptionsMap | null>(STORAGE_KEYS.sourceOptions, null)
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return stored
}

export async function setSourceOptionsMap(value: SourceOptionsMap): Promise<void> {
  await writeJson(STORAGE_KEYS.sourceOptions, value)
}

/** 取单个源的基础配置：逐项回退 DEFAULT_SOURCE_OPTIONS，再回退全局超时 */
export async function getSourceOptions(
  sourceId: string,
): Promise<Required<Omit<SourceOptions, 'custom'>> & Pick<SourceOptions, 'custom'>> {
  const [all, general] = await Promise.all([getSourceOptionsMap(), getGeneralSettings()])
  const own = all[sourceId] ?? {}
  const pick = <T>(value: T | undefined, fallback: T): T => (value === undefined ? fallback : value)
  return {
    timeoutSec: pick(own.timeoutSec, general.scrapeTimeout || DEFAULT_SOURCE_OPTIONS.timeoutSec),
    retries: pick(own.retries, DEFAULT_SOURCE_OPTIONS.retries),
    cache: pick(own.cache, DEFAULT_SOURCE_OPTIONS.cache),
    ...(own.custom ? { custom: own.custom } : {}),
  }
}

export async function getTasks(): Promise<ScheduleTask[]> {
  const raw = await readJson<(ScheduleTask | (Partial<ScheduleTask> & { id?: string }))[]>(
    STORAGE_KEYS.tasks,
    [],
  )
  return raw
    .map((item) => normalizeTask(item as Partial<ScheduleTask> & { id?: string }))
    .filter((item): item is ScheduleTask => item !== null)
}

export async function setTasks(value: ScheduleTask[]): Promise<void> {
  await writeJson(STORAGE_KEYS.tasks, value)
}

/** 任务运行历史：按任务 id 分键存，单键过大风险低 */
export type RunHistory = Record<string, ScheduleTaskRunSummary[]>

/** 运行历史摘要（完整逐条日志在 logger 的 JSONL 文件里，这里只留索引） */
export type ScheduleTaskRunSummary = {
  id: string
  taskId: string
  startedAt: string
  finishedAt?: string
  duration: string
  status: 'success' | 'failed' | 'running'
  trigger: 'schedule' | 'manual'
  demo: boolean
  entryCount: number
}

export async function getRunHistory(): Promise<RunHistory> {
  return readJson<RunHistory>(STORAGE_KEYS.runHistory, {})
}

export async function setRunHistory(value: RunHistory): Promise<void> {
  await writeJson(STORAGE_KEYS.runHistory, value)
}

/** 追加一条运行摘要到对应任务的历史（保留最近 50 条） */
export async function appendRunSummary(summary: ScheduleTaskRunSummary): Promise<void> {
  const history = await getRunHistory()
  const list = history[summary.taskId] ?? []
  list.push(summary)
  history[summary.taskId] = list.slice(-50)
  await setRunHistory(history)
}

/** 生成短 id（时间戳 36 进制 + 随机段，够用且可读） */
export function genId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 6)
  return `${prefix}-${Date.now().toString(36)}${rand}`
}
