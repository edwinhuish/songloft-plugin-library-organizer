/* ============================================================
   子任务适配器：每个子任务一个纯函数，输入上下文、输出增量日志。
   全部实现必须小步 await——同 VM 单线程，长同步块会饿死轮询端点。
   ============================================================ */

import type { CurrentRun, RunLogEntry, ScheduleTask, SubtaskType } from './types'

/** 子任务执行上下文（executor 构造，适配器只读） */
export type SubtaskContext = {
  task: ScheduleTask
  demo: boolean
  /** 该子任务的设置值（未配置时为空对象，适配器自行回退） */
  settings: Record<string, unknown>
  /** 进度上报（executor 提供，写入 current 状态） */
  reportProgress: (
    patch: Partial<Pick<CurrentRun, 'subtask' | 'subtaskIndex' | 'processed' | 'total'>>,
  ) => void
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

/** music:// 目录列举（适配器共用的文件枚举；失败返回空数组） */
async function listFiles(dir: string): Promise<{ rel: string; name: string }[]> {
  try {
    const base = dir.startsWith('music://') ? dir.slice('music://'.length) : dir
    const items = await songloft.fs.readdir(`music://${base}`)
    return items
      .filter((it) => !it.isDir)
      .map((it) => ({ rel: base === '' ? it.name : `${base}/${it.name}`, name: it.name }))
  } catch {
    return []
  }
}

/* ---------- 复制文件 ---------- */

const copyAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  const files = await listFiles(ctx.task.directory)
  if (files.length === 0) {
    return { entries: [entry('info', 'copy', '目录内无可复制的文件，跳过')] }
  }
  entries.push(entry('info', 'copy', `待复制 ${files.length} 个文件`))
  ctx.reportProgress({ subtask: 'copy', processed: 0, total: files.length })

  if (ctx.demo) {
    return {
      entries: [
        ...entries,
        entry('info', 'copy', `演练模式：将复制 ${files.length} 个文件到目标目录`),
      ],
    }
  }

  let done = 0
  for (const file of files) {
    try {
      const buf = await songloft.fs.readFile(`music://${file.rel}`, { encoding: 'base64' })
      const target = `music://${ctx.task.directory}/.organized/${file.name}`
      await songloft.fs.writeFile(target, buf, { encoding: 'base64' })
    } catch {
      entries.push(entry('warn', 'copy', `复制失败：${file.name}（跳过）`))
    }
    done += 1
    ctx.reportProgress({ processed: done })
  }
  entries.push(entry('success', 'copy', `已复制 ${done}/${files.length} 个文件`))
  return { entries }
}

/* ---------- 文件整理（宿主 organize 薄封装） ---------- */

const organizeAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
  // 宿主 organize 按「已入库歌曲」为单位操作（id + target_path 相对 music_path），
  // 磁盘孤儿文件不在此列——它们要等刮削入库后才可被整理。
  const hostSongs = await songloft.songs.list({ limit: 10000 })
  const locals = hostSongs.filter((s) => s.type === 'local' && s.file_path)
  if (locals.length === 0) {
    return { entries: [entry('info', 'organize', '曲库内无本地歌曲，跳过')] }
  }
  entries.push(entry('info', 'organize', `待整理 ${locals.length} 首已入库歌曲`))
  ctx.reportProgress({ subtask: 'organize', processed: 0, total: locals.length })

  // P1 整理策略：专辑艺术家/专辑 两级目录（target_path 相对 music_path）
  const safeSeg = (value: string) => value.replace(/[/\\:*?"<>|]/g, '_').trim() || '未知'
  const items = locals.map((song) => ({
    id: song.id,
    target_path: `${safeSeg(song.artist || '未知艺术家')}/${safeSeg(song.album || '未知专辑')}/${song.file_path.split('/').pop() ?? 'unknown'}`,
  }))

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
      for (const p of preview.filter((p) => p.status === 'ok').slice(0, 10)) {
        entries.push(
          entry('info', 'organize', `${(p.old_path ?? '').split('/').pop()} → ${p.new_path}`),
        )
      }
      if (movable > 10) entries.push(entry('info', 'organize', `… 其余 ${movable - 10} 项省略`))
      for (const p of preview.filter((p) => p.status === 'conflict').slice(0, 5)) {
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
    let moved = 0
    let skipped = 0
    const errors: string[] = []
    for (const r of results) {
      if (r.status === 'ok') moved++
      else if (r.status === 'skip') skipped++
      else if (r.error) errors.push(`${r.id}: ${r.error}`)
    }
    entries.push(
      entry('success', 'organize', `整理完成：${moved} 移动，${skipped} 跳过（CUE/冲突）`),
    )
    for (const e of errors.slice(0, 5)) entries.push(entry('warn', 'organize', `错误：${e}`))
    ctx.reportProgress({ processed: results.length })
    return { entries }
  } catch (err) {
    return {
      entries: [
        entry('error', 'organize', `整理失败：${err instanceof Error ? err.message : String(err)}`),
      ],
      failed: true,
    }
  }
}

/* ---------- 其余子任务（P2/P3 实装，P1 记录跳过日志） ---------- */

function placeholderAdapter(type: SubtaskType, label: string): SubtaskAdapter {
  return async () => ({
    entries: [entry('info', type, `${label}将在后续版本实装，本次运行跳过`)],
  })
}

export const SUBTASK_ADAPTERS: Record<SubtaskType, SubtaskAdapter> = {
  copy: copyAdapter,
  organize: organizeAdapter,
  'split-cue': placeholderAdapter('split-cue', '切割CUE音轨'),
  voiceprint: placeholderAdapter('voiceprint', '声纹识别'),
  scrape: placeholderAdapter('scrape', '联网检索'),
  garbled: placeholderAdapter('garbled', '乱码修复'),
  'zh-convert': placeholderAdapter('zh-convert', '简繁转换'),
}
