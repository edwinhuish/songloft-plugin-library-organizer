/* ============================================================
   响度归一化：调用宿主 ffmpeg 的两遍 loudnorm（先测量再应用）
   子任务 loudness 与批量操作 /api/actions 共用本模块
   ============================================================ */

import {
  dropHashCache,
  getCachedLoudnessMeasure,
  md5FileCached,
  moveHashCache,
  putCachedLoudnessMeasure,
  setHashCache,
} from './hash-cache'
import { md5File } from './hash-digest'
import { pathDirname, removeMusicFile, renameMusicFile, statMusicFile } from './music-root'

/** 目标响度（LUFS）→ 前端选项文案的映射 */
const TARGET_LUFS: Record<string, number> = {
  '-14 LUFS': -14,
  '-16 LUFS': -16,
  '-23 LUFS（广播）': -23,
}

/**
 * 各格式的显式编码器与输出 muxer。
 * 临时文件不以音频扩展名收尾（见 normalizeFileLoudness），ffmpeg 无法再按
 * 扩展名猜测输出容器，因此 muxer 必须显式给出。
 */
function codecForFormat(format: string): { codec: string[]; muxer: string } | null {
  switch (format.toUpperCase()) {
    case 'FLAC':
      return { codec: ['-c:a', 'flac'], muxer: 'flac' }
    case 'MP3':
      return { codec: ['-c:a', 'libmp3lame', '-q:a', '2'], muxer: 'mp3' }
    case 'OGG':
      return { codec: ['-c:a', 'libvorbis', '-q:a', '5'], muxer: 'ogg' }
    case 'M4A':
    case 'AAC':
      // ipod 是 ffmpeg 为 .m4a 设计的 MP4 变体 muxer
      return { codec: ['-c:a', 'aac', '-b:a', '256k'], muxer: 'ipod' }
    case 'WMA':
      return { codec: ['-c:a', 'wmav2', '-b:a', '192k'], muxer: 'asf' }
    case 'WAV':
      return { codec: ['-c:a', 'pcm_s16le'], muxer: 'wav' }
    case 'AIFF':
      return { codec: ['-c:a', 'pcm_s16be'], muxer: 'aiff' }
    case 'OPUS':
      return { codec: ['-c:a', 'libopus', '-b:a', '192k'], muxer: 'opus' }
    default:
      // APE/DSF 等格式没有可靠的无损写入编码器，不能在原容器上直接归一化
      return null
  }
}
/** 实测响度与目标值的容差（LUFS）：差值在此范围内且峰值合规即视为已达标，跳过重写 */
const LOUDNESS_TOLERANCE_LU = 0.5

const LOSSY_FORMATS = new Set(['MP3', 'OGG', 'AAC', 'WMA', 'M4A'])

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 清理确定由本次运行生成的临时文件；清理失败只影响残留，不覆盖原始错误 */
async function safeRemove(path: string, rootAbs: string | null): Promise<void> {
  try {
    await removeMusicFile(path, rootAbs)
    await dropHashCache(path)
  } catch {
    // 调用方会在必要时报告原错误；这里不能再抛出第二个异常掩盖它。
  }
}

export type LoudnessOptions = {
  /** 目标响度文案（来自设置项），无法识别时按 -14 LUFS */
  target: string
  /** 峰值上限 dBTP；未设置时用 -1 */
  peak?: number
  /** 是否处理高压缩（有损）格式；默认 false，即默认跳过 */
  processLossy: boolean
}

export type LoudnessOutcome =
  | {
      status: 'ok'
      fromLufs: number | null
      toLufs: number
      /** 被替换文件所在目录；调用方据此请求宿主增量扫描，刷新元数据 */
      refreshDir: string
      warning?: string
      backupPath?: string
    }
  | { status: 'skipped'; reason: string }
  | { status: 'error'; message: string }

export function parseLoudnessSettings(settings: Record<string, unknown>): LoudnessOptions {
  const target = typeof settings.target === 'string' ? settings.target : '-14 LUFS'
  const peakRaw = settings.peak
  const peak = typeof peakRaw === 'number' && Number.isFinite(peakRaw) ? peakRaw : undefined
  // 旧数据里的 skipLossy 语义相反：true（跳过）→ processLossy: false；false → true
  const legacySkip = typeof settings.skipLossy === 'boolean' ? !settings.skipLossy : undefined
  const processLossy =
    typeof settings.processLossy === 'boolean' ? settings.processLossy : (legacySkip ?? false)
  return { target, peak, processLossy }
}

/** ffmpeg 第一遍 loudnorm 输出的 JSON（I/TP 为测量值） */
type LoudnormMeasure = {
  input_i: string
  input_tp: string
  input_lra: string
  input_thresh: string
  target_offset: string
}

/** 从 ffmpeg stderr 里取出 loudnorm 的测量 JSON（第二遍参数要用） */
function extractMeasure(stderr: string): LoudnormMeasure | null {
  // loudnorm 打印形如 [Parsed_loudnorm_0 @ 0x...] { "input_i" : "-23.1", ... }
  const start = stderr.lastIndexOf('{')
  if (start < 0) return null
  // JSON 可能跨多行，从最后一个 '{' 到匹配的 '}' 截取
  let depth = 0
  let end = -1
  for (let i = start; i < stderr.length; i++) {
    if (stderr[i] === '{') depth++
    else if (stderr[i] === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  if (end < 0) return null
  try {
    const parsed = JSON.parse(stderr.slice(start, end + 1)) as Partial<LoudnormMeasure>
    if (typeof parsed.input_i !== 'string') return null
    return {
      input_i: parsed.input_i,
      input_tp: parsed.input_tp ?? '-1',
      input_lra: parsed.input_lra ?? '0',
      input_thresh: parsed.input_thresh ?? '-70',
      target_offset: parsed.target_offset ?? '0',
    }
  } catch {
    return null
  }
}

/**
 * 文件内容摘要（md5），作为响度测量缓存的键。
 * 取不到 stat 时返回 null：调用方退回每次都测量，不用不可信的大小/mtime 冒险命中。
 */
async function loudnessDigest(absPath: string, rootAbs: string | null): Promise<string | null> {
  const stat = await statMusicFile(absPath, rootAbs)
  if (!stat) return null
  return md5FileCached(absPath, stat.size, String(stat.modTime))
}

/**
 * 对单个文件做两遍 loudnorm。
 * 先以「只测量不输出」跑一遍拿到实测响度，再用实测值作为第二遍参数，
 * 这是 ffmpeg 官方推荐的做法——一遍式动态归一化会改变动态范围。
 */
export async function normalizeFileLoudness(
  absPath: string,
  format: string,
  options: LoudnessOptions,
  rootAbs: string | null,
): Promise<LoudnessOutcome> {
  if (!options.processLossy && LOSSY_FORMATS.has(format.toUpperCase())) {
    return { status: 'skipped', reason: `${format} 为高压缩格式，按设置跳过` }
  }
  const codecInfo = codecForFormat(format)
  if (!codecInfo) {
    return { status: 'skipped', reason: `${format} 不支持原地响度写入，已跳过` }
  }

  const lufs = TARGET_LUFS[options.target] ?? -14
  // 与设置控件默认值一致（min=-6）；未显式配置时使用 -1 会造成界面与实际不符
  const peak = options.peak ?? -6
  const suffix = `.loudnorm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  // 临时/备份文件以非音频后缀（.tmp/.bak）收尾：宿主扫描器按扩展名识别曲目，
  // 旧命名（.loudnorm-x.tmp.flac）仍以音频扩展名收尾，会被扫成新歌。
  // 标记挪到完整文件名之后后，ffmpeg 输出容器改用显式 -f 指定。
  const extIndex = absPath.lastIndexOf('.')
  const stem =
    extIndex > 0 && extIndex > absPath.lastIndexOf('/') ? absPath.slice(0, extIndex) : absPath
  const tmpPath = `${stem}${suffix}.tmp`
  const backupPath = `${stem}${suffix}.bak`

  // 第一遍：-f null 只测量，输出丢弃。
  // 先按文件内容 md5 查测量缓存：内容没变且目标参数一致时直接复用上次的
  // 测量值，省掉整首解码——这是重复跑同一目录时的主要开销。
  const digest = await loudnessDigest(absPath, rootAbs)
  let measured = digest ? await getCachedLoudnessMeasure(digest, lufs, peak) : null
  if (!measured) {
    const measure = await songloft.command.exec(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostats',
        '-i',
        absPath,
        '-af',
        `loudnorm=I=${lufs}:TP=${peak}:LRA=11:print_format=json`,
        '-f',
        'null',
        '-',
      ],
      { timeout: 300_000 },
    )
    measured = extractMeasure(measure.stderr)
    if (!measured) {
      const hint = measure.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)
      return { status: 'error', message: `响度测量失败${hint ? `：${hint}` : ''}` }
    }
    if (digest) await putCachedLoudnessMeasure(digest, lufs, peak, measured)
  }

  // 已达标（响度在目标值容差内且峰值未超上限）时无需重写音频：
  // 再跑一遍 loudnorm 既浪费两次编解码，也会因编码/重采样带来轻微漂移。
  const measuredI = Number.parseFloat(measured.input_i)
  const measuredTp = Number.parseFloat(measured.input_tp)
  if (
    Number.isFinite(measuredI) &&
    Math.abs(measuredI - lufs) <= LOUDNESS_TOLERANCE_LU &&
    (!Number.isFinite(measuredTp) || measuredTp <= peak)
  ) {
    return {
      status: 'skipped',
      reason: `响度 ${measuredI.toFixed(1)} LUFS 已符合目标 ${lufs} LUFS`,
    }
  }

  // 第二遍：用实测值锁定线性归一化，避免动态压缩
  const second = await songloft.command.exec(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostats',
      '-n',
      '-i',
      absPath,
      '-af',
      `loudnorm=I=${lufs}:TP=${peak}:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`,
      '-map_metadata',
      '0',
      ...codecInfo.codec,
      // 临时文件不以音频扩展名收尾，输出容器必须显式指定
      '-f',
      codecInfo.muxer,
      // 不附带视频/封面流，避免把专辑封面当视频编码导致失败
      '-vn',
      tmpPath,
    ],
    { timeout: 300_000 },
  )
  if (second.exitCode !== 0) {
    // 清理可能残留的半成品
    try {
      await removeMusicFile(tmpPath, rootAbs)
    } catch {
      // 清理失败不影响错误上报
    }
    const hint = second.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)
    return {
      status: 'error',
      message: `响度写入失败${hint ? `：${hint}` : ''}；原文件未改动，临时输出已清理`,
    }
  }

  // 先把原文件移到唯一备份名，再把新文件移到原路径。
  // 不能直接让 rename(tmp, original) 覆盖：跨设备复制+删除并非原子操作，
  // 一旦中途失败，原路径可能已经变成新文件，无法判断旧文件是否还在。
  try {
    await renameMusicFile(absPath, backupPath, rootAbs)
    await moveHashCache(absPath, backupPath)
  } catch (err) {
    await safeRemove(tmpPath, rootAbs)
    return {
      status: 'error',
      message: `无法创建原文件备份，未改动原文件：${errorText(err)}`,
    }
  }

  try {
    await renameMusicFile(tmpPath, absPath, rootAbs)
    await dropHashCache(absPath)
  } catch (err) {
    // 优先把备份移回原路径；回退失败时保留备份供人工恢复。
    let rollbackError = ''
    try {
      await renameMusicFile(backupPath, absPath, rootAbs)
      await moveHashCache(backupPath, absPath)
    } catch (rollbackErr) {
      rollbackError = `；原文件恢复失败，完整备份保留在 ${backupPath}（${errorText(rollbackErr)}）`
    }
    await safeRemove(tmpPath, rootAbs)
    return {
      status: 'error',
      message: `新文件替换失败，已尝试恢复原文件${rollbackError}：${errorText(err)}`,
    }
  }

  let warning: string | undefined
  try {
    await removeMusicFile(backupPath, rootAbs)
    await dropHashCache(backupPath)
  } catch (err) {
    // 新文件已经就位；备份残留不回滚整个成功操作，但必须明确告知路径。
    warning = `归一化已完成，但旧文件备份未能删除：${backupPath}（${errorText(err)}）`
  }

  // 响度归一化会改写音频流（有损格式重编码、无损格式重写 PCM），文件 md5 必然改变。
  // 旧摘要已在替换时删除；这里立即按新文件的实际大小 / mtime 重算并写入缓存，
  // 后续重复检查、音乐洗版直接拿到新 hash，不会继续沿用旧值。
  try {
    const stat = await statMusicFile(absPath, rootAbs)
    const digest = stat ? await md5File(absPath) : null
    if (stat && digest) await setHashCache(absPath, stat.size, String(stat.modTime), digest)
  } catch {
    // 摘要刷新失败不影响归一化结果；缓存缺失时后续会按需重算
  }

  const fromLufs = Number.parseFloat(measured.input_i)
  return {
    status: 'ok',
    fromLufs: Number.isFinite(fromLufs) ? fromLufs : null,
    toLufs: lufs,
    refreshDir: pathDirname(absPath),
    warning,
    backupPath: warning ? backupPath : undefined,
  }
}
