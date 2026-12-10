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
