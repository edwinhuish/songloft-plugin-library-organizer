/* ============================================================
   后端与前端共享的类型定义（后端为准，前端 import type 引用）
   ============================================================ */

/**
 * 音频格式（按扩展名大写推导，CUE 是索引文件而非音频本体）。
 * 宿主支持的容器较多，这里保持 string 兼容未来新增格式，样式表自行兜底。
 */
export type AudioFormat = string

/** 宿主默认扫描格式 + CUE；与 songloft internal/app 的默认 SupportedFormats 对齐 */
const AUDIO_EXTENSIONS = new Set([
  'FLAC',
  'WAV',
  'WAVE',
  'APE',
  'MP3',
  'M4A',
  'M4B',
  'AAC',
  'OGG',
  'OGA',
  'OPUS',
  'WMA',
  'AIF',
  'AIFF',
  'MKA',
  'DSF',
  'DFF',
  'DTS',
  'WV',
  'MP4',
  'MOV',
  'MPEG',
  'WEBM',
  'MKV',
  'AVI',
  'TS',
  'MPG',
  'FLV',
  'WMV',
  'RM',
  'RMVB',
  '3GP',
  'M4V',
  'CUE',
])

export function formatFromFilename(name: string): AudioFormat | null {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  const ext = name.slice(dot + 1).toUpperCase()
  return AUDIO_EXTENSIONS.has(ext) ? ext : null
}

/** 音频文件大小上限：宿主 fs 对插件数据目录文件有 10MB 限制，但 music:// 不受限；此值用于扫描分片控制 */
export const SCAN_BATCH_SIZE = 40

/** 曲库内单个文件（扫描发现 + 宿主歌曲合并后的统一形态） */
export type LibraryTrack = {
  id: string
  title: string
  artist: string
  album: string
  format: AudioFormat
  duration: string
  size: string
  /** 宿主探测到的字节数（未入库或未知时省略），用于统计总大小 */
  sizeBytes?: number
  bitrate: string
  /** 所属叶子目录 id（folderTree 节点 id） */
  folderId: string
  /** 绝对路径（music_path 前缀 + 相对路径） */
  path: string
  /** 宿主歌曲 id（仅已入库歌曲有；未入库文件为 null） */
  hostSongId: number | null
  /** 封面地址：宿主歌曲元数据的 cover_url（主 API 相对路径或远程直链）；无封面时省略 */
  coverUrl?: string
  /** 未入库：磁盘上存在但宿主 songs 里没有 */
  orphan?: boolean
  /** 入库时间（宿主 added_at，ISO 字符串；未入库或老宿主缺省时省略） */
  addedAt?: string
  /** 元数据最近更新时间（宿主 updated_at） */
  updatedAt?: string
  /** 音频文件最后修改时间（宿主未探测时省略） */
  fileModifiedAt?: string
  /** 发行年份（未知时省略） */
  year?: number
  /** 流派（未知时省略） */
  genre?: string
  /** 是否含视频画面 */
  isVideo?: boolean
  /** ISRC 编码（宿主未记录时省略） */
  isrc?: string
  /** 本地歌词文件地址（宿主未关联时省略） */
  lyricUrl?: string
  /** 远程歌词地址（宿主未关联时省略） */
  lyricRemoteUrl?: string
}

export type FolderNode = {
  id: string
  name: string
  /** 绝对路径 */
  path: string
  /** 是否还有子目录（懒加载时预读下一层得出）；undefined 表示未知 */
  hasChildren?: boolean
  children?: FolderNode[]
}

/** 曲库概览统计（设置页曲库统计卡）。基础字段全部来自宿主歌曲表（轻量，
 *  /api/stats 不做任何磁盘遍历）；文件夹数与未入库文件数必须整库遍历才能
 *  得知，由 /api/stats/disk 单独返回（LibraryDiskStats），避免统计请求占住
 *  插件 VM 拖慢同 VM 的其它请求。 */
export type LibraryStats = {
  trackCount: number
  albumCount: number
  artistCount: number
  totalSizeBytes: number
  formatCounts: Record<AudioFormat, number>
  musicPath: string | null
}

/** 磁盘概况：需要整库遍历的统计（/api/stats/disk），与轻量统计分开拉取 */
export type LibraryDiskStats = {
  /** 磁盘上的目录总数（不含曲库根自身）；后台扫描未完成时为 null */
  folderCount: number | null
  /** 磁盘上有、宿主歌曲表没有的音频文件数（待整理）；后台扫描未完成时为 null */
  orphanCount: number | null
  /** true 表示后台扫描进行中：数字可能为空或即将刷新，前端可按此轮询 */
  pending: boolean
}

/** 设置值联合类型（与前端 SettingValue 对齐） */
export type ReplaceRule = { from: string; to: string }
export type SettingValue = string | number | boolean | string[] | ReplaceRule[]

/** 声纹识别处理范围（与前端 SUBTASK_SETTINGS.voiceprint 的 scope 选项一一对应） */
export type VoiceprintScope = '兜底模式' | '修正模式' | '全面模式'

/** 声纹识别的全局默认参数（任务级 subtaskSettings.voiceprint 缺省时回退到这里） */
export type VoiceprintSettings = {
  /** AcoustID 匹配置信度阈值（0-1），低于该值不填充元数据 */
  threshold: number
}
export const DEFAULT_VOICEPRINT_SETTINGS: VoiceprintSettings = {
  threshold: 0.9,
}

/** 通用设置键（对应前端 GENERAL_SETTINGS schema 的 key） */
export type GeneralSettings = {
  registerLyricsProvider: boolean
  registerCoversProvider: boolean
  demoByDefault: boolean
  /** 日志按天保留的天数；0 = 不按天数清理（操作日志另有内部固定条数护栏） */
  logRetentionDays: number
  scrapeTimeout: number
  /** 声纹识别的全局默认参数 */
  voiceprint: VoiceprintSettings
}
export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  registerLyricsProvider: true,
  registerCoversProvider: true,
  demoByDefault: true,
  logRetentionDays: 7,
  scrapeTimeout: 15,
  voiceprint: DEFAULT_VOICEPRINT_SETTINGS,
}

/** 宿主声纹能力（songs.localLibrary 的 fingerprint_available） */
export type FingerprintAvailability = 'unknown' | 'available' | 'unavailable'

export type ScrapeSource = {
  id: string
  name: string
  enabled: boolean
}

/** 检索源凭据（key 为源 id；与前端设置页凭据输入对齐） */
export type SourceCredentials = {
  cookie?: string
  clientId?: string
  clientSecret?: string
}
export type SourceCredentialsMap = Record<string, SourceCredentials>

/** 网易云歌词格式优先级（多选，按顺序取第一个有内容的） */
export const NETEASE_LYRIC_FORMATS = [
  '基础歌词',
  '翻译歌词',
  '基础歌词+翻译歌词',
  '罗马音歌词',
  '逐字歌词',
] as const

export type NeteaseLyricFormat = (typeof NETEASE_LYRIC_FORMATS)[number]

/** 网易云音乐自有配置 */
export type NeteaseCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 歌词格式优先级（多选，按顺序取第一个有内容的） */
  lyricFormats?: NeteaseLyricFormat[]
}

export const DEFAULT_NETEASE_OPTIONS: Required<NeteaseCustomOptions> = {
  searchLimit: 10,
  lyricFormats: ['基础歌词'],
}

/** QQ 音乐自有配置 */
export type QQCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 是否启用歌词功能（关闭后该源不提供歌词） */
  lyricEnabled?: boolean
}

export const DEFAULT_QQ_OPTIONS: Required<QQCustomOptions> = {
  searchLimit: 10,
  lyricEnabled: true,
}

/** Spotify 自有配置 */
export type SpotifyCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 市场地区代码（影响可用曲目与排序，如 US / CN / JP） */
  market?: string
}

export const DEFAULT_SPOTIFY_OPTIONS: Required<SpotifyCustomOptions> = {
  searchLimit: 10,
  market: 'US',
}

/** MusicBrainz 自有配置 */
export type MusicBrainzCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** User Agent 字符串（官方要求可识别的 UA，便于限流时联系） */
  userAgent?: string
  /** 请求间隔（秒）；官方限速 1 次/秒 */
  requestIntervalSec?: number
}

export const DEFAULT_MUSICBRAINZ_OPTIONS: Required<MusicBrainzCustomOptions> = {
  searchLimit: 10,
  userAgent: 'MusicTagSystem/1.0',
  requestIntervalSec: 1,
}

/** 咪咕音乐自有配置 */
export type MiguCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 该源请求超时（秒）；未设置时回退基础配置 timeoutSec */
  requestTimeoutSec?: number
  /** 是否启用歌词功能（关闭后该源不提供歌词） */
  lyricEnabled?: boolean
}

export const DEFAULT_MIGU_OPTIONS: Required<MiguCustomOptions> = {
  searchLimit: 10,
  requestTimeoutSec: 10,
  lyricEnabled: true,
}

/** 酷我音乐自有配置 */
export type KuwoCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 是否启用歌词功能（关闭后该源不提供歌词） */
  lyricEnabled?: boolean
}

export const DEFAULT_KUWO_OPTIONS: Required<KuwoCustomOptions> = {
  searchLimit: 10,
  lyricEnabled: true,
}

/** 酷狗音乐自有配置 */
export type KugouCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** 是否启用歌词功能（关闭后该源不提供歌词） */
  lyricEnabled?: boolean
}

export const DEFAULT_KUGOU_OPTIONS: Required<KugouCustomOptions> = {
  searchLimit: 10,
  lyricEnabled: true,
}

/** iTunes Search API 自有配置 */
export type ItunesCustomOptions = {
  /** 搜索结果数量限制（取前 N 条参与匹配） */
  searchLimit?: number
  /** iTunes Store 国家代码（两位，影响曲库与可用性） */
  country?: string
  /** 媒体类型过滤（music / podcast / audiobook 等，默认 music） */
  mediaType?: string
}

export const DEFAULT_ITUNES_OPTIONS: Required<ItunesCustomOptions> = {
  searchLimit: 10,
  country: 'US',
  mediaType: 'music',
}

/** 各源自有配置（按源 id 区分；八个源都有，其余源为 {}） */
export type SourceCustomOptions =
  | NeteaseCustomOptions
  | QQCustomOptions
  | SpotifyCustomOptions
  | MusicBrainzCustomOptions
  | MiguCustomOptions
  | KuwoCustomOptions
  | KugouCustomOptions
  | ItunesCustomOptions

/** 单源基础配置（设置页每张卡片的通用三项；缺失字段回退全局默认） */
export type SourceOptions = {
  /** 匹配超时（秒）；回退 general.scrapeTimeout */
  timeoutSec?: number
  /** 失败重试次数（不含首次） */
  retries?: number
  /** 结果在本次运行内缓存，避免同一关键词重复请求 */
  cache?: boolean
  /**
   * 该源自有配置。结构随源而变：netease 为 NeteaseCustomOptions、
   * qq 为 QQCustomOptions、spotify 为 SpotifyCustomOptions、
   * musicbrainz 为 MusicBrainzCustomOptions；消费方需按源 id 收窄。
   */
  custom?: SourceCustomOptions
}
export type SourceOptionsMap = Record<string, SourceOptions>

export const DEFAULT_SOURCE_OPTIONS: Required<Omit<SourceOptions, 'custom'>> = {
  timeoutSec: 15,
  retries: 1,
  cache: true,
}

/** 子任务类型（与前端 SUBTASK_CATALOG 对齐） */
export type SubtaskType =
  | 'split-cue'
  | 'voiceprint'
  | 'scrape'
  | 'garbled'
  | 'zh-convert'
  | 'organize'
  | 'index'
  | 'loudness'
  | 'clean-dirs'

export type IntervalUnit = 'minute' | 'hour' | 'day'

/** 执行周期：与前端 ScheduleSpec 同构（interval 的 every/unit 命名对齐前端） */
export type ScheduleSpec =
  | { kind: 'interval'; every: number; unit: IntervalUnit }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; weekdays: number[]; time: string }
  | { kind: 'monthly'; days: number[]; time: string }
  | { kind: 'once'; datetime: string }

export type ScheduleTask = {
  id: string
  name: string
  enabled: boolean
  /** 扫描根目录（P1 固定曲库根；预留字段与前端对齐） */
  directory: string
  demo: boolean
  /** 已启用子任务（顺序即执行顺序） */
  subtasks: SubtaskType[]
  /** 全部子任务位次（连续覆盖 9 项） */
  subtaskOrder: SubtaskType[]
  /** 各子任务设置值（key=子任务 type） */
  subtaskSettings?: Record<string, Record<string, unknown>>
  /** 各子任务运行开关（出错停止 / 演练模式覆盖） */
  subtaskFlags?: Record<string, Record<string, boolean>>
  schedule: ScheduleSpec
  /** 上次运行时间（ISO）；调度防重复依据 */
  lastRunAt: string | null
}

/** 日志级别 */
export type LogLevel = 'info' | 'success' | 'warn' | 'error'

/** 操作日志条目（日志页 · 操作日志分区） */
export type ActivityLogEntry = {
  id: string
  time: string
  level: LogLevel
  source: '曲库工作台' | '刮削任务' | '系统'
  message: string
  detail?: string
  /** 同一次执行的所有摘要共用 runId；旧日志可能缺失 */
  runId?: string
  /** 聚合键：操作类型或任务 id */
  groupId?: string
  /** 聚合展示名，如「批量转换」「任务：夜间整理」 */
  groupLabel?: string
  /** 曲库工作台操作 key，或任务相关事件的 task/trigger 类型 */
  action?: string
  taskId?: string
  /** 本次执行的结构化逐条结果；旧日志只有 detail 文本 */
  entries?: RunLogEntry[]
}

/** 任务运行日志条目（日志页 · 定时任务分区 / 运行弹窗） */
export type RunLogEntry = {
  time: string
  level: LogLevel
  subtask?: SubtaskType
  message: string
}

/** 一次运行的完整日志（含元数据头，与前端 TaskRunLog 同构） */
export type TaskRunStatus = 'success' | 'failed' | 'running' | 'cancelled'

export type RunTrigger = 'schedule' | 'manual'

export type TaskRunLog = {
  id: string
  taskId: string
  startedAt: string
  finishedAt?: string
  duration: string
  status: TaskRunStatus
  trigger: RunTrigger
  demo: boolean
  entries: RunLogEntry[]
}

/** 执行器当前运行状态（轮询端点返回） */
export type CurrentRun = {
  /** 任务 id；批量操作运行时为 action-<key> 前缀 */
  taskId: string
  runId: string
  demo: boolean
  /** 当前子任务是否演练（任务运行时可逐子任务不同） */
  subtaskDemo?: boolean
  trigger: RunTrigger
  /** 当前执行的子任务在 subtasks 中的下标 */
  subtaskIndex: number
  /** 本次运行启用的子任务总数（整体进度分母）；批量操作无子任务划分，缺省 */
  stepCount?: number
  subtask: SubtaskType | null
  /** 已处理文件数（由子任务适配器上报） */
  processed: number
  total: number
  startedAt: string
  /** 批量操作专属：展示名（如「乱码修复 · 12 首」）；任务运行为空 */
  label?: string
  /** 批量操作专属：操作类型 key（与前端 BatchActionKey 对齐） */
  actionKey?: string
  /** 队列序号；执行中为 0，等待项由 /api/queue 返回 */
  queuePosition?: number
  /** 入队时间（等待项也有值） */
  queuedAt?: string
  /** 关联的队列作业 id；执行中保留，供取消接口按作业寻址 */
  queueId?: string
  /** 用户已请求取消；执行器在各检查点（进度上报 / 子任务边界）响应并停止 */
  cancelRequested?: boolean
}

/** 统一队列中的等待项；尚未创建 runId / 进度 */
export type QueuedRun = {
  queueId: string
  /** 定时任务 id；批量操作为 action:<action> */
  taskId: string
  /** 用于同一任务去重；批量操作每次提交使用独立 key */
  dedupeKey: string
  kind: 'task' | 'action'
  label: string
  demo: boolean
  trigger: RunTrigger
  queuedAt: string
  position: number
  actionKey?: string
}

export type QueueSnapshot = {
  current: CurrentRun | null
  pending: QueuedRun[]
  running: boolean
}
