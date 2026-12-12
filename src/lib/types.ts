/* ============================================================
   后端与前端共享的类型定义（后端为准，前端 import type 引用）
   ============================================================ */

/** 音频格式（按扩展名推导，CUE 是索引文件而非音频本体） */
export type AudioFormat = 'FLAC' | 'WAV' | 'APE' | 'MP3' | 'M4A' | 'CUE'

export function formatFromFilename(name: string): AudioFormat | null {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  const ext = name.slice(dot + 1).toUpperCase()
  if (
    ext === 'FLAC' ||
    ext === 'WAV' ||
    ext === 'APE' ||
    ext === 'MP3' ||
    ext === 'M4A' ||
    ext === 'CUE'
  ) {
    return ext
  }
  return null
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
  bitrate: string
  /** 所属叶子目录 id（folderTree 节点 id） */
  folderId: string
  /** 绝对路径（music_path 前缀 + 相对路径） */
  path: string
  /** 宿主歌曲 id（仅已入库歌曲有；未入库文件为 null） */
  hostSongId: number | null
  /** 文件名疑似乱码（双重编码特征） */
  garbled?: boolean
  /** 未入库：磁盘上存在但宿主 songs 里没有 */
  orphan?: boolean
}

export type FolderNode = {
  id: string
  name: string
  /** 绝对路径 */
  path: string
  children?: FolderNode[]
}

/** 曲库概览统计（设置页曲库统计卡 / bootstrap） */
export type LibraryStats = {
  trackCount: number
  albumCount: number
  artistCount: number
  totalSizeBytes: number
  folderCount: number
  orphanCount: number
  garbledCount: number
  formatCounts: Record<AudioFormat, number>
  musicPath: string | null
}

/** 设置值联合类型（与前端 SettingValue 对齐） */
export type ReplaceRule = { from: string; to: string }
export type SettingValue = string | number | boolean | string[] | ReplaceRule[]

/** 通用设置键（对应前端 GENERAL_SETTINGS schema 的 key） */
export type GeneralSettings = {
  writeBackToLibrary: boolean
  registerLyricsProvider: boolean
  registerCoversProvider: boolean
  demoByDefault: boolean
  logRetention: number
  scrapeTimeout: number
}
export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  writeBackToLibrary: true,
  registerLyricsProvider: true,
  registerCoversProvider: true,
  demoByDefault: false,
  logRetention: 2000,
  scrapeTimeout: 15,
}

export type ScrapeSource = {
  id: string
  name: string
  enabled: boolean
}

/** 检索源凭据（key 为源 id；与前端设置页凭据输入对齐） */
export type SourceCredentials = {
  cookie?: string
  token?: string
  clientId?: string
  clientSecret?: string
}
export type SourceCredentialsMap = Record<string, SourceCredentials>

/** 子任务类型（与前端 SUBTASK_CATALOG 对齐） */
export type SubtaskType =
  'copy' | 'split-cue' | 'voiceprint' | 'scrape' | 'garbled' | 'zh-convert' | 'organize'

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
  /** 全部子任务位次（连续覆盖 7 项） */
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
}

/** 任务运行日志条目（日志页 · 定时任务分区 / 运行弹窗） */
export type RunLogEntry = {
  time: string
  level: LogLevel
  subtask?: SubtaskType
  message: string
}

/** 一次运行的完整日志（含元数据头，与前端 TaskRunLog 同构） */
export type TaskRunStatus = 'success' | 'failed' | 'running'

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
  taskId: string
  runId: string
  demo: boolean
  trigger: RunTrigger
  /** 当前执行的子任务在 subtasks 中的下标 */
  subtaskIndex: number
  subtask: SubtaskType | null
  /** 已处理文件数（由子任务适配器上报） */
  processed: number
  total: number
  startedAt: string
}
