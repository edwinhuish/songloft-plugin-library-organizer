/* ============================================================
   songs.organize 结果核对

   宿主正常路径会移动文件并更新数据库，但数据库失败后的回滚错误
   被宿主忽略，跨设备移动也可能留下副本。插件不能只凭调用未抛错
   就宣称全部成功。本模块统一计数并登记异常目录供定向扫描核对。
   ============================================================ */

import {
  joinPath,
  normalizePath,
  pathDirname,
  toAbsolutePath,
  toLibraryRelative,
} from './music-root'
import type { PendingSourceDeletion } from './storage'

export type OrganizeSongInput = {
  id: number
  file_path: string
  file_size?: number
  fingerprint?: string
  fingerprint_duration?: number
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

export type OrganizeTargetConflict = {
  id: number
  target_path: string
  existing_ids: number[]
  same_content: boolean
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

function sameContentSong(a: OrganizeSongInput, b: OrganizeSongInput): boolean {
  if (a.file_size && b.file_size && a.file_size !== b.file_size) return false
  if (a.fingerprint && b.fingerprint) {
    if (a.fingerprint !== b.fingerprint) return false
    if (
      a.fingerprint_duration &&
      b.fingerprint_duration &&
      Math.abs(a.fingerprint_duration - b.fingerprint_duration) > 30
    ) {
      return false
    }
    return true
  }
  return Boolean(a.file_size && a.file_size === b.file_size)
}

/** 目标已被其他歌曲记录占用时的核对结果；同内容指歌曲记录的大小与指纹一致 */
export function collectOrganizeTargetConflicts(
  requested: OrganizeRequestItem[],
  songsById: Map<number, OrganizeSongInput>,
  results: OrganizeHostResult[],
): OrganizeTargetConflict[] {
  const resultById = new Map<number, OrganizeHostResult>()
  for (const result of results) resultById.set(result.id, result)
  const songByTarget = new Map<string, OrganizeSongInput[]>()
  for (const song of songsById.values()) {
    const key = normalizePath(song.file_path)
    const bucket = songByTarget.get(key) ?? []
    bucket.push(song)
    songByTarget.set(key, bucket)
  }

  const conflicts: OrganizeTargetConflict[] = []
  for (const item of requested) {
    const result = resultById.get(item.id)
    if (!result || result.status === 'ok' || result.status === 'skip') continue
    if (!result.error || result.error.toLowerCase() !== 'target already exists') continue
    const requestSong = songsById.get(item.id)
    const target = normalizePath(item.target_path)
    if (!requestSong || !target) continue
    const existing = (songByTarget.get(target) ?? []).filter((song) => song.id !== item.id)
    if (existing.length === 0) continue
    const sameContent = existing.some((song) => sameContentSong(song, requestSong))
    conflicts.push({
      id: item.id,
      target_path: item.target_path,
      existing_ids: existing.map((song) => song.id),
      same_content: sameContent,
    })
  }
  return conflicts
}

/**
 * 核对用比较键：先把 music:// / 相对 / 绝对三种输入统一为同一形态
 * （能落到曲库根下就归一为「root + 相对路径」的绝对形态），再按文件系统
 * 语义决定是否折叠大小写——Windows（盘符路径）与 macOS（/Users 家目录，
 * 默认 APFS 不分大小写）折叠；Linux 保持精确比较，避免掩盖真实差异。
 * 相对路径且根不可判定时无法确定平台，按大小写敏感处理（宁可多核对）。
 */
function organizePathKey(path: string, rootAbs: string | null): string {
  const rel = toLibraryRelative(path, rootAbs)
  const trailing = /\/+$/
  const unified =
    rel !== null && rootAbs
      ? joinPath(normalizePath(rootAbs).replace(trailing, ''), rel)
      : (rel ?? normalizePath(path).replace(trailing, ''))
  const rootKey = rootAbs ? normalizePath(rootAbs).replace(trailing, '') : ''
  // Windows：盘符绝对路径大小写不敏感
  if (/^[A-Za-z]:\//.test(unified) || /^[A-Za-z]:\//.test(rootKey)) return unified.toLowerCase()
  // macOS：家目录在 /Users 下（Linux 家目录是 /home，不会误伤）
  if (/^\/Users\//.test(unified) || /^\/Users\//.test(rootKey)) return unified.toLowerCase()
  return unified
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
        if (organizePathKey(result.file_path, rootAbs) !== organizePathKey(expected, rootAbs)) {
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
