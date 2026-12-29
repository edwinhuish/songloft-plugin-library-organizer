/* ============================================================
   文件变更 → Songloft 数据库同步

   宿主没有 songs.scan 桥接，但插件 JWT 可调用主 API：
   POST /api/v1/scan { paths, reimport:false }。

   重要边界：
   - HTTP 200/409 只表示扫描已启动或已有扫描，不表示数据库完成；
   - 新文件可能因宿主 10 秒稳定性规则被跳过；
   - 只有重新 list 并确认路径后，才允许执行延迟删源；
   - 所有未完成批次持久化，宿主重启后仍可重试。
   ============================================================ */

import { dropHashCache } from './hash-cache'
import { invalidateHostSongsCache, listAllHostSongsFresh } from './host-songs'
import { normalizePath, removeMusicFile, resolveMusicRoot } from './music-root'
import { isRunLocked } from './run-lock'
import {
  genId,
  getLibrarySyncBatches,
  getLibrarySyncBatchesStrict,
  setLibrarySyncBatches,
} from './storage'
import type { LibrarySyncBatch, PendingSourceDeletion } from './storage'

const SCAN_TIMEOUT_MS = 10_000
/** 自动确认最多等待约 15 分钟；之后保留批次并在设置页提示手动重试 */
const AUTO_VERIFY_MAX_ATTEMPTS = 30
const ERROR_RETRY_MS = 5 * 60 * 1000
const WAIT_VERIFY_MS = 60 * 1000
const SCAN_DEFER_RETRY_MS = 2 * 60 * 1000

function nowIso(): string {
  return new Date().toISOString()
}

/**
 * 批次读改写串行链：心跳 tick、手动重试、扫描确认可能并发触发，
 * 「读列表 → 改 → 写回」不串行会互相覆盖丢更新。所有批次写路径都走这条链。
 */
let writeChain: Promise<unknown> = Promise.resolve()

function withWriteLock<T>(op: () => Promise<T>): Promise<T> {
  const next = writeChain.then(op, op)
  writeChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Windows 路径大小写不敏感；POSIX 保留大小写 */
function pathCompareKey(path: string): string {
  const normalized = normalizePath(path).replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

/** 目录去重并剔除互为父子的路径，避免一次提交大量重复扫描起点 */
export function compactScanDirectories(directories: string[]): string[] {
  const normalized = [
    ...new Set(
      directories
        .filter((dir): dir is string => typeof dir === 'string' && dir.trim().length > 0)
        .map((dir) => normalizePath(dir).replace(/\/+$/, '')),
    ),
  ]
  return normalized
    .filter((dir) => !normalized.some((other) => other !== dir && dir.startsWith(`${other}/`)))
    .sort()
}

async function updateBatch(id: string, patch: Partial<LibrarySyncBatch>): Promise<void> {
  // 严格读 + 串行：storage 读取失败抛错（比把空列表写回抹掉全部批次安全），
  // 并发更新在锁内排队，后到者基于最新列表合并 patch
  await withWriteLock(async () => {
    const batches = await getLibrarySyncBatchesStrict()
    const index = batches.findIndex((batch) => batch.id === id)
    if (index < 0) return
    batches[index] = { ...batches[index], ...patch, updatedAt: nowIso() }
    await setLibrarySyncBatches(batches)
  })
}

export type LibraryChangeRequest = {
  directories: string[]
  /** 延迟删源时必须提供真实音乐根，避免把绝对路径错误转成 music:// 相对路径 */
  musicRoot?: string | null
  /** 需要等新路径入库后才删除的旧文件 */
  deferredDeletes?: PendingSourceDeletion[]
  message?: string
}

/** 登记一次文件系统变更并立即尝试请求扫描；失败不影响已完成的文件操作 */
export async function recordLibraryChanges(req: LibraryChangeRequest): Promise<LibrarySyncBatch> {
  // 变更可能改过文件与宿主数据库：失效宿主歌曲缓存，后续核对读最新状态
  invalidateHostSongsCache()
  const directories = compactScanDirectories(req.directories)
  const deferredDeletes = req.deferredDeletes ?? []
  let musicRoot = req.musicRoot ?? null
  if (deferredDeletes.length > 0 && !musicRoot) musicRoot = await resolveMusicRoot()
  if (deferredDeletes.length > 0 && !musicRoot) {
    throw new Error('延迟删源需要可确认的音乐根；未登记删除，源文件已保留')
  }
  const now = nowIso()
  const batch: LibrarySyncBatch = {
    id: genId('sync'),
    createdAt: now,
    updatedAt: now,
    directories,
    musicRoot,
    status: 'pending',
    scanRequested: false,
    message: req.message ?? '文件已变更，等待通知宿主扫描',
    deferredDeletes,
    confirmedDeletes: 0,
    attempts: 0,
  }
  // 新批次登记走串行链并严格读：登记成功但写回被并发覆盖，待删源凭据就丢了
  await withWriteLock(async () => {
    const batches = await getLibrarySyncBatchesStrict()
    batches.push(batch)
    await setLibrarySyncBatches(batches)
  })
  return requestScan(batch.id)
}

/** 调用宿主主 API 请求目录级增量扫描；不会 reimport 或重置手动元数据 */
export async function requestScan(id: string): Promise<LibrarySyncBatch> {
  // 严格读：批次列表读取失败时让调用方拿到真实错误，而不是「批次不存在」
  const batches = await getLibrarySyncBatchesStrict()
  const batch = batches.find((item) => item.id === id)
  if (!batch) throw new Error('同步批次不存在')

  await updateBatch(id, {
    attempts: batch.attempts + 1,
    status: 'pending',
    message: '正在通知宿主扫描受影响目录',
  })

  try {
    const [token, host] = await Promise.all([
      songloft.plugin.getToken(),
      songloft.plugin.getHostUrl(),
    ])
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS) : null
    let res: Response
    try {
      // 宿主鉴权中间件只认 Authorization 头或 access_token 查询参数；插件出站
      // fetch 带不上 Authorization，统一用 query 形式。注意宿主 polyfill 的
      // URL.searchParams.set() 不回写 href，必须手工拼串。
      const base = `${host.replace(/\/+$/, '')}/api/v1/scan`
      const scanUrl = `${base}?access_token=${encodeURIComponent(token)}`
      res = await fetch(scanUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fetch-Timeout-Ms': String(SCAN_TIMEOUT_MS),
        },
        body: JSON.stringify({
          paths: batch.directories.length > 0 ? batch.directories : undefined,
          reimport: false,
        }),
        ...(controller ? { signal: controller.signal } : {}),
      })
    } finally {
      if (timer) clearTimeout(timer)
    }

    // 409：宿主已有扫描在运行，本次 paths 并未入队。不能把它当成
    // 已受理；保留批次并由心跳重新请求，延迟删源也不会提前执行。
    if (res.status === 409) {
      return await updateAndReturn(id, {
        status: 'waiting',
        scanRequested: false,
        scanDeferred: true,
        lastError: undefined,
        message: '宿主已有扫描运行，本次目录扫描未受理；稍后会自动重试，旧文件继续保留',
      })
    }
    if (res.ok) {
      return await updateAndReturn(id, {
        status: 'waiting',
        scanRequested: true,
        scanDeferred: false,
        scanRequestedAt: nowIso(),
        lastError: undefined,
        message: '宿主已受理目录扫描；等待数据库路径确认（新文件可能延迟约 10 秒）',
      })
    }

    let detail = ''
    try {
      const body = (await res.json()) as { message?: string; error?: string }
      detail = body.message || body.error || ''
    } catch {
      // 非 JSON 错误响应不需要展开正文
    }
    throw new Error(`宿主扫描接口返回 ${res.status}${detail ? `：${detail}` : ''}`)
  } catch (err) {
    const message = errorMessage(err)
    return await updateAndReturn(id, {
      status: 'error',
      lastError: message,
      message: '自动通知宿主扫描失败；文件仍保留，可在设置页重试',
    })
  }
}

/**
 * 替换类写操作完成后，不带批次地请求宿主对受影响目录做增量扫描。
 * 用途：刷新被替换文件的元数据，并清掉扫描器可能已索引的残留记录
 * （临时/备份文件已改用非音频后缀，正常情况下不会再被扫描到）。
 * 尽力而为：返回 false 表示未受理（宿主忙或接口失败），由调用方写
 * warn 日志即可，不影响操作本身的成败。
 */
export async function requestDirectoryScan(directories: string[]): Promise<boolean> {
  if (directories.length === 0) return true
  try {
    const [token, host] = await Promise.all([
      songloft.plugin.getToken(),
      songloft.plugin.getHostUrl(),
    ])
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS) : null
    let res: Response
    try {
      const base = `${host.replace(/\/+$/, '')}/api/v1/scan`
      const scanUrl = `${base}?access_token=${encodeURIComponent(token)}`
      res = await fetch(scanUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Fetch-Timeout-Ms': String(SCAN_TIMEOUT_MS),
        },
        body: JSON.stringify({ paths: directories, reimport: false }),
        ...(controller ? { signal: controller.signal } : {}),
      })
    } finally {
      if (timer) clearTimeout(timer)
    }
    // 409：宿主已有扫描在运行；路径元数据以那次扫描为准，视为已覆盖
    // 409 表示该批次目录未入队（宿主已有扫描在运行）：返回 false 让调用方
    // 保留批次稍后重试；那轮扫描会包含同样的目录，路径元数据不会丢
    return res.ok
  } catch {
    return false
  }
}

async function updateAndReturn(
  id: string,
  patch: Partial<LibrarySyncBatch>,
): Promise<LibrarySyncBatch> {
  await updateBatch(id, patch)
  const batches = await getLibrarySyncBatchesStrict()
  const batch = batches.find((item) => item.id === id)
  if (!batch) throw new Error('同步批次在更新后丢失')
  return batch
}

/**
 * 核对新路径是否已进入宿主数据库，并执行已确认的延迟删源。
 * 没有 deferredDeletes 的批次也可通过核对旧路径消失来判断同步完成；
 * 但为避免全库扫描代价，普通批次只要求扫描已受理，不主动全量 list。
 */
export async function verifyBatch(id: string, force = false): Promise<LibrarySyncBatch> {
  // 严格读：核对与延迟删源依据批次数据，读取失败必须抛错而不是按空列表跳过
  const batches = await getLibrarySyncBatchesStrict()
  const batch = batches.find((item) => item.id === id)
  if (!batch) throw new Error('同步批次不存在')
  if (batch.status === 'done') return batch

  const pending = batch.deferredDeletes ?? []
  if (pending.length === 0) {
    if (batch.scanRequested && !batch.scanDeferred) {
      return await updateAndReturn(id, {
        status: 'done',
        lastError: undefined,
        message: '宿主扫描已受理；数据库更新以宿主扫描结果为准',
      })
    }
    return force ? await requestScan(id) : batch
  }

  // 延迟删除与后续文件改写共用写锁；不能在另一个任务处理同批文件时插入删除。
  if (isRunLocked()) return batch

  const verifyAttempts = batch.verifyAttempts ?? 0
  if (!force && verifyAttempts >= AUTO_VERIFY_MAX_ATTEMPTS) {
    return await updateAndReturn(id, {
      status: 'error',
      message: '多次等待后仍未确认新文件入库；为保护旧文件，源文件未删除，请手动扫描后重试',
    })
  }

  try {
    // 延迟删源必须看到最新数据库：跳过缓存立即翻页
    const songs = await listAllHostSongsFresh()
    const byPath = new Set(songs.map((song) => pathCompareKey(song.file_path)))
    const stillPending: PendingSourceDeletion[] = []
    let confirmed = batch.confirmedDeletes ?? 0
    const failures: string[] = []

    const rootAbs = batch.musicRoot ?? (await resolveMusicRoot())
    if (!rootAbs) throw new Error('无法确认音乐根，为保护旧文件，本次未执行延迟删除')

    for (const item of pending) {
      const allNewPathsConfirmed =
        Array.isArray(item.newPaths) &&
        item.newPaths.length > 0 &&
        item.newPaths.every((newPath) => byPath.has(pathCompareKey(newPath)))
      if (!allNewPathsConfirmed) {
        stillPending.push(item)
        continue
      }
      try {
        await removeMusicFile(item.oldPath, rootAbs)
        await dropHashCache(item.oldPath)
        confirmed++
      } catch (err) {
        // 新文件已入库，但旧文件删除失败：保留待删除项，下次只重试删除。
        stillPending.push(item)
        failures.push(errorMessage(err))
      }
    }

    if (stillPending.length === 0) {
      // 旧文件已删除，必须再扫一次以清理宿主数据库中的旧路径。
      const rescanned = await requestScan(id)
      const cleanupAccepted = rescanned.scanRequested && !rescanned.scanDeferred
      return await updateAndReturn(id, {
        status: cleanupAccepted ? 'done' : rescanned.status === 'error' ? 'error' : 'waiting',
        // 旧文件已删除，不再保留删除项；但清理扫描未受理时继续重试请求。
        deferredDeletes: [],
        confirmedDeletes: confirmed,
        verifyAttempts: verifyAttempts + 1,
        lastError: rescanned.lastError,
        message: cleanupAccepted
          ? `新文件均已确认入库，旧文件已清理（共确认 ${confirmed} 项）；已再次请求扫描移除旧记录`
          : '旧文件已删除，但旧路径清理扫描尚未受理；将继续重试，可在设置页手动重试',
      })
    }

    return await updateAndReturn(id, {
      status: failures.length > 0 ? 'error' : 'waiting',
      deferredDeletes: stillPending,
      confirmedDeletes: confirmed,
      verifyAttempts: verifyAttempts + 1,
      lastError: failures[0],
      message:
        failures.length > 0
          ? '部分新文件已入库，但旧文件删除失败；旧文件仍保留，可重试'
          : `等待 ${stillPending.length} 个新路径被宿主扫描入库；旧文件尚未删除`,
    })
  } catch (err) {
    return await updateAndReturn(id, {
      status: 'error',
      lastError: errorMessage(err),
      message: '核对宿主歌曲路径失败；为保护旧文件，本次未删除源文件',
    })
  }
}

/** 心跳：优先重试失败扫描，再核对等待中的延迟删源 */
export async function processPendingLibrarySync(): Promise<void> {
  // 严格读：storage 故障时让心跳明确失败，而不是把「看不到批次」当成无事发生
  const batches = await getLibrarySyncBatchesStrict()
  let verified = 0
  for (const batch of batches) {
    if (batch.status === 'done') continue
    try {
      const age = Date.now() - Date.parse(batch.updatedAt)
      if (!batch.scanRequested) {
        if (batch.scanDeferred && Number.isFinite(age) && age < SCAN_DEFER_RETRY_MS) continue
        await requestScan(batch.id)
      } else if (batch.status === 'error') {
        if (Number.isFinite(age) && age < ERROR_RETRY_MS) continue
        await requestScan(batch.id)
      } else if (batch.status === 'waiting') {
        if (verified >= 3) continue
        if (Number.isFinite(age) && age < WAIT_VERIFY_MS) continue
        verified++
        await verifyBatch(batch.id)
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    } catch (err) {
      songloft.log.warn(
        `library sync ${batch.id} failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
}

export async function retryLibrarySync(id: string): Promise<LibrarySyncBatch> {
  const requested = await requestScan(id)
  if (requested.status === 'waiting' && (requested.deferredDeletes?.length ?? 0) > 0) {
    return verifyBatch(id, true)
  }
  return requested
}

export async function getSyncSummary(): Promise<{
  pending: number
  failed: number
  deferredDeletes: number
}> {
  const batches = await getLibrarySyncBatches()
  const active = batches.filter((batch) => batch.status !== 'done')
  return {
    pending: active.filter((batch) => batch.status !== 'error').length,
    failed: active.filter((batch) => batch.status === 'error').length,
    deferredDeletes: active.reduce((sum, batch) => sum + (batch.deferredDeletes?.length ?? 0), 0),
  }
}
