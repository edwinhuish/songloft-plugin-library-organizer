/* ============================================================
   响度归一化：调用宿主 ffmpeg 的两遍 loudnorm（先测量再应用）
   子任务 loudness 与批量操作 /api/actions 共用本模块
   ============================================================ */

import { removeMusicFile, renameMusicFile } from './music-root'

/** 目标响度（LUFS）→ 前端选项文案的映射 */
const TARGET_LUFS: Record<string, number> = {
  '-14 LUFS': -14,
  '-16 LUFS': -16,
  '-23 LUFS（广播）': -23,
}

/** 各格式的显式编码器；不依赖 ffmpeg 按扩展名猜测默认编码器 */
function encoderForFormat(format: string): string[] | null {
  switch (format.toUpperCase()) {
    case 'FLAC':
      return ['-c:a', 'flac']
    case 'MP3':
      return ['-c:a', 'libmp3lame', '-q:a', '2']
    case 'OGG':
      return ['-c:a', 'libvorbis', '-q:a', '5']
    case 'M4A':
    case 'AAC':
      return ['-c:a', 'aac', '-b:a', '256k']
    case 'WMA':
      return ['-c:a', 'wmav2', '-b:a', '192k']
    case 'WAV':
      return ['-c:a', 'pcm_s16le']
    case 'AIFF':
      return ['-c:a', 'pcm_s16be']
    case 'OPUS':
      return ['-c:a', 'libopus', '-b:a', '192k']
    default:
      // APE/DSF 等格式没有可靠的无损写入编码器，不能在原容器上直接归一化
      return null
  }
}
const LOSSY_FORMATS = new Set(['MP3', 'OGG', 'AAC', 'WMA', 'M4A'])

export type LoudnessOptions = {
  /** 目标响度文案（来自设置项），无法识别时按 -14 LUFS */
  target: string
  /** 峰值上限 dBTP；未设置时用 -1 */
  peak?: number
  /** 是否跳过有损格式 */
  skipLossy: boolean
}

export type LoudnessOutcome =
  | { status: 'ok'; fromLufs: number | null; toLufs: number }
  | { status: 'skipped'; reason: string }
  | { status: 'error'; message: string }

export function parseLoudnessSettings(settings: Record<string, unknown>): LoudnessOptions {
  const target = typeof settings.target === 'string' ? settings.target : '-14 LUFS'
  const peakRaw = settings.peak
  const peak = typeof peakRaw === 'number' && Number.isFinite(peakRaw) ? peakRaw : undefined
  return { target, peak, skipLossy: settings.skipLossy === true }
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
  if (options.skipLossy && LOSSY_FORMATS.has(format.toUpperCase())) {
    return { status: 'skipped', reason: `${format} 为有损格式，按设置跳过` }
  }
  const codec = encoderForFormat(format)
  if (!codec) {
    return { status: 'skipped', reason: `${format} 不支持原地响度写入，已跳过` }
  }

  const lufs = TARGET_LUFS[options.target] ?? -14
  // 与设置控件默认值一致（min=-6）；未显式配置时使用 -1 会造成界面与实际不符
  const peak = options.peak ?? -6
  const tmpPath = absPath.replace(/(\.[^.]+)$/, '.loudnorm.tmp$1')

  // 第一遍：-f null 只测量，输出丢弃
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
  const measured = extractMeasure(measure.stderr)
  if (!measured) {
    const hint = measure.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)
    return { status: 'error', message: `响度测量失败${hint ? `：${hint}` : ''}` }
  }

  // 第二遍：用实测值锁定线性归一化，避免动态压缩
  const second = await songloft.command.exec(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostats',
      '-y',
      '-i',
      absPath,
      '-af',
      `loudnorm=I=${lufs}:TP=${peak}:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`,
      '-map_metadata',
      '0',
      ...codec,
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
    return { status: 'error', message: `响度写入失败${hint ? `：${hint}` : ''}` }
  }

  // 用归一化后的文件替换原文件。fs.rename 在同盘是原子替换，
  // 跨盘走宿主复制+删除；失败时保留原文件并清理临时产物。
  try {
    await renameMusicFile(tmpPath, absPath, rootAbs)
  } catch (err) {
    try {
      await removeMusicFile(tmpPath, rootAbs)
    } catch {
      // ignore
    }
    return {
      status: 'error',
      message: `临时文件替换失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }

  const fromLufs = Number.parseFloat(measured.input_i)
  return {
    status: 'ok',
    fromLufs: Number.isFinite(fromLufs) ? fromLufs : null,
    toLufs: lufs,
  }
}
