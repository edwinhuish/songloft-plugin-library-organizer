/* ============================================================
   洗版回收区（_washed）维护

   音乐洗版默认策略是把「劣版」移进音乐库根下的 _washed 目录（可恢复），
   只有用户主动确认后才真正清理。本模块提供：
   - scanWashed：统计 _washed 内文件数 / 子目录数 / 总字节数；
   - purgeWashed：递归删除 _washed 内的全部文件并移除空目录。

   所有删除都通过 removeMusicFile / removeEmptyMusicDir（fs guard 会拒绝
   音乐根之外的路径），且目标固定为 _washed，不会波及曲库其他位置。
   ============================================================ */

import { fsReadDir, fsStat, FsTimeoutError } from './fs-guard'
import {
  joinPath,
  removeEmptyMusicDir,
  removeMusicFile,
  resolveMusicRoot,
  toAbsolutePath,
} from './music-root'

/** 洗版回收目录名（位于音乐库根下） */
export const WASHED_DIR = '_washed'

function isNotFound(err: unknown): boolean {
  return err instanceof Error && /no such file|not exist|不存在|ENOENT/i.test(err.message)
}

/** music:// 相对路径（宿主按 music_path 解析，与根目录的绝对/相对形式无关） */
function uri(rel: string): string {
  return `music://${rel}`
}

export type WashedSummary = {
  /** _washed 目录是否存在 */
  exists: boolean
  /** 文件数量 */
  files: number
  /** 子目录数量（不含 _washed 自身） */
  dirs: number
  /** 文件总字节数 */
  bytes: number
}

async function countDir(rel: string, acc: WashedSummary): Promise<void> {
  let items: Awaited<ReturnType<typeof fsReadDir>> | null = null
  try {
    items = await fsReadDir(uri(rel))
  } catch (err) {
    if (err instanceof FsTimeoutError) throw err
    if (isNotFound(err)) return
    throw err
  }
  if (!items) return
  for (const item of items) {
    if (!item.name || item.name === '.' || item.name === '..') continue
    const childRel = joinPath(rel, item.name)
    if (item.isDir) {
      acc.dirs += 1
      await countDir(childRel, acc)
    } else {
      acc.files += 1
      try {
        const st = await fsStat(uri(childRel))
        if (st && typeof st.size === 'number') acc.bytes += st.size
      } catch (err) {
        if (err instanceof FsTimeoutError) throw err
        // 单个文件取不到大小不影响计数
      }
    }
  }
}

/** 统计 _washed 概况；不存在或未配置音乐根时返回空统计 */
export async function scanWashed(): Promise<WashedSummary> {
  const acc: WashedSummary = { exists: false, files: 0, dirs: 0, bytes: 0 }
  const rootAbs = await resolveMusicRoot()
  if (!rootAbs) return acc
  try {
    await fsReadDir(uri(WASHED_DIR))
    acc.exists = true
  } catch (err) {
    if (err instanceof FsTimeoutError) throw err
    if (isNotFound(err)) return acc
    throw err
  }
  await countDir(WASHED_DIR, acc)
  return acc
}

export type PurgeWashedResult = {
  removedFiles: number
  removedDirs: number
  failed: number
}

async function purgeDir(rel: string, rootAbs: string, result: PurgeWashedResult): Promise<void> {
  let items: Awaited<ReturnType<typeof fsReadDir>> | null = null
  try {
    items = await fsReadDir(uri(rel))
  } catch (err) {
    if (err instanceof FsTimeoutError) throw err
    if (!isNotFound(err)) result.failed += 1
    return
  }
  if (!items) return
  for (const item of items) {
    if (!item.name || item.name === '.' || item.name === '..') continue
    const childRel = joinPath(rel, item.name)
    const abs = toAbsolutePath(childRel, rootAbs)
    if (item.isDir) {
      await purgeDir(childRel, rootAbs, result)
      try {
        const r = await removeEmptyMusicDir(abs, rootAbs)
        if (r.status === 'removed') result.removedDirs += 1
        else if (r.status === 'failed') result.failed += 1
      } catch {
        result.failed += 1
      }
    } else {
      try {
        await removeMusicFile(abs, rootAbs)
        result.removedFiles += 1
      } catch {
        result.failed += 1
      }
    }
  }
}

/**
 * 清空 _washed：递归删除全部文件并移除空目录。
 * demo=true 时只统计将删除的数量，不写盘。返回实际（或演练）处理计数。
 */
export async function purgeWashed(opts: { demo?: boolean } = {}): Promise<PurgeWashedResult> {
  const rootAbs = await resolveMusicRoot()
  if (!rootAbs) throw new Error('宿主未配置音乐根目录，无法清空 _washed')
  if (opts.demo) {
    const s = await scanWashed()
    return { removedFiles: s.files, removedDirs: s.dirs, failed: 0 }
  }
  const result: PurgeWashedResult = { removedFiles: 0, removedDirs: 0, failed: 0 }
  await purgeDir(WASHED_DIR, rootAbs, result)
  // 兜底：清空后尝试移除空的 _washed 自身（不支持删目录时忽略）
  try {
    await removeEmptyMusicDir(toAbsolutePath(WASHED_DIR, rootAbs), rootAbs)
  } catch {
    // 删不了空目录不影响「清空文件」的语义
  }
  return result
}
