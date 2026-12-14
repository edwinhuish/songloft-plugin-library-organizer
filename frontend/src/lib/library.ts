import type { FolderNode, Track } from '@/data/library'

/** 深度优先展开为数组 */
export function flattenFolders(node: FolderNode): FolderNode[] {
  return [node, ...(node.children ?? []).flatMap(flattenFolders)]
}

/** 该文件夹及其所有子孙文件夹的 id */
export function collectFolderIds(node: FolderNode): string[] {
  return flattenFolders(node).map((folder) => folder.id)
}

export function findFolder(root: FolderNode, id: string): FolderNode | null {
  if (root.id === id) return root
  for (const child of root.children ?? []) {
    const hit = findFolder(child, id)
    if (hit) return hit
  }
  return null
}

/** 选中文件夹集合（含子文件夹）下的全部曲目 */
export function tracksUnderFolders(
  root: FolderNode,
  allTracks: Track[],
  selectedFolderIds: string[],
): Track[] {
  if (selectedFolderIds.length === 0) return []
  const allowed = new Set<string>()
  for (const id of selectedFolderIds) {
    const folder = findFolder(root, id)
    if (folder) collectFolderIds(folder).forEach((fid) => allowed.add(fid))
  }
  return allTracks.filter((track) => allowed.has(track.folderId))
}

/** 一次遍历曲目按 folderId 聚合计数，供目录树 O(1) 查询每个文件夹的曲目数 */
export function buildTrackCountIndex(allTracks: Track[]): Map<string, number> {
  const byFolder = new Map<string, number>()
  for (const track of allTracks) {
    byFolder.set(track.folderId, (byFolder.get(track.folderId) ?? 0) + 1)
  }
  return byFolder
}

/** 用聚合计数索引查某文件夹（含子文件夹）下的曲目数量 */
export function countTracksFromIndex(folder: FolderNode, index: Map<string, number>): number {
  let total = 0
  for (const id of collectFolderIds(folder)) total += index.get(id) ?? 0
  return total
}

const SIZE_UNIT_TO_MB: Record<string, number> = {
  B: 1 / 1024 / 1024,
  KB: 1 / 1024,
  MB: 1,
  GB: 1024,
  TB: 1024 * 1024,
}

/** 「12.3 MB」这类展示串换算成 MB；后端暂未提供文件大小时（`--`）返回 null */
export function sizeToMegabytes(size: string): number | null {
  const match = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim())
  if (!match) return null
  const value = Number.parseFloat(match[1])
  const factor = SIZE_UNIT_TO_MB[match[2].toUpperCase()]
  return Number.isFinite(value) && factor ? value * factor : null
}

/**
 * 曲目总大小（MB）。后端 P0 不逐文件 stat，size 恒为 `--`，
 * 此时返回 null 让界面显示「—」而不是误导性的 0.0。
 */
export function sumTrackSizeMb(tracks: Track[]): number | null {
  let total = 0
  let known = 0
  for (const track of tracks) {
    const mb = sizeToMegabytes(track.size)
    if (mb === null) continue
    total += mb
    known += 1
  }
  return known === 0 ? null : total
}

/** 全部已知目录的完整路径，保持树的深度优先顺序 */
export function listFolderPaths(root: FolderNode): string[] {
  return flattenFolders(root).map((folder) => folder.path)
}

/**
 * 目录输入补全建议：**始终只列一层**，不展开更深的子孙目录。
 * - 输入落在某个已知目录之内（或正好等于它）→ 返回该目录**直接**子目录中匹配输入的那些；
 * - 输入不在已知目录之内（含空输入）→ 返回匹配到的最浅一层，作为下钻起点。
 * 末尾的 `/` 会被忽略，方便用户先敲斜杠再挑子目录。
 */
export function suggestDirectories(paths: string[], input: string): string[] {
  const query = normalizeQuery(input)
  const ancestor = deepestAncestor(paths, query)
  if (ancestor) return directChildren(paths, ancestor).filter((path) => path.startsWith(query))
  return shallowestContaining(paths, query)
}

/** 输入所在的最深层已知目录；输入在整棵树之外时返回 null */
function deepestAncestor(paths: string[], query: string): string | null {
  const hit = paths
    .filter((path) => path === query || query.startsWith(`${path}/`))
    .sort((a, b) => b.length - a.length)[0]
  return hit ?? null
}

/** 没有已知父目录时，退回匹配到的最浅一层，避免一次铺开整棵子树 */
function shallowestContaining(paths: string[], query: string): string[] {
  const matches = paths.filter((path) => path.startsWith(query))
  const depth = (path: string) => path.split('/').filter(Boolean).length
  const shallowest = Math.min(...matches.map(depth))
  return matches.filter((path) => depth(path) === shallowest)
}

/** 某目录的直接子目录，不含更深层级 */
function directChildren(paths: string[], dir: string): string[] {
  const prefix = dir.endsWith('/') ? dir : `${dir}/`
  return paths.filter((path) => {
    if (!path.startsWith(prefix)) return false
    return !path.slice(prefix.length).includes('/')
  })
}

/** 归一化后的输入是否正好等于某个已知目录（忽略末尾多余斜杠） */
export function isKnownDirectory(paths: string[], input: string): boolean {
  return paths.includes(normalizeQuery(input))
}

function normalizeQuery(input: string): string {
  const trimmed = input.trim()
  // 根路径 `/` 只保留一个斜杠，其余去掉尾部的斜杠
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed
}
