/* ============================================================
   曲库领域类型：前后端共用的数据形状

   与 src/lib/types.ts 的 FolderNode / LibraryTrack 一一对应，
   后端 `GET /api/library/tree`、`GET /api/library/tracks` 直接返回这些结构。
   ============================================================ */

export type AudioFormat = string

export type FolderNode = {
  id: string
  name: string
  /** 完整路径，用于计算「选中文件夹及其所有子文件夹」 */
  path: string
  /** 展开过一次（含确认无子目录）后为 true：无子目录的节点不再显示展开箭头 */
  expandedOnce?: boolean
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
  /** 宿主探测到的字节数（未入库或未知时省略） */
  sizeBytes?: number
  bitrate: string
  /** 所属叶子文件夹 id */
  folderId: string
  path: string
  /** 宿主歌曲 id（未入库文件为 null） */
  hostSongId?: number | null
  /** 封面地址：宿主端点路径（/api/v1/songs/{id}/cover?v=…）或第三方 CDN 绝对地址；无封面时省略 */
  coverUrl?: string
  /** 磁盘上存在但宿主曲库里没有 */
  orphan?: boolean
  /** 入库时间（宿主 added_at，ISO 字符串；未入库或老宿主缺省时省略） */
  addedAt?: string
  /** 元数据最近更新时间（宿主 updated_at） */
  updatedAt?: string
  /** 音频文件最后修改时间（宿主未探测时省略） */
  fileModifiedAt?: string
  /** 发行年份（未知时省略） */
  year?: number
  /** 流派（未知时省略） */
  genre?: string
  /** 是否含视频画面 */
  isVideo?: boolean
  /** ISRC 编码（宿主未记录时省略） */
  isrc?: string
  /** 本地歌词文件地址（宿主未关联时省略） */
  lyricUrl?: string
  /** 远程歌词地址（宿主未关联时省略） */
  lyricRemoteUrl?: string
}
