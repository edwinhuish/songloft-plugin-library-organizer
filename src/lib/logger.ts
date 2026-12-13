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
  runId?: string
  groupId?: string
  groupLabel?: string
  action?: string
  taskId?: string
  entries?: RunLogEntry[]
}

export async function logActivity(input: ActivityLogInput): Promise<void> {
  const entry: ActivityLogEntry = {
    id: `a-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toISOString(),
    level: input.level,
    source: input.source,
    message: input.message,
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
    ...(input.groupLabel !== undefined ? { groupLabel: input.groupLabel } : {}),
    ...(input.action !== undefined ? { action: input.action } : {}),
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    ...(input.entries !== undefined ? { entries: input.entries } : {}),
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

/** 任务运行日志：每任务一文件，JSONL 追加（每次运行追加 header + entries），按行数轮转 */
const TASK_LOG_MAX_LINES = 2000

function taskLogFile(taskId: string): string {
  return `${LOG_DIR}/task-${taskId}.jsonl`
}

export type TaskRunLogMeta = {
  id: string
  taskId: string
  startedAt: string
  finishedAt?: string
  duration: string
  status: 'success' | 'failed' | 'running'
  trigger: 'schedule' | 'manual'
  demo: boolean
}

export async function appendTaskRunLog(
  taskId: string,
  entries: RunLogEntry[],
  meta: TaskRunLogMeta,
): Promise<void> {
  await songloft.fs.mkdir(LOG_DIR, { recursive: true })
  // 首行存运行元数据，后续行存逐条日志（读取时按 header 分批）
  const payload = [
    JSON.stringify({ ...meta, taskId, kind: 'run-header' }),
    ...entries.map((e) => JSON.stringify({ ...e, kind: 'run-entry' })),
  ].join('\n')
  const file = taskLogFile(taskId)
  await songloft.fs.appendFile(file, `${payload}\n`, { encoding: 'utf8' })
  // 行数轮转：运行频率低，整读裁剪可接受；截断的孤儿条目由读取端跳过
  const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
  const lines = raw.split('\n').filter((line) => line.trim() !== '')
  if (lines.length > TASK_LOG_MAX_LINES) {
    await songloft.fs.writeFile(file, `${lines.slice(-TASK_LOG_MAX_LINES).join('\n')}\n`, {
      encoding: 'utf8',
    })
  }
}

export type TaskRunBatch = { meta: TaskRunLogMeta; entries: RunLogEntry[] }

/** 读单任务全部运行批次（文件内顺序，最新在末尾） */
export async function readTaskRuns(taskId: string): Promise<TaskRunBatch[]> {
  try {
    const raw = await songloft.fs.readFile(taskLogFile(taskId), { encoding: 'utf8' })
    const batches: TaskRunBatch[] = []
    let current: TaskRunBatch | null = null
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (obj.kind === 'run-header') {
          delete obj.kind
          delete obj.taskId
          current = { meta: obj as unknown as TaskRunLogMeta, entries: [] }
          batches.push(current)
        } else if (obj.kind === 'run-entry' && current) {
          delete obj.kind
          current.entries.push(obj as unknown as RunLogEntry)
        }
      } catch {
        // 跳过损坏行
      }
    }
    return batches
  } catch {
    return []
  }
}
