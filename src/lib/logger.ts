/* ============================================================
   双通道日志：操作日志 + 任务运行日志
   - 操作日志：logs/activity.jsonl 单文件 JSONL 追加，条数 + 天数双限量轮转
   - 运行日志：每任务每运行一文件 logs/runs/<taskId>/<startedMs>-<runId>.jsonl，
     以「运行」为单位切分文件，绕开宿主单文件 10MB 上限（单次运行可全量逐首记录）；
     按天清理 = 按文件名前缀 startedMs 判断后删文件，无需读回内容
   ============================================================ */

import type { ActivityLogEntry, LogLevel, RunLogEntry } from './types'

/** 宿主 fs 单文件 10MB 上限 → 日志走 JSONL 追加 + 条数轮转 */
const LOG_DIR = 'logs'
const ACTIVITY_FILE = `${LOG_DIR}/activity.jsonl`
/** 运行日志目录：logs/runs/<taskId>/<startedMs>-<runId>.jsonl */
const RUNS_DIR = `${LOG_DIR}/runs`
/** activity 单文件最大保留条数；超过后整文件重写裁剪（写入频率低，可接受） */
const MAX_ENTRIES_PER_FILE = 5000
/** 单文件字节上限：逼近宿主 10MB 单文件上限前从最旧行开始丢 */
const MAX_FILE_BYTES = 8 * 1024 * 1024
/** 单条记录（一行 JSON）字节上限：entries 明细可能上千条，超大行读回解析慢 */
const MAX_RECORD_BYTES = 256 * 1024
/** 单条文本字段（message/detail）字符上限；正常日志远小于此值 */
const MAX_FIELD_CHARS = 4000
/** logActivity 每累计 N 次追加做一次磁盘轮转（天数/条数裁剪落盘） */
const ACTIVITY_ROTATE_EVERY = 500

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
 * 被丢弃的明细在任务运行日志（per-run JSONL）里仍保留全量，只是操作日志不再内嵌。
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
 * 读全部行 → 按天（可选）→ 按条数/字节从最旧裁剪 → 有变化则重写落盘。
 * （读改写窗口内并发写入会丢行，日志场景可容忍。）
 */
async function readAndRotate(
  file: string,
  keep: number,
  cutoffISO?: string,
): Promise<JsonlRecord[]> {
  try {
    const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
    const lines = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    const records = lines.map(parseLineSafe).filter((r): r is JsonlRecord => r !== null)
    // 按天裁剪：只认操作日志的完整 ISO time（运行日志条目只有 HH:MM:SS，不走此通道）
    const kept = cutoffISO
      ? records.filter((r) => !('time' in r) || typeof r.time !== 'string' || r.time >= cutoffISO)
      : records
    let start = Math.max(0, kept.length - keep)
    // 快速通道：UTF-8 字节 ≤ 3×UTF-16 长度，长度低于字节上限 1/3 时必不超限
    const joined = kept.length > 0 ? kept.map((r) => JSON.stringify(r)).join('\n') : ''
    if (joined.length >= MAX_FILE_BYTES / 3) {
      const lengths = kept.map((r) => utf8ByteLength(JSON.stringify(r)) + 1)
      let acc = lengths.reduce((sum, n) => sum + n, 0)
      // 字节限量：从最旧开始丢，至少保留最新一条
      while (kept.length - start > 1 && acc > MAX_FILE_BYTES) {
        acc -= lengths[start]
        start++
      }
    }
    const changed = start > 0 || kept.length < records.length
    if (changed) {
      await songloft.fs.writeFile(
        file,
        `${kept
          .slice(start)
          .map((r) => JSON.stringify(r))
          .join('\n')}\n`,
        {
          encoding: 'utf8',
        },
      )
    }
    return kept.slice(start)
  } catch {
    return []
  }
}

export type LoggerDeps = {
  /** 从设置读按天保留天数（0 = 不按天清理；调用方注入避免循环依赖） */
  getRetentionDays: () => Promise<number>
}

let deps: LoggerDeps | null = null

/**
 * 读日志内存缓存：/api/logs 是前端轮询高频路径，每次全量读 JSONL +
 * 逐行 JSON.parse 在日志积累后是秒级开销。追加/轮转/清空各自维护缓存
 * 一致性；VM 冷启动后首次请求仍付一次全量 parse（一次性，可接受）。
 */
let activityCache: ActivityLogEntry[] | null = null
const taskRunsCache = new Map<string, TaskRunBatch[]>()
/** 进行中的运行批次：runId → 运行文件与写入量（流式追加与 finalize 的落点） */
const activeRuns = new Map<string, { file: string; bytes: number; capped: boolean }>()

/** 按天保留天数：非正数/未配置一律视为 0（不按天清理）；上限 3650 天 */
async function retentionDays(): Promise<number> {
  const raw = deps ? await deps.getRetentionDays() : 7
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(3650, Math.floor(raw))
}

/** 按天保留的截止 ISO 时间（null = 不按天清理） */
async function dayCutoffISO(): Promise<string | null> {
  const days = await retentionDays()
  return days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : null
}

export function initLogger(d: LoggerDeps): void {
  deps = d
  // 启动清扫按天过期的日志（运行文件按名删、旧布局与操作日志读回裁剪）；
  // 失败只影响本次启动的清理，不阻塞插件初始化
  void sweepExpiredLogs()
}

/** 启动清扫：按「日志保留天数」删除过期运行文件、裁剪旧布局文件与操作日志 */
async function sweepExpiredLogs(): Promise<void> {
  try {
    const cutoffISO = await dayCutoffISO()
    if (!cutoffISO) return
    const cutoffMs = Date.parse(cutoffISO)
    // 新布局：readdir 读文件名前缀即可判定，无需读文件内容
    try {
      const taskDirs = await songloft.fs.readdir(RUNS_DIR)
      for (const dirEntry of taskDirs) {
        const taskName = typeof dirEntry === 'string' ? dirEntry : dirEntry.name
        if (!taskName) continue
        const taskDir = `${RUNS_DIR}/${taskName}`
        let files: unknown[] = []
        try {
          files = await songloft.fs.readdir(taskDir)
        } catch {
          continue
        }
        for (const fileEntry of files) {
          const name =
            typeof fileEntry === 'string'
              ? fileEntry
              : typeof fileEntry === 'object' && fileEntry !== null && 'name' in fileEntry
                ? String(fileEntry.name)
                : ''
          if (!name || !name.endsWith('.jsonl')) continue
          const match = /^(\d+)-/.exec(name)
          const startedMs = match ? Number(match[1]) : Number.NaN
          const expired = Number.isFinite(startedMs)
            ? startedMs < cutoffMs
            : await isRunFileExpired(`${taskDir}/${name}`, cutoffISO)
          if (expired) {
            try {
              await songloft.fs.unlink(`${taskDir}/${name}`)
            } catch {
              // 单文件失败不阻塞其余清理
            }
          }
        }
      }
    } catch {
      // 运行目录不存在：没有可清理的运行日志
    }
    // 旧布局：task-<taskId>.jsonl 整文件读回，按批次 startedAt 裁剪（≤8MB，启动时一次性）
    try {
      const names = await songloft.fs.readdir(LOG_DIR)
      for (const entry of names) {
        const name = typeof entry === 'string' ? entry : entry.name
        if (!name || !/^task-.+\.jsonl$/.test(name)) continue
        await pruneLegacyTaskFile(`${LOG_DIR}/${name}`, cutoffISO)
      }
    } catch {
      // 目录不存在视为无旧日志
    }
    // 操作日志：启动时按天 + 条数裁剪一次（读路径与追加路径也会做，这里保证冷数据也清）
    await readAndRotate(ACTIVITY_FILE, MAX_ENTRIES_PER_FILE, cutoffISO)
  } catch {
    // 清扫失败不影响日志可用性
  }
}

/** 运行文件名前缀缺失（非法名）时读首行 header 判断是否过期 */
async function isRunFileExpired(file: string, cutoffISO: string): Promise<boolean> {
  try {
    const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
    const first = raw.split('\n')[0] ?? ''
    const obj = JSON.parse(first) as { kind?: string; startedAt?: string }
    return (
      obj.kind === 'run-header' && typeof obj.startedAt === 'string' && obj.startedAt < cutoffISO
    )
  } catch {
    return false // 读不了的不删，宁可多留
  }
}

/** 旧布局单文件按天裁剪：按批次 startedAt 整批丢弃，全部过期则删除文件 */
async function pruneLegacyTaskFile(file: string, cutoffISO: string): Promise<void> {
  try {
    const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
    const lines = raw.split('\n').filter((line) => line.trim() !== '')
    const kept: string[] = []
    let dropCurrent = false
    for (const line of lines) {
      let isHeader = false
      let expired = false
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (obj.kind === 'run-header') {
          isHeader = true
          dropCurrent = typeof obj.startedAt === 'string' && obj.startedAt < cutoffISO
          expired = dropCurrent
        }
      } catch {
        // 损坏行随当前批次去留
      }
      if (isHeader && !dropCurrent) dropCurrent = false
      if (!dropCurrent || !expired) {
        if (!dropCurrent) kept.push(line)
      }
    }
    if (kept.length === 0) {
      await songloft.fs.unlink(file)
      return
    }
    if (kept.length < lines.length) {
      await songloft.fs.writeFile(file, `${kept.join('\n')}\n`, { encoding: 'utf8' })
    }
  } catch {
    // 读不了就不动它
  }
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

let activityAppendsSinceRotate = 0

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
  // 周期性落盘裁剪（天数 + 条数）：长驻 VM 下文件不随缓存无限增长
  if (++activityAppendsSinceRotate >= ACTIVITY_ROTATE_EVERY) {
    activityAppendsSinceRotate = 0
    const cutoff = await dayCutoffISO()
    const rotated = await readAndRotate(ACTIVITY_FILE, MAX_ENTRIES_PER_FILE, cutoff ?? undefined)
    activityCache = rotated.filter((r): r is ActivityLogEntry => 'source' in r)
  }
}

export async function readActivityLogs(keep?: number): Promise<ActivityLogEntry[]> {
  const n = keep ?? MAX_ENTRIES_PER_FILE
  const cutoffISO = await dayCutoffISO()
  if (activityCache) {
    const list = cutoffISO ? activityCache.filter((a) => a.time >= cutoffISO) : activityCache
    return list.slice(-n)
  }
  const records = await readAndRotate(ACTIVITY_FILE, n, cutoffISO ?? undefined)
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

/* ---------- 任务运行日志：每任务每运行一文件 ---------- */

/** 旧布局单文件路径（升级前数据兼容读 / 兜底 finalize） */
function taskLogFile(taskId: string): string {
  return `${LOG_DIR}/task-${taskId}.jsonl`
}

function taskRunsDir(taskId: string): string {
  return `${RUNS_DIR}/${taskId}`
}

/** 运行文件名：startedMs 前缀 + runId（按天清理时 readdir 即可判定，无需读文件） */
function runFileName(startedAtISO: string, runId: string): string {
  const ms = Date.parse(startedAtISO)
  const stamp = Number.isFinite(ms) ? ms : Date.now()
  return `${stamp}-${runId}.jsonl`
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
  const dir = taskRunsDir(taskId)
  await songloft.fs.mkdir(dir, { recursive: true })
  // 每个运行一个文件：首行存运行元数据，后续行存逐条日志
  const payload = [
    JSON.stringify({ ...meta, taskId, kind: 'run-header' }),
    ...entries.map((e) => JSON.stringify({ ...capRunEntry(e), kind: 'run-entry' })),
  ].join('\n')
  const file = `${dir}/${runFileName(meta.startedAt, meta.id)}`
  await songloft.fs.appendFile(file, `${payload}\n`, { encoding: 'utf8' })
  activeRuns.set(meta.id, { file, bytes: utf8ByteLength(payload) + 1, capped: false })
  taskRunsCache.delete(taskId)
}

export type TaskRunBatch = { meta: TaskRunLogMeta; entries: RunLogEntry[] }

/**
 * 运行期间流式追加日志条目：仅 appendFile 到本运行的文件（高频路径，不做读回轮转）。
 * 串行队列保证同一时刻只有一个运行在写；写入量逼近宿主单文件 10MB 上限前
 * 停止追加并落一条说明（统计与结果不受影响，明细以已写入部分为准）。
 */
export async function appendTaskRunEntries(
  taskId: string,
  runId: string,
  entries: RunLogEntry[],
): Promise<void> {
  if (entries.length === 0) return
  const run = activeRuns.get(runId)
  if (!run) return // VM 重启后运行上下文已不存在，运行本身也不会继续
  if (run.capped) return
  const lines = entries.map((e) => JSON.stringify({ ...capRunEntry(e), kind: 'run-entry' }))
  const bytes = lines.reduce((sum, line) => sum + utf8ByteLength(line) + 1, 0)
  if (run.bytes + bytes > MAX_FILE_BYTES) {
    run.capped = true
    const warn: RunLogEntry = {
      time: new Date().toISOString().slice(11, 19),
      level: 'warn',
      message: '运行明细超过单文件字节上限，后续明细不再记录（结果统计与执行不受影响）',
    }
    const line = JSON.stringify({ ...warn, kind: 'run-entry' })
    await songloft.fs.appendFile(run.file, `${line}\n`, { encoding: 'utf8' })
    run.bytes += utf8ByteLength(line) + 1
    taskRunsCache.delete(taskId)
    return
  }
  await songloft.fs.appendFile(run.file, `${lines.join('\n')}\n`, { encoding: 'utf8' })
  run.bytes += bytes
  taskRunsCache.delete(taskId)
}

/** 在该任务的运行文件中定位指定 runId（按文件名前缀快速跳过 + 首行确认） */
async function findRunFile(taskId: string, runId: string): Promise<string | null> {
  try {
    const names = await songloft.fs.readdir(taskRunsDir(taskId))
    for (const entry of names) {
      const name = typeof entry === 'string' ? entry : entry.name
      if (!name || !name.endsWith(`-${runId}.jsonl`)) continue
      const file = `${taskRunsDir(taskId)}/${name}`
      try {
        const raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
        const obj = JSON.parse(raw.split('\n')[0] ?? '') as { kind?: string; id?: string }
        if (obj.kind === 'run-header' && obj.id === runId) return file
      } catch {
        // 损坏文件跳过
      }
    }
  } catch {
    // 目录不存在
  }
  return null
}

/** 运行结束时回填批次头：把本运行文件里的 status 'running' header 改写为最终状态 */
export async function finalizeTaskRunBatch(
  taskId: string,
  runId: string,
  patch: { finishedAt: string; duration: string; status: 'success' | 'failed' },
): Promise<void> {
  // 落点优先取进行中登记的文件；VM 重启后兜底按 runId 扫描，最后回退旧布局单文件
  const file =
    activeRuns.get(runId)?.file ?? (await findRunFile(taskId, runId)) ?? taskLogFile(taskId)
  activeRuns.delete(runId)
  let raw: string
  try {
    raw = await songloft.fs.readFile(file, { encoding: 'utf8' })
  } catch {
    // 文件不存在（如被清空）时无需回填
    return
  }
  const lines = raw.split('\n')
  let replaced = false
  const out = lines.map((line) => {
    if (replaced || line.trim() === '') return line
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      if (obj.kind === 'run-header' && obj.id === runId) {
        replaced = true
        return JSON.stringify({
          ...obj,
          finishedAt: patch.finishedAt,
          duration: patch.duration,
          status: patch.status,
        })
      }
    } catch {
      // 跳过损坏行
    }
    return line
  })
  if (!replaced) return
  await songloft.fs.writeFile(file, out.join('\n'), { encoding: 'utf8' })
  taskRunsCache.delete(taskId)
}

/** 解析单个运行文件（首行 header + N 行 entry）为一个批次 */
function parseRunFile(raw: string): TaskRunBatch | null {
  let meta: TaskRunLogMeta | null = null
  const entries: RunLogEntry[] = []
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      if (obj.kind === 'run-header') {
        delete obj.kind
        delete obj.taskId
        meta = obj as unknown as TaskRunLogMeta
      } else if (obj.kind === 'run-entry' && meta) {
        delete obj.kind
        entries.push(obj as unknown as RunLogEntry)
      }
    } catch {
      // 跳过损坏行
    }
  }
  return meta ? { meta, entries } : null
}

/** 读单任务全部运行批次（新布局按文件 + 旧布局单文件兼容），按开始时间升序 */
export async function readTaskRuns(taskId: string): Promise<TaskRunBatch[]> {
  const cached = taskRunsCache.get(taskId)
  if (cached) return cached
  const batches: TaskRunBatch[] = []
  try {
    const names = await songloft.fs.readdir(taskRunsDir(taskId))
    for (const entry of names) {
      const name = typeof entry === 'string' ? entry : entry.name
      if (!name || !name.endsWith('.jsonl')) continue
      try {
        const raw = await songloft.fs.readFile(`${taskRunsDir(taskId)}/${name}`, {
          encoding: 'utf8',
        })
        const batch = parseRunFile(raw)
        if (batch) batches.push(batch)
      } catch {
        // 单文件读取失败不影响其余批次
      }
    }
  } catch {
    // 运行目录不存在：可能只有旧布局数据
  }
  try {
    const raw = await songloft.fs.readFile(taskLogFile(taskId), { encoding: 'utf8' })
    // 旧布局：一个文件里多个批次（header 分批）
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
  } catch {
    // 旧布局文件不存在：忽略
  }
  batches.sort((a, b) => a.meta.startedAt.localeCompare(b.meta.startedAt))
  taskRunsCache.set(taskId, batches)
  return batches
}

/** 清空单个任务的运行日志（新布局逐文件删 + 旧布局单文件删；目录残留无害） */
export async function clearTaskRunLogs(taskId: string): Promise<void> {
  try {
    await songloft.fs.unlink(taskLogFile(taskId))
  } catch {
    // 旧布局文件不存在视为已清空
  }
  try {
    const names = await songloft.fs.readdir(taskRunsDir(taskId))
    for (const entry of names) {
      const name = typeof entry === 'string' ? entry : entry.name
      if (!name || !name.endsWith('.jsonl')) continue
      try {
        await songloft.fs.unlink(`${taskRunsDir(taskId)}/${name}`)
      } catch {
        // 单文件失败不阻塞其余清理
      }
    }
  } catch {
    // 运行目录不存在视为已清空
  }
  taskRunsCache.delete(taskId)
}

/** 清空全部任务的运行日志（新布局目录树 + 旧布局 task-*.jsonl） */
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
  try {
    const taskDirs = await songloft.fs.readdir(RUNS_DIR)
    for (const dirEntry of taskDirs) {
      const taskName = typeof dirEntry === 'string' ? dirEntry : dirEntry.name
      if (!taskName) continue
      try {
        const files = await songloft.fs.readdir(`${RUNS_DIR}/${taskName}`)
        for (const fileEntry of files) {
          const fileName = typeof fileEntry === 'string' ? fileEntry : fileEntry.name
          if (!fileName || !fileName.endsWith('.jsonl')) continue
          try {
            await songloft.fs.unlink(`${RUNS_DIR}/${taskName}/${fileName}`)
          } catch {
            // 单文件失败不阻塞其余清理
          }
        }
      } catch {
        // 单任务目录读取失败不阻塞其余清理
      }
    }
  } catch {
    // 运行目录不存在视为已清空
  }
  taskRunsCache.clear()
}
