/* ============================================================
   songs.organize 结果核对

   宿主正常路径会移动文件并更新数据库，但数据库失败后的回滚错误
   被宿主忽略，跨设备移动也可能留下副本。插件不能只凭调用未抛错
   就宣称全部成功。本模块统一计数并登记异常目录供定向扫描核对。
   ============================================================ */

import { normalizePath, pathDirname, toAbsolutePath } from './music-root'
import type { PendingSourceDeletion } from './storage'

export type OrganizeSongInput = {
  id: number
  file_path: string
}

export type OrganizeRequestItem = {
  id: number
  target_path: string
}

export type OrganizeHostResult = {
  id: number
  status: string
  file_path?: string
  error?: string
}

export type OrganizeSummary = {
  ok: number
  skipped: number
  failed: number
  errors: string[]
  /** 异常项涉及的源目录与目标目录，供宿主扫描核对实际状态 */
  verifyDirectories: string[]
  /** 保留给后续扩展；organize 不做延迟删源 */
  deferredDeletes: PendingSourceDeletion[]
}

/**
 * 核对返回的新路径。部分老宿主可能不返回 file_path，此时只按 status=ok；
 * 若返回了路径但与目标明显不一致，则按失败处理，避免错误计数。
 */
export function validateOrganizeResults(
  requested: OrganizeRequestItem[],
  songsById: Map<number, OrganizeSongInput>,
  results: OrganizeHostResult[],
  rootAbs: string | null,
): OrganizeSummary {
  const resultById = new Map<number, OrganizeHostResult>()
  for (const result of results) resultById.set(result.id, result)

  let ok = 0
  let skipped = 0
  let failed = 0
  const errors: string[] = []
  const verifyDirectories = new Set<string>()

  for (const item of requested) {
    const result = resultById.get(item.id)
    const song = songsById.get(item.id)
    if (!result) {
      failed++
      errors.push(`歌曲 ${item.id}：宿主未返回处理结果`)
      if (song?.file_path) verifyDirectories.add(pathDirname(song.file_path))
      continue
    }

    if (result.status === 'ok') {
      const expected = toAbsolutePath(item.target_path, rootAbs)
      if (result.file_path && expected) {
        const actual = normalizePath(result.file_path).replace(/\/+$/, '')
        const wanted = normalizePath(expected).replace(/\/+$/, '')
        if (actual.toLowerCase() !== wanted.toLowerCase()) {
          failed++
          errors.push(
            `歌曲 ${item.id}：宿主返回路径与目标不一致（${result.file_path} ≠ ${expected}）`,
          )
          if (song?.file_path) verifyDirectories.add(pathDirname(song.file_path))
          verifyDirectories.add(pathDirname(expected))
          continue
        }
      }
      ok++
      continue
    }

    if (result.status === 'skip') {
      skipped++
      continue
    }

    failed++
    const detail = result.error || result.status || '未知原因'
    errors.push(
      `歌曲 ${item.id}：${detail}（宿主可能已尝试回滚但未成功；已登记源/目标目录扫描，请核对歌曲路径与是否有重复记录）`,
    )
    // move file / update database 失败时，源和目标都可能存在副本或残留。
    if (song?.file_path) verifyDirectories.add(pathDirname(song.file_path))
    if (rootAbs) verifyDirectories.add(pathDirname(toAbsolutePath(item.target_path, rootAbs)))
  }

  return {
    ok,
    skipped,
    failed,
    errors,
    verifyDirectories: [...verifyDirectories].filter(Boolean),
    deferredDeletes: [],
  }
}
