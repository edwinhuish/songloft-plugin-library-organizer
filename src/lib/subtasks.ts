/* ============================================================
   子任务适配器：每个子任务一个纯函数，输入上下文、输出增量日志。
   全部实现必须小步 await——同 VM 单线程，长同步块会饿死轮询端点。
   ============================================================ */

import { repairGarbledText } from './garbled'
import { runScrapeSubtask } from './scrape-task'
import { getGeneralSettings, getSourceCredentials, getSources } from './storage'
import type { CurrentRun, RunLogEntry, ScheduleTask, SubtaskType } from './types'
import { convertZhText } from './zh-convert'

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

/* ---------- 其余子任务（P3 实装：split-cue / voiceprint 记录跳过日志） ---------- */

function placeholderAdapter(type: SubtaskType, label: string): SubtaskAdapter {
  return async () => ({
    entries: [entry('info', type, `${label}将在后续版本实装，本次运行跳过`)],
  })
}

/* ---------- 乱码修复（P2：双重编码还原 + organize 重命名） ---------- */

const garbledAdapter: SubtaskAdapter = async (ctx) => {
  const entries: RunLogEntry[] = []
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
  const hostSongs = await songloft.songs.list({ limit: 10000 })
  const locals = hostSongs.filter((s) => s.type === 'local' && s.file_path)
  if (locals.length === 0) {
    return { entries: [entry('info', 'garbled', '曲库内无本地歌曲，跳过')] }
  }

  // 逐首检查：文件名与标签双重编码还原
  const renameItems: { id: number; target_path: string; from: string }[] = []
  let tagFixed = 0
  let checked = 0
  ctx.reportProgress({ subtask: 'garbled', processed: 0, total: locals.length })

  for (const song of locals) {
    checked++
    const filename = song.file_path.split('/').pop() ?? ''
    const stem = filename.replace(/\.[^.]+$/, '')
    const repairedName = repairGarbledText(stem)
    const repairedTitle = repairGarbledText(song.title)
    const repairedArtist = repairGarbledText(song.artist)
    const repairedAlbum = repairGarbledText(song.album)

    if (repairedTitle || repairedArtist || repairedAlbum) tagFixed++
    if (repairedName) {
      const dir = song.file_path.slice(0, song.file_path.length - filename.length)
      const ext = filename.slice(stem.length)
      const relTarget = `${dir}${repairedName}${ext}`.replace(/^music:\/\//, '')
      renameItems.push({ id: song.id, target_path: relTarget, from: filename })
    }

    // 标签还原跟随「同时修复标签」开关（renameFiles 开关控制标签是否写入）
    if (!ctx.demo && renameEnabled && (repairedTitle || repairedArtist || repairedAlbum)) {
      try {
        await songloft.songs.update(song.id, {
          ...(repairedTitle ? { title: repairedTitle } : {}),
          ...(repairedArtist ? { artist: repairedArtist } : {}),
          ...(repairedAlbum ? { album: repairedAlbum } : {}),
        })
      } catch (err) {
        entries.push(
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
      for (const item of renameItems.slice(0, 10)) {
        entries.push(
          entry('info', 'garbled', `${item.from} → ${item.target_path.split('/').pop()}`),
        )
      }
      if (renameItems.length > 10) {
        entries.push(entry('info', 'garbled', `… 其余 ${renameItems.length - 10} 项省略`))
      }
    } else {
      try {
        const results = await songloft.songs.organize(
          renameItems.map((r) => ({ id: r.id, target_path: r.target_path })),
        )
        let renamed = 0
        let skipped = 0
        for (const r of results) {
          if (r.status === 'ok') renamed++
          else skipped++
        }
        entries.push(entry('success', 'garbled', `文件名还原：${renamed} 成功，${skipped} 跳过`))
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
  const target = ctx.settings.target === '繁体' ? '繁体' : '简体'
  const includeTags = ctx.settings.includeTags !== false
  const hostSongs = await songloft.songs.list({ limit: 10000 })
  const locals = hostSongs.filter((s) => s.type === 'local' && s.file_path)
  if (locals.length === 0) {
    return { entries: [entry('info', 'zh-convert', '曲库内无本地歌曲，跳过')] }
  }
  ctx.reportProgress({ subtask: 'zh-convert', processed: 0, total: locals.length })

  const renameItems: { id: number; target_path: string; from: string; to: string }[] = []
  let tagConverted = 0
  let checked = 0

  for (const song of locals) {
    checked++
    const filename = song.file_path.split('/').pop() ?? ''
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
      const relTarget = `${dir}${newName}${ext}`.replace(/^music:\/\//, '')
      renameItems.push({
        id: song.id,
        target_path: relTarget,
        from: filename,
        to: `${newName}${ext}`,
      })
    }

    if (!ctx.demo && tagsChanged) {
      try {
        await songloft.songs.update(song.id, {
          ...(title !== song.title ? { title } : {}),
          ...(artist !== song.artist ? { artist } : {}),
          ...(album !== song.album ? { album } : {}),
        })
      } catch (err) {
        entries.push(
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
      for (const item of renameItems.slice(0, 10)) {
        entries.push(entry('info', 'zh-convert', `${item.from} → ${item.to}`))
      }
      if (renameItems.length > 10) {
        entries.push(entry('info', 'zh-convert', `… 其余 ${renameItems.length - 10} 项省略`))
      }
      ctx.reportProgress({ processed: checked })
      return { entries }
    }
    try {
      const results = await songloft.songs.organize(
        renameItems.map((r) => ({ id: r.id, target_path: r.target_path })),
      )
      let renamed = 0
      let skipped = 0
      for (const r of results) {
        if (r.status === 'ok') renamed++
        else skipped++
      }
      entries.push(entry('success', 'zh-convert', `文件名转换：${renamed} 成功，${skipped} 跳过`))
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

const scrapeAdapter: SubtaskAdapter = async (ctx) => {
  const general = await getGeneralSettings()
  const timeoutMs = Math.round(general.scrapeTimeout * 1000)
  const [sources, credentials] = await Promise.all([getSources(), getSourceCredentials()])
  const enabledSourceNames = sources.filter((s) => s.enabled).map((s) => s.name)

  const hostSongs = await songloft.songs.list({ limit: 10000 })
  const locals = hostSongs.filter((s) => s.type === 'local' && s.file_path)
  const pending: { id: number; title: string; artist: string; album: string; duration: number }[] =
    locals.map((s) => ({
      id: s.id,
      title: s.title,
      artist: s.artist ?? '',
      album: s.album ?? '',
      duration: s.duration ?? 0,
    }))
  if (pending.length === 0) {
    return { entries: [entry('info', 'scrape', '曲库内无本地歌曲，跳过')] }
  }
  ctx.reportProgress({ subtask: 'scrape', processed: 0, total: pending.length })

  const outcome = await runScrapeSubtask(
    pending,
    ctx.settings,
    timeoutMs,
    ctx.demo,
    enabledSourceNames,
    credentials,
  )
  ctx.reportProgress({ processed: pending.length })
  return { entries: outcome.entries, failed: outcome.failed }
}

export const SUBTASK_ADAPTERS: Record<SubtaskType, SubtaskAdapter> = {
  copy: copyAdapter,
  organize: organizeAdapter,
  'split-cue': placeholderAdapter('split-cue', '切割CUE音轨'),
  voiceprint: placeholderAdapter('voiceprint', '声纹识别'),
  scrape: scrapeAdapter,
  garbled: garbledAdapter,
  'zh-convert': zhConvertAdapter,
}
