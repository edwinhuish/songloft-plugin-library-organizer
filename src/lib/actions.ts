/* ============================================================
   批量操作运行器：曲库工作台选中曲目 → /api/actions 触发
   与任务执行器（executor.ts）共用子任务适配器，但互斥独立——
   批量操作走自己的队列，current 状态用 action- 前缀区分。
   ============================================================ */

import { logActivity } from './logger'
import { resolveMusicRoot } from './music-root'
import { genId } from './storage'
import { SUBTASK_ADAPTERS } from './subtasks'
import type { CurrentRun, RunLogEntry, ScheduleTask } from './types'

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
  index: '文件索引',
  loudness: '音量均衡',
}

/** /api/actions POST 请求体 */
export type RunActionRequest = {
  action: BatchActionKey
  /** 选中曲目的 music:// 相对路径清单 */
  trackPaths: string[]
  /** 演练模式（只记录将要做什么，不实际改文件） */
  demo?: boolean
  /** 本次操作参数（可选；缺省回退设置页存储的子任务参数） */
  params?: Record<string, unknown>
}

export type RunActionResponse = {
  ok: boolean
  /** 立即开始执行（false = 已在运行，拒绝并发） */
  started: boolean
  runId?: string
  message?: string
}

/** 批量操作当前运行状态（/api/actions/current 轮询） */
let actionCurrent: CurrentRun | null = null

export function getActionCurrentRun(): CurrentRun | null {
  return actionCurrent
}

let actionRunning = false

/** 触发批量操作。冲突（已有操作在跑）时返回 started=false */
export async function runBatchAction(req: RunActionRequest): Promise<RunActionResponse> {
  if (actionRunning || actionCurrent) {
    return { ok: false, started: false, message: '已有批量操作在执行，请等待完成' }
  }
  if (!Array.isArray(req.trackPaths) || req.trackPaths.length === 0) {
    return { ok: true, started: false, message: '未选择任何曲目' }
  }
  if (!(req.action in ACTION_LABELS)) {
    return { ok: true, started: false, message: `未知操作类型：${req.action}` }
  }

  const runId = genId('act')
  const startedAt = new Date()
  const trackPaths = new Set(req.trackPaths)
  const demo = req.demo ?? false
  const label = `${ACTION_LABELS[req.action]} · ${trackPaths.size} 首`

  actionCurrent = {
    taskId: `action-${req.action}`,
    runId,
    demo,
    trigger: 'manual',
    subtaskIndex: 0,
    subtask: null,
    processed: 0,
    total: 0,
    startedAt: startedAt.toISOString(),
    label,
    actionKey: req.action,
  }

  // 异步执行：路由立即返回 runId，前端轮询 /api/actions/current
  void executeAction(req, trackPaths, demo, runId, startedAt)
  return { ok: true, started: true, runId }
}

/** 逐曲目执行；结束时写操作日志。结构对齐 executor.executeTask 的日志形态 */
async function executeAction(
  req: RunActionRequest,
  trackPaths: Set<string>,
  demo: boolean,
  runId: string,
  startedAt: Date,
): Promise<void> {
  actionRunning = true
  const entries: RunLogEntry[] = []
  entries.push({
    time: startedAt.toISOString().slice(11, 19),
    level: 'info',
    message: `批量操作「${ACTION_LABELS[req.action]}」开始（${trackPaths.size} 首${demo ? '，演练' : ''}）`,
  })

  let failed = false
  try {
    const subtask = ACTION_TO_SUBTASK[req.action]
    if (subtask) {
      // 复用子任务适配器：构造与任务执行一致的上下文
      const adapter = SUBTASK_ADAPTERS[subtask]
      const fakeTask: ScheduleTask = {
        id: `action-${req.action}`,
        name: label(req.action, trackPaths.size),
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
          if (actionCurrent && actionCurrent.runId === runId) Object.assign(actionCurrent, patch)
        },
      })
      entries.push(...result.entries)
      if (result.failed) failed = true
    } else {
      // 四个独立操作（无子任务对应）
      const result = await runStandaloneAction(
        req.action,
        trackPaths,
        demo,
        runId,
        req.params ?? {},
      )
      entries.push(...result)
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

  actionCurrent = null
  actionRunning = false

  // 写入操作日志（日志页「操作日志」分区）
  try {
    await logActivity({
      level: failed ? 'error' : 'success',
      source: '曲库工作台',
      message: failed
        ? `批量操作失败：${ACTION_LABELS[req.action]}（${trackPaths.size} 首）`
        : `批量操作完成：${ACTION_LABELS[req.action]}（${trackPaths.size} 首）`,
      detail: entries.map((e) => `${e.time} ${e.message}`).join('\n'),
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

/** 将 music:// 相对路径转为绝对路径（rootAbs 缺失时抛错） */
async function toAbs(rel: string): Promise<string> {
  const rootAbs = await resolveMusicRoot()
  if (!rootAbs) throw new Error('宿主未配置音乐根目录')
  return `${rootAbs}/${rel.replace(/^music:\/\//, '')}`
}

/** 文件扩展名（小写） */
const extOf = (p: string): string => (p.includes('.') ? p.split('.').pop()!.toLowerCase() : '')

async function runStandaloneAction(
  action: BatchActionKey,
  trackPaths: Set<string>,
  demo: boolean,
  runId: string,
  params: Record<string, unknown>,
): Promise<RunLogEntry[]> {
  const entries: RunLogEntry[] = []
  const list = [...trackPaths]
  const total = list.length

  const progress = (processed: number) => {
    if (actionCurrent && actionCurrent.runId === runId) {
      actionCurrent.processed = processed
      actionCurrent.total = total
    }
  }

  switch (action) {
    /* 重复检查：按文件名去重 + 同名不同目录（不删除，只报告） */
    case 'duplicate': {
      progress(0)
      const byName = new Map<string, string[]>()
      for (const p of list) {
        const name = p.split('/').pop() ?? p
        const arr = byName.get(name) ?? []
        arr.push(p)
        byName.set(name, arr)
      }
      let dupGroups = 0
      for (const [name, paths] of byName) {
        if (paths.length > 1) {
          dupGroups++
          entries.push({
            time: new Date().toISOString().slice(11, 19),
            level: 'warn',
            message: `重复文件名：${name}（${paths.length} 处：${paths.join('、')}）`,
          })
        }
        progress(list.indexOf(paths[paths.length - 1]) + 1)
      }
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: dupGroups > 0 ? 'warn' : 'success',
        message:
          dupGroups > 0 ? `发现 ${dupGroups} 组同名文件，请人工确认后处理` : '未发现同名重复',
      })
      break
    }

    /* 清理文件夹：删除空目录（选中曲目所在目录，从浅到深） */
    case 'clean': {
      const dirs = new Set(
        list.map((p) =>
          p
            .replace(/^music:\/\//, '')
            .split('/')
            .slice(0, -1)
            .join('/'),
        ),
      )
      const sortedDirs = [...dirs].sort((a, b) => b.length - a.length) // 深目录先删
      progress(0)
      let removed = 0
      for (const dir of sortedDirs) {
        if (!dir) continue
        if (demo) {
          entries.push({
            time: new Date().toISOString().slice(11, 19),
            level: 'info',
            message: `演练：将检查并清理空目录 ${dir}`,
          })
          continue
        }
        // rmdir 只能删空目录，非空时自然失败——正好是想要的语义
        const rm = await songloft.command.exec('rmdir', [`music://${dir}`], { timeout: 10_000 })
        if (rm.exitCode === 0) {
          removed++
          entries.push({
            time: new Date().toISOString().slice(11, 19),
            level: 'info',
            message: `已删除空目录：${dir}`,
          })
        }
        progress(list.length - sortedDirs.indexOf(dir))
      }
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: removed > 0 ? 'success' : 'info',
        message: removed > 0 ? `清理完成：删除 ${removed} 个空目录` : '没有可清理的空目录',
      })
      break
    }

    /* 格式转换：ffmpeg 转码（保持元数据），输出到同目录 */
    case 'convert': {
      const targetFormat = typeof params.format === 'string' ? params.format.toUpperCase() : 'MP3'
      const bitrate = typeof params.bitrate === 'number' ? params.bitrate : 320
      const deleteSource = params.deleteSource === true
      progress(0)
      let converted = 0
      let skipped = 0
      for (let i = 0; i < list.length; i++) {
        const rel = list[i].replace(/^music:\/\//, '')
        const src = extOf(rel)
        if (src === targetFormat.toLowerCase()) {
          skipped++
          progress(i + 1)
          continue
        }
        const absIn = await toAbs(rel)
        const absOut = absIn.replace(/\.[^.]+$/, `.${targetFormat.toLowerCase()}`)
        const codec =
          targetFormat === 'MP3'
            ? ['-c:a', 'libmp3lame', '-b:a', `${bitrate}k`]
            : targetFormat === 'FLAC'
              ? ['-c:a', 'flac']
              : targetFormat === 'OGG'
                ? ['-c:a', 'libvorbis', '-q:a', '5']
                : ['-c:a', 'pcm_s16le']
        if (demo) {
          entries.push({
            time: new Date().toISOString().slice(11, 19),
            level: 'info',
            message: `演练：将转换 ${rel.split('/').pop()} → ${targetFormat}`,
          })
        } else {
          const run = await songloft.command.exec(
            'ffmpeg',
            ['-hide_banner', '-nostats', '-y', '-i', absIn, ...codec, '-map_metadata', '0', absOut],
            { timeout: 300_000 },
          )
          if (run.exitCode === 0) {
            converted++
            if (deleteSource) await songloft.command.exec('rm', ['-f', absIn], { timeout: 10_000 })
          } else {
            entries.push({
              time: new Date().toISOString().slice(11, 19),
              level: 'error',
              message: `转换失败：${rel.split('/').pop()}（${run.stderr.trim().split('\n').slice(-1)[0]?.slice(0, 160)}）`,
            })
          }
        }
        progress(i + 1)
      }
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: 'success',
        message: demo
          ? `演练完成：${total} 首中 ${total - skipped} 首可转换`
          : `转换完成：${converted} 已转，${skipped} 已是目标格式跳过`,
      })
      break
    }

    /* 替换文本：文件名/标签查找替换（正则可选） */
    case 'replace': {
      const find = typeof params.find === 'string' ? params.find : ''
      const replaceWith = typeof params.replace === 'string' ? params.replace : ''
      const useRegex = params.useRegex === true
      const scope =
        params.scope === 'tags' ? 'tags' : params.scope === 'filename' ? 'filename' : 'all'
      if (!find) {
        entries.push({
          time: new Date().toISOString().slice(11, 19),
          level: 'error',
          message: '替换文本为空，未执行',
        })
        break
      }
      progress(0)
      let renamed = 0
      let tagUpdated = 0
      const regex = useRegex ? new RegExp(find, 'g') : null
      const applyReplace = (s: string): string =>
        regex ? s.replace(regex, replaceWith) : s.split(find).join(replaceWith)

      const hostSongs = await songloft.songs.list({ limit: 10000 })
      const byPath = new Map(
        hostSongs.filter((s) => s.type === 'local').map((s) => [s.file_path, s]),
      )
      for (let i = 0; i < list.length; i++) {
        const rel = list[i]
        const song = byPath.get(rel)
        if (!song) {
          progress(i + 1)
          continue
        }
        // 文件名替换
        if (scope !== 'tags') {
          const filename = rel.split('/').pop() ?? ''
          const stem = filename.replace(/\.[^.]+$/, '')
          const newStem = applyReplace(stem)
          if (newStem !== stem) {
            const ext = filename.slice(stem.length)
            const dir = rel.slice(0, rel.length - filename.length)
            const newRel = `${dir}${newStem}${ext}`
            if (demo) {
              entries.push({
                time: new Date().toISOString().slice(11, 19),
                level: 'info',
                message: `演练：重命名 ${filename} → ${newStem}${ext}`,
              })
              renamed++
            } else {
              const mv = await songloft.command.exec(
                'mv',
                [await toAbs(rel), await toAbs(newRel)],
                { timeout: 10_000 },
              )
              if (mv.exitCode === 0) {
                renamed++
                // SDK 的 songs.update 不支持改 file_path；宿主下次目录同步/重新扫描时会跟上新路径
                entries.push({
                  time: new Date().toISOString().slice(11, 19),
                  level: 'info',
                  message: `已重命名（宿主路径需下次扫描同步）：${filename} → ${newStem}${ext}`,
                })
              }
            }
          }
        }
        // 标签替换
        if (scope !== 'filename') {
          const patch: Record<string, string> = {}
          const t = applyReplace(song.title)
          const a = applyReplace(song.artist)
          const al = applyReplace(song.album)
          if (t !== song.title) patch.title = t
          if (a !== song.artist) patch.artist = a
          if (al !== song.album) patch.album = al
          if (Object.keys(patch).length > 0) {
            if (demo) {
              entries.push({
                time: new Date().toISOString().slice(11, 19),
                level: 'info',
                message: `演练：更新标签 ${JSON.stringify(patch)}`,
              })
              tagUpdated++
            } else {
              try {
                await songloft.songs.update(song.id, patch)
                tagUpdated++
              } catch (err) {
                entries.push({
                  time: new Date().toISOString().slice(11, 19),
                  level: 'error',
                  message: `标签更新失败：${err instanceof Error ? err.message : String(err)}`,
                })
              }
            }
          }
        }
        progress(i + 1)
      }
      entries.push({
        time: new Date().toISOString().slice(11, 19),
        level: 'success',
        message: `替换完成：${renamed} 处文件名，${tagUpdated} 处标签`,
      })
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
