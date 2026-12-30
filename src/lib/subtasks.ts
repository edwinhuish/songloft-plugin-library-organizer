/* ============================================================
   子任务适配器：每个子任务一个纯函数，输入上下文、输出增量日志。
   全部实现必须小步 await——同 VM 单线程，长同步块会饿死轮询端点。
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'
import { hasAcoustIdKey, lookupAcoustId } from './acoustid'
import type { AcoustIdMatch } from './acoustid'
import { runCleanDirs } from './clean-dirs'
import { splitCueFile } from './cue'
import { fsReadDir } from './fs-guard'
import { repairGarbledText } from './garbled'
import {
  dropHashCache,
  flushLoudnessCache,
  md5MusicFileCached,
  moveHashCache,
  moveHashCacheForOrganize,
  pruneHashCache,
} from './hash-cache'
import { invalidateHostSongsCache, listAllHostSongs } from './host-songs'
import { recordLibraryChanges, requestDirectoryScan } from './library-sync'
import { normalizeFileLoudness, parseLoudnessSettings } from './loudness'
import {
  commandPathError,
  isPathUsableByCommand,
  isSafeLibraryRelative,
  isSongInTaskDirectory,
  joinPath,
  musicFileExists,
  removeMusicFile,
  renameMusicFile,
  resolveCommandRoot,
  resolveMusicRoot,
  resolveTaskDirectory,
  songPathToLibraryRelative,
  normalizePath,
  pathBasename,
  pathDirname,
  toAbsolutePath,
  toLibraryRelative,
} from './music-root'
import {
  ORGANIZE_KEY_ALIASES,
  ORGANIZE_KEY_LABELS,
  ORGANIZE_LEVEL_RESOLVERS,
  resolveOrganizeFileName,
  resolveTemplateText,
  sanitizeSegment,
} from './organize-name'
import { collectOrganizeTargetConflicts, validateOrganizeResults } from './organize-result'
import { runScrapeSubtask } from './scrape-task'
import type { PerSourceOptionsMap } from './scrape-task'
import { groupWashCandidates, pickLosers } from './song-wash'
import type { SongWashSettings } from './song-wash'
import {
  getAcoustIdKey,
  getGeneralSettings,
  getSourceCredentials,
  getSourceOptions,
  getSourceOptionsMap,
  getSources,
} from './storage'
import { DEFAULT_SOURCE_OPTIONS } from './types'
import type { CurrentRun, RunLogEntry, ScheduleTask, SubtaskType, VoiceprintScope } from './types'
import { convertZhText } from './zh-convert'

/** 子任务执行上下文（executor 构造，适配器只读） */
export type SubtaskContext = {
  task: ScheduleTask
  demo: boolean
  /** 该子任务的设置值（未配置时为空对象，适配器自行回退） */
  settings: Record<string, unknown>
  /**
   * 批量操作传入的曲目范围（music:// 相对路径集合）。
   * 任务运行为 undefined → 适配器按任务目录/全曲库工作；
   * 批量操作为 Set → 适配器只处理清单内的曲目（能按曲目过滤的适配器）。
   */
  trackPaths?: Set<string>
  /** 进度上报（executor 提供，写入 current 状态） */
  reportProgress: (
    patch: Partial<Pick<CurrentRun, 'subtask' | 'subtaskIndex' | 'processed' | 'total'>>,
  ) => void
  /**
   * 逐条日志回调（executor 提供）：实时流入运行批次日志（节流落盘），
   * 长循环子任务用它逐条上报，不必攒到子任务结束。
   * 批量操作通道未提供时，适配器回落到本地 entries 收集。
   */
  log?: (entry: RunLogEntry) => void
}

/** 子任务执行结果 */
export type SubtaskResult = {
  /** 增量日志（executor 收集后随运行批次写入） */
  entries: RunLogEntry[]
  /** 是否失败（失败时按任务的出错策略决定是否继续） */
  failed?: boolean
}

type SubtaskAdapter = (ctx: SubtaskContext) => Promise<SubtaskResult>

const now = () => new Date().toISOString().slice(11, 19)

function entry(level: RunLogEntry['level'], subtask: SubtaskType, message: string): RunLogEntry {
  return { time: now(), level, subtask, message }
}

/**
 * 选择本子任务可处理的本地歌曲。
 * - 批量操作：只处理前端选中的曲目，不额外受 fakeTask.directory 限制；
 * - 定时任务：只处理执行目录及其子目录，无法确认目录边界时直接失败，
 *   防止一个限定目录的任务意外改写整个曲库。
 */
async function selectScopedLocalSongs(
  ctx: SubtaskContext,
  allSongs: Awaited<ReturnType<typeof listAllHostSongs>>,
): Promise<{
  rootAbs: string | null
  locals: Awaited<ReturnType<typeof listAllHostSongs>>
}> {
  const rootAbs = await resolveMusicRoot()
  let locals = allSongs.filter((s) => s.type === 'local' && s.file_path)
  if (ctx.trackPaths) {
    locals = locals.filter((s) => ctx.trackPaths!.has(normalizePath(s.file_path)))
  } else {
    const directoryRel = resolveTaskDirectory(ctx.task.directory, rootAbs)
    if (directoryRel === null) {
      throw new Error(
        `执行目录「${ctx.task.directory}」不在音乐根内或无法解析；为避免误处理全库，本次未执行，请选择音乐目录内的文件夹`,
      )
    }
    locals = locals.filter((s) => isSongInTaskDirectory(s.file_path, rootAbs, directoryRel))
  }
  return { rootAbs, locals }
}

/* ---------- 文件整理（宿主 organize 薄封装） ---------- */

// 目录层级段名解析与文件名模板在 ./organize-name（纯函数模块，回归见 scripts/test-organize-name.cjs）

const organizeAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []

  // 逐条日志出口：任务运行时实时流入批次（executor 节流落盘）；批量操作回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  // 宿主 organize 按「已入库歌曲」为单位操作（id + target_path 相对 music_path），
  // 磁盘孤儿文件不在此列——它们要等刮削入库后才可被整理。
  const hostSongs = await listAllHostSongs()
  const { rootAbs, locals } = await selectScopedLocalSongs(ctx, hostSongs)
  if (locals.length === 0) {
    return { entries: [entry('info', 'organize', '执行目录内没有可整理的歌曲，跳过')] }
  }
  entries.push(entry('info', 'organize', `待整理 ${locals.length} 首已入库歌曲`))
  ctx.reportProgress({ subtask: 'organize', processed: 0, total: locals.length })

  // 整理路径模板（P3：合并旧「根目录 / 目录层级 / 文件名」三字段为单一模板）：
  // 相对音乐库根的输出路径，/ 分隔目录段、最后一段为文件名；
  // 占位符与 ./organize-name 的键一致（英文键，历史中文键在解析时归一），{filename} 还原原始文件名。
  const rawTemplate =
    typeof ctx.settings.pathTemplate === 'string' ? ctx.settings.pathTemplate.trim() : ''
  let templateDir = ''
  let templateName = ''
  if (rawTemplate) {
    const cut = rawTemplate.lastIndexOf('/')
    templateDir = cut >= 0 ? rawTemplate.slice(0, cut) : ''
    templateName = cut >= 0 ? rawTemplate.slice(cut + 1) : rawTemplate
    if (templateDir.startsWith('/')) {
      // 库内绝对路径转相对；超出音乐根回退音乐根并在日志说明（不静默吞掉）
      const rel = toLibraryRelative(templateDir, rootAbs)
      if (rel === '') {
        templateDir = ''
      } else if (isSafeLibraryRelative(rel)) {
        templateDir = rel
      } else {
        entries.push(
          entry('warn', 'organize', `整理路径 ${templateDir} 不在音乐库内，已按音乐库根目录整理`),
        )
        templateDir = ''
      }
    } else if (templateDir && !isSafeLibraryRelative(templateDir)) {
      entries.push(entry('warn', 'organize', '整理路径包含不安全的相对目录，已忽略目录部分'))
      templateDir = ''
    }
  }

  // 旧三字段兜底（normalizeTask 已迁移为 pathTemplate，此分支仅覆盖极端旧数据）：
  // 根目录、目录层级与文件名模板的旧语义保持不变。
  let rootPrefix = ''
  let levelKeys: string[] = []
  let fileNamePattern = ''
  if (!rawTemplate) {
    const rawRoot = typeof ctx.settings.rootDir === 'string' ? ctx.settings.rootDir.trim() : ''
    if (rawRoot) {
      const relRoot = toLibraryRelative(rawRoot, rootAbs)
      if (relRoot === '') {
        // 恰好指向音乐根本身
      } else if (isSafeLibraryRelative(relRoot)) {
        rootPrefix = `${relRoot}/`
      } else {
        entries.push(
          entry('warn', 'organize', `根目录 ${rawRoot} 不在音乐库内，已按音乐库根目录整理`),
        )
      }
    }
    levelKeys = Array.isArray(ctx.settings.levels)
      ? (ctx.settings.levels as unknown[])
          .filter((key): key is string => typeof key === 'string')
          .map((key) => ORGANIZE_KEY_ALIASES[key] ?? key)
          .filter((key) => key in ORGANIZE_LEVEL_RESOLVERS)
      : []
    if (levelKeys.length === 0) levelKeys.push('albumartist', 'album')
    fileNamePattern = typeof ctx.settings.fileName === 'string' ? ctx.settings.fileName.trim() : ''
    entries.push(
      entry(
        'info',
        'organize',
        `整理层级：${levelKeys.map((key) => ORGANIZE_KEY_LABELS[key] ?? key).join(' / ')}；文件名：${fileNamePattern}`,
      ),
    )
  } else {
    entries.push(entry('info', 'organize', `整理路径模板：${rawTemplate}`))
  }

  // 音乐洗版先于整理执行：同曲多版本在整理前按规则择优处置，避免批内目标撞名
  // 导致整理冲突；演练模式同样按预测劣版过滤，保证预览与实际执行口径一致。
  let scopedLocals = locals
  if (ctx.settings.songWash === true) {
    // 洗版范围 = 执行目录内歌曲 + 全库同曲版本：已整理入库的同内容副本（位于其它目录）
    // 也必须参与分组，否则新下载副本会被判为「范围内无重复」而再次整理撞上目标
    const scopedIds = new Set(locals.map((song) => song.id))
    const washPool = ctx.trackPaths
      ? locals
      : [...locals, ...hostSongs.filter((song) => !scopedIds.has(song.id))]
    const wash = await washScopedSongs(ctx, washPool, rootAbs, scopedIds)
    entries.push(...wash.entries)
    if (wash.disposedIds.size > 0) {
      scopedLocals = locals.filter((song) => !wash.disposedIds.has(song.id))
    }
  }
  if (scopedLocals.length === 0) {
    return {
      entries: [...entries, entry('info', 'organize', '所有待整理歌曲均由音乐洗版处置，跳过整理')],
    }
  }
  ctx.reportProgress({ subtask: 'organize', processed: 0, total: scopedLocals.length })

  const items = scopedLocals
    .map((song) => {
      const originalName = pathBasename(song.file_path)
      const filename = resolveOrganizeFileName(
        song,
        rawTemplate ? templateName : fileNamePattern,
        originalName,
      )
      // 先确认该歌曲位于音乐根之内（target_path 必须相对 music_path）
      const relPath = songPathToLibraryRelative(song.file_path, rootAbs)
      if (!isSafeLibraryRelative(relPath)) return null
      const segments = rawTemplate
        ? templateDir
            .split('/')
            .map((seg) => sanitizeSegment(resolveTemplateText(seg, song, originalName)).trim())
            .filter((seg) => seg !== '' && seg !== '.' && seg !== '..')
        : levelKeys.map((key) => sanitizeSegment(ORGANIZE_LEVEL_RESOLVERS[key](song)) || '未知')
      // 相邻同值段只保留一个（如艺术家与专辑同名时不再嵌套重复目录）
      const deduped = segments.filter((seg, index) => index === 0 || seg !== segments[index - 1])
      return {
        id: song.id,
        target_path: rawTemplate
          ? [...deduped, filename].join('/')
          : `${rootPrefix}${deduped.join('/')}/${filename}`,
      }
    })
    .filter((item): item is { id: number; target_path: string } => item !== null)
  if (items.length === 0) {
    return {
      entries: [
        entry('warn', 'organize', '无法将歌曲路径解析为音乐根相对路径（宿主未配置音乐目录），跳过'),
      ],
    }
  }

  try {
    if (ctx.demo) {
      const preview = await songloft.songs.organizePreview(items)
      const movable = preview.filter((p) => p.status === 'ok').length
      const conflicts = preview.filter((p) => p.status === 'conflict').length
      entries.push(
        entry(
          'info',
          'organize',
          `演练：${movable} 可移动，${conflicts} 冲突，${preview.length - movable - conflicts} 跳过/错误`,
        ),
      )
      for (const p of preview.filter((p) => p.status === 'ok')) {
        emit(entry('info', 'organize', `${(p.old_path ?? '').split('/').pop()} → ${p.new_path}`))
      }
      for (const p of preview.filter((p) => p.status === 'conflict')) {
        entries.push(
          entry(
            'warn',
            'organize',
            `冲突：${(p.old_path ?? p.id).toString()} — ${p.error ?? '目标已存在'}`,
          ),
        )
      }
      ctx.reportProgress({ processed: preview.length })
      return { entries }
    }
    const results = await songloft.songs.organize(items)
    // organize 已变更路径：失效宿主歌曲缓存，后续子任务读到最新路径
    invalidateHostSongsCache()
    const songsById = new Map(scopedLocals.map((song) => [song.id, song]))
    const summary = validateOrganizeResults(items, songsById, results, rootAbs)
    const targetConflicts = collectOrganizeTargetConflicts(
      items,
      new Map(hostSongs.map((song) => [song.id, song])),
      results,
    )
    await moveHashCacheForOrganize(items, results, songsById, rootAbs)
    entries.push(
      entry(
        summary.failed > 0 ? 'warn' : 'success',
        'organize',
        `整理完成：${summary.ok} 成功，${summary.skipped} 跳过，${summary.failed} 失败/待核对`,
      ),
    )
    // 全量逐首明细：成功移动的逐条流式记录（失败/跳过由 summary.errors 全量承接）
    const resultsById = new Map(results.map((r) => [r.id, r]))
    for (const item of items) {
      const result = resultsById.get(item.id)
      if (result?.status !== 'ok') continue
      const from = result.file_path ?? songsById.get(item.id)?.file_path ?? `歌曲 ${item.id}`
      emit(entry('info', 'organize', `${from.split('/').pop()} → ${item.target_path}`))
    }
    for (const e of summary.errors) entries.push(entry('warn', 'organize', e))
    for (const conflict of targetConflicts) {
      const owner = conflict.existing_ids.join('、')
      entries.push(
        entry(
          'warn',
          'organize',
          conflict.same_content
            ? `歌曲 ${conflict.id} 目标已存在，且与歌曲 ${owner} 内容相同（重复记录）；未覆盖目标文件，请先处理重复记录`
            : `歌曲 ${conflict.id} 目标已存在，当前由歌曲 ${owner} 占用；未移动或覆盖目标文件，请核对目标文件`,
        ),
      )
    }
    if (summary.verifyDirectories.length > 0) {
      const batch = await recordLibraryChanges({
        directories: summary.verifyDirectories,
        musicRoot: rootAbs,
        message: '部分整理结果异常，等待宿主扫描核对源路径与目标路径',
      })
      entries.push(
        entry(
          batch.status === 'error' ? 'error' : 'info',
          'organize',
          batch.status === 'error'
            ? `异常路径扫描通知失败：${batch.lastError ?? batch.message}`
            : '已请求扫描异常项的源目录与目标目录；请在设置页查看同步状态',
        ),
      )
    }
    ctx.reportProgress({ processed: results.length })

    return { entries, failed: summary.failed > 0 && summary.ok === 0 }
  } catch (err) {
    return {
      entries: [
        entry('error', 'organize', `整理失败：${err instanceof Error ? err.message : String(err)}`),
      ],
      failed: true,
    }
  }
}

/**
 * 洗版前置证据补齐：返回本次范围内可用的指纹与文件 hash（按 song id）。
 * - hash：只对「大小相同」的候选文件算 md5（大小不同不可能是同一内容），保守降级；
 * - 指纹：沿用宿主已有 fingerprint；缺失时调 ensureFingerprint（有则复用、没有则提取落库）；
 *   提取失败只记 warn，不中断整批。
 */
async function enrichWashEvidence(
  ctx: SubtaskContext,
  locals: Song[],
  rootAbs: string,
  entries: RunLogEntry[],
): Promise<{
  fingerprintEvidence: Map<number, { fingerprint: string; duration: number }>
  hashEvidence: Map<number, string>
}> {
  const fingerprintEvidence = new Map<number, { fingerprint: string; duration: number }>()
  const hashEvidence = new Map<number, string>()

  // 1) 指纹：缺的去宿主补齐（ensureFingerprint 有指纹直接复用）
  let fpMissed = 0
  for (const song of locals) {
    if (song.fingerprint) continue
    try {
      const fp = await hostSongs().ensureFingerprint({ song_id: song.id })
      if (fp?.fingerprint) {
        fingerprintEvidence.set(song.id, {
          fingerprint: fp.fingerprint,
          duration: fp.fingerprint_duration ?? 0,
        })
      } else {
        fpMissed++
      }
    } catch {
      fpMissed++
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  if (fpMissed > 0) {
    entries.push(entry('warn', 'organize', `音乐洗版：${fpMissed} 首无法取得声纹指纹`))
  }

  // 2) hash：只对大小相同的候选算 md5（同重复检查的剪枝口径）
  const bySize = new Map<number, Song[]>()
  for (const song of locals) {
    if (!song.file_size || song.file_size <= 0) continue
    const bucket = bySize.get(song.file_size) ?? []
    bucket.push(song)
    bySize.set(song.file_size, bucket)
  }
  // 先清理：缓存里已不存在于当前曲库的文件路径整条删除（纠正外部移动/删除留下的残留）
  await pruneHashCache(locals.map((song) => toAbsolutePath(song.file_path, rootAbs)))
  const candidates = [...bySize.values()].filter((songs) => songs.length > 1).flat()
  if (candidates.length > 0) {
    const firstAbs = toAbsolutePath(candidates[0].file_path, rootAbs)
    if (!isPathUsableByCommand(firstAbs)) {
      entries.push(
        entry(
          'warn',
          'organize',
          `音乐洗版：无法对文件计算 hash（${commandPathError(firstAbs, '音乐洗版').message}）`,
        ),
      )
    } else {
      let hashFailed = 0
      for (const song of candidates) {
        const digest = await md5MusicFileCached(
          toAbsolutePath(song.file_path, rootAbs),
          rootAbs,
          song.file_size,
          song.file_modified_at,
        )
        if (digest) hashEvidence.set(song.id, digest)
        else hashFailed++
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      if (hashFailed > 0) {
        entries.push(
          entry(
            'warn',
            'organize',
            `音乐洗版：${hashFailed} 个文件无法计算 hash（工具缺失或读取失败）`,
          ),
        )
      }
    }
  }

  return { fingerprintEvidence, hashEvidence }
}

/**
 * 音乐洗版执行：对范围内的同曲多版本分组择优，删除或移动劣版。
 * - 删除策略与库内文件操作一致走 removeMusicFile（fs.unlink，仅音乐根内）；
 * - 「移动」策略把劣版移入同级「_washed」目录并登记扫描，不删数据；
 * - 规则无法分出胜负时整组保留；演练模式只统计不写盘。
 */
async function washScopedSongs(
  ctx: SubtaskContext,
  locals: Song[],
  rootAbs: string | null,
  /** 仅这些歌曲可被处置；清单外的同曲版本（如已整理入库的保留版）只参与比较 */
  disposableIds?: Set<number>,
): Promise<{ entries: RunLogEntry[]; disposedIds: Set<number> }> {
  const entries: RunLogEntry[] = []
  const disposedIds = new Set<number>()
  if (!rootAbs) {
    entries.push(entry('warn', 'organize', '音乐洗版：无法确认音乐根目录，跳过'))
    return { entries, disposedIds }
  }

  // 重复关系的三条依据：文件内容 hash → 声纹指纹 → 文本键（并查集取并集）。
  // hash 只对「大小相同」的候选算（大小不同不可能是同一内容）；
  // 缺指纹的歌用宿主 ensureFingerprint 补齐（有指纹直接复用，没有则 ffmpeg 提取落库）。
  const { fingerprintEvidence, hashEvidence } = await enrichWashEvidence(
    ctx,
    locals,
    rootAbs,
    entries,
  )
  const enriched = locals.map((song) => {
    const fp = song.fingerprint
      ? { fingerprint: song.fingerprint, duration: song.fingerprint_duration ?? 0 }
      : fingerprintEvidence.get(song.id)
    if (!fp) return song
    return {
      ...song,
      fingerprint: fp.fingerprint,
      fingerprint_duration: song.fingerprint_duration ?? fp.duration,
    }
  })
  const groups = groupWashCandidates(enriched, (song) => hashEvidence.get(song.id) ?? '')
  if (groups.length === 0) {
    entries.push(entry('info', 'organize', '音乐洗版：范围内没有同曲多版本，无需处理'))
    return { entries, disposedIds }
  }

  const settings = ctx.settings as SongWashSettings
  // 默认策略为「移动」到 _washed（可恢复）；只有显式选择「删除」才真正删盘。
  // 旧任务/旧快照没有 deleteStrategy 字段时，也按「移动」处理，避免升级后误删。
  const moveMode = settings.deleteStrategy !== '删除'
  entries.push(
    entry(
      'info',
      'organize',
      `音乐洗版：${groups.length} 组同曲多版本；策略 ${moveMode ? '移动劣版到 _washed' : '删除劣版'}`,
    ),
  )

  let washed = 0
  let washedBytes = 0
  let failed = 0
  const skipped = 0
  let processed = 0
  const touchedDirs = new Set<string>()

  for (const group of groups) {
    ctx.reportProgress({ subtask: 'organize', processed, total: groups.length })
    const { keep, losers } = pickLosers(group, settings, (song) => hashEvidence.get(song.id) ?? '')
    const label = `${keep.title || '未知标题'} — ${keep.artist || '未知艺术家'}`
    if (losers.length === 0) {
      entries.push(
        entry(
          'info',
          'organize',
          `音乐洗版：${label} 规则并列且内容不同，整组保留（同曲版本需人工比对）`,
        ),
      )
      processed++
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      continue
    }
    // 判定为劣版的歌曲不再参与整理（演练按预测、实际即使处置失败也排除，
    // 避免再次触发批内目标撞名；失败项留在原位等待下次重试）。
    // 执行目录之外的成员只参与比较、绝不处置（保留版在别处时优先保留它）
    const disposable = disposableIds ? losers.filter((song) => disposableIds.has(song.id)) : losers
    if (disposable.length === 0 && losers.length > 0) {
      entries.push(entry('info', 'organize', `音乐洗版：${label} 劣版均在执行目录外，本次不处置`))
      processed++
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      continue
    }
    for (const loser of disposable) disposedIds.add(loser.id)
    if (ctx.demo) {
      entries.push(
        entry(
          'info',
          'organize',
          `音乐洗版（演练）：${label} 保留 ${pathBasename(keep.file_path)}，将处置 ${disposable.length} 个劣版`,
        ),
      )
      for (const loser of disposable.slice(0, 5)) {
        entries.push(
          entry('info', 'organize', `音乐洗版（演练）：劣版 ${pathBasename(loser.file_path)}`),
        )
      }
      if (disposable.length > 5) {
        entries.push(
          entry('info', 'organize', `音乐洗版（演练）：… 其余 ${disposable.length - 5} 项省略`),
        )
      }
      processed++
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      continue
    }

    for (const loser of disposable) {
      const abs = toAbsolutePath(loser.file_path, rootAbs)
      try {
        if (moveMode) {
          const dir = pathDirname(abs)
          const target = joinPath(toAbsolutePath('_washed', rootAbs), pathBasename(abs))
          // 同名冲突不覆盖：追加时间戳重命名
          const finalTarget = (await musicFileExists(target, rootAbs))
            ? joinPath(toAbsolutePath('_washed', rootAbs), `${Date.now()}-${pathBasename(abs)}`)
            : target
          await renameMusicFile(abs, finalTarget, rootAbs)
          await moveHashCache(abs, finalTarget)
          touchedDirs.add(toAbsolutePath('_washed', rootAbs))
          touchedDirs.add(dir)
        } else {
          await removeMusicFile(abs, rootAbs)
          await dropHashCache(abs)
        }
        washed++
        washedBytes += loser.file_size || 0
      } catch (err) {
        failed++
        entries.push(
          entry(
            'warn',
            'organize',
            `音乐洗版：处置失败 ${pathBasename(loser.file_path)}（${err instanceof Error ? err.message : String(err)}）`,
          ),
        )
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    entries.push(
      entry(
        'info',
        'organize',
        `音乐洗版：${label} 保留 ${pathBasename(keep.file_path)}，处置 ${disposable.length} 个劣版`,
      ),
    )
    processed++
  }

  if (washed > 0 || failed > 0) {
    const sizeNote = washedBytes > 0 ? `，释放 ${(washedBytes / 1024 / 1024).toFixed(1)} MB` : ''
    entries.push(
      entry(
        failed > 0 && washed === 0 ? 'warn' : 'success',
        'organize',
        `音乐洗版完成：${washed} 已处置${sizeNote}，${failed} 失败，${skipped} 跳过`,
      ),
    )
    // 删除/移动改变了目录内容：登记扫描同步宿主数据库
    try {
      const batch = await recordLibraryChanges({
        directories: [...touchedDirs],
        musicRoot: rootAbs,
        message: '音乐洗版已处置劣版文件，等待扫描同步曲库记录',
      })
      entries.push(
        entry(
          batch.status === 'error' ? 'error' : 'info',
          'organize',
          batch.status === 'error'
            ? `洗版扫描通知失败：${batch.lastError ?? batch.message}`
            : '已请求扫描洗版涉及的目录，同步宿主曲库记录',
        ),
      )
    } catch (err) {
      entries.push(
        entry(
          'warn',
          'organize',
          `洗版扫描登记失败，请手动扫描：${err instanceof Error ? err.message : String(err)}`,
        ),
      )
    }
  }

  return { entries, disposedIds }
}

/* ---------- 切割 CUE 音轨（ffmpeg 按 INDEX 01 逐轨拆分） ---------- */

const splitCueAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []

  // 逐条日志出口：任务运行时实时流入批次（executor 节流落盘）；批量操作回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  const rootAbs = await resolveMusicRoot()

  let cues: { rel: string; name: string }[] = []
  if (ctx.trackPaths) {
    // 批量操作：直接处理选中的 .cue（前端只会对 CUE 文件放行该操作）
    for (const variant of ctx.trackPaths) {
      if (!variant.toLowerCase().endsWith('.cue')) continue
      const rel = toLibraryRelative(variant, rootAbs)
      if (isSafeLibraryRelative(rel)) {
        cues.push({ rel, name: rel.split('/').pop() ?? rel })
      }
    }
    // 变体集合包含同一路径的绝对/相对/music:// 多种写法，按 rel 去重
    cues = [...new Map(cues.map((c) => [c.rel, c])).values()]
  } else {
    // 定时任务：只扫任务目录一层（CUE 与整轨同目录，不递归）。
    // 统一走 resolveTaskDirectory：music:// 前缀、绝对路径、相对路径同一套
    // 归一化与 .. 校验，`music://../` 这类写法不得绕过音乐根边界。
    const base = resolveTaskDirectory(ctx.task.directory, rootAbs)
    if (base === null) {
      return { entries: [entry('info', 'split-cue', '任务目录不在音乐根内或路径不安全，跳过')] }
    }
    let files: { name: string; isDir: boolean }[] = []
    try {
      files = await fsReadDir(`music://${base}`)
    } catch {
      return {
        entries: [entry('info', 'split-cue', `目录不存在或不可读：${base || '/'}，跳过`)],
      }
    }
    cues = files
      .filter((f) => !f.isDir && f.name.toLowerCase().endsWith('.cue'))
      .map((f) => ({ rel: base === '' ? f.name : `${base}/${f.name}`, name: f.name }))
  }

  if (cues.length === 0) {
    return { entries: [entry('info', 'split-cue', '没有选中可处理的 CUE 文件，跳过')] }
  }

  const options = {
    outputFormat:
      typeof ctx.settings.outputFormat === 'string' ? ctx.settings.outputFormat : '维持源格式',
    fadeMs: typeof ctx.settings.fadeMs === 'number' ? ctx.settings.fadeMs : 0,
    deleteSource: ctx.settings.deleteSource === true,
    overwriteExisting: ctx.settings.overwriteExisting === true,
  }
  entries.push(
    entry(
      'info',
      'split-cue',
      `发现 ${cues.length} 个 CUE 文件（输出 ${options.outputFormat}，轨间淡入淡出 ${options.fadeMs}ms）`,
    ),
  )
  ctx.reportProgress({ subtask: 'split-cue', processed: 0, total: cues.length })

  if (ctx.demo) {
    for (const cue of cues) {
      emit(entry('info', 'split-cue', `演练：将切割 ${cue.name}`))
    }
    ctx.reportProgress({ processed: cues.length })
    return { entries }
  }

  let okCount = 0
  let failedCount = 0
  let totalTracks = 0
  let deferredDeleteCount = 0
  const syncDirectories = new Set<string>()
  const deferredDeletes: { newPaths: string[]; oldPath: string }[] = []
  for (let i = 0; i < cues.length; i++) {
    const cueAbs = toAbsolutePath(cues[i].rel, rootAbs)
    // ffmpeg 在插件数据目录执行，相对音乐根下 cueAbs 仍是 music/... 形式
    if (!isPathUsableByCommand(cueAbs)) {
      failedCount += 1
      emit(
        entry(
          'error',
          'split-cue',
          `${cues[i].name}：${commandPathError(cueAbs, 'CUE 切割').message}`,
        ),
      )
      ctx.reportProgress({ processed: i + 1 })
      continue
    }
    const outcome = await splitCueFile(cueAbs, options, rootAbs)
    if (outcome.ok) {
      okCount += 1
      totalTracks += outcome.count
      syncDirectories.add(pathDirname(cueAbs))
      const outputPaths = outcome.outputAbsPaths ?? []
      const sources = outcome.sourcePaths ?? []
      if (sources.length > 0 && outputPaths.length > 0) {
        for (const oldPath of sources) {
          deferredDeletes.push({ newPaths: outputPaths, oldPath })
        }
        deferredDeleteCount += sources.length
      }
      emit(entry('success', 'split-cue', `${cues[i].name}：切出 ${outcome.count} 轨`))
    } else {
      failedCount++
      emit(entry('error', 'split-cue', `${cues[i].name}：${outcome.message ?? '切割失败'}`))
    }
    ctx.reportProgress({ processed: i + 1 })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  let syncMessage = ''
  if (syncDirectories.size > 0) {
    try {
      const batch = await recordLibraryChanges({
        directories: [...syncDirectories],
        musicRoot: rootAbs,
        deferredDeletes,
        message: 'CUE 已切分，等待宿主扫描新轨',
      })
      syncMessage =
        deferredDeleteCount > 0
          ? `；已请求扫描，${deferredDeleteCount} 个源文件将在全部新轨确认入库后才删除（${batch.status}）`
          : '；已请求宿主扫描新轨'
      if (batch.status === 'error') {
        entries.push(
          entry('error', 'split-cue', `宿主扫描通知失败：${batch.lastError ?? batch.message}`),
        )
      }
    } catch (err) {
      syncMessage = '；扫描同步登记失败，请手动扫描；源文件未删除'
      entries.push(
        entry(
          'error',
          'split-cue',
          `扫描同步登记失败：${err instanceof Error ? err.message : String(err)}`,
        ),
      )
    }
  }

  return {
    entries: [
      ...entries,
      entry(
        failedCount === 0 ? 'success' : 'error',
        'split-cue',
        `切割完成：${okCount}/${cues.length} 个 CUE 成功，${failedCount} 个失败，共 ${totalTracks} 轨${syncMessage}`,
      ),
    ],
    failed: failedCount > 0,
  }
}

/* ---------- 同步曲库（对齐本地物理音乐文件与宿主曲库数据库） ---------- */

/** 曲目路径 → 音乐根下的父目录列表，交给 recordLibraryChanges 去重收敛 */
function scanDirectoriesFor(rootAbs: string, paths: string[]): string[] {
  const directories: string[] = []
  for (const p of paths) {
    const dir = pathDirname(toAbsolutePath(p, rootAbs))
    if (dir) directories.push(dir)
  }
  return directories
}

/**
 * 同步方向一：本地文件 → 宿主数据库。
 * 把宿主曲库尚未收录的曲目（orphan / hostSongId 为空）所在的目录去重后
 * 交给宿主目录级扫描批量入库。宿主 scan 接口只接受目录路径，因此按父目录收敛。
 */
async function requestUnindexedImport(
  rootAbs: string,
  unindexedPaths: string[],
): Promise<RunLogEntry[]> {
  const untracked = unindexedPaths.filter((p) => {
    const rel = toLibraryRelative(p, rootAbs)
    return rel !== null && isSafeLibraryRelative(rel)
  })
  if (untracked.length === 0) return []
  const directories = scanDirectoriesFor(rootAbs, untracked)
  if (directories.length === 0) {
    return [
      entry(
        'warn',
        'index',
        `检测到 ${untracked.length} 首未入库文件，但无法解析所在目录，未请求宿主入库`,
      ),
    ]
  }
  try {
    const batch = await recordLibraryChanges({
      directories,
      musicRoot: rootAbs,
      message: '同步曲库：请求宿主扫描未入库文件所在目录并批量入库',
    })
    if (batch.status === 'error') {
      return [
        entry(
          'error',
          'index',
          `检测到 ${untracked.length} 首未入库文件，但宿主扫描通知失败：${batch.lastError ?? batch.message}`,
        ),
      ]
    }
    const deferred = batch.status === 'waiting' && batch.scanDeferred === true
    return [
      entry(
        'info',
        'index',
        `检测到 ${untracked.length} 首本地存在但未录入曲库的音乐文件，已请求宿主扫描 ${directories.length} 个目录批量入库${deferred ? '（宿主已有扫描在运行，稍后自动重试）' : '，等待数据库确认'}`,
      ),
    ]
  } catch (err) {
    return [
      entry(
        'error',
        'index',
        `未入库文件入库请求失败：${err instanceof Error ? err.message : String(err)}`,
      ),
    ]
  }
}

const indexAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  // 多选设置「同步动作」：批量操作由前端「同步曲库」直接触发、不带设置项，缺省只入库不清理。
  // 兼容旧设置的 switch 布尔值（importMissing/pruneMissing），只在新多选出现时以多选为准。
  let importMissing: boolean
  let pruneMissing: boolean
  const rawActions = ctx.settings.actions
  if (Array.isArray(rawActions)) {
    importMissing = rawActions.includes('将未入库的文件入库')
    pruneMissing = rawActions.includes('删除物理路径文件缺失的曲库记录')
  } else {
    importMissing = ctx.settings.importMissing !== false
    pruneMissing = ctx.trackPaths ? false : ctx.settings.pruneMissing === true
  }

  const rootAbs = await resolveMusicRoot()
  if (!rootAbs) {
    return { entries: [entry('error', 'index', '宿主未配置音乐根目录，无法同步曲库')] }
  }
  ctx.reportProgress({ subtask: 'index', processed: 0, total: 1 })

  // 目录树菜单传入 folderPaths 时只扫描该目录（目录级同步曲库），不做全库清理
  const scopedDirs = Array.isArray(ctx.settings.folderPaths)
    ? (ctx.settings.folderPaths as unknown[])
        .filter((p): p is string => typeof p === 'string')
        .map((p) => toAbsolutePath(p, rootAbs))
        .filter((abs) => {
          const rel = toLibraryRelative(abs, rootAbs)
          return rel !== null && isSafeLibraryRelative(rel)
        })
    : []

  // 定时任务的扫描范围：只扫「执行目录」（与其它子任务同一口径），
  // 不再无条件推音乐根做全库扫描；「删除物理路径文件缺失的曲库记录」是宿主
  // 全库级动作，仍需音乐根（两项同勾时以音乐根一次扫描覆盖）。解析失败返回
  // null —— 调用方报错跳过，绝不退回全库。
  const scheduledScanDir = (): string | null => {
    if (pruneMissing) return rootAbs
    const directoryRel = resolveTaskDirectory(ctx.task.directory, rootAbs)
    if (directoryRel === null) return null
    return directoryRel === '' ? rootAbs : toAbsolutePath(directoryRel, rootAbs)
  }

  if (ctx.demo) {
    if (scopedDirs.length > 0) {
      entries.push(
        entry(
          'info',
          'index',
          `演练：将请求宿主扫描 ${scopedDirs.length} 个目录，把其中未入库的音乐文件加入曲库`,
        ),
      )
    } else {
      if (importMissing) {
        const scanDir = scheduledScanDir()
        entries.push(
          entry(
            'info',
            'index',
            scanDir
              ? `演练：将请求宿主扫描 ${scanDir}，把其中未入库的音乐文件加入曲库`
              : `演练：执行目录「${ctx.task.directory}」不在音乐根内或无法解析，实际执行时会跳过`,
          ),
        )
      }
      if (pruneMissing) {
        entries.push(
          entry('info', 'index', '演练：将请求宿主全库扫描，清理物理文件已缺失的曲库记录'),
        )
      }
      if (!importMissing && !pruneMissing) {
        entries.push(entry('info', 'index', '未勾选任何同步动作，本次不执行'))
      }
    }
    ctx.reportProgress({ processed: 1 })
    return { entries }
  }

  // 目录级同步：扫描指定目录，宿主对比磁盘与数据库完成入库；不做清理（清理是全库级动作）
  if (scopedDirs.length > 0) {
    try {
      const batch = await recordLibraryChanges({
        directories: scopedDirs,
        musicRoot: rootAbs,
        message: '同步曲库：请求宿主扫描所选目录入库未录入文件',
      })
      if (batch.status === 'error') {
        entries.push(
          entry('error', 'index', `宿主扫描通知失败：${batch.lastError ?? batch.message}`),
        )
        ctx.reportProgress({ processed: 1 })
        return { entries }
      }
      const deferred = batch.status === 'waiting' && batch.scanDeferred === true
      entries.push(
        entry(
          'info',
          'index',
          `已请求宿主扫描 ${scopedDirs.length} 个目录入库未录入文件${deferred ? '，宿主已有扫描在运行，稍后自动重试' : '，等待数据库确认'}`,
        ),
      )
    } catch (err) {
      entries.push(
        entry(
          'error',
          'index',
          `同步曲库请求失败：${err instanceof Error ? err.message : String(err)}`,
        ),
      )
    }
    ctx.reportProgress({ processed: 1 })
    return { entries }
  }

  if (ctx.demo) {
    if (importMissing) {
      entries.push(
        entry('info', 'index', '演练：将扫描本地存在但未录入宿主曲库的音乐文件并请求批量入库'),
      )
    }
    if (pruneMissing) {
      entries.push(entry('info', 'index', '演练：将请求宿主全库扫描，清理物理文件已缺失的曲库记录'))
    }
    if (!importMissing && !pruneMissing) {
      entries.push(entry('info', 'index', '演练：未勾选任何同步动作，本次不执行'))
    }
    ctx.reportProgress({ processed: 1 })
    return { entries }
  }

  // 批量模式：只入库选中项所在目录，不做全库清理（清理是全库级动作，误伤范围大）
  if (ctx.trackPaths) {
    if (!importMissing) {
      entries.push(entry('info', 'index', '批量模式未勾选入库，跳过'))
    } else {
      entries.push(...(await requestUnindexedImport(rootAbs, [...ctx.trackPaths])))
    }
    ctx.reportProgress({ processed: 1 })
    return { entries }
  }

  if (!importMissing && !pruneMissing) {
    entries.push(entry('info', 'index', '未勾选任何同步动作，本次不执行'))
    ctx.reportProgress({ processed: 1 })
    return { entries }
  }

  // 扫描目录只算一次、只提交一次：无论范围内有多少文件，这里都只有一条扫描起点，
  // recordLibraryChanges 内部还会去重并合并互为父子的目录，最终只发一次宿主扫描请求。
  const scanDir = scheduledScanDir()
  if (!scanDir) {
    entries.push(
      entry(
        'error',
        'index',
        `执行目录「${ctx.task.directory}」不在音乐根内或无法解析；为避免误扫全库，本次未执行，请选择音乐目录内的文件夹`,
      ),
    )
    ctx.reportProgress({ processed: 1 })
    return { entries, failed: true }
  }
  const scanDirs = [scanDir]

  try {
    const batch = await recordLibraryChanges({
      directories: scanDirs,
      musicRoot: rootAbs,
      message: pruneMissing
        ? importMissing
          ? '同步曲库：全库扫描入库未录入文件并清理缺失记录'
          : '同步曲库：全库扫描清理物理文件缺失的曲库记录'
        : `同步曲库：扫描 ${scanDir} 入库未录入文件`,
    })
    if (batch.status === 'error') {
      entries.push(entry('error', 'index', `宿主扫描通知失败：${batch.lastError ?? batch.message}`))
      ctx.reportProgress({ processed: 1 })
      return { entries }
    }
    const deferred = batch.status === 'waiting' && batch.scanDeferred === true
    const actions = [
      importMissing ? '入库未录入文件' : null,
      pruneMissing ? '清理物理文件缺失的曲库记录' : null,
    ]
      .filter(Boolean)
      .join('、')
    entries.push(
      entry(
        'info',
        'index',
        `已请求宿主扫描 ${scanDir}（${actions}）${deferred ? '，宿主已有扫描在运行，稍后自动重试' : '，等待数据库确认'}`,
      ),
    )
  } catch (err) {
    entries.push(
      entry(
        'error',
        'index',
        `同步曲库请求失败：${err instanceof Error ? err.message : String(err)}`,
      ),
    )
  }
  ctx.reportProgress({ processed: 1 })
  return { entries }
}

/* ---------- 音量均衡（ffmpeg 两遍 loudnorm，默认跳过有损格式） ---------- */

const loudnessAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []

  // 逐条日志出口：任务运行时实时流入批次（executor 节流落盘）；批量操作回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  const options = parseLoudnessSettings(ctx.settings)

  const hostSongsList = await listAllHostSongs()
  const { rootAbs, locals } = await selectScopedLocalSongs(ctx, hostSongsList)
  if (locals.length === 0) {
    return { entries: [entry('info', 'loudness', '执行范围内没有可处理的歌曲，跳过')] }
  }
  ctx.reportProgress({ subtask: 'loudness', processed: 0, total: locals.length })

  if (ctx.demo) {
    entries.push(
      entry(
        'info',
        'loudness',
        `演练：将对 ${locals.length} 首歌曲做两遍 loudnorm（目标 ${options.target}）`,
      ),
    )
    if (!options.processLossy)
      entries.push(entry('info', 'loudness', '演练：高压缩格式将按设置跳过'))
    ctx.reportProgress({ processed: locals.length })
    return { entries }
  }

  // 宿主把音乐根配成相对目录名时，推导命令可用的绝对根（pwd 剥插件数据
  // 目录后缀得宿主 cwd，test -d 校验）。推导失败保持 rootAbs，由下方
  // isPathUsableByCommand 给出「宿主设置改绝对路径」的指引。
  const commandRoot = await resolveCommandRoot(rootAbs)

  let normalized = 0
  let skipped = 0
  let failed = 0
  /** 本次成功替换过的目录；全部处理完后一次性请求宿主增量扫描 */
  const refreshDirs = new Set<string>()
  for (let i = 0; i < locals.length; i++) {
    const song = locals[i]
    // file_path 为宿主绝对路径，或「根名 + 子路径」的相对形式（相对
    // music_path 配置）；toAbsolutePath 统一剥根名前缀后拼到命令根上
    const abs = toAbsolutePath(song.file_path, commandRoot ?? rootAbs)
    // 兜底：绝对根推导失败时 abs 仍是相对形式，ffmpeg 在插件数据目录下必然失败
    if (!isPathUsableByCommand(abs)) {
      failed += 1
      emit(entry('error', 'loudness', commandPathError(abs, '响度归一化').message))
      ctx.reportProgress({ processed: i + 1 })
      continue
    }
    const format = (song.file_path.split('.').pop() ?? '').toUpperCase()
    const displayName = pathBasename(abs)
    const outcome = await normalizeFileLoudness(abs, format, options, commandRoot ?? rootAbs)
    if (outcome.status === 'ok') {
      normalized += 1
      refreshDirs.add(outcome.refreshDir)
      if (outcome.warning) {
        emit(entry('warn', 'loudness', `${displayName}：${outcome.warning}`))
      }
      if (outcome.fromLufs !== null) {
        emit(
          entry(
            'info',
            'loudness',
            `${displayName}：${outcome.fromLufs.toFixed(1)} → ${outcome.toLufs} LUFS`,
          ),
        )
      }
    } else if (outcome.status === 'skipped') {
      skipped += 1
      emit(entry('info', 'loudness', `${displayName}：${outcome.reason}`))
    } else {
      failed += 1
      emit(entry('error', 'loudness', `${displayName}：${outcome.message}`))
    }
    ctx.reportProgress({ processed: i + 1 })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  // 响度测量缓存整表写回一次（循环内只写内存，避免每首文件整表读改写）
  await flushLoudnessCache()

  // 替换完成即请求宿主增量扫描受影响目录：刷新被替换文件的元数据，
  // 并清掉扫描器可能已索引的旧记录。尽力而为，未受理只写 warn。
  if (refreshDirs.size > 0) {
    const requested = await requestDirectoryScan([...refreshDirs])
    if (!requested) {
      entries.push(
        entry(
          'warn',
          'loudness',
          '宿主目录刷新请求未受理（可能已有扫描在运行或接口失败）；以宿主下次扫描为准',
        ),
      )
    }
  }

  entries.push(
    entry(
      failed === 0 ? 'success' : 'error',
      'loudness',
      `响度归一化完成：${normalized} 已处理，${skipped} 跳过，${failed} 失败（目标 ${options.target}）`,
    ),
  )
  return { entries, failed: failed > 0 }
}

/* ---------- 乱码修复（P2：双重编码还原 + organize 重命名） ---------- */

const garbledAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  // 逐条日志出口：任务运行时实时流入批次（executor 节流落盘）；批量操作回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  // encoding：本版只支持「自动检测」（双重编码还原）；GBK/Big5 需码表，显式选择时日志说明
  const encoding = typeof ctx.settings.encoding === 'string' ? ctx.settings.encoding : '自动检测'
  if (encoding === 'GBK' || encoding === 'Big5') {
    entries.push(
      entry(
        'warn',
        'garbled',
        `推测编码选了 ${encoding}：插件内无该码表且宿主读盘后字节已不可逆，本版仅支持自动检测（双重编码还原）`,
      ),
    )
  }
  // 前端开关「同时修复标签」（renameFiles）：关闭时只还原文件名；内嵌标签始终检测
  const renameEnabled = ctx.settings.renameFiles !== false
  const hostSongs = await listAllHostSongs()
  const { rootAbs, locals } = await selectScopedLocalSongs(ctx, hostSongs)
  if (locals.length === 0) {
    return { entries: [entry('info', 'garbled', '执行范围内没有可检查的歌曲，跳过')] }
  }

  // 逐首检查：文件名与标签双重编码还原
  const renameItems: { id: number; target_path: string; from: string }[] = []
  let tagFixed = 0
  let checked = 0
  ctx.reportProgress({ subtask: 'garbled', processed: 0, total: locals.length })

  for (const song of locals) {
    checked++
    const filename = pathBasename(song.file_path)
    const stem = filename.replace(/\.[^.]+$/, '')
    const repairedName = repairGarbledText(stem)
    const repairedTitle = repairGarbledText(song.title)
    const repairedArtist = repairGarbledText(song.artist)
    const repairedAlbum = repairGarbledText(song.album)

    if (repairedTitle || repairedArtist || repairedAlbum) tagFixed++
    if (repairedName) {
      const dir = song.file_path.slice(0, song.file_path.length - filename.length)
      const ext = filename.slice(stem.length)
      // organize 的 target_path 必须相对 music_path；无法定位根目录时跳过改名
      const relTarget = toLibraryRelative(`${dir}${repairedName}${ext}`, rootAbs)
      if (isSafeLibraryRelative(relTarget)) {
        renameItems.push({ id: song.id, target_path: relTarget, from: filename })
      } else {
        emit(entry('warn', 'garbled', `无法定位音乐根目录，跳过重命名：${filename}`))
      }
    }

    // 标签还原跟随「同时修复标签」开关（renameFiles 开关控制标签是否写入）
    if (!ctx.demo && renameEnabled && (repairedTitle || repairedArtist || repairedAlbum)) {
      try {
        await songloft.songs.update(song.id, {
          ...(repairedTitle ? { title: repairedTitle } : {}),
          ...(repairedArtist ? { artist: repairedArtist } : {}),
          ...(repairedAlbum ? { album: repairedAlbum } : {}),
        })
        invalidateHostSongsCache()
      } catch (err) {
        emit(
          entry(
            'warn',
            'garbled',
            `标签修复失败（${filename}）：${err instanceof Error ? err.message : String(err)}`,
          ),
        )
      }
    }
    ctx.reportProgress({ processed: checked })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  entries.push(
    entry(
      'info',
      'garbled',
      `检查 ${checked} 首：${renameItems.length} 个文件名可还原，${tagFixed} 处标签可还原`,
    ),
  )

  if (renameItems.length > 0) {
    if (ctx.demo) {
      for (const item of renameItems) {
        emit(entry('info', 'garbled', `${item.from} → ${item.target_path.split('/').pop()}`))
      }
    } else {
      try {
        const requested = renameItems.map((r) => ({ id: r.id, target_path: r.target_path }))
        const results = await songloft.songs.organize(requested)
        invalidateHostSongsCache()
        const songsById = new Map(locals.map((song) => [song.id, song]))
        const summary = validateOrganizeResults(requested, songsById, results, rootAbs)
        await moveHashCacheForOrganize(requested, results, songsById, rootAbs)
        entries.push(
          entry(
            summary.failed > 0 ? 'warn' : 'success',
            'garbled',
            `文件名还原：${summary.ok} 成功，${summary.skipped} 跳过，${summary.failed} 失败`,
          ),
        )
        for (const error of summary.errors) {
          entries.push(entry('warn', 'garbled', error))
        }
        if (summary.verifyDirectories.length > 0) {
          await recordLibraryChanges({
            directories: summary.verifyDirectories,
            musicRoot: rootAbs,
            message: '乱码文件名还原存在异常，等待扫描核对',
          })
        }
      } catch (err) {
        return {
          entries: [
            ...entries,
            entry(
              'error',
              'garbled',
              `文件名还原失败：${err instanceof Error ? err.message : String(err)}`,
            ),
          ],
          failed: true,
        }
      }
    }
  }

  entries.push(
    entry('success', 'garbled', '乱码修复完成（GBK/Big5 类乱码需宿主重新读盘后处理，本次未涉及）'),
  )
  return { entries }
}

/* ---------- 简繁转换（P2：opencc-js，文件名 + 标签） ---------- */

const zhConvertAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  // 逐条日志出口：任务运行时实时流入批次（executor 节流落盘）；批量操作回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  const target = ctx.settings.target === '繁体' ? '繁体' : '简体'
  const includeTags = ctx.settings.includeTags !== false
  const hostSongs = await listAllHostSongs()
  const { rootAbs, locals } = await selectScopedLocalSongs(ctx, hostSongs)
  if (locals.length === 0) {
    return { entries: [entry('info', 'zh-convert', '执行范围内没有可转换的歌曲，跳过')] }
  }
  ctx.reportProgress({ subtask: 'zh-convert', processed: 0, total: locals.length })

  const renameItems: { id: number; target_path: string; from: string; to: string }[] = []
  let tagConverted = 0
  let checked = 0

  for (const song of locals) {
    checked++
    const filename = pathBasename(song.file_path)
    const stem = filename.replace(/\.[^.]+$/, '')
    const newName = convertZhText(stem, target)
    const title = includeTags ? convertZhText(song.title, target) : song.title
    const artist = includeTags ? convertZhText(song.artist, target) : song.artist
    const album = includeTags ? convertZhText(song.album, target) : song.album

    const tagsChanged = title !== song.title || artist !== song.artist || album !== song.album
    if (tagsChanged) tagConverted++

    if (newName !== stem) {
      const dir = song.file_path.slice(0, song.file_path.length - filename.length)
      const ext = filename.slice(stem.length)
      const relTarget = toLibraryRelative(`${dir}${newName}${ext}`, rootAbs)
      if (isSafeLibraryRelative(relTarget)) {
        renameItems.push({
          id: song.id,
          target_path: relTarget,
          from: filename,
          to: `${newName}${ext}`,
        })
      } else {
        emit(entry('warn', 'zh-convert', `无法定位音乐根目录，跳过重命名：${filename}`))
      }
    }

    if (!ctx.demo && tagsChanged) {
      try {
        await songloft.songs.update(song.id, {
          ...(title !== song.title ? { title } : {}),
          ...(artist !== song.artist ? { artist } : {}),
          ...(album !== song.album ? { album } : {}),
        })
        invalidateHostSongsCache()
      } catch (err) {
        emit(
          entry(
            'warn',
            'zh-convert',
            `标签转换失败（${filename}）：${err instanceof Error ? err.message : String(err)}`,
          ),
        )
      }
    }
    ctx.reportProgress({ processed: checked })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  entries.push(
    entry(
      'info',
      'zh-convert',
      `检查 ${checked} 首（目标：${target}）：${renameItems.length} 个文件名需转换，${tagConverted} 处标签需转换`,
    ),
  )

  if (renameItems.length > 0) {
    if (ctx.demo) {
      for (const item of renameItems) {
        emit(entry('info', 'zh-convert', `${item.from} → ${item.to}`))
      }
      ctx.reportProgress({ processed: checked })
      return { entries }
    }
    try {
      const requested = renameItems.map((r) => ({ id: r.id, target_path: r.target_path }))
      const results = await songloft.songs.organize(requested)
      invalidateHostSongsCache()
      const songsById = new Map(locals.map((song) => [song.id, song]))
      const summary = validateOrganizeResults(requested, songsById, results, rootAbs)
      await moveHashCacheForOrganize(requested, results, songsById, rootAbs)
      entries.push(
        entry(
          summary.failed > 0 ? 'warn' : 'success',
          'zh-convert',
          `文件名转换：${summary.ok} 成功，${summary.skipped} 跳过，${summary.failed} 失败`,
        ),
      )
      for (const error of summary.errors) {
        entries.push(entry('warn', 'zh-convert', error))
      }
      if (summary.verifyDirectories.length > 0) {
        await recordLibraryChanges({
          directories: summary.verifyDirectories,
          musicRoot: rootAbs,
          message: '简繁文件名转换存在异常，等待扫描核对',
        })
      }
    } catch (err) {
      return {
        entries: [
          ...entries,
          entry(
            'error',
            'zh-convert',
            `文件名转换失败：${err instanceof Error ? err.message : String(err)}`,
          ),
        ],
        failed: true,
      }
    }
  }

  entries.push(
    entry(
      'success',
      'zh-convert',
      ctx.demo ? '演练完成（标签未实际写入）' : `简繁转换完成（目标：${target}）`,
    ),
  )
  return { entries }
}

/* ---------- 联网检索（P2：公开源 fetch + songs.update） ---------- */

/** 本次运行的 AcoustID 反查缓存（key=指纹；指纹即音频内容标识，结果稳定） */
const acoustidCache = new Map<string, AcoustIdMatch | null>()

/** 带重试的调用（retries 为额外重试次数，不含首次） */
async function withRetry<T>(fn: () => Promise<T>, retries: number): Promise<T> {
  const attempts = Math.max(0, Math.floor(retries)) + 1
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      if (i < attempts - 1) await new Promise<void>((resolve) => setTimeout(resolve, 300 * (i + 1)))
    }
  }
  throw lastError
}
const scrapeAdapter: SubtaskAdapter = async (ctx) => {
  const [sources, credentials, optionsMap] = await Promise.all([
    getSources(),
    getSourceCredentials(),
    getSourceOptionsMap(),
  ])
  const enabledSourceNames = sources.filter((s) => s.enabled).map((s) => s.name)
  // 每源基础配置：缺项回退默认（超时再回退全局 scrapeTimeout）
  const general = await getGeneralSettings()
  const sourceOptions: PerSourceOptionsMap = {}
  for (const s of sources) {
    const own = optionsMap[s.id] ?? {}
    sourceOptions[s.id] = {
      timeoutSec: own.timeoutSec ?? general.scrapeTimeout,
      retries: own.retries ?? DEFAULT_SOURCE_OPTIONS.retries,
      cache: own.cache ?? DEFAULT_SOURCE_OPTIONS.cache,
      ...(own.custom ? { custom: own.custom } : {}),
    }
  }

  const hostSongs = await listAllHostSongs()
  const { locals } = await selectScopedLocalSongs(ctx, hostSongs)
  const filteredPending: {
    id: number
    title: string
    artist: string
    album: string
    duration: number
  }[] = locals.map((s) => ({
    id: s.id,
    title: s.title,
    artist: s.artist ?? '',
    album: s.album ?? '',
    duration: s.duration ?? 0,
  }))
  if (filteredPending.length === 0) {
    return { entries: [entry('info', 'scrape', '没有可刮削的歌曲，跳过')] }
  }
  ctx.reportProgress({ subtask: 'scrape', processed: 0, total: filteredPending.length })

  const outcome = await runScrapeSubtask(
    filteredPending,
    ctx.settings,
    sourceOptions,
    ctx.demo,
    enabledSourceNames,
    credentials,
    ctx.log,
  )
  ctx.reportProgress({ processed: filteredPending.length })
  return { entries: outcome.entries, failed: outcome.failed }
}

/* ---------- 声纹识别（宿主 ensureFingerprint + lookupMetadata） ---------- */

/**
 * 宿主 songs 命名空间上 SDK index.d.ts 未声明的本地声纹 bridge 方法。
 * 能力边界（v2.13.15 实测）：ensureFingerprint 有指纹直接复用、没有则用 ffmpeg
 * chromaprint 实时提取并落库；lookupMetadata 只返回歌词/封面，**不返回歌名歌手**。
 */
type HostSongsApi = typeof songloft.songs & {
  localLibrary(params?: {
    include_tracks?: boolean
  }): Promise<{ root: string; fingerprint_available: boolean }>
  ensureFingerprint(params: { song_id: number }): Promise<{
    fingerprint: string
    fingerprint_duration: number
  }>
  lookupMetadata(params: {
    title: string
    artists: string[]
    album?: string
    duration?: number
    fingerprint?: string
    isrc?: string
    lookup_lyrics?: boolean
    lookup_cover?: boolean
  }): Promise<{ lyrics?: { lyric?: string; tlyric?: string } | null; cover_url?: string }>
}

const hostSongs = (): HostSongsApi => songloft.songs as unknown as HostSongsApi

/** 双重编码还原后与原文不同 = 该字段是乱码（只用于挑歌，不改写标签） */
const looksGarbled = (value: string): boolean => repairGarbledText(value) !== ''

/** 按 scope 挑选待处理歌曲：修正=任一标题/艺术家/专辑缺失或乱码，全面=全部本地歌曲 */
type VoiceprintSong = { id: number; title: string; artist: string; album: string; duration: number }

function pickVoiceprintTargets(locals: VoiceprintSong[], scope: VoiceprintScope): VoiceprintSong[] {
  if (scope === '全面模式') return locals
  const broken = locals.filter((s) => {
    const missingTitle = !s.title.trim() || looksGarbled(s.title)
    const missingArtist = !s.artist.trim() || looksGarbled(s.artist)
    const missingAlbum = !s.album.trim() || looksGarbled(s.album)
    return missingTitle || missingArtist || missingAlbum
  })
  return broken
}

const voiceprintAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  // 逐条日志出口：任务运行时实时流入批次（executor 节流落盘）；批量操作回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  const general = await getGeneralSettings()
  // 处理范围由任务级设置决定；旧数据里的「兜底模式」等未知值回落「修正模式」
  const scope: VoiceprintScope = ctx.settings.scope === '全面模式' ? '全面模式' : '修正模式'
  // 任务里排在声纹之前的简繁转换，同样作用于 AcoustID 取回的元数据
  const zhOrder = ctx.task.subtasks.indexOf('zh-convert')
  const vpOrder = ctx.task.subtasks.indexOf('voiceprint')
  const zhConvertBefore = zhOrder !== -1 && vpOrder !== -1 && zhOrder < vpOrder
  const zhTarget = ctx.task.subtaskSettings?.['zh-convert']?.target === '繁体' ? '繁体' : '简体'
  const thresholdRaw = ctx.settings.threshold ?? general.voiceprint.threshold
  const rawThreshold = typeof thresholdRaw === 'number' ? thresholdRaw : Number.NaN
  // 旧任务里阈值存的是百分数（50-95），统一折算成 0-1 分数
  const threshold = Number.isFinite(rawThreshold)
    ? Math.min(1, Math.max(0, rawThreshold > 1 ? rawThreshold / 100 : rawThreshold))
    : 0.9
  // AcoustID 是声纹反查的唯一数据源，密钥为必填项
  const acoustidKey = (await getAcoustIdKey()) ?? ''
  const useAcoustId = hasAcoustIdKey(acoustidKey)
  if (!useAcoustId) {
    entries.push(entry('warn', 'voiceprint', '未配置 AcoustID API key，本次仅做宿主歌词匹配'))
  }
  // 声纹与检索源共用同一套基础配置（超时/重试/缓存），key 固定为 'voiceprint'
  const vpOptions = await getSourceOptions('voiceprint')
  const vpTimeoutSec = vpOptions.timeoutSec
  const vpRetries = vpOptions.retries
  const vpCache = vpOptions.cache

  // 宿主声纹依赖 ffmpeg 的 chromaprint，不可用时直接说明原因并跳过（不判失败）
  let available = true
  try {
    const summary = await hostSongs().localLibrary({ include_tracks: false })
    available = summary.fingerprint_available !== false
  } catch (err) {
    entries.push(
      entry(
        'warn',
        'voiceprint',
        `无法确认宿主声纹能力：${err instanceof Error ? err.message : String(err)}`,
      ),
    )
  }
  if (!available) {
    return {
      entries: [
        ...entries,
        entry(
          'warn',
          'voiceprint',
          '宿主未启用声纹能力（需服务端 ffmpeg 支持 chromaprint），本次跳过',
        ),
      ],
    }
  }

  const hostSongsList = await listAllHostSongs()
  const { locals: localRaw } = await selectScopedLocalSongs(ctx, hostSongsList)
  if (localRaw.length === 0) {
    return { entries: [entry('info', 'voiceprint', '执行范围内无本地歌曲，跳过')] }
  }

  // 批量操作在选中曲目内再按 scope 挑；定时任务先限定执行目录。
  const candidates = localRaw.map((s) => ({
    id: s.id,
    title: s.title ?? '',
    artist: s.artist ?? '',
    album: s.album ?? '',
    duration: s.duration ?? 0,
  }))
  const targets = pickVoiceprintTargets(candidates, scope)
  if (targets.length === 0) {
    return {
      entries: [entry('info', 'voiceprint', `按「${scope}」筛选后没有待处理的歌曲，跳过`)],
    }
  }
  entries.push(
    entry(
      'info',
      'voiceprint',
      `按「${scope}」筛出 ${targets.length}/${candidates.length} 首，开始补齐声纹指纹`,
    ),
  )
  ctx.reportProgress({ subtask: 'voiceprint', processed: 0, total: targets.length })

  if (ctx.demo) {
    for (const song of targets) {
      emit(
        entry(
          'info',
          'voiceprint',
          `演练：将为「${song.title || `#${song.id}`}」提取声纹并反查元数据`,
        ),
      )
    }
    ctx.reportProgress({ processed: targets.length })
    return { entries }
  }

  let fingerprinted = 0
  let matched = 0
  let written = 0
  let identified = 0
  let done = 0

  for (const song of targets) {
    const label = song.title || `#${song.id}`
    let fingerprint = ''
    let fpDuration = 0
    try {
      const fp = await hostSongs().ensureFingerprint({ song_id: song.id })
      fingerprint = fp?.fingerprint ?? ''
      fpDuration = fp?.fingerprint_duration ?? 0
      if (fingerprint) fingerprinted += 1
    } catch (err) {
      ctx.log?.(
        entry(
          'warn',
          'voiceprint',
          `${label}：提取声纹失败（${err instanceof Error ? err.message : String(err)}）`,
        ),
      )
    }

    if (fingerprint) {
      try {
        const media = await hostSongs().lookupMetadata({
          title: song.title,
          artists: song.artist ? [song.artist] : [],
          album: song.album || undefined,
          duration: song.duration || undefined,
          fingerprint,
          lookup_lyrics: true,
          lookup_cover: false,
        })
        const hasLyrics = Boolean(media?.lyrics?.lyric)
        // 宿主 provider 链只回传歌词：命中即由宿主落库；插件不再回写封面
        if (hasLyrics) matched += 1
      } catch (err) {
        ctx.log?.(
          entry(
            'warn',
            'voiceprint',
            `${label}：匹配失败（${err instanceof Error ? err.message : String(err)}）`,
          ),
        )
      }

      // 宿主 provider 链拿不到歌名歌手，这里用指纹到 AcoustID 反查，只填充缺失字段
      if (useAcoustId) {
        try {
          // 指纹是音频内容的唯一标识，同一指纹结果稳定 → 以指纹作缓存键
          const cached = vpCache ? acoustidCache.get(fingerprint) : undefined
          let hit = cached
          if (hit === undefined) {
            hit = await withRetry(
              () =>
                lookupAcoustId(
                  fingerprint,
                  fpDuration || song.duration || 0,
                  acoustidKey,
                  vpTimeoutSec * 1000,
                ),
              vpRetries,
            )
            if (vpCache && hit) acoustidCache.set(fingerprint, hit)
          }
          if (hit && hit.score >= threshold) {
            identified += 1
            // 只填充缺失字段：已有值（含乱码）交给乱码修复子任务，避免覆盖用户改过的标签
            const patch: { title?: string; artist?: string; album?: string } = {}
            const filled: string[] = []
            const take = (
              current: string,
              fetched: string | undefined,
              field: '标题' | '艺术家' | '专辑',
            ) => {
              if (!fetched || current.trim()) return
              const value = zhConvertBefore ? convertZhText(fetched, zhTarget) : fetched
              if (field === '标题') {
                patch.title = value
                filled.push('标题')
              } else if (field === '艺术家') {
                patch.artist = value
                filled.push('艺术家')
              } else {
                patch.album = value
                filled.push('专辑')
              }
            }
            take(song.title, hit.title, '标题')
            take(song.artist, hit.artist, '艺术家')
            take(song.album, hit.album, '专辑')
            if (
              patch.title !== undefined ||
              patch.artist !== undefined ||
              patch.album !== undefined
            ) {
              await songloft.songs.update(song.id, patch)
              invalidateHostSongsCache()
              written += 1
              ctx.log?.(
                entry(
                  'info',
                  'voiceprint',
                  `${label} → 「${patch.title ?? (song.title || '未知标题')}」/ ${
                    patch.artist ?? (song.artist || '未知歌手')
                  }（AcoustID ${Math.round(hit.score * 100)}%，补齐${filled.join('、')}）`,
                ),
              )
            }
          }
        } catch (err) {
          ctx.log?.(
            entry(
              'warn',
              'voiceprint',
              `${label}：AcoustID 反查失败（${err instanceof Error ? err.message : String(err)}）`,
            ),
          )
        }
      }
    }

    done += 1
    ctx.reportProgress({ processed: done })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  ctx.reportProgress({ processed: targets.length })
  entries.push(
    entry(
      'info',
      'voiceprint',
      `指纹 ${fingerprinted}/${targets.length} 首，宿主匹配到歌词 ${matched} 首${
        useAcoustId ? `，AcoustID 命中 ${identified} 首（补齐缺失元数据 ${written} 首）` : ''
      }`,
    ),
  )
  entries.push(
    entry(
      fingerprinted > 0 ? 'success' : 'warn',
      'voiceprint',
      fingerprinted > 0
        ? '声纹识别完成（指纹已落库，可被查重与后续检索复用）'
        : '声纹识别未产出指纹，请检查服务端 ffmpeg 的 chromaprint 支持',
    ),
  )
  return { entries }
}

/* ---------- 清理空文件夹（与批量操作「清理空文件夹」共用 ./clean-dirs） ---------- */

const cleanDirsAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  const rootAbs = await resolveMusicRoot().catch(() => null)
  const commandRoot = await resolveCommandRoot(rootAbs).catch(() => null)
  const effectiveRoot = commandRoot ?? rootAbs
  // 批量操作（fakeTask.directory 为空）：范围由 params.folderPaths 携带；
  // 定时任务：范围 = 执行目录（根目录本身归一为 ''，表示音乐根）。
  const requestedDirs = Array.isArray(ctx.settings.folderPaths)
    ? (ctx.settings.folderPaths as unknown[]).filter((p): p is string => typeof p === 'string')
    : []
  let includedDirs: string[]
  if (requestedDirs.length > 0) {
    includedDirs = requestedDirs
  } else {
    const directoryRel = resolveTaskDirectory(ctx.task.directory, effectiveRoot)
    if (directoryRel === null) {
      throw new Error(
        `执行目录「${ctx.task.directory}」不在音乐根内或无法解析；为避免误清理全库，本次未执行，请在任务设置中选择音乐目录内的文件夹`,
      )
    }
    includedDirs = [directoryRel]
  }
  // 排除目录：任务设置存原始字符串（逗号分隔）；批量操作直接传 string[]
  const rawExcluded = ctx.settings.excludedDirs
  const excludedDirs = Array.isArray(rawExcluded)
    ? (rawExcluded as unknown[]).filter((p): p is string => typeof p === 'string')
    : typeof rawExcluded === 'string'
      ? rawExcluded
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean)
      : []
  const folderExcludedDirs = Array.isArray(ctx.settings.folderExcludedDirs)
    ? (ctx.settings.folderExcludedDirs as unknown[]).filter(
        (p): p is string => typeof p === 'string',
      )
    : []
  const target = typeof ctx.settings.target === 'string' ? ctx.settings.target : '全空文件夹'
  // 兼容历史值「无音乐文件的文件夹」；未配置时默认「全空文件夹」
  const removeNonMusic = target === '没有音乐文件的文件夹' || target === '无音乐文件的文件夹'
  const logOnly = target === '仅输出日志'
  // 逐条日志出口：任务/批量操作运行时实时流入批次；无 log 时回落本地收集
  const emit = ctx.log ?? ((e: RunLogEntry) => entries.push(e))
  const log = (level: 'info' | 'success' | 'warn' | 'error', message: string) => {
    emit(entry(level, 'clean-dirs', message))
  }
  ctx.reportProgress({ subtask: 'clean-dirs', processed: 0, total: 1 })
  await runCleanDirs({
    includedDirs,
    excludedDirs,
    folderExcludedDirs,
    removeNonMusic,
    logOnly,
    rootAbs: effectiveRoot,
    demo: ctx.demo,
    log,
  })
  ctx.reportProgress({ processed: 1 })
  return { entries }
}

export const SUBTASK_ADAPTERS: Record<SubtaskType, SubtaskAdapter> = {
  organize: organizeAdapter,
  'split-cue': splitCueAdapter,
  voiceprint: voiceprintAdapter,
  scrape: scrapeAdapter,
  garbled: garbledAdapter,
  'zh-convert': zhConvertAdapter,
  index: indexAdapter,
  loudness: loudnessAdapter,
  'clean-dirs': cleanDirsAdapter,
}
