/* ============================================================
   music_path 推导：宿主无直接 API，从已入库歌曲的 file_path 前缀推导
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'

let cachedRoot: string | null = null

/**
 * 从 songs.list 抽样推导曲库根目录（music_path）。
 * 取多个 local 歌曲的目录前缀求最长公共目录，空曲库 / 全 remote 时返回 null。
 */
export async function resolveMusicRoot(): Promise<string | null> {
  if (cachedRoot) return cachedRoot
  const songs = await songloft.songs.list({ limit: 100 })
  const localPaths = songs
    .filter((s: Song) => s.type === 'local' && s.file_path && s.file_path.includes('/'))
    .map((s: Song) => s.file_path)
  if (localPaths.length === 0) return null

  // 按目录部分分组，取歌曲数最多的目录链
  const dirs = localPaths.map((p) => {
    const idx = p.lastIndexOf('/')
    return idx > 0 ? p.slice(0, idx) : p
  })

  // 两两求公共前缀目录，收敛到单一根
  let common = dirs[0]
  for (const dir of dirs.slice(1)) {
    common = commonPrefixDir(common, dir)
    if (common === '') break
  }
  if (common === '' || common === '/') return null
  cachedRoot = common
  return common
}

/** 两个绝对路径的最长公共目录前缀 */
function commonPrefixDir(a: string, b: string): string {
  const as = a.split('/')
  const bs = b.split('/')
  let i = 0
  while (i < as.length && i < bs.length && as[i] === bs[i]) i++
  // 至少保留根段；若第一段就不一致则无公共根
  if (i === 0) return ''
  return as.slice(0, i).join('/') || '/'
}

/** 清除缓存（文件整理等操作后路径结构变化时调用） */
export function invalidateMusicRoot(): void {
  cachedRoot = null
}
