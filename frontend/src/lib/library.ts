import { tracks } from '@/data/mock-data'
import type { FolderNode, Track } from '@/data/mock-data'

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
export function tracksUnderFolders(root: FolderNode, selectedFolderIds: string[]): Track[] {
  if (selectedFolderIds.length === 0) return []
  const allowed = new Set<string>()
  for (const id of selectedFolderIds) {
    const folder = findFolder(root, id)
    if (folder) collectFolderIds(folder).forEach((fid) => allowed.add(fid))
  }
  return tracks.filter((track) => allowed.has(track.folderId))
}

/** 某文件夹（含子文件夹）下的曲目数量 */
export function countTracks(folder: FolderNode): number {
  const ids = new Set(collectFolderIds(folder))
  return tracks.filter((track) => ids.has(track.folderId)).length
}

/** 该文件夹是否还有音乐（用于判断「清理文件夹」是否可用） */
export function isFolderEmpty(folder: FolderNode): boolean {
  return countTracks(folder) === 0
}

/** 全部已知目录的完整路径，保持树的深度优先顺序 */
export function listFolderPaths(root: FolderNode): string[] {
  return flattenFolders(root).map((folder) => folder.path)
}

/**
 * 目录输入补全建议：
 * - 输入恰好等于某个已知目录 → 返回该目录的**直接**子目录；
 * - 否则按前缀匹配所有目录（空输入等同空前缀，即全部目录）。
 * 末尾的 `/` 会被忽略，方便用户先敲斜杠再挑子目录。
 */
export function suggestDirectories(paths: string[], input: string): string[] {
  const query = normalizeQuery(input)
  if (!paths.includes(query)) {
    return paths.filter((path) => path.startsWith(query))
  }
  const prefix = `${query}/`
  return paths.filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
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
