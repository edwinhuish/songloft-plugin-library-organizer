/* ============================================================
   曲库领域类型：前后端共用的数据形状

   与 src/lib/types.ts 的 FolderNode / LibraryTrack 一一对应，
   后端 `GET /api/library/tree`、`GET /api/library/tracks` 直接返回这些结构。
   ============================================================ */

export type AudioFormat = 'FLAC' | 'WAV' | 'APE' | 'MP3' | 'M4A' | 'CUE'

export type FolderNode = {
  id: string
  name: string
  /** 完整路径，用于计算「选中文件夹及其所有子文件夹」 */
  path: string
  children?: FolderNode[]
}

export type Track = {
  id: string
  title: string
  artist: string
  album: string
  format: AudioFormat
  duration: string
  size: string
  bitrate: string
  /** 所属叶子文件夹 id */
  folderId: string
  path: string
  /** 宿主歌曲 id（未入库文件为 null） */
  hostSongId?: number | null
  /** 文件名疑似乱码 */
  garbled?: boolean
  /** 磁盘上存在但宿主曲库里没有 */
  orphan?: boolean
}
