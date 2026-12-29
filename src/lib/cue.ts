/* ============================================================
   CUE 音轨切割：解析 .cue 索引并调用宿主 ffmpeg 按轨拆分
   子任务 split-cue 与批量操作 /api/actions 共用本模块
   ============================================================ */

import { dropHashCache } from './hash-cache'
import { musicFileExists, readMusicTextFile, removeMusicFile } from './music-root'

/** CUE 文件中的一条音轨 */
export type CueTrack = {
  /** 轨号（CUE 的 TRACK 01 行） */
  no: number
  type: 'AUDIO' | 'MODE1/2352' | string
  /** 演出者（PERFORMER），缺省回退整轨演出者 */
  performer?: string
  title: string
  /** 该轨起始时间（秒，含小数） */
  start: number
  /** 下一轨起始时间；最后一轨为 null（到文件结尾） */
  end: number | null
}

export type CueSheet = {
  /** 整轨音频文件名（CUE 里的 FILE 行） */
  audioFile: string
  performer?: string
  album?: string
  tracks: CueTrack[]
}

/** mm:ss:ff（75fps）→ 秒；CUE 时间只有 mm 格式（可能超过 59） */
function cueTimeToSeconds(mmssff: string): number {
  const [mm, ss = '00', ff = '00'] = mmssff.split(':')
  return Number.parseInt(mm, 10) * 60 + Number.parseInt(ss, 10) + Number.parseInt(ff, 10) / 75
}

/** 去掉 CUE 字符串两端的引号 */
function unquote(s: string): string {
  return s.replace(/^"(.*)"$/, '$1')
}

/**
 * 解析 CUE 文本。容错：忽略 MODE1 等非 AUDIO 轨之外的未知行；
 * INDEX 00（轨间留白起点）不作为音轨起点，INDEX 01 才是。
 */
export function parseCue(text: string): CueSheet | null {
  const sheet: CueSheet = { audioFile: '', tracks: [] }
  let current: CueTrack | null = null
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim()
    const [keyword, ...rest] = line.split(/\s+/)
    const arg = rest.join(' ')
    switch (keyword) {
      case 'FILE':
        sheet.audioFile = unquote(arg.replace(/\s+(WAVE|MP3|AIFF|FLAC)$/i, ''))
        break
      case 'PERFORMER':
        if (current) current.performer = unquote(arg)
        else sheet.performer = unquote(arg)
        break
      case 'TITLE':
        if (current) current.title = unquote(arg)
        else sheet.album = unquote(arg)
        break
      case 'TRACK': {
        const [no, type] = rest
        if (!no) break
        current = {
          no: Number.parseInt(no, 10),
          type,
          title: '',
          start: -1,
          end: null,
        }
        sheet.tracks.push(current)
        break
      }
      case 'INDEX': {
        const [idx, time] = rest
        if (current && idx === '01' && time) current.start = cueTimeToSeconds(time)
        break
      }
      case 'REM':
      default:
        break
    }
  }
  // 补齐每轨终点 = 下一轨起点；最后一轨到结尾
  for (let i = 0; i < sheet.tracks.length; i++) {
    const next = sheet.tracks[i + 1]
    sheet.tracks[i].end = next ? next.start : null
  }
  if (!sheet.audioFile || sheet.tracks.length === 0) return null
  // 有轨缺 INDEX 01 时视为坏 CUE
  if (sheet.tracks.some((t) => t.start < 0)) return null
  return sheet
}

/** 输出格式选项 → ffmpeg 参数（维持源格式时不指定编码器） */
function codecArgs(outputFormat: string): string[] {
  switch (outputFormat) {
    case 'MP3':
      return ['-c:a', 'libmp3lame', '-q:a', '2']
    case 'FLAC':
      return ['-c:a', 'flac']
    case 'WAV':
      return ['-c:a', 'pcm_s16le']
    case 'OGG':
      return ['-c:a', 'libvorbis', '-q:a', '5']
    case 'WMA':
      return ['-c:a', 'wmav2', '-b:a', '192k']
    default:
      return []
  }
}

/** 容器/编码器不支持的输出格式直接拒绝，避免 ffmpeg 留下半成品 */
const SUPPORTED_OUTPUT_EXTS = new Set(['flac', 'wav', 'mp3', 'ogg', 'wma', 'm4a', 'ape'])

/** 轨号补零到两位（CUE 惯例） */
function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export type SplitCueOptions = {
  outputFormat: string
  /** 轨间淡入淡出毫秒数；0 表示不加 */
  fadeMs: number
  /** 保留字段：实际删除由宿主数据库确认后的延迟同步流程执行 */
  deleteSource?: boolean
  /** 默认 false：发现同名音轨时跳过，绝不默认覆盖用户文件 */
  overwriteExisting?: boolean
}

export type SplitCueOutcome = {
  ok: boolean
  /** 成功切割出的轨数 */
  count: number
  /** 输出文件名列表（相对整轨所在目录） */
  outputs: string[]
  /** 全部需要的新轨均成功时的绝对输出路径，供入库确认使用 */
  outputAbsPaths?: string[]
  /** 因同名冲突跳过的轨数 */
  skippedExisting?: number
  /** 本次失败清理的半成品数量 */
  cleanedPartial?: number
  /** 全部轨成功后可延迟删除的源文件（整轨 + CUE） */
  sourcePaths?: string[]
  message?: string
}

/**
 * 切割单个 CUE 关联的整轨音频。
 * 输出命名：<两位轨号> - <曲名>.<ext>，写入整轨同目录。
 */
export async function splitCueFile(
  cueAbsPath: string,
  options: SplitCueOptions,
  rootAbs: string | null,
): Promise<SplitCueOutcome> {
  let cueText: string
  try {
    cueText = await readMusicTextFile(cueAbsPath, rootAbs)
  } catch (err) {
    return {
      ok: false,
      count: 0,
      outputs: [],
      message: `CUE 文件读取失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }

  const sheet = parseCue(cueText)
  if (!sheet)
    return { ok: false, count: 0, outputs: [], message: 'CUE 解析失败（缺 FILE 或 INDEX 01）' }

  const slash = Math.max(cueAbsPath.lastIndexOf('/'), cueAbsPath.lastIndexOf('\\'))
  const dir = slash >= 0 ? cueAbsPath.slice(0, slash) : ''
  const audioAbs = `${dir}/${sheet.audioFile}`
  // 输出扩展名：维持源格式时取整轨的扩展名
  const srcExt = sheet.audioFile.includes('.') ? sheet.audioFile.split('.').pop()! : 'flac'
  const outExt = options.outputFormat === '维持源格式' ? srcExt : options.outputFormat.toLowerCase()
  if (!SUPPORTED_OUTPUT_EXTS.has(outExt.toLowerCase())) {
    return { ok: false, count: 0, outputs: [], message: `不支持的输出格式：${outExt}` }
  }
  if (!(await musicFileExists(audioAbs, rootAbs))) {
    return {
      ok: false,
      count: 0,
      outputs: [],
      message: `CUE 指向的音频文件不存在：${sheet.audioFile}`,
    }
  }

  const outputs: string[] = []
  const outputAbsPaths: string[] = []
  const createdAbsPaths = new Set<string>()
  let skippedExisting = 0
  let cleanedPartial = 0

  const cleanupPartialOutputs = async (): Promise<number> => {
    let removed = 0
    // 只删除本次确认新创建的输出，绝不触碰预检时已存在的同名文件。
    for (const created of createdAbsPaths) {
      try {
        await removeMusicFile(created, rootAbs)
        await dropHashCache(created)
        removed++
      } catch {
        // 清理失败保留文件并由消息告知；不能因此删除源文件。
      }
    }
    return removed
  }

  for (const track of sheet.tracks) {
    const safeTitle = track.title.replace(/[/\\:*?"<>|]/g, '_') || `Track ${pad2(track.no)}`
    const outName = `${pad2(track.no)} - ${safeTitle}.${outExt}`
    const outAbs = `${dir}/${outName}`

    if (!options.overwriteExisting && (await musicFileExists(outAbs, rootAbs))) {
      skippedExisting++
      outputs.push(outName)
      outputAbsPaths.push(outAbs)
      continue
    }

    const args = [
      '-hide_banner',
      '-nostats',
      ...(options.overwriteExisting ? ['-y'] : ['-n']),
      '-ss',
      String(track.start),
    ]
    const duration = track.end !== null ? Math.max(track.end - track.start, 0) : null
    if (duration !== null) args.push('-t', String(duration))
    args.push('-i', audioAbs)
    // 轨间淡入淡出：淡入从头开始，淡出在轨道末尾前 fadeMs 处开始
    if (options.fadeMs > 0 && duration !== null) {
      const fadeSec = Math.min(options.fadeMs / 1000, duration / 2)
      args.push(
        '-af',
        `afade=t=in:st=0:d=${fadeSec},afade=t=out:st=${Math.max(duration - fadeSec, 0)}:d=${fadeSec}`,
      )
    }
    args.push(...codecArgs(options.outputFormat), '-map_metadata', '0')
    // 覆盖整轨中的合集标题/表演者，写入当前轨信息；不支持的容器会忽略对应标签
    const performer = track.performer || sheet.performer
    if (track.title) args.push('-metadata', `title=${track.title}`)
    if (performer) args.push('-metadata', `artist=${performer}`)
    if (sheet.album) args.push('-metadata', `album=${sheet.album}`)
    args.push('-metadata', `track=${track.no}`)
    args.push(outAbs)

    const run = await songloft.command.exec('ffmpeg', args, { timeout: 300_000 })
    if (run.exitCode !== 0) {
      cleanedPartial = await cleanupPartialOutputs()
      const hint = run.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)
      return {
        ok: false,
        count: outputs.length,
        outputs,
        skippedExisting,
        cleanedPartial,
        message: `第 ${track.no} 轨切割失败${hint ? `：${hint}` : ''}；已清理 ${cleanedPartial} 个本次半成品，源文件保留`,
      }
    }
    if (!(await musicFileExists(outAbs, rootAbs))) {
      cleanedPartial = await cleanupPartialOutputs()
      return {
        ok: false,
        count: outputs.length,
        outputs,
        skippedExisting,
        cleanedPartial,
        message: `第 ${track.no} 轨命令返回成功但输出文件不存在；已停止，源文件保留`,
      }
    }
    // 只有实际执行 ffmpeg 的输出才登记为“本次创建”，冲突跳过的旧文件不在集合内。
    createdAbsPaths.add(outAbs)
    outputs.push(outName)
    outputAbsPaths.push(outAbs)
  }

  // 只返回待删源清单，不在此处直接删除。调用方必须等宿主扫描确认
  // 所有新轨已入库后再删，避免扫描失败或部分入库导致整轨不可恢复。
  return {
    ok: true,
    count: outputs.length,
    outputs,
    outputAbsPaths,
    skippedExisting,
    sourcePaths: options.deleteSource ? [audioAbs, cueAbsPath] : [],
    message:
      skippedExisting > 0
        ? `${skippedExisting} 轨已存在并跳过；仅当全部输出确认入库后才允许删除源文件`
        : undefined,
  }
}
