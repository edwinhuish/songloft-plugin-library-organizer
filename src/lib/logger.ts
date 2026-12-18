/* ============================================================
   双通道日志：操作日志 + 任务运行日志（JSONL 追加，按保留条数轮转）
   ============================================================ */

import type { ActivityLogEntry, LogLevel, RunLogEntry } from './types'

/** 宿主 fs 单文件 10MB 上限 → 日志走 JSONL 追加 + 条数轮转 */
const LOG_DIR = 'logs'
const ACTIVITY_FILE = `${LOG_DIR}/activity.jsonl`
/** 单文件最大保留条数；超过后整文件重写裁剪（写入频率低，可接受） */
const MAX_ENTRIES_PER_FILE = 5000
/** 单文件字节上限：逼近宿主 10MB 单文件上限前从最旧行开始丢 */
const MAX_FILE_BYTES = 8 * 1024 * 1024
/** 单条记录（一行 JSON）字节上限：entries 明细可能上千条，超大行读回解析慢 */
const MAX_RECORD_BYTES = 256 * 1024
/** 单条文本字段（message/detail）字符上限；正常日志远小于此值 */
const MAX_FIELD_CHARS = 4000

/** UTF-8 编码字节数（宿主 QuickJS 无 Buffer/TextEncoder；代理对合并计 4 字节） */
function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

/** 文本字段限量：超长截断并留痕 */
function clampText(value: string): string {
  return value.length <= MAX_FIELD_CHARS ? value : `${value.slice(0, MAX_FIELD_CHARS)}…（已截断）`
}

/** 单条运行日志限量：超长 message 截断（整段列出大量路径的日志是超大行的主要来源） */
function capRunEntry(entry: RunLogEntry): RunLogEntry {
  return { ...entry, message: clampText(entry.message) }
}

/**
 * 单条操作日志限量：先截断 message/detail，仍超（如内嵌上千条 entries 明细）则丢明细。
 * 被丢弃的明细在任务运行日志（task-*.jsonl）里仍保留全量，只是操作日志不再内嵌。
 */
function capActivityRecord(record: ActivityLogEntry): ActivityLogEntry {
  const capped: ActivityLogEntry = {
    ...record,
    message: clampText(record.message),
    ...(record.detail !== undefined ? { detail: clampText(record.detail) } : {}),
  }
  if (utf8ByteLength(JSON.stringify(capped)) <= MAX_RECORD_BYTES) return capped
  const fallback: ActivityLogEntry = { ...capped }
  delete fallback.entries
  return fallback
}

type JsonlRecord = ActivityLogEntry | RunLogEntry

function parseLineSafe(line: string): JsonlRecord | null {
  try {
    return JSON.parse(line) as JsonlRecord
  } catch {
    return null
  }
}

async function appendLine(file: string, record: JsonlRecord): Promise<void> {
  await songloft.fs.mkdir(LOG_DIR, { recursive: true })
  await songloft.fs.appendFile(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8' })
}

/**
 * 读全部行并按「保留条数 + 单文件字节」双限量裁剪重写
 * （读改写窗口内并发写入会丢行，日志场景可容忍）。
 */
async function readAndRotate(file: string, keep: number): Promise<JsonlRecord[]> {
  try {
    const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
    const lines = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    // 快速通道：UTF-8 字节 ≤ 3×UTF-16 长度，长度低于字节上限 1/3 时必不超限，
    // 只需按保留条数裁剪行数（仍可能触发重写，例如历史上 keep 被调小过）
    if (raw.length < MAX_FILE_BYTES / 3) {
      const start = Math.max(0, lines.length - keep)
      if (start > 0) {
        await songloft.fs.writeFile(file, `${lines.slice(start).join('\n')}\n`, {
          encoding: 'utf8',
        })
      }
      return lines
        .slice(start)
        .map(parseLineSafe)
        .filter((record): record is JsonlRecord => record !== null)
    }
    const lengths = lines.map((line) => utf8ByteLength(line) + 1)
    let acc = lengths.reduce((sum, n) => sum + n, 0)
    let start = Math.max(0, lines.length - keep)
    // 字节限量：从最旧开始丢，至少保留最新一条
    while (lines.length - start > 1 && acc > MAX_FILE_BYTES) {
      acc -= lengths[start]
      start++
    }
    if (start > 0) {
      await songloft.fs.writeFile(file, `${lines.slice(start).join('\n')}\n`, {
        encoding: 'utf8',
      })
    }
    return lines
      .slice(start)
      .map(parseLineSafe)
      .filter((record): record is JsonlRecord => record !== null)
  } catch {
    return []
  }
}

export type LoggerDeps = {
  /** 从设置读当前保留条数（调用方注入避免循环依赖） */
  getRetention: () => Promise<number>
}

let deps: LoggerDeps | null = null

/**
 * 读日志内存缓存：/api/logs 是前端轮询高频路径，每次全量读 JSONL +
 * 逐行 JSON.parse 在日志积累后是秒级开销。追加/轮转/清空各自维护缓存
 * 一致性；VM 冷启动后首次请求仍付一次全量 parse（一次性，可接受）。
 */
let activityCache: ActivityLogEntry[] | null = null
const taskRunsCache = new Map<string, TaskRunBatch[]>()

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
  const record = capActivityRecord(entry)
  await appendLine(ACTIVITY_FILE, record)
  // 原地追加缓存；未加载过（null）保持 null，由下次读取时全量加载
  if (activityCache) activityCache.push(record as ActivityLogEntry)
}

export async function readActivityLogs(keep?: number): Promise<ActivityLogEntry[]> {
  const n = keep ?? (await retention())
  if (activityCache) return activityCache.slice(-n)
  const records = await readAndRotate(ACTIVITY_FILE, n)
  const list = records.filter((r): r is ActivityLogEntry => 'source' in r)
  activityCache = list
  return list
}

export async function clearActivityLogs(): Promise<void> {
  try {
    await songloft.fs.unlink(ACTIVITY_FILE)
  } catch {
    // 文件不存在视为已清空
  }
  activityCache = []
}

/** 清空单个任务的运行日志文件（文件不存在视为已清空） */
export async function clearTaskRunLogs(taskId: string): Promise<void> {
  try {
    await songloft.fs.unlink(taskLogFile(taskId))
  } catch {
    // 文件不存在视为已清空
  }
  taskRunsCache.delete(taskId)
}

/** 清空全部任务的运行日志文件 */
export async function clearAllTaskRunLogs(): Promise<void> {
  try {
    const entries = await songloft.fs.readdir(LOG_DIR)
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name
      if (name && /^task-.+\.jsonl$/.test(name)) {
        try {
          await songloft.fs.unlink(`${LOG_DIR}/${name}`)
        } catch {
          // 单文件失败不阻塞其余清理
        }
      }
    }
  } catch {
    // 目录不存在视为已清空
  }
  taskRunsCache.clear()
}

/** 任务运行日志：每任务一文件，JSONL 追加（每次运行追加 header + entries），按行数 + 字节双限量轮转 */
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
    ...entries.map((e) => JSON.stringify({ ...capRunEntry(e), kind: 'run-entry' })),
  ].join('\n')
  const file = taskLogFile(taskId)
  await songloft.fs.appendFile(file, `${payload}\n`, { encoding: 'utf8' })
  // 追加即失效该任务缓存：下一次读取重新全量加载。每次运行一次失效的
  // 成本与旧行为持平，省下的是空闲轮询的重复 IO + parse（本轮优化大头）。
  taskRunsCache.delete(taskId)
  // 行数 + 字节双限量轮转：运行频率低，整读裁剪可接受；截断的孤儿条目由读取端跳过
  const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
  const lines = raw.split('\n').filter((line) => line.trim() !== '')
  let start = Math.max(0, lines.length - TASK_LOG_MAX_LINES)
  // 快速通道：UTF-8 字节 ≤ 3×UTF-16 长度，长度低于上限 1/3 时必不超限，跳过精确度量
  if (raw.length >= MAX_FILE_BYTES / 3) {
    const lengths = lines.map((line) => utf8ByteLength(line) + 1)
    let acc = lengths.slice(start).reduce((sum, n) => sum + n, 0)
    // 字节限量：从最旧开始丢，至少保留最新一行
    while (lines.length - start > 1 && acc > MAX_FILE_BYTES) {
      acc -= lengths[start]
      start++
    }
  }
  if (start > 0) {
    await songloft.fs.writeFile(file, `${lines.slice(start).join('\n')}\n`, {
      encoding: 'utf8',
    })
  }
}

export type TaskRunBatch = { meta: TaskRunLogMeta; entries: RunLogEntry[] }

/** 读单任务全部运行批次（文件内顺序，最新在末尾） */
export async function readTaskRuns(taskId: string): Promise<TaskRunBatch[]> {
  const cached = taskRunsCache.get(taskId)
  if (cached) return cached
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
    taskRunsCache.set(taskId, batches)
    return batches
  } catch {
    return []
  }
}
