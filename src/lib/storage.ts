/* ============================================================
   配置持久化封装：songloft.storage 之上的 schema 化读写
   ============================================================ */

import { synthesizeOrganizeTemplate } from './organize-name'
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

/**
 * storage 键名常量（集中管理，避免散落字符串）。
 * 宿主 storage 只接受 [a-zA-Z0-9_-] 的键名，含 '/' 会被拒绝
 * （日志：storage key contains invalid characters），因此用 '__' 分层。
 */
export const STORAGE_KEYS = {
  general: 'settings__general',
  sources: 'settings__sources',
  credentials: 'settings__credentials',
  acoustid: 'settings__acoustid_key',
  sourceOptions: 'settings__source_options',
  tasks: 'tasks__definitions',
  runHistory: 'tasks__run_history',
  librarySync: 'library__sync_batches',
} as const

/**
 * 宿主 persistentStorage 键（跨插件重装保留的用户数据）。
 * 普通 songloft.storage 随插件重装被清空；persistentStorage 跨重装保留，
 * 存放凭据与用户配置（通用设置 / 检索源 / 每源选项 / 刮削任务定义）。
 * 键名沿用旧普通键名：两座存储是不同命名空间，同名不冲突且迁移心智最简单。
 */
export const PERSISTENT_KEYS = {
  general: 'settings__general',
  sources: 'settings__sources',
  sourceOptions: 'settings__source_options',
  tasks: 'tasks__definitions',
  credentials: 'settings__credentials',
  acoustid: 'settings__acoustid_key',
} as const

/** 任务定义的形状校验（storage 里的旧数据可能不完整） */
export function normalizeTask(raw: Partial<ScheduleTask> & { id?: string }): ScheduleTask | null {
  if (!raw.id || typeof raw.name !== 'string') return null
  const order = Array.isArray(raw.subtaskOrder) ? raw.subtaskOrder : []
  const enabled = Array.isArray(raw.subtasks) ? raw.subtasks : order
  // 旧版「根目录 / 目录层级 / 文件名」三字段迁移为单一 pathTemplate（读取兜底，写回后固化）
  let subtaskSettings = raw.subtaskSettings
  const organize = subtaskSettings?.organize
  if (organize && typeof organize === 'object' && typeof organize.pathTemplate !== 'string') {
    subtaskSettings = {
      ...subtaskSettings,
      organize: {
        ...organize,
        pathTemplate: synthesizeOrganizeTemplate(organize as Record<string, unknown>),
      },
    }
  }
  return {
    id: raw.id,
    name: raw.name,
    enabled: raw.enabled === true,
    directory: typeof raw.directory === 'string' ? raw.directory : '',
    demo: raw.demo === true,
    subtasks: enabled,
    subtaskOrder: order.length > 0 ? order : enabled,
    ...(subtaskSettings ? { subtaskSettings } : {}),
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

/**
 * 严格读：仅在键不存在时回退默认值；storage 读取失败（宿主存储瞬时故障、
 * 权限问题等）直接抛错。用于「读列表 → 修改 → 写回」路径：宽松读会把
 * 失败当成空列表写回，一次性抹掉全部真实配置。
 */
async function readJsonStrict<T>(key: string, fallback: T): Promise<T> {
  const value = (await songloft.storage.get(key)) as T | null
  return value === null || value === undefined ? fallback : value
}

/**
 * 写配置。宿主 storage 写失败会抛错，调用方（路由）若不捕获会让整次保存 500，
 * 表现为设置页「保存失败」且用户输入丢失，因此这里统一转成可读错误信息。
 */
async function writeJson(key: string, value: unknown): Promise<void> {
  try {
    await songloft.storage.set(key, value)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`配置写入失败（${key}）：${message}`)
  }
}

/** 读 persistentStorage；失败同 readJson 宽松回退，绝不让读取拖垮整页 */
async function readPersistentJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = (await songloft.persistentStorage.get(key)) as T | null
    return value === null || value === undefined ? fallback : value
  } catch {
    return fallback
  }
}

/** 严格读 persistentStorage：读取失败抛错，供读改写路径防整库覆盖 */
async function readPersistentJsonStrict<T>(key: string, fallback: T): Promise<T> {
  const value = (await songloft.persistentStorage.get(key)) as T | null
  return value === null || value === undefined ? fallback : value
}

/** 写 persistentStorage；失败转可读错误（同 writeJson），让路由以 500 告知保存失败 */
async function writePersistentJson(key: string, value: unknown): Promise<void> {
  try {
    await songloft.persistentStorage.set(key, value)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`持久化写入失败（${key}）：${message}`)
  }
}

/** 尽力删除普通 storage 里的旧键（迁移收尾；失败只是留有冗余副本，读取以 persistent 为准） */
async function deleteLegacyJson(key: string): Promise<void> {
  try {
    await songloft.storage.delete(key)
  } catch {
    // 删除失败不影响主流程：迁移语义不依赖旧键被清理
  }
}

/**
 * 迁移读取：persistentStorage 优先；无值时回读普通 storage 旧键并迁入
 * persistent（一次性、幂等），迁移成功后删除旧键避免双副本漂移。
 * 插件重装已把普通 storage 清空的场景无旧值可迁（对凭据只能重新填写）。
 * strict 为 true 时两座存储的读取失败都直接抛错（供读改写路径使用）。
 */
async function migratePersistent<T>(
  persistentKey: string,
  legacyKey: string,
  fallback: T,
  strict = false,
): Promise<T> {
  const readPersistent = strict ? readPersistentJsonStrict : readPersistentJson
  const readLegacy = strict ? readJsonStrict : readJson
  const migrated = await readPersistent<T | null>(persistentKey, null)
  if (migrated !== null) return migrated
  const legacy = await readLegacy<T | null>(legacyKey, null)
  if (legacy === null) return fallback
  await writePersistentJson(persistentKey, legacy)
  await deleteLegacyJson(legacyKey)
  return legacy
}

/** 写跨重装数据：落 persistentStorage，并尽力清理普通 storage 旧键 */
async function writePersistentWithLegacy(key: string, value: unknown): Promise<void> {
  await writePersistentJson(key, value)
  await deleteLegacyJson(key)
}

/** 读通用设置；缺失字段回退默认值（版本升级友好） */
export async function getGeneralSettings(): Promise<GeneralSettings> {
  const stored = await migratePersistent<Partial<GeneralSettings>>(
    PERSISTENT_KEYS.general,
    STORAGE_KEYS.general,
    {},
  )
  // 旧版本存储的 logRetention（日志保留条数）已移除，读取时剔除避免残留键随响应回写
  if ('logRetention' in stored) delete (stored as Record<string, unknown>).logRetention
  return {
    ...DEFAULT_GENERAL_SETTINGS,
    ...stored,
    // 旧版本存的 voiceprint 可能缺字段，逐项合并避免整体被覆盖
    voiceprint: { ...DEFAULT_VOICEPRINT_SETTINGS, ...stored.voiceprint },
  }
}

export async function setGeneralSettings(value: GeneralSettings): Promise<void> {
  await writePersistentWithLegacy(PERSISTENT_KEYS.general, value)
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
  const stored = await migratePersistent<ScrapeSource[] | null>(
    PERSISTENT_KEYS.sources,
    STORAGE_KEYS.sources,
    null,
  )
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
  await writePersistentWithLegacy(PERSISTENT_KEYS.sources, value)
}

/** 读检索源凭据（key=源 id；空 map 表示全部未配置）。存 persistentStorage，跨插件重装保留 */
export async function getSourceCredentials(): Promise<SourceCredentialsMap> {
  const stored = await migratePersistent<SourceCredentialsMap | null>(
    PERSISTENT_KEYS.credentials,
    STORAGE_KEYS.credentials,
    null,
  )
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return stored
}

export async function setSourceCredentials(value: SourceCredentialsMap): Promise<void> {
  await writePersistentJson(PERSISTENT_KEYS.credentials, value)
  await deleteLegacyJson(STORAGE_KEYS.credentials)
}

/** AcoustID client key（声纹反查用；与检索源凭据分开存，key 不属于任何检索源） */
export async function getAcoustIdKey(): Promise<string | null> {
  return migratePersistent<string | null>(PERSISTENT_KEYS.acoustid, STORAGE_KEYS.acoustid, null)
}

export async function setAcoustIdKey(value: string): Promise<void> {
  await writePersistentJson(PERSISTENT_KEYS.acoustid, value)
  await deleteLegacyJson(STORAGE_KEYS.acoustid)
}

/** 读每源基础配置（key=源 id，声纹用 'voiceprint'）；缺项由 getSourceOptions 补默认 */
export async function getSourceOptionsMap(): Promise<SourceOptionsMap> {
  const stored = await migratePersistent<SourceOptionsMap | null>(
    PERSISTENT_KEYS.sourceOptions,
    STORAGE_KEYS.sourceOptions,
    null,
  )
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return stored
}

export async function setSourceOptionsMap(value: SourceOptionsMap): Promise<void> {
  await writePersistentWithLegacy(PERSISTENT_KEYS.sourceOptions, value)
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
  const raw = await migratePersistent<(ScheduleTask | (Partial<ScheduleTask> & { id?: string }))[]>(
    PERSISTENT_KEYS.tasks,
    STORAGE_KEYS.tasks,
    [],
  )
  return normalizeTasks(raw)
}

/** 严格读任务清单：storage 读取失败抛错而非空列表，供读改写路径防整库覆盖 */
export async function getTasksStrict(): Promise<ScheduleTask[]> {
  const raw = await migratePersistent<(ScheduleTask | (Partial<ScheduleTask> & { id?: string }))[]>(
    PERSISTENT_KEYS.tasks,
    STORAGE_KEYS.tasks,
    [],
    true,
  )
  return normalizeTasks(raw)
}

function normalizeTasks(
  raw: (ScheduleTask | (Partial<ScheduleTask> & { id?: string }))[],
): ScheduleTask[] {
  return raw
    .map((item) => normalizeTask(item as Partial<ScheduleTask> & { id?: string }))
    .filter((item): item is ScheduleTask => item !== null)
}

export async function setTasks(value: ScheduleTask[]): Promise<void> {
  await writePersistentWithLegacy(PERSISTENT_KEYS.tasks, value)
}

/** 任务读改写串行链：调度器回写 lastRunAt、执行器结束回写与路由层编辑/删除共用，避免旧快照覆盖并发修改 */
let tasksWriteChain: Promise<unknown> = Promise.resolve()

/**
 * 在串行链内严格读最新任务清单并只更新指定任务：
 * 调度器/执行器回写状态不会把路由层期间新增、删除或编辑的任务覆盖掉。
 * updater 返回 null 表示该任务已被删除，不写回。
 */
export function updateTaskById(
  taskId: string,
  updater: (task: ScheduleTask) => ScheduleTask | null,
): Promise<ScheduleTask | null> {
  const op = async (): Promise<ScheduleTask | null> => {
    const tasks = await getTasksStrict()
    const idx = tasks.findIndex((t) => t.id === taskId)
    if (idx < 0) return null
    const next = updater(tasks[idx])
    if (!next) return null
    tasks[idx] = next
    await setTasks(tasks)
    return next
  }
  const next = tasksWriteChain.then(op, op)
  tasksWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

/** 在串行链内严格读最新任务清单并整体变更（新增/修改/删除的读改写路径共用） */
export function mutateTasks(
  mutator: (tasks: ScheduleTask[]) => Promise<ScheduleTask[] | void> | ScheduleTask[] | void,
): Promise<void> {
  const op = async (): Promise<void> => {
    const tasks = await getTasksStrict()
    const result = await mutator(tasks)
    const next = Array.isArray(result) ? result : tasks
    await setTasks(next)
  }
  const next = tasksWriteChain.then(op, op)
  tasksWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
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
  status: 'success' | 'failed' | 'running' | 'cancelled'
  trigger: 'schedule' | 'manual'
  demo: boolean
  entryCount: number
}

export async function getRunHistory(): Promise<RunHistory> {
  return readJson<RunHistory>(STORAGE_KEYS.runHistory, {})
}

/** 严格读运行历史：appendRunSummary 的读改写前置，读取失败抛错防整键覆盖 */
export async function getRunHistoryStrict(): Promise<RunHistory> {
  return readJsonStrict<RunHistory>(STORAGE_KEYS.runHistory, {})
}

export async function setRunHistory(value: RunHistory): Promise<void> {
  await writeJson(STORAGE_KEYS.runHistory, value)
}

/* ---------- 歌曲扩展元数据（宿主 songs 表未覆盖的字段） ---------- */

export type SongMeta = {
  /** 多艺术家（tag 编辑）；宿主 artist 字段按 '/' 连接同步 */
  artists?: string[]
  /** 专辑艺术家（单个） */
  albumArtist?: string
  /** 发行年份（未知为 0） */
  year?: number
  /** 风格（流行/摇滚/…，单选） */
  genre?: string
  /** 语言（中文/英文/…，单选） */
  language?: string
  /** 专辑类型（普通/EP/…，单选） */
  albumType?: string
  /** 简介 */
  intro?: string
  /** 描述 */
  description?: string
  /** 光盘编号 */
  discNumber?: number
  /** 音轨号 */
  trackNumber?: number
  /** 总音轨数 */
  totalTracks?: number
  /** 总光盘数 */
  totalDiscs?: number
}

/** 每首歌一个 storage 键，避免单键过大；id 为宿主数字 id，键名字符合法 */
function songMetaKey(songId: number): string {
  return `song_meta__${songId}`
}

/**
 * 读取歌曲扩展元数据。读取失败时抛错而非返回空对象：前端保存会基于该结果
 * 整体覆盖写回，宽松读会把存储故障当成「无数据」而清空用户已有元数据。
 */
export async function getSongMeta(songId: number): Promise<SongMeta> {
  const stored = await readJsonStrict<Partial<SongMeta> | null>(songMetaKey(songId), null)
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return stored
}

export async function setSongMeta(songId: number, meta: SongMeta): Promise<void> {
  await writeJson(songMetaKey(songId), meta)
}

/* ---------- 曲库变更同步批次 ---------- */

export type LibrarySyncStatus = 'pending' | 'scanning' | 'waiting' | 'done' | 'error'

export type PendingSourceDeletion = {
  /** 删除前必须全部已经入库的新文件绝对路径（CUE 整轨对应多轨） */
  newPaths: string[]
  /** 所有 newPaths 确认后才允许删除的旧文件绝对路径 */
  oldPath: string
}

export type LibrarySyncBatch = {
  id: string
  createdAt: string
  updatedAt: string
  /** 受影响目录的宿主机绝对路径；为空表示必须全库扫描 */
  directories: string[]
  /** 延迟删源时用于安全校验 music:// 的真实音乐根 */
  musicRoot?: string | null
  status: LibrarySyncStatus
  /** 已请求/已受理扫描，不代表数据库已经完成 */
  scanRequested: boolean
  /** 409 表示别的扫描正在运行，本次目录请求未被受理，需要稍后重试 */
  scanDeferred?: boolean
  scanRequestedAt?: string
  message: string
  /** 新路径入库确认后才删源；源文件会一直保留到确认成功 */
  deferredDeletes?: PendingSourceDeletion[]
  /** 已确认并删除的数量 */
  confirmedDeletes?: number
  attempts: number
  /** 路径核对次数（与扫描请求次数分开） */
  verifyAttempts?: number
  lastError?: string
}

/** 已完成批次保留上限；未完成批次不受此限（见 setLibrarySyncBatches） */
const MAX_DONE_SYNC_BATCHES = 100

function normalizeBatches(raw: unknown): LibrarySyncBatch[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item) => item && typeof item.id === 'string' && Array.isArray(item.directories))
    .map((item) => ({
      ...item,
      attempts: typeof item.attempts === 'number' ? item.attempts : 0,
      scanRequested: item.scanRequested === true,
      status: item.status ?? 'pending',
      message: typeof item.message === 'string' ? item.message : '',
    }))
}

export async function getLibrarySyncBatches(): Promise<LibrarySyncBatch[]> {
  return normalizeBatches(await readJson<LibrarySyncBatch[]>(STORAGE_KEYS.librarySync, []))
}

/** 严格读批次：库同步全程读改写，读取失败抛错而非空列表（防把待删源凭据整体抹掉） */
export async function getLibrarySyncBatchesStrict(): Promise<LibrarySyncBatch[]> {
  return normalizeBatches(await readJsonStrict<LibrarySyncBatch[]>(STORAGE_KEYS.librarySync, []))
}

export async function setLibrarySyncBatches(value: LibrarySyncBatch[]): Promise<void> {
  // 未完成批次（pending/scanning/waiting/error）携带延迟删源凭据与重试状态，
  // 必须全量保留：按条数淘汰会永久丢失「新路径入库后删旧源」的依据。
  // 条数上限只裁剪已完成批次（数组序即创建序，从旧到新丢），避免 storage 无限增长。
  const done = value.filter((batch) => batch.status === 'done')
  const excess = done.length - MAX_DONE_SYNC_BATCHES
  if (excess <= 0) {
    await writeJson(STORAGE_KEYS.librarySync, value)
    return
  }
  const drop = new Set(done.slice(0, excess))
  await writeJson(
    STORAGE_KEYS.librarySync,
    value.filter((batch) => !drop.has(batch)),
  )
}

/** 追加一条运行摘要到对应任务的历史（保留最近 50 条） */
export async function appendRunSummary(summary: ScheduleTaskRunSummary): Promise<void> {
  // 严格读：历史读失败时宁可让本次写入失败，也不能把空历史写回覆盖全部记录
  const history = await getRunHistoryStrict()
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
