/* ============================================================
   双通道日志：操作日志 + 任务运行日志（JSONL 追加，按保留条数轮转）
   ============================================================ */

import type { ActivityLogEntry, LogLevel, RunLogEntry } from './types'

/** 宿主 fs 单文件 10MB 上限 → 日志走 JSONL 追加 + 条数轮转 */
const LOG_DIR = 'logs'
const ACTIVITY_FILE = `${LOG_DIR}/activity.jsonl`
/** 单文件最大保留条数；超过后整文件重写裁剪（写入频率低，可接受） */
const MAX_ENTRIES_PER_FILE = 5000

type JsonlRecord = ActivityLogEntry | RunLogEntry

async function appendLine(file: string, record: JsonlRecord): Promise<void> {
  await songloft.fs.mkdir(LOG_DIR, { recursive: true })
  await songloft.fs.appendFile(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8' })
}

/** 读全部行并按保留条数裁剪重写（读改写窗口内并发写入会丢行，日志场景可容忍） */
async function readAndRotate(file: string, keep: number): Promise<JsonlRecord[]> {
  try {
    const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
    const lines = raw.split('\n').filter((line) => line.trim() !== '')
    const records: JsonlRecord[] = []
    for (const line of lines) {
      try {
        records.push(JSON.parse(line) as JsonlRecord)
      } catch {
        // 跳过损坏行
      }
    }
    if (records.length > keep) {
      await songloft.fs.writeFile(
        file,
        `${records
          .slice(-keep)
          .map((r) => JSON.stringify(r))
          .join('\n')}\n`,
        {
          encoding: 'utf8',
        },
      )
    }
    return records
  } catch {
    return []
  }
}

export type LoggerDeps = {
  /** 从设置读当前保留条数（调用方注入避免循环依赖） */
  getRetention: () => Promise<number>
}

let deps: LoggerDeps | null = null

export function initLogger(d: LoggerDeps): void {
  deps = d
}

async function retention(): Promise<number> {
  const max = deps ? await deps.getRetention() : 2000
  // JSONL 单文件条数上限与用户设置取小，防止单文件逼近 10MB
  return Math.max(100, Math.min(max, MAX_ENTRIES_PER_FILE))
}

export type ActivityLogInput = {
  level: LogLevel
  source: '曲库工作台' | '刮削任务' | '系统'
  message: string
  detail?: string
}

export async function logActivity(input: ActivityLogInput): Promise<void> {
  const entry: ActivityLogEntry = {
    id: `a-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toISOString(),
    level: input.level,
    source: input.source,
    message: input.message,
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
  }
  await appendLine(ACTIVITY_FILE, entry)
}

export async function readActivityLogs(keep?: number): Promise<ActivityLogEntry[]> {
  const n = keep ?? (await retention())
  const records = await readAndRotate(ACTIVITY_FILE, n)
  return records.filter((r): r is ActivityLogEntry => 'source' in r)
}

export async function clearActivityLogs(): Promise<void> {
  try {
    await songloft.fs.unlink(ACTIVITY_FILE)
  } catch {
    // 文件不存在视为已清空
  }
}

/** 任务运行日志：每任务一文件，整次运行一次性写入（运行结束才有完整 entries） */
function taskLogFile(taskId: string): string {
  return `${LOG_DIR}/task-${taskId}.jsonl`
}

export async function writeTaskRunLog(
  taskId: string,
  entries: RunLogEntry[],
  meta: {
    id: string
    startedAt: string
    finishedAt?: string
    duration: string
    status: 'success' | 'error' | 'interrupted'
    trigger: 'schedule' | 'manual' | 'sidecar'
    demo: boolean
  },
): Promise<void> {
  await songloft.fs.mkdir(LOG_DIR, { recursive: true })
  const lines = entries.map((e) => JSON.stringify(e)).join('\n')
  const envelope = { ...meta, taskId, entries: undefined, ...{ lines: undefined } }
  // 首行存运行元数据，后续行存逐条日志（读取时区分）
  const payload = `${JSON.stringify({ ...envelope, kind: 'run-header' })}\n${entries
    .map((e) => JSON.stringify({ ...e, kind: 'run-entry' }))
    .join('\n')}\n`
  await songloft.fs.writeFile(taskLogFile(taskId), payload, { encoding: 'utf8' })
  void lines
}

export type TaskRunLogMeta = {
  id: string
  taskId: string
  startedAt: string
  finishedAt?: string
  duration: string
  status: 'success' | 'error' | 'interrupted'
  trigger: 'schedule' | 'manual' | 'sidecar'
  demo: boolean
}

export async function readTaskRunLog(taskId: string): Promise<{
  meta: TaskRunLogMeta | null
  entries: RunLogEntry[]
}> {
  try {
    const raw = await songloft.fs.readFile(taskLogFile(taskId), { encoding: 'utf8' })
    const lines = raw.split('\n').filter((line) => line.trim() !== '')
    let meta: TaskRunLogMeta | null = null
    const entries: RunLogEntry[] = []
    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (obj.kind === 'run-header') {
          delete obj.kind
          meta = obj as unknown as TaskRunLogMeta
        } else if (obj.kind === 'run-entry') {
          delete obj.kind
          entries.push(obj as unknown as RunLogEntry)
        }
      } catch {
        // 跳过损坏行
      }
    }
    return { meta, entries }
  } catch {
    return { meta: null, entries: [] }
  }
}

/** 最近一次运行的日志（任务弹窗 / 日志页最新批次） */
export async function readLatestRunEntries(taskId: string, keep: number): Promise<RunLogEntry[]> {
  const { entries } = await readTaskRunLog(taskId)
  return entries.slice(-keep)
}
