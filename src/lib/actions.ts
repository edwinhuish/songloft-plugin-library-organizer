/* ============================================================
   批量操作运行器：曲库工作台选中曲目 → /api/actions 触发
   与任务执行器（executor.ts）共用子任务适配器，但互斥独立——
   批量操作走自己的队列，current 状态用 action- 前缀区分。
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'
import { listMusicFilesRecursively } from './copy-files'
import {
  folderScopeAllows,
  folderScopeShouldTraverse,
  folderItemsToActionPaths,
  normalizeFolderScope,
  topLevelIncludedRels,
} from './folder-scope'
import { invalidateHostSongsCache, listAllHostSongs } from './host-songs'
import { recordLibraryChanges } from './library-sync'
import { logActivity } from './logger'
import {
  buildTrackPathVariants,
  commandPathError,
  dedupeTrackPaths,
  isPathUsableByCommand,
  isSafeLibraryRelative,
  joinPath,
  musicFileExists,
  normalizePath,
  pathBasename,
  pathDirname,
  removeEmptyMusicDir,
  removeMusicFile,
  renameMusicFile,
  resolveMusicRoot,
  songPathToLibraryRelative,
  toAbsolutePath,
  toLibraryRelative,
} from './music-root'
import { validateOrganizeResults } from './organize-result'
import { withRunLock } from './run-lock'
import { enqueueJob, getCurrentRun, setCurrentRun } from './run-queue'
import type { QueueJob } from './run-queue'
import './scanner'
import { genId } from './storage'
import { SUBTASK_ADAPTERS } from './subtasks'
import type { RunLogEntry, ScheduleTask } from './types'

/** 批量操作类型（与前端 BatchActionKey 对齐；子任务映射见 ACTION_TO_SUBTASK） */
export type BatchActionKey =
  | 'garbled'
  | 'split-cue'
  | 'zh-convert'
  | 'voiceprint'
  | 'scrape'
  | 'organize'
  | 'duplicate'
  | 'clean'
  | 'convert'
  | 'replace'
  | 'index'
  | 'loudness'
  | 'copy'

/** 复用子任务适配器的操作 → 子任务类型映射 */
const ACTION_TO_SUBTASK: Partial<Record<BatchActionKey, keyof typeof SUBTASK_ADAPTERS>> = {
  garbled: 'garbled',
  'split-cue': 'split-cue',
  'zh-convert': 'zh-convert',
  voiceprint: 'voiceprint',
  scrape: 'scrape',
  organize: 'organize',
  index: 'index',
  loudness: 'loudness',
  copy: 'copy',
}

/** 操作展示名（日志与前端进度共用） */
const ACTION_LABELS: Record<BatchActionKey, string> = {
  garbled: '乱码修复',
  'split-cue': '切割CUE',
  'zh-convert': '简繁转换',
  voiceprint: '声纹识别',
  scrape: '联网检索',
  organize: '整理文件',
  duplicate: '重复检查',
  clean: '清理文件夹',
  convert: '格式转换',
  replace: '替换文本',
  index: '同步曲库',
  loudness: '音量均衡',
  copy: '复制文件',
}

/** /api/actions POST 请求体 */
export type RunActionRequest = {
  action: BatchActionKey
  /** 选中曲目的路径清单（绝对路径或 music:// 相对路径均可，后端统一归一化） */
  trackPaths: string[]
  /** 演练模式（只记录将要做什么，不实际改文件） */
  demo?: boolean
  /** 本次操作参数（可选；缺省回退设置页存储的子任务参数） */
  params?: Record<string, unknown>
}

export type RunActionResponse = {
  ok: boolean
  /** 已接受并入队；false 表示请求无效或重复，未开始执行 */
  started: boolean
  runId?: string
  queueId?: string
  position?: number
  queued?: boolean
  duplicate?: boolean
  message?: string
}

/** 工作台当前只有统一队列中的 action 项执行时才返回进度。 */
export function getActionCurrentRun() {
  const run = getCurrentRun()
  return run?.actionKey ? run : null
}

export type ActionRunPayload = {
  req: RunActionRequest
  uniquePaths: string[]
  trackPaths: Set<string>
  folderPaths: string[]
}

/** 校验并加入全局串行队列；实际 runId 在出队执行时创建。 */
export async function runBatchAction(req: RunActionRequest): Promise<RunActionResponse> {
  if (!(req.action in ACTION_LABELS)) {
    return { ok: true, started: false, message: `未知操作类型：${req.action}` }
  }
  // 「清理文件夹」与目录树/控制栏的「同步曲库」可以只选目录、不选曲目
  const folderPaths =
    (req.action === 'clean' || req.action === 'index') && Array.isArray(req.params?.folderPaths)
      ? (req.params!.folderPaths as unknown[]).filter((p): p is string => typeof p === 'string')
      : []
  if (req.trackPaths.length === 0 && folderPaths.length === 0) {
    return { ok: true, started: false, message: '未选择任何曲目或文件夹' }
  }
  // 路径归一化需要音乐根；解析失败不阻塞提交（后续文件操作会给出明确错误）
  const rootAbs = await resolveMusicRoot().catch(() => null)
  const uniquePaths = dedupeTrackPaths(req.trackPaths)
  const trackPaths = buildTrackPathVariants(uniquePaths, rootAbs)
  const demo = req.demo ?? false
  const label =
    uniquePaths.length === 0 && folderPaths.length > 0
      ? `${ACTION_LABELS[req.action]} · ${folderPaths.length} 个目录`
      : `${ACTION_LABELS[req.action]} · ${uniquePaths.length} 首`
  const queueId = genId('actq')

  const result = enqueueJob<ActionRunPayload>({
    queueId,
    // 工作台每次确认都是一次新操作，允许不同批次按顺序执行。
    dedupeKey: queueId,
    kind: 'action',
    taskId: `action-${req.action}`,
    label,
    demo,
    trigger: 'manual',
    actionKey: req.action,
    payload: { req, uniquePaths, trackPaths, folderPaths },
  })

  return {
    ok: true,
    started: result.queued,
    runId: queueId,
    queueId: result.queueId,
    position: result.position,
    queued: true,
    duplicate: result.duplicate,
    message: result.queued
      ? result.position === 1
        ? '操作已开始'
        : `操作已加入队列，前方还有 ${result.position - 1} 项`
      : '该操作已在队列中',
  }
}

/** 全局队列 handler：执行一个已出队的工作台操作。 */
export async function executeActionJob(job: QueueJob<ActionRunPayload>): Promise<void> {
  const { req, uniquePaths, folderPaths } = job.payload
  let { trackPaths } = job.payload
  let paths = uniquePaths
  // 目录树菜单对文件夹发起文件级操作：目录本身不是曲目，需递归列出其中
  // 的音乐文件作为处理范围（未入库文件由宿主扫描，只处理库内已有曲目）
  if (paths.length === 0 && folderPaths.length > 0 && req.action !== 'clean') {
    const rootAbs = await resolveMusicRoot().catch(() => null)
    if (!rootAbs) {
      throw new Error('宿主未配置音乐根目录，无法按目录发起操作')
    }
    const rels: string[] = []
    for (const folder of folderPaths) {
      // folderPaths 来自目录树，是 music:// 根相对路径；不能按宿主 file_path
      // 的「可能带根名」规则剥前缀。
      const rel = toLibraryRelative(folder, null)
      if (rel === null || !isSafeLibraryRelative(rel)) {
        throw new Error(`目录超出音乐根范围，已拒绝处理：${folder}`)
      }
      rels.push(rel)
    }
    paths = []
    for (const rel of rels) {
      const items = await listMusicFilesRecursively(rel)
      paths.push(...folderItemsToActionPaths(req.action, items))
    }
    paths = dedupeTrackPaths(paths)
    if (paths.length === 0) {
      throw new Error('所选目录内没有可处理的音乐文件')
    }
    // 队列创建时 trackPaths 只包含显式勾选曲目；目录枚举完成后必须重建，
    // 否则复用子任务的适配器会收到空 Set，把目录操作误判为「选中 0 首」。
    trackPaths = buildTrackPathVariants(paths, rootAbs)
  }
  await withRunLock('action', () => executeAction(req, paths, trackPaths, job.demo))
}

/** 逐曲目执行；结束时写操作日志。结构对齐 executor.executeTask 的日志形态 */
async function executeAction(
  req: RunActionRequest,
  selectedPaths: string[],
  trackPaths: Set<string>,
  demo: boolean,
): Promise<void> {
  const runId = genId('act')
  const startedAt = new Date()
  const trackCount = selectedPaths.length
  const actionLabel =
    trackCount === 0 ? `${ACTION_LABELS[req.action]} · 目录操作` : label(req.action, trackCount)
  setCurrentRun({
    taskId: `action-${req.action}`,
    runId,
    demo,
    trigger: 'manual',
    subtaskIndex: 0,
    subtask: null,
    processed: 0,
    total: trackCount,
    startedAt: startedAt.toISOString(),
    label: actionLabel,
    actionKey: req.action,
  })
  const entries: RunLogEntry[] = []
  entries.push({
    time: startedAt.toISOString().slice(11, 19),
    level: 'info',
    message: `批量操作「${ACTION_LABELS[req.action]}」开始（${trackCount} 首${demo ? '，演练' : ''}）`,
  })

  let failed = false
  try {
    const subtask = ACTION_TO_SUBTASK[req.action]
    if (subtask) {
      // 复用子任务适配器：构造与任务执行一致的上下文
      const adapter = SUBTASK_ADAPTERS[subtask]
      const fakeTask: ScheduleTask = {
        id: `action-${req.action}`,
        name: label(req.action, trackCount),
        enabled: true,
        directory: '',
        schedule: { kind: 'once', datetime: new Date().toISOString() },
        subtasks: [subtask],
        subtaskOrder: [subtask],
        subtaskSettings: { [subtask]: req.params ?? {} },
        lastRunAt: '',
        demo,
      }
      const result = await adapter({
        task: fakeTask,
        demo,
        settings: req.params ?? {},
        trackPaths,
        reportProgress: (patch) => {
          const current = getCurrentRun()
          if (current && current.runId === runId) Object.assign(current, patch)
        },
      })
      entries.push(...result.entries)
      if (result.failed) failed = true
    } else {
      // 四个独立操作（无子任务对应）
      const result = await runStandaloneAction(
        req.action,
        selectedPaths,
        demo,
        runId,
        req.params ?? {},
      )
      entries.push(...result)
      // 独立操作用日志表达逐曲失败；只要出现 error，整次运行就不能报「完成/成功」。
      if (result.some((entry) => entry.level === 'error')) failed = true
    }
  } catch (err) {
    entries.push({
      time: new Date().toISOString().slice(11, 19),
      level: 'error',
      message: `操作异常：${err instanceof Error ? err.message : String(err)}`,
    })
    failed = true
  }

  const finishedAt = new Date()
  entries.push({
    time: finishedAt.toISOString().slice(11, 19),
    level: failed ? 'error' : 'success',
    message: failed
      ? `批量操作「${ACTION_LABELS[req.action]}」结束（有失败）`
      : `批量操作「${ACTION_LABELS[req.action]}」完成`,
  })

  setCurrentRun(null)

  // 操作可能改过磁盘/数据库：失效宿主歌曲缓存，保证前端紧随其后的刷新读到最新状态
  invalidateHostSongsCache()

  // 写入操作日志（日志页「操作日志」分区）。详情只保留尾部有限行，
  // 防止万级曲目演练一次写入数 MB、把 activity.jsonl 推到宿主 10MB 上限。
  try {
    const MAX_DETAIL_LINES = 200
    const detailLines = entries.map((e) => `${e.time} ${e.message}`)
    const omitted = Math.max(detailLines.length - MAX_DETAIL_LINES, 0)
    const detail = [
      ...(omitted > 0 ? [`… 省略前 ${omitted} 行，仅显示最后 ${MAX_DETAIL_LINES} 行`] : []),
      ...detailLines.slice(-MAX_DETAIL_LINES),
    ]
      .join('\n')
      .slice(-40_000)
    await logActivity({
      level: failed ? 'error' : 'success',
      source: '曲库工作台',
      runId,
      groupId: `action:${req.action}`,
      groupLabel: ACTION_LABELS[req.action],
      action: req.action,
      entries: entries.slice(-1200),
      message: failed
        ? `批量操作失败：${ACTION_LABELS[req.action]}（${trackCount} 首）`
        : `批量操作完成：${ACTION_LABELS[req.action]}（${trackCount} 首）`,
      detail,
    })
  } catch {
    // 日志写失败不影响结果
  }
}

function label(action: BatchActionKey, count: number): string {
  return `${ACTION_LABELS[action]}（${count} 首）`
}

/* ============================================================
   四个独立操作（无子任务对应，直接按曲目清单实现）
   ============================================================ */

/** 文件扩展名（小写） */
const extOf = (p: string): string => (p.includes('.') ? p.split('.').pop()!.toLowerCase() : '')

/** 取路径的目录部分（统一 / 分隔） */
function dirOf(p: string): string {
  return pathDirname(p)
}

function isMissingCommandError(message: string): boolean {
  return /not found|no such file|executable file|ENOENT|找不到|不是内部或外部命令/i.test(message)
}

/** 从 sha256sum/shasum/certutil 输出中提取 64 位十六进制摘要 */
function parseSha256Output(stdout: string): string | null {
  const direct = /\b([a-f0-9]{64})\b/i.exec(stdout)
  if (direct) return direct[1].toLowerCase()
  // 某些 Windows 版本的 certutil 会把摘要按两个十六进制字符分组并用空格分隔。
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!/^[a-f0-9\s-]{32,}$/i.test(trimmed)) continue
    const compact = trimmed.replace(/[^a-f0-9]/gi, '')
    if (/^[a-f0-9]{64}$/i.test(compact)) return compact.toLowerCase()
  }
  return null
}

/** 计算文件 SHA-256；工具缺失或读取失败返回 null，不中断整批重复检查 */
async function sha256File(absPath: string): Promise<string | null> {
  const windows = /^[A-Za-z]:\//.test(absPath)
  const attempts = windows
    ? [
        { program: 'certutil', args: ['-hashfile', absPath, 'SHA256'] },
        { program: 'sha256sum', args: [absPath] },
        { program: 'shasum', args: ['-a', '256', absPath] },
      ]
    : [
        { program: 'sha256sum', args: [absPath] },
        { program: 'shasum', args: ['-a', '256', absPath] },
        { program: 'certutil', args: ['-hashfile', absPath, 'SHA256'] },
      ]

  for (const attempt of attempts) {
    let run: { exitCode: number; stdout: string; stderr: string }
    try {
      run = await songloft.command.exec(attempt.program, attempt.args, { timeout: 300_000 })
    } catch (err) {
      if (isMissingCommandError(err instanceof Error ? err.message : String(err))) continue
      return null
    }
    const digest = parseSha256Output(run.stdout)
    if (run.exitCode === 0 && digest) return digest
    // 命令存在但读取/权限失败时，换另一个实现通常也无济于事。
    if (run.exitCode !== 127) return null
  }
  return null
}

async function runStandaloneAction(
  action: BatchActionKey,
  selectedPaths: string[],
  demo: boolean,
  runId: string,
  params: Record<string, unknown>,
): Promise<RunLogEntry[]> {
  const entries: RunLogEntry[] = []
  const list = selectedPaths.map(normalizePath)
  const total = list.length
  const rootAbs = await resolveMusicRoot().catch(() => null)

  const progress = (processed: number) => {
    const current = getCurrentRun()
    if (current && current.runId === runId) {
      current.processed = processed
      current.total = total
    }
  }

  const log = (level: RunLogEntry['level'], message: string) => {
    entries.push({ time: new Date().toISOString().slice(11, 19), level, message })
  }

  // 选中路径的匹配变体（绝对/相对/music://），用于过滤宿主歌曲
  const selectedVariants = buildTrackPathVariants(list, rootAbs)

  switch (action) {
    /* 重复检查：按勾选的比对方式检测（只报告，不删除） */
    case 'duplicate': {
      progress(0)
      const modes = new Set(
        Array.isArray(params.mode)
          ? params.mode.filter((m): m is string => typeof m === 'string')
          : [],
      )
      // 未传（如旧版前端）时保持与 schema 默认一致：全部方式
      const useName = modes.size === 0 || modes.has('文件名校验')
      const useMeta = modes.size === 0 || modes.has('元数据对比')
      const useHash = modes.has('Hash校验')
      const useFingerprint = modes.has('声纹检查')
      const similarity = typeof params.similarity === 'number' ? params.similarity / 100 : 0.8

      let dupGroups = 0
      if (useName) {
        const byName = new Map<string, string[]>()
        for (const p of list) {
          const name = pathBasename(p).toLowerCase()
          const arr = byName.get(name) ?? []
          arr.push(p)
          byName.set(name, arr)
        }
        let checked = 0
        for (const [name, paths] of byName) {
          if (paths.length > 1) {
            dupGroups++
            log('warn', `重复文件名：${name}（${paths.length} 处：${paths.join('、')}）`)
          }
          checked += paths.length
          progress(checked)
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        }
      }

      // 元数据比对：标题 + 艺术家 + 专辑相同即视为疑似重复
      let metaGroups = 0
      const hostSongs = await listAllHostSongs()
      const selectedSongs = hostSongs.filter(
        (s) =>
          s.type === 'local' && s.file_path && selectedVariants.has(normalizePath(s.file_path)),
      )
      if (useMeta) {
        const byMeta = new Map<string, Song[]>()
        for (const song of selectedSongs) {
          const key = [song.title, song.artist, song.album]
            .map((v) => (v ?? '').trim().toLowerCase())
            .join('|')
          if (key === '||') continue
          const arr = byMeta.get(key) ?? []
          arr.push(song)
          byMeta.set(key, arr)
        }
        for (const songs of byMeta.values()) {
          if (songs.length < 2) continue
          metaGroups++
          log(
            'warn',
            `元数据重复：${songs[0].title || '未知标题'} — ${songs[0].artist || '未知艺术家'}（${songs.length} 首）`,
          )
        }
      }

      let hashGroups = 0
      if (useHash) {
        // 只对「大小相同」的候选文件算哈希：大小不同不可能是同一内容，避免全盘 IO
        const bySize = new Map<number, Song[]>()
        for (const song of selectedSongs) {
          if (!song.file_size || song.file_size <= 0) continue
          const arr = bySize.get(song.file_size) ?? []
          arr.push(song)
          bySize.set(song.file_size, arr)
        }
        const candidates = [...bySize.values()].filter((songs) => songs.length > 1).flat()
        if (candidates.length === 0) {
          log('info', 'Hash 比对：没有大小相同的候选文件，跳过计算')
        } else {
          const byHash = new Map<string, Song[]>()
          let hashFailed = 0
          // sha256 系列命令在插件数据目录执行，相对音乐根下无法定位文件
          const hashUsable = isPathUsableByCommand(toAbsolutePath(candidates[0].file_path, rootAbs))
          if (!hashUsable) {
            hashFailed = candidates.length
            log(
              'warn',
              commandPathError(toAbsolutePath(candidates[0].file_path, rootAbs), 'Hash 校验')
                .message,
            )
          } else {
            for (const song of candidates) {
              const abs = toAbsolutePath(song.file_path, rootAbs)
              const digest = await sha256File(abs)
              if (digest) {
                const arr = byHash.get(digest) ?? []
                arr.push(song)
                byHash.set(digest, arr)
              } else {
                hashFailed++
              }
            }
          }
          for (const songs of byHash.values()) {
            if (songs.length < 2) continue
            hashGroups++
            log(
              'warn',
              `内容哈希重复：${songs[0].title || songs[0].file_path}（${songs.length} 首）`,
            )
          }
          if (hashFailed > 0 && hashUsable) {
            log('warn', `${hashFailed} 个文件无法计算哈希（缺少 sha256 工具或读取失败）`)
          }
        }
      }

      let fpGroups = 0
      if (useFingerprint) {
        // 指纹由宿主扫描/声纹任务写入；只比对有时长的有效指纹，阈值用时长近似校验
        const byFp = new Map<string, Song[]>()
        for (const song of selectedSongs) {
          if (!song.fingerprint || (song.fingerprint_duration ?? 0) <= 0) continue
          const arr = byFp.get(song.fingerprint) ?? []
          arr.push(song)
          byFp.set(song.fingerprint, arr)
        }
        for (const songs of byFp.values()) {
          if (songs.length < 2) continue
          // 时长差异过大的不算同一录音（阈值仅用于提示，指纹相同本身已强相关）
          const base = songs[0].duration || 0
          const close = songs.filter(
            (s) => !base || !s.duration || Math.abs(s.duration - base) / base <= 1 - similarity,
          )
          if (close.length < 2) continue
          fpGroups++
          log('warn', `声纹重复：${close[0].title || close[0].file_path}（${close.length} 首）`)
        }
        if (selectedSongs.some((s) => !s.fingerprint)) {
          log('info', '部分歌曲尚无声纹指纹，可先运行「声纹识别」子任务后再比对')
        }
      }

      const totalGroups = dupGroups + metaGroups + hashGroups + fpGroups
      log(
        totalGroups > 0 ? 'warn' : 'success',
        totalGroups > 0
          ? `发现 ${dupGroups} 组同名、${metaGroups} 组同元数据、${hashGroups} 组同哈希、${fpGroups} 组同声纹，请人工确认后处理`
          : '按所选方式未发现重复',
      )
      break
    }

    /* 清理文件夹：自底向上删除空目录；「无音乐文件」模式会先删目录内非音频文件 */
    case 'clean': {
      const requestedDirs = Array.isArray(params.folderPaths)
        ? params.folderPaths.filter((p): p is string => typeof p === 'string')
        : []
      const requestedExcluded = Array.isArray(params.excludedDirs)
        ? params.excludedDirs.filter((p): p is string => typeof p === 'string')
        : []
      const requestedFolderExcludes = Array.isArray(params.folderExcludedDirs)
        ? params.folderExcludedDirs.filter((p): p is string => typeof p === 'string')
        : []
      const includedInput = requestedDirs.length > 0 ? requestedDirs : list.map(dirOf)
      const includedRels = includedInput
        .map((p) => toLibraryRelative(p, null))
        .filter(isSafeLibraryRelative)
      const excludedRels = requestedFolderExcludes
        .map((p) => toLibraryRelative(p, null))
        .filter(isSafeLibraryRelative)
      const excludedDirNames = new Set<string>()
      // 文本排除项是目录名（可带相对路径），需匹配任意层级的同名目录；
      // 不能直接作为根相对路径加入 scope，否则只有根下同名目录会生效。
      for (const raw of requestedExcluded) {
        const rel = raw
          .replace(/\\/g, '/')
          .replace(/^music:\/\//, '')
          .replace(/^\/+|\/+$/g, '')
        if (!isSafeLibraryRelative(rel)) continue
        if (rel.includes('/')) excludedRels.push(rel)
        else excludedDirNames.add(rel)
      }
      const scope = normalizeFolderScope(includedRels, excludedRels)
      const roots = topLevelIncludedRels(scope.included)
      if (roots.length === 0) {
        log('warn', '无法定位所选目录（宿主未配置音乐根目录或路径不在曲库内），未执行清理')
        break
      }

      const removeNonMusic = params.target === '无音乐文件的文件夹'
      // 删文件走 fs.unlink（music:// 由宿主解析），但删空目录要调 rmdir，
      // 而 rmdir 在插件数据目录执行；相对音乐根下目标仍是 music/... 形式。
      // 此时仍继续清理非音频文件，只是跳过删目录并一次性说明原因。
      const dirRemovalUsable = isPathUsableByCommand(toAbsolutePath(roots[0], rootAbs))
      if (!demo && !dirRemovalUsable) {
        log('warn', commandPathError(toAbsolutePath(roots[0], rootAbs), '删除空目录').message)
      }
      const audioExts = new Set([
        'mp3',
        'flac',
        'wav',
        'ape',
        'm4a',
        'aac',
        'ogg',
        'wma',
        'aiff',
        'alac',
        'opus',
        'dsf',
        'dff',
      ])

      type DirNode = {
        rel: string
        files: string[]
        dirs: DirNode[]
        hasAudio: boolean
        /** 被排除的目录不读取、不删除；作为保护标记阻止父级被误判为空。 */
        excluded?: boolean
      }
      const MAX_CLEAN_DEPTH = 32
      const scanDir = async (rel: string, depth: number): Promise<DirNode | null> => {
        if (depth > MAX_CLEAN_DEPTH) {
          log('warn', `目录层级超过 ${MAX_CLEAN_DEPTH} 层，未继续扫描：${rel}`)
          return null
        }
        if (!folderScopeShouldTraverse(scope, rel)) {
          return { rel, files: [], dirs: [], hasAudio: true, excluded: true }
        }
        if (rel && excludedDirNames.has(pathBasename(rel))) {
          return { rel, files: [], dirs: [], hasAudio: true, excluded: true }
        }
        let items: { name: string; isDir: boolean }[] = []
        try {
          items = await songloft.fs.readdir(`music://${rel}`)
        } catch (err) {
          log('warn', `无法读取目录：${rel}（${err instanceof Error ? err.message : String(err)}）`)
          return null
        }
        const allowedHere = folderScopeAllows(scope, rel)
        const node: DirNode = {
          rel,
          files: [],
          dirs: [],
          hasAudio: false,
          ...(allowedHere ? {} : { excluded: true }),
        }
        for (const item of items) {
          if (!item.name || item.name === '.' || item.name === '..' || item.name.includes('/')) {
            continue
          }
          const childRel = joinPath(rel, item.name)
          if (item.isDir) {
            if (!folderScopeShouldTraverse(scope, childRel)) {
              node.dirs.push({ rel: childRel, files: [], dirs: [], hasAudio: true, excluded: true })
              node.hasAudio = true
              continue
            }
            const child = await scanDir(childRel, depth + 1)
            if (child) {
              node.dirs.push(child)
              if (child.hasAudio) node.hasAudio = true
            }
          } else if (allowedHere && folderScopeAllows(scope, childRel)) {
            node.files.push(childRel)
            if (audioExts.has(extOf(item.name))) node.hasAudio = true
          }
        }
        return node
      }

      let removedDirs = 0
      let removedFiles = 0
      let skippedNotEmpty = 0
      let failedDirs = 0
      let failedFiles = 0
      let scanned = 0
      let toolUnsupported = false

      /** 返回该目录清理后是否仍应视为「有音乐」，供父目录决定能否继续清理 */
      const walk = async (node: DirNode): Promise<boolean> => {
        const excludedHere = Boolean(node.excluded && !folderScopeAllows(scope, node.rel))
        // 完全排除的边界没有可处理的子节点；若存在重新包含的例外，则先递归例外分支。
        if (excludedHere && node.dirs.length === 0) return true
        let descendantAudio = false
        for (const child of node.dirs) {
          if (await walk(child)) descendantAudio = true
        }
        // 排除目录自身不删文件、不删目录；只允许处理其更具体的包含例外。
        if (excludedHere) return true
        scanned++
        progress(Math.min(scanned, total || scanned))

        const abs = toAbsolutePath(node.rel, rootAbs)
        const canRemoveNonMusic = removeNonMusic && !node.hasAudio && !descendantAudio
        if (canRemoveNonMusic) {
          // 子树内没有音频：先删本目录封面/歌词等文件，再删空目录。
          // 删除失败的文件仍保留，因此最后 rmdir 会安全失败，不会递归删除。
          for (const file of node.files) {
            if (demo) {
              removedFiles++
              continue
            }
            try {
              await removeMusicFile(toAbsolutePath(file, rootAbs), rootAbs)
              removedFiles++
            } catch (err) {
              failedFiles++
              log(
                'warn',
                `删除失败：${file}（${err instanceof Error ? err.message : String(err)}）`,
              )
            }
          }
        }

        // 「仅删空目录」不删文件；「无音乐」模式若仍有音频/删除失败，rmdir 会非空。
        if (demo) {
          if (canRemoveNonMusic || node.files.length === 0) removedDirs++
          return node.hasAudio || descendantAudio || (!canRemoveNonMusic && node.files.length > 0)
        }
        // 相对音乐根下 rmdir 无法定位目录：跳过（原因已在上方说明），
        // 并告知上层「目录仍在」，避免父目录被当作空目录继续处理。
        if (!dirRemovalUsable) return true

        const result = await removeEmptyMusicDir(abs, rootAbs)
        if (result.status === 'removed') {
          removedDirs++
          return false
        }
        if (result.status === 'not-empty') {
          skippedNotEmpty++
        } else if (result.status === 'unsupported') {
          toolUnsupported = true
          failedDirs++
          log('error', `当前宿主无法执行删空目录命令：${result.message ?? 'rmdir 不可用'}`)
        } else if (result.status === 'failed') {
          failedDirs++
          log('warn', `删除目录失败：${node.rel}${result.message ? `（${result.message}）` : ''}`)
        }
        return node.hasAudio || descendantAudio || node.files.length > 0
      }

      for (const rootRel of roots) {
        const root = await scanDir(rootRel, 0)
        if (root) await walk(root)
      }
      const hasFailure = failedDirs > 0 || failedFiles > 0
      if (toolUnsupported) {
        log('error', '删空目录需要宿主机提供 rmdir（Windows 回退 cmd），本次未完整执行')
      }
      let syncSuffix = ''
      if (!demo && (removedDirs > 0 || removedFiles > 0)) {
        // 被删除的根目录不能再作为扫描起点；提交其父目录，仍在的根目录由宿主递归扫描。
        const scanDirs = roots.map((rel) => {
          const abs = toAbsolutePath(rel, rootAbs)
          return pathDirname(abs) || abs
        })
        try {
          const batch = await recordLibraryChanges({
            directories: scanDirs,
            musicRoot: rootAbs,
            message: '清理操作已删除文件或目录，等待宿主扫描移除旧记录',
          })
          syncSuffix =
            batch.status === 'error'
              ? '；宿主扫描通知失败，请手动扫描'
              : '；已请求宿主扫描以移除旧路径记录'
          if (batch.status === 'error')
            log('error', `扫描通知失败：${batch.lastError ?? batch.message}`)
        } catch (err) {
          syncSuffix = '；扫描同步登记失败，请手动扫描'
          log('error', `扫描同步登记失败：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      log(
        hasFailure ? 'warn' : removedDirs > 0 ? 'success' : 'info',
        demo
          ? `演练：将删除 ${removedFiles} 个非音频文件、尝试清理 ${removedDirs} 个空目录，未实际写入`
          : `清理完成：删除 ${removedDirs} 个目录${removeNonMusic ? `、${removedFiles} 个非音频文件` : ''}，${skippedNotEmpty} 个非空目录跳过${hasFailure ? `，${failedDirs + failedFiles} 项失败` : ''}${dirRemovalUsable ? '' : '；已跳过删目录（音乐目录为相对路径，系统命令无法定位）'}${syncSuffix}`,
      )
      break
    }

    /* 格式转换：ffmpeg 转码（默认保留源文件与标签），输出到同目录 */
    case 'convert': {
      const targetFormat = typeof params.format === 'string' ? params.format.toUpperCase() : 'FLAC'
      // 质量字段是前端下拉文案（如「较高（256 kbps）」），也兼容直接传数字码率
      const qualityText = typeof params.quality === 'string' ? params.quality : ''
      const qualityMatch = /(\d{3})\s*kbps/i.exec(qualityText)
      const bitrate =
        typeof params.bitrate === 'number'
          ? params.bitrate
          : qualityMatch
            ? Number(qualityMatch[1])
            : 320
      // 默认保留源文件：只有显式关闭「保留源文件」才删除
      const deleteSource = params.keepSource === false || params.deleteSource === true
      const preserveTags = params.preserveTags !== false
      const formatSpec: Record<string, { ext: string; codec: string[] }> = {
        MP3: { ext: 'mp3', codec: ['-c:a', 'libmp3lame', '-b:a', `${bitrate}k`] },
        AAC: { ext: 'm4a', codec: ['-c:a', 'aac', '-b:a', `${bitrate}k`] },
        OGG: { ext: 'ogg', codec: ['-c:a', 'libvorbis', '-q:a', '5'] },
        FLAC: { ext: 'flac', codec: ['-c:a', 'flac'] },
        ALAC: { ext: 'm4a', codec: ['-c:a', 'alac'] },
        WAV: { ext: 'wav', codec: ['-c:a', 'pcm_s16le'] },
        AIFF: { ext: 'aiff', codec: ['-c:a', 'pcm_s16be'] },
        WMA: { ext: 'wma', codec: ['-c:a', 'wmav2', '-b:a', `${bitrate}k`] },
      }
      const spec = formatSpec[targetFormat] ?? formatSpec.FLAC
      // ffmpeg 在插件数据目录执行（宿主 cmd.Dir = pluginDataDir）；相对音乐根下
      // absIn 仍是 music/... 形式，编码必然失败。整批前置拒绝，避免逐个报错刷屏。
      if (!demo && list.length > 0 && !isPathUsableByCommand(toAbsolutePath(list[0], rootAbs))) {
        log('error', commandPathError(toAbsolutePath(list[0], rootAbs), '格式转换').message)
        break
      }
      progress(0)
      let converted = 0
      let failed = 0
      let skipped = 0
      const syncDirectories = new Set<string>()
      const deferredDeletes: { newPaths: string[]; oldPath: string }[] = []
      for (let i = 0; i < list.length; i++) {
        const absIn = toAbsolutePath(list[i], rootAbs)
        const src = extOf(absIn)
        if (src === spec.ext || (targetFormat === 'AAC' && src === 'm4a')) {
          skipped++
          progress(i + 1)
          continue
        }
        const absOut = absIn.replace(/\.[^.]+$/, `.${spec.ext}`)
        const name = pathBasename(absIn)
        // 输出已存在时不能直接 -y 覆盖：可能是用户已有的同曲文件
        if (!demo && (await musicFileExists(absOut, rootAbs)) && absOut !== absIn) {
          failed++
          log('warn', `跳过转换：目标文件已存在 ${absOut.split('/').pop()}`)
          progress(i + 1)
          continue
        }
        if (demo) {
          log('info', `演练：将转换 ${name} → ${targetFormat}`)
        } else {
          const run = await songloft.command.exec(
            'ffmpeg',
            [
              '-hide_banner',
              '-nostats',
              '-n',
              '-i',
              absIn,
              ...spec.codec,
              ...(preserveTags ? ['-map_metadata', '0'] : []),
              absOut,
            ],
            { timeout: 300_000 },
          )
          if (run.exitCode === 0 && (await musicFileExists(absOut, rootAbs))) {
            converted++
            syncDirectories.add(pathDirname(absOut))
            if (deleteSource) {
              // 不立即删源：宿主扫描确认新路径入库后再由同步模块删除。
              deferredDeletes.push({ newPaths: [absOut], oldPath: absIn })
              log('info', `已转换：${name}；源文件将在新文件确认入库后删除`)
            }
          } else {
            failed++
            // ffmpeg 失败可能留下 0 字节或不完整输出，不能让后续扫描当成正式曲目。
            if (await musicFileExists(absOut, rootAbs)) {
              try {
                await removeMusicFile(absOut, rootAbs)
              } catch (cleanupErr) {
                log(
                  'warn',
                  `转换失败且残缺输出清理失败：${absOut}（${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}）`,
                )
              }
            }
            const hint = run.stderr.trim().split('\n').slice(-1)[0]?.slice(0, 160)
            log('error', `转换失败：${name}${hint ? `（${hint}）` : ''}`)
          }
        }
        progress(i + 1)
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      let syncSuffix = ''
      if (!demo && syncDirectories.size > 0) {
        try {
          const batch = await recordLibraryChanges({
            directories: [...syncDirectories],
            musicRoot: rootAbs,
            deferredDeletes,
            message: '转换输出已生成，等待宿主扫描入库',
          })
          syncSuffix =
            deferredDeletes.length > 0
              ? `；已请求扫描，${deferredDeletes.length} 个源文件将在新文件确认入库后删除`
              : '；已请求宿主扫描新文件'
          if (batch.status === 'error') {
            log('error', `宿主扫描通知失败：${batch.lastError ?? batch.message}`)
            failed++
          }
        } catch (err) {
          syncSuffix = '；扫描同步登记失败，请手动扫描；未删除源文件'
          log('error', `扫描同步登记失败：${err instanceof Error ? err.message : String(err)}`)
          failed++
        }
      }
      log(
        failed > 0 ? 'warn' : 'success',
        demo
          ? `演练完成：${total} 首中 ${total - skipped} 首可转换`
          : `转换完成：${converted} 已转，${skipped} 已是目标格式跳过${failed > 0 ? `，${failed} 失败` : ''}${syncSuffix}`,
      )
      break
    }

    /* 替换文本：多规则、正则可选，范围为文件名与标签字段 */
    case 'replace': {
      type ReplaceRule = { from: string; to: string }
      const rules: ReplaceRule[] = Array.isArray(params.rules)
        ? (params.rules as unknown[]).filter(
            (r): r is ReplaceRule =>
              !!r &&
              typeof r === 'object' &&
              typeof (r as ReplaceRule).from === 'string' &&
              typeof (r as ReplaceRule).to === 'string' &&
              (r as ReplaceRule).from.length > 0,
          )
        : []
      // 兼容旧的单组 find/replace 参数
      if (rules.length === 0 && typeof params.find === 'string' && params.find) {
        rules.push({
          from: params.find,
          to: typeof params.replace === 'string' ? params.replace : '',
        })
      }
      if (rules.length === 0) {
        log('error', '替换规则为空，未执行')
        break
      }

      const useRegex = params.mode === '正则替换' || params.useRegex === true
      const caseSensitive = params.caseSensitive !== false
      const rawScopes = Array.isArray(params.scope)
        ? params.scope.filter((s): s is string => typeof s === 'string')
        : []
      // 未提供范围时默认「文件名 + 标题」（与表单 schema 默认值一致）
      const scopes = new Set(rawScopes.length > 0 ? rawScopes : ['文件名', '标题'])
      const doFilename =
        scopes.has('文件名') || params.scope === 'filename' || params.scope === 'all'
      const fieldMap: { key: 'title' | 'artist' | 'album'; label: string; enabled: boolean }[] = [
        { key: 'title', label: '标题', enabled: scopes.has('标题') || params.scope === 'tags' },
        {
          key: 'artist',
          label: '艺术家',
          enabled: scopes.has('艺术家') || params.scope === 'tags',
        },
        { key: 'album', label: '专辑', enabled: scopes.has('专辑') || params.scope === 'tags' },
      ]

      const compiled = rules.map((rule) => {
        if (!useRegex) {
          return {
            from: rule.from,
            to: rule.to,
            re: null as RegExp | null,
          }
        }
        try {
          return { from: rule.from, to: rule.to, re: new RegExp(rule.from, 'g') }
        } catch {
          return { from: rule.from, to: rule.to, re: null as RegExp | null }
        }
      })
      if (useRegex && compiled.some((r) => r.re === null)) {
        log('error', '替换规则中存在无效正则，未执行')
        break
      }

      const applyRules = (input: string): string => {
        let out = input
        for (const rule of compiled) {
          if (useRegex && rule.re) {
            out = out.replace(rule.re, rule.to)
          } else if (caseSensitive) {
            out = out.split(rule.from).join(rule.to)
          } else {
            // 忽略大小写：用转义后的全局正则，替换文本按字面处理（避免 $1 语义）
            const escaped = rule.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            out = out.replace(new RegExp(escaped, 'gi'), () => rule.to)
          }
        }
        return out
      }

      progress(0)
      let renamed = 0
      let tagUpdated = 0
      let renameFailed = 0
      const hostSongs = await listAllHostSongs()
      // 绝对路径为键，同时保留 music:// 形式的键以兼容相对路径选择
      const byPath = new Map<string, Song>()
      for (const song of hostSongs.filter((s) => s.type === 'local' && s.file_path)) {
        byPath.set(normalizePath(song.file_path), song)
        const rel = songPathToLibraryRelative(song.file_path, rootAbs)
        if (rel) byPath.set(`music://${rel}`, song)
      }

      for (let i = 0; i < list.length; i++) {
        const selected = list[i]
        const absIn = toAbsolutePath(selected, rootAbs)
        const song = byPath.get(absIn) ?? byPath.get(selected)
        const filename = pathBasename(absIn)

        // 文件名替换：优先走宿主 organize（会同步数据库路径），需能得到相对根的目标路径
        if (doFilename) {
          const stem = filename.replace(/\.[^.]+$/, '')
          const ext = filename.slice(stem.length)
          const newStem = applyRules(stem)
          if (newStem !== stem && !/[/\\]/.test(newStem)) {
            const absOut = joinPath(dirOf(absIn), `${newStem}${ext}`)
            const relTarget = toLibraryRelative(absOut, rootAbs)
            if (demo) {
              log('info', `演练：重命名 ${filename} → ${newStem}${ext}`)
              renamed++
            } else if (song && isSafeLibraryRelative(relTarget)) {
              try {
                const requested = [{ id: song.id, target_path: relTarget }]
                const results = await songloft.songs.organize(requested)
                const summary = validateOrganizeResults(
                  requested,
                  new Map([[song.id, song]]),
                  results,
                  rootAbs,
                )
                if (summary.ok > 0) renamed++
                else {
                  renameFailed++
                  log('error', `重命名失败：${filename}（${summary.errors[0] ?? '未知原因'}）`)
                  if (summary.verifyDirectories.length > 0) {
                    await recordLibraryChanges({
                      directories: summary.verifyDirectories,
                      musicRoot: rootAbs,
                      message: '文本替换重命名异常，等待扫描核对',
                    })
                  }
                }
              } catch (err) {
                log(
                  'error',
                  `重命名失败：${filename}（${err instanceof Error ? err.message : String(err)}）`,
                )
              }
            } else if (!song) {
              // 未入库文件：宿主 organize 无对应 id，只能直接重命名（数据库路径待下次扫描同步）
              try {
                if (await musicFileExists(absOut, rootAbs)) {
                  log('warn', `重命名跳过：目标已存在 ${newStem}${ext}`)
                } else {
                  await renameMusicFile(absIn, absOut, rootAbs)
                  renamed++
                  await recordLibraryChanges({
                    directories: [pathDirname(absOut)],
                    musicRoot: rootAbs,
                    message: '未入库文件已重命名，等待宿主扫描',
                  })
                  log('info', `已重命名（未入库文件）：${filename} → ${newStem}${ext}`)
                }
              } catch (err) {
                log(
                  'error',
                  `重命名失败：${filename}（${err instanceof Error ? err.message : String(err)}）`,
                )
              }
            } else {
              log('warn', `无法计算目标相对路径，跳过重命名：${filename}`)
            }
          }
        }

        // 标签替换
        if (song) {
          const patch: Record<string, string> = {}
          for (const field of fieldMap) {
            if (!field.enabled) continue
            const before = song[field.key] ?? ''
            const after = applyRules(before)
            if (after !== before) patch[field.key] = after
          }
          if (Object.keys(patch).length > 0) {
            if (demo) {
              log('info', `演练：更新标签 ${filename} ${JSON.stringify(patch)}`)
              tagUpdated++
            } else {
              try {
                await songloft.songs.update(song.id, patch)
                tagUpdated++
              } catch (err) {
                log('error', `标签更新失败：${err instanceof Error ? err.message : String(err)}`)
              }
            }
          }
        }
        progress(i + 1)
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      log(
        renameFailed > 0 ? 'warn' : 'success',
        `替换完成：${renamed} 处文件名，${tagUpdated} 处标签${renameFailed > 0 ? `，${renameFailed} 次重命名失败` : ''}${demo ? '（演练，未写入）' : ''}`,
      )
      break
    }

    default:
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: 'error',
        message: `操作未实现：${action}`,
      })
  }
  return entries
}
