/* ============================================================
   演示数据（真实项目里由后端曲库扫描接口返回）
   ============================================================ */

import type { FolderNode, Track } from '@/data/library'
import { MOCK_ENABLED } from '@/lib/api'

/**
 * 未实装控件（如「音乐洗版」）的门控：
 * - mock 演示模式 → 启用控件，用演示数据走通交互；
 * - 生产 / 联调 dev server → 禁用并标注「未实装」。
 *
 * 常量而非函数：MOCK_ENABLED 本身可被 rollup 常量折叠，
 * 这里保持顶层字面量表达式让生产构建剔除 mock 分支引用。
 */
export const SHOW_UNIMPLEMENTED_AS_MOCK: boolean = MOCK_ENABLED

/** mock 演示模式下未实装控件的公共属性（启用），生产环境为禁用 + 未实装标注 */
const unimplemented = (hint?: string) =>
  SHOW_UNIMPLEMENTED_AS_MOCK
    ? { disabled: false, hint }
    : {
        disabled: true,
        hint: hint ? `${hint}（本版未实装）` : '本版未实装：整理只移动文件，不会删除重复文件',
      }

export const LIBRARY_ROOT = '/volume1/媒体库/音乐'

export const folderTree: FolderNode = {
  id: 'root',
  name: '音乐',
  path: LIBRARY_ROOT,
  children: [
    {
      id: 'c-pop',
      name: '华语流行',
      path: `${LIBRARY_ROOT}/华语流行`,
      children: [
        {
          id: 'eason',
          name: '陈奕迅 - 认了吧 (2007)',
          path: `${LIBRARY_ROOT}/华语流行/陈奕迅 - 认了吧 (2007)`,
        },
        {
          id: 'jay',
          name: '周杰伦 - 叶惠美 (2003)',
          path: `${LIBRARY_ROOT}/华语流行/周杰伦 - 叶惠美 (2003)`,
        },
      ],
    },
    {
      id: 'rock',
      name: '欧美摇滚',
      path: `${LIBRARY_ROOT}/欧美摇滚`,
      children: [
        {
          id: 'radiohead',
          name: 'Radiohead - OK Computer',
          path: `${LIBRARY_ROOT}/欧美摇滚/Radiohead - OK Computer`,
        },
        {
          id: 'coldplay',
          name: 'Coldplay - Parachutes',
          path: `${LIBRARY_ROOT}/欧美摇滚/Coldplay - Parachutes`,
        },
      ],
    },
    {
      id: 'classical',
      name: '古典音乐',
      path: `${LIBRARY_ROOT}/古典音乐`,
      children: [
        {
          id: 'bach',
          name: 'Bach - Cello Suites',
          path: `${LIBRARY_ROOT}/古典音乐/Bach - Cello Suites`,
        },
        {
          id: 'ost',
          name: '影视原声',
          path: `${LIBRARY_ROOT}/古典音乐/影视原声`,
          children: [
            {
              id: 'hisaishi',
              name: '久石让 - 千与千寻',
              path: `${LIBRARY_ROOT}/古典音乐/影视原声/久石让 - 千与千寻`,
            },
          ],
        },
      ],
    },
    {
      id: 'inbox',
      name: '待整理',
      path: `${LIBRARY_ROOT}/待整理`,
      children: [],
    },
    {
      id: 'cache',
      name: '临时缓存',
      path: `${LIBRARY_ROOT}/临时缓存`,
      children: [],
    },
  ],
}

/** t01–t15 模拟已入库歌曲（含宿主元数据）；t16–t19 模拟待整理目录里的未入库文件 */
export const tracks: Track[] = [
  {
    id: 't01',
    title: '富士山下',
    artist: '陈奕迅',
    album: '认了吧',
    format: 'FLAC',
    duration: '4:19',
    size: '31.2 MB',
    bitrate: '1411 kbps',
    folderId: 'eason',
    path: `${LIBRARY_ROOT}/华语流行/陈奕迅 - 认了吧 (2007)/01 富士山下.flac`,
    hostSongId: 101,
    addedAt: '2025-08-14T02:11:00.000Z',
    updatedAt: '2025-08-20T09:35:00.000Z',
    fileModifiedAt: '2025-08-14T02:05:00.000Z',
    year: 2007,
    genre: '流行',
    isrc: 'CNE040600287',
    lyricUrl: '/songs/101/lyrics.lrc',
    coverUrl:
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='%23647eff'/><stop offset='1' stop-color='%232b3ac7'/></linearGradient></defs><rect width='200' height='200' fill='url(%23g)'/><circle cx='158' cy='46' r='26' fill='white' opacity='0.14'/><text x='100' y='126' font-family='sans-serif' font-size='76' font-weight='600' fill='white' text-anchor='middle'>富</text></svg>",
  },
  {
    id: 't02',
    title: '好久不见',
    artist: '陈奕迅',
    album: '认了吧',
    format: 'FLAC',
    duration: '4:12',
    size: '28.7 MB',
    bitrate: '1411 kbps',
    folderId: 'eason',
    path: `${LIBRARY_ROOT}/华语流行/陈奕迅 - 认了吧 (2007)/02 好久不见.flac`,
    hostSongId: 102,
    addedAt: '2025-08-14T02:11:00.000Z',
    updatedAt: '2025-08-20T09:35:00.000Z',
    year: 2007,
    genre: '流行',
  },
  {
    id: 't03',
    title: '白玫瑰',
    artist: '陈奕迅',
    album: '认了吧',
    format: 'FLAC',
    duration: '4:05',
    size: '27.4 MB',
    bitrate: '1411 kbps',
    folderId: 'eason',
    path: `${LIBRARY_ROOT}/华语流行/陈奕迅 - 认了吧 (2007)/03 白玫瑰.flac`,
    hostSongId: 103,
    addedAt: '2025-08-14T02:12:00.000Z',
    updatedAt: '2025-11-02T15:08:00.000Z',
    year: 2007,
    genre: '流行',
    lyricUrl: '/songs/103/lyrics.lrc',
  },
  {
    id: 't04',
    title: '以父之名',
    artist: '周杰伦',
    album: '叶惠美',
    format: 'FLAC',
    duration: '5:42',
    size: '38.9 MB',
    bitrate: '1411 kbps',
    folderId: 'jay',
    path: `${LIBRARY_ROOT}/华语流行/周杰伦 - 叶惠美 (2003)/01 以父之名.flac`,
    hostSongId: 104,
    addedAt: '2025-09-06T11:40:00.000Z',
    updatedAt: '2025-09-06T11:40:00.000Z',
    year: 2003,
    genre: '国语流行',
    lyricRemoteUrl: 'https://music.163.com/lyric?id=185809',
    coverUrl:
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='%23403557'/><stop offset='1' stop-color='%23141022'/></linearGradient></defs><rect width='200' height='200' fill='url(%23g)'/><circle cx='44' cy='158' r='30' fill='white' opacity='0.1'/><text x='100' y='126' font-family='sans-serif' font-size='76' font-weight='600' fill='white' text-anchor='middle'>以</text></svg>",
  },
  {
    id: 't05',
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    format: 'FLAC',
    duration: '4:29',
    size: '30.1 MB',
    bitrate: '1411 kbps',
    folderId: 'jay',
    path: `${LIBRARY_ROOT}/华语流行/周杰伦 - 叶惠美 (2003)/02 晴天.flac`,
    hostSongId: 105,
    addedAt: '2025-09-06T11:40:00.000Z',
    updatedAt: '2025-09-06T11:40:00.000Z',
    year: 2003,
    genre: '国语流行',
    isrc: 'CNE040300452',
  },
  {
    id: 't06',
    title: '东风破',
    artist: '周杰伦',
    album: '叶惠美',
    format: 'FLAC',
    duration: '5:13',
    size: '35.6 MB',
    bitrate: '1411 kbps',
    folderId: 'jay',
    path: `${LIBRARY_ROOT}/华语流行/周杰伦 - 叶惠美 (2003)/03 东风破.flac`,
    hostSongId: 106,
    addedAt: '2025-09-06T11:41:00.000Z',
    updatedAt: '2025-09-06T11:41:00.000Z',
    year: 2003,
    genre: '国语流行',
  },
  {
    id: 't07',
    title: 'Paranoid Android',
    artist: 'Radiohead',
    album: 'OK Computer',
    format: 'FLAC',
    duration: '6:23',
    size: '43.8 MB',
    bitrate: '1058 kbps',
    folderId: 'radiohead',
    path: `${LIBRARY_ROOT}/欧美摇滚/Radiohead - OK Computer/03 Paranoid Android.flac`,
    hostSongId: 107,
    addedAt: '2025-06-21T18:03:00.000Z',
    updatedAt: '2025-06-21T18:03:00.000Z',
    year: 1997,
    genre: 'Alternative Rock',
  },
  {
    id: 't08',
    title: 'Karma Police',
    artist: 'Radiohead',
    album: 'OK Computer',
    format: 'MP3',
    duration: '4:21',
    size: '9.8 MB',
    bitrate: '320 kbps',
    folderId: 'radiohead',
    path: `${LIBRARY_ROOT}/欧美摇滚/Radiohead - OK Computer/06 Karma Police.mp3`,
    hostSongId: 108,
    addedAt: '2025-06-21T18:03:00.000Z',
    updatedAt: '2025-06-21T18:03:00.000Z',
    year: 1997,
  },
  {
    id: 't09',
    title: 'No Surprises',
    artist: 'Radiohead',
    album: 'OK Computer',
    format: 'MP3',
    duration: '3:49',
    size: '8.7 MB',
    bitrate: '320 kbps',
    folderId: 'radiohead',
    path: `${LIBRARY_ROOT}/欧美摇滚/Radiohead - OK Computer/10 No Surprises.mp3`,
    hostSongId: 109,
    addedAt: '2025-06-21T18:04:00.000Z',
    updatedAt: '2025-06-21T18:04:00.000Z',
  },
  {
    id: 't10',
    title: 'Yellow',
    artist: 'Coldplay',
    album: 'Parachutes',
    format: 'M4A',
    duration: '4:29',
    size: '10.2 MB',
    bitrate: '256 kbps',
    folderId: 'coldplay',
    path: `${LIBRARY_ROOT}/欧美摇滚/Coldplay - Parachutes/01 Yellow.m4a`,
    hostSongId: 110,
    addedAt: '2025-10-01T08:22:00.000Z',
    updatedAt: '2025-10-01T08:22:00.000Z',
    year: 2000,
    genre: 'Britpop',
    isVideo: true,
    isrc: 'GBCAA0001234',
  },
  {
    id: 't11',
    title: 'Trouble',
    artist: 'Coldplay',
    album: 'Parachutes',
    format: 'M4A',
    duration: '4:33',
    size: '10.4 MB',
    bitrate: '256 kbps',
    folderId: 'coldplay',
    path: `${LIBRARY_ROOT}/欧美摇滚/Coldplay - Parachutes/02 Trouble.m4a`,
    hostSongId: 111,
    addedAt: '2025-10-01T08:22:00.000Z',
    updatedAt: '2025-10-01T08:22:00.000Z',
    year: 2000,
    genre: 'Britpop',
  },
  {
    id: 't12',
    title: 'Suite No.1 in G major, BWV 1007',
    artist: 'J.S. Bach',
    album: 'Cello Suites',
    format: 'WAV',
    duration: '19:24',
    size: '196.8 MB',
    bitrate: '1411 kbps',
    folderId: 'bach',
    path: `${LIBRARY_ROOT}/古典音乐/Bach - Cello Suites/CD1/01 Suite No.1.wav`,
    hostSongId: 112,
    addedAt: '2025-03-09T07:15:00.000Z',
    updatedAt: '2025-03-09T07:15:00.000Z',
    fileModifiedAt: '2024-12-30T13:47:00.000Z',
    year: 1991,
    genre: 'Classical',
  },
  {
    id: 't13',
    title: 'Suite No.2 in D minor, BWV 1008',
    artist: 'J.S. Bach',
    album: 'Cello Suites',
    format: 'APE',
    duration: '21:37',
    size: '158.3 MB',
    bitrate: '958 kbps',
    folderId: 'bach',
    path: `${LIBRARY_ROOT}/古典音乐/Bach - Cello Suites/CD1/02 Suite No.2.ape`,
    hostSongId: 113,
    addedAt: '2025-03-09T07:16:00.000Z',
    updatedAt: '2025-03-09T07:16:00.000Z',
    year: 1991,
    genre: 'Classical',
  },
  {
    id: 't14',
    title: 'あの夏へ',
    artist: '久石让',
    album: '千与千寻 原声集',
    format: 'FLAC',
    duration: '3:58',
    size: '24.6 MB',
    bitrate: '1012 kbps',
    folderId: 'hisaishi',
    path: `${LIBRARY_ROOT}/古典音乐/影视原声/久石让 - 千与千寻/01 あの夏へ.flac`,
    hostSongId: 114,
    addedAt: '2025-05-30T21:47:00.000Z',
    updatedAt: '2025-05-30T21:47:00.000Z',
    year: 2001,
    genre: '原声带',
    coverUrl:
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='%2327a48f'/><stop offset='1' stop-color='%23126456'/></linearGradient></defs><rect width='200' height='200' fill='url(%23g)'/><circle cx='150' cy='150' r='34' fill='white' opacity='0.12'/><text x='100' y='126' font-family='sans-serif' font-size='76' font-weight='600' fill='white' text-anchor='middle'>夏</text></svg>",
  },
  {
    id: 't15',
    title: 'いつも何度でも',
    artist: '木村弓',
    album: '千与千寻 原声集',
    format: 'FLAC',
    duration: '3:36',
    size: '22.1 MB',
    bitrate: '1012 kbps',
    folderId: 'hisaishi',
    path: `${LIBRARY_ROOT}/古典音乐/影视原声/久石让 - 千与千寻/02 いつも何度でも.flac`,
    hostSongId: 115,
    addedAt: '2025-05-30T21:47:00.000Z',
    updatedAt: '2025-05-30T21:47:00.000Z',
    year: 2001,
    genre: '原声带',
  },
  {
    id: 't16',
    title: '02 - Track 02',
    artist: '未知艺术家',
    album: '未知专辑',
    format: 'FLAC',
    duration: '4:47',
    size: '33.5 MB',
    bitrate: '1411 kbps',
    folderId: 'inbox',
    path: `${LIBRARY_ROOT}/待整理/02 - Track 02.flac`,
    orphan: true,
  },
  {
    id: 't17',
    title: 'Ã¤Â¸Â­æ–‡æ­Œæ›²',
    artist: '未知艺术家',
    album: '未知专辑',
    format: 'MP3',
    duration: '3:52',
    size: '8.9 MB',
    bitrate: '320 kbps',
    folderId: 'inbox',
    path: `${LIBRARY_ROOT}/待整理/Ã¤Â¸Â­æ–‡æ­Œæ›².mp3`,
    orphan: true,
  },
  {
    id: 't18',
    title: '2019 红馆演唱会 现场录音',
    artist: '群星',
    album: 'Live 2019',
    format: 'CUE',
    duration: '72:18',
    size: '1.42 GB',
    bitrate: '1411 kbps',
    folderId: 'inbox',
    path: `${LIBRARY_ROOT}/待整理/2019 红馆演唱会.cue`,
    orphan: true,
  },
  {
    id: 't19',
    title: '04 - Track 04',
    artist: '未知艺术家',
    album: '未知专辑',
    format: 'MP3',
    duration: '3:31',
    size: '8.1 MB',
    bitrate: '320 kbps',
    folderId: 'inbox',
    path: `${LIBRARY_ROOT}/待整理/04 - Track 04.mp3`,
    orphan: true,
  },
]

/* ============================================================
   刮削任务
   ============================================================ */

export type SubtaskType =
  | 'copy'
  | 'split-cue'
  | 'voiceprint'
  | 'scrape'
  | 'garbled'
  | 'zh-convert'
  | 'organize'
  | 'index'
  | 'loudness'

export type SubtaskMeta = {
  type: SubtaskType
  label: string
  description: string
}

/** 目录顺序即新建任务时的默认执行顺序；实际顺序由用户在子任务设置里调整 */
export const SUBTASK_CATALOG: SubtaskMeta[] = [
  {
    type: 'garbled',
    label: '乱码修复',
    description: '还原 GBK / Big5 被误识别为 UTF-8 的文件名',
  },
  {
    type: 'zh-convert',
    label: '简繁转换',
    description: '统一标签与文件名为简体或繁体',
  },
  {
    type: 'split-cue',
    label: '切割CUE音轨',
    description: '按 .cue 索引把整轨文件拆成单曲',
  },
  {
    type: 'index',
    label: '同步曲库',
    description:
      '自动扫描本地存在但未录入宿主曲库的音乐文件并批量入库，确保后续子任务能处理全部本地文件',
  },
  {
    type: 'voiceprint',
    label: '声纹识别',
    description: '提取声纹指纹落库，用指纹匹配歌词与封面',
  },
  {
    type: 'scrape',
    label: '联网检索',
    description: '按曲名、歌手等标签到在线音乐数据库检索并匹配条目',
  },
  {
    type: 'copy',
    label: '复制文件',
    description: '按规则把匹配的文件复制到目标目录',
  },
  {
    type: 'organize',
    label: '文件整理',
    description: '按选定的目录层级把已入库歌曲归类移动到新目录',
  },
  {
    type: 'loudness',
    label: '音量均衡',
    description: '按目标响度归一化音量，避免不同曲目忽大忽小',
  },
]

/** 子任务的环节：名称右侧小标签用的纯展示元数据；检索 = 联网检索 + 声纹识别 */
export type SubtaskStage = '预处理' | '检索' | '整理'

/** type → 环节归属：按目录默认顺序划分（检索之前为预处理、之后为整理），与任务内实际位次无关 */
export const SUBTASK_STAGE: Record<SubtaskType, SubtaskStage> = {
  garbled: '预处理',
  'zh-convert': '预处理',
  'split-cue': '预处理',
  index: '预处理',
  scrape: '检索',
  voiceprint: '检索',
  copy: '整理',
  organize: '整理',
  loudness: '整理',
}

/** 保留用户设定的执行顺序，仅去重并丢弃未知类型；用于读取与保存前归一化 */
export function normalizeSubtasks(types: SubtaskType[]): SubtaskType[] {
  const known = new Set(SUBTASK_CATALOG.map((item) => item.type))
  return types.filter((type, index) => known.has(type) && types.indexOf(type) === index)
}

/**
 * 任务内全部子任务的位次：保留已有顺序、去重并丢弃未知类型，
 * 缺失的目录项按目录顺序补到末尾。位次连续覆盖全部子任务，不跳过未启用项。
 */
export function normalizeSubtaskOrder(order: SubtaskType[]): SubtaskType[] {
  const known = new Set(SUBTASK_CATALOG.map((item) => item.type))
  const kept = order.filter((type, index) => known.has(type) && order.indexOf(type) === index)
  const missing = SUBTASK_CATALOG.map((item) => item.type).filter((type) => !kept.includes(type))
  return [...kept, ...missing]
}

/** 实际执行顺序：全量位次中已启用的那部分 */
export function executionOrder(order: SubtaskType[], enabled: SubtaskType[]): SubtaskType[] {
  return order.filter((type) => enabled.includes(type))
}

/** 该方向上是否还有可交换的已启用子任务（中间的未启用项可跨越） */
export function canMoveSubtask(
  order: SubtaskType[],
  enabled: SubtaskType[],
  type: SubtaskType,
  offset: -1 | 1,
): boolean {
  const index = order.indexOf(type)
  if (index < 0 || !enabled.includes(type)) return false
  for (let i = index + offset; i >= 0 && i < order.length; i += offset) {
    if (enabled.includes(order[i])) return true
  }
  return false
}

/** 与相邻的已启用子任务交换位次；中间的未启用项保持原位 */
export function moveSubtask(
  order: SubtaskType[],
  enabled: SubtaskType[],
  type: SubtaskType,
  offset: -1 | 1,
): SubtaskType[] {
  if (!canMoveSubtask(order, enabled, type, offset)) return order
  const index = order.indexOf(type)
  let target = index + offset
  while (!enabled.includes(order[target])) target += offset
  const next = [...order]
  next[index] = order[target]
  next[target] = type
  return next
}

/** 拖拽排序：把 from 位次的子任务取出并插到 to 位次，其余项顺延 */
export function reorderSubtaskOrder(order: SubtaskType[], from: number, to: number): SubtaskType[] {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return order
  const next = [...order]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/* ------------------------------------------------------------
   子任务设置：字段 schema 驱动（设置项由 SUBTASK_SETTINGS 描述，
   值按子任务 type 分组存储在 ScheduleTask.subtaskSettings）
   ------------------------------------------------------------ */

/** 一条替换规则：查找内容 → 替换内容 */
export type ReplaceRule = { from: string; to: string }

/** 设置项的值类型；multiselect 用字符串数组，rules 用规则数组 */
export type SettingValue = string | number | boolean | string[] | ReplaceRule[]

/** 字段显隐条件：`key` 对应字段取到 `is` 时，本字段才渲染 */
export type FieldCondition = { key: string; is: string }

/** 各 kind 共有的属性；具体控件参数由下面的联合类型给出 */
type SettingFieldBase = {
  key: string
  label: string
  hint?: string
  /** 分组标题；相邻同组字段共用一个小节标题（如「音乐洗版」） */
  group?: string
  /** 显隐条件；不满足时整行不渲染，也不参与「分组总开关」判断 */
  showWhen?: FieldCondition
  /** 后端尚未实装：控件禁用并标注「未实装」，避免 UI 承诺不存在的行为 */
  disabled?: boolean
}

export type SettingField = SettingFieldBase &
  (
    | {
        kind: 'select'
        options: string[]
        /** 选项的补充说明，按 option 文案索引；仅用于下拉列表展示，不参与取值 */
        optionHints?: Record<string, string>
        /** 未配置时选中的选项，缺省取 options[0] */
        defaultValue?: string
      }
    | {
        kind: 'text'
        placeholder?: string
      }
    /** 目录路径输入：带已知目录补全下拉 */
    | {
        kind: 'directory'
        placeholder?: string
      }
    | {
        kind: 'number'
        min?: number
        max?: number
        /** 步进值；缺省 1，小数阈值类字段用它控制精度 */
        step?: number
        suffix?: string
        /** 未配置时的数值，缺省取 min（无 min 时取 0） */
        defaultValue?: number
      }
    /** 开关：未配置时取 defaultValue（缺省 false） */
    | {
        kind: 'switch'
        /** 作为分组总开关：渲染为分组标题行，关闭时组内其余字段不显示 */
        groupToggle?: boolean
        defaultValue?: boolean
      }
    /** 单选组：选项纵向排列，未配置时取 defaultValue（缺省 options[0]） */
    | {
        kind: 'radio'
        options: string[]
        /** 选项的补充说明，按 option 文案索引；显示在选项文案下方 */
        optionHints?: Record<string, string>
        defaultValue?: string
      }
    /** 多选下拉：含「全选」项，未配置时默认全选（可用 defaultValue 覆盖） */
    | {
        kind: 'multiselect'
        options: string[]
        /** 选项的补充说明，按 option 文案索引；在下拉列表里显示为副标题 */
        optionHints?: Record<string, string>
        defaultValue?: string[]
      }
    /** 开关组：每个选项独立 Switch，至少启用一项（最后一项关闭会被阻止） */
    | {
        kind: 'toggles'
        options: string[]
        /** 选项的补充说明，按 option 文案索引；显示在选项文案下方 */
        optionHints?: Record<string, string>
        /** 未配置时启用的选项集合，缺省只启用第一项 */
        defaultValue?: string[]
      }
    /** 目录层级：可增删的多行下拉，每行从 options 里选一项元数据，值按行序存放 */
    | {
        kind: 'levels'
        options: string[]
        defaultValue?: string[]
      }
    /** 替换规则：可增删的「查找内容 / 替换为」对，按行序依次执行 */
    | {
        kind: 'rules'
        /** 由哪个字段决定替换方式；该字段取值为「正则替换」时按正则校验 */
        modeKey: string
        /** 未配置时的规则行，缺省空数组 */
        defaultValue?: ReplaceRule[]
      }
  )

export type SubtaskSettingsMeta = SubtaskMeta & {
  /** 该子任务的设置项描述（空数组表示无可配置项） */
  fields: SettingField[]
}

export const SUBTASK_SETTINGS: Record<SubtaskType, SettingField[]> = {
  copy: [
    {
      kind: 'text',
      key: 'targetDir',
      label: '目标目录',
      hint: '填写绝对路径（如 /volume1/backup/music 或 D:\\Backup\\Music）；不能是音乐库内的相对路径',
      placeholder: '/volume1/backup/music',
    },
    {
      kind: 'select',
      key: 'onConflict',
      label: '同名文件',
      options: ['跳过', '覆盖', '重命名追加序号'],
      defaultValue: '跳过',
    },
    {
      kind: 'switch',
      key: 'preserveStructure',
      label: '保留目录结构',
      hint: '按源目录层级复制；关闭后所有文件放在目标目录，同名覆盖会被阻止',
      defaultValue: true,
    },
  ],
  'split-cue': [
    {
      kind: 'select',
      key: 'outputFormat',
      label: '输出格式',
      options: ['维持源格式', 'MP3', 'WAV', 'FLAC', 'WMA', 'OGG'],
    },
    { kind: 'number', key: 'fadeMs', label: '轨间淡入淡出', min: 0, max: 2000, suffix: 'ms' },
    {
      kind: 'switch',
      key: 'overwriteExisting',
      label: '覆盖已有同名音轨',
      hint: '默认关闭：已存在的音轨跳过；开启后 ffmpeg 将覆盖同名文件，请先确认已有备份',
      defaultValue: false,
    },
    {
      kind: 'switch',
      key: 'deleteSource',
      label: '新轨入库后删除整轨与 CUE',
      hint: '全部新轨被宿主扫描确认后才删；扫描失败或部分入库时保留源文件',
    },
  ],
  voiceprint: [
    {
      kind: 'select',
      key: 'scope',
      label: '处理歌曲',
      hint: '选择声纹识别的适用范围',
      options: ['兜底模式', '修正模式', '全面模式'],
      optionHints: {
        兜底模式: '仅处理缺失标题或标题乱码的音乐',
        修正模式: '仅处理标题、艺术家或专辑缺失/乱码的音乐',
        全面模式: '处理曲库内全部本地音乐',
      },
      defaultValue: '修正模式',
    },
    {
      kind: 'switch',
      key: 'writeBackCover',
      label: '命中后回写封面',
      hint: '匹配到封面时写入曲库，关闭后只记日志',
      defaultValue: true,
    },
    {
      kind: 'switch',
      key: 'acoustidLookup',
      label: 'AcoustID 反查歌名歌手',
      hint: '用指纹到 AcoustID 反查并回写标题、艺术家与专辑',
      defaultValue: true,
    },
    {
      kind: 'number',
      key: 'threshold',
      label: '匹配置信度阈值',
      hint: 'AcoustID 返回的相似度低于该值时不回写，避免写错元数据',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: 0.8,
    },
  ],
  scrape: [
    {
      kind: 'select',
      key: 'matchMode',
      label: '匹配模式',
      hint: '越严格对专辑名与音轨时长的容忍度越低',
      options: ['宽松模式', '标准模式', '严格模式'],
      optionHints: {
        宽松模式: '满足标题包含即可，但也优先选完全一致',
        标准模式: '三个指标必须为包含或完全一致，但也优先选完全一致',
        严格模式: '三个指标必须都为完全一致',
      },
      defaultValue: '标准模式',
    },
    {
      kind: 'multiselect',
      key: 'sources',
      label: '数据源',
      hint: '按顺序依次查询，命中即停止',
      options: [
        'QQ音乐',
        '网易云音乐',
        '酷狗音乐',
        '酷我音乐',
        '咪咕音乐',
        'iTunes',
        'Spotify',
        'MusicBrainz',
      ],
      defaultValue: ['QQ音乐', '网易云音乐', 'Spotify'],
    },
    {
      kind: 'multiselect',
      key: 'fields',
      label: '修改范围',
      hint: '只写入勾选的标签字段，未勾选的保持不变',
      options: [
        '标题',
        '艺术家',
        '专辑',
        '专辑艺术家',
        '专辑封面',
        '年份',
        '歌词',
        '歌词(LRC文件)',
        '光盘编号',
        '音轨号',
        '作曲家',
        '作词家',
        '语言',
      ],
      // 默认不写歌词文件：LRC 会覆盖用户已有的本地歌词，默认留给用户主动勾选
      defaultValue: [
        '标题',
        '艺术家',
        '专辑',
        '专辑艺术家',
        '专辑封面',
        '年份',
        '歌词',
        '光盘编号',
        '音轨号',
        '作曲家',
        '作词家',
        '语言',
      ],
    },
    {
      kind: 'switch',
      key: 'skipMatched',
      label: '跳过匹配',
      hint: '已有完整标签的曲目不再发起查询',
    },
    {
      kind: 'switch',
      key: 'sameDirAsAlbum',
      label: '同目录解释为同个专辑',
      hint: '把同一文件夹内的曲目视为一张专辑，整体检索匹配',
    },
  ],
  garbled: [
    {
      kind: 'select',
      key: 'encoding',
      label: '推测编码',
      // 自动检测放首位作默认：GBK/Big5 需要码表，本版未实装，选择后仅告警并按自动检测执行
      options: ['自动检测', 'GBK', 'Big5'],
      optionHints: {
        GBK: '本版未实装：插件无码表，选择后按自动检测执行并在日志提示',
        Big5: '本版未实装：插件无码表，选择后按自动检测执行并在日志提示',
      },
    },
    {
      kind: 'switch',
      key: 'renameFiles',
      label: '同时修复标签',
      hint: '开启后文件名与内嵌标签一起修；关闭仅还原文件名',
    },
  ],
  'zh-convert': [
    { kind: 'select', key: 'target', label: '目标写法', options: ['简体', '繁体'] },
    { kind: 'switch', key: 'includeTags', label: '包含内嵌标签', hint: '文件名始终参与转换' },
  ],
  organize: [
    {
      kind: 'directory',
      key: 'rootDir',
      label: '根目录',
      // 宿主 organize 只接受相对 music_path 的目标，因此仅支持音乐根内子目录
      hint: '整理后的文件落到该目录下；相对曲库根选择，留空表示音乐库根目录',
      placeholder: '留空表示音乐库根目录',
    },
    {
      kind: 'levels',
      key: 'levels',
      label: '目录层级',
      hint: '自上而下代表目录嵌套顺序，可增删；相邻重复段自动合并',
      options: ['专辑艺术家', '专辑', '艺术家', '年份', '格式', '音轨号', '标题'],
      defaultValue: ['专辑艺术家', '专辑'],
    },
    {
      kind: 'switch',
      key: 'songWash',
      label: '音乐洗版',
      group: '音乐洗版',
      groupToggle: true,
      defaultValue: false,
      ...unimplemented('整理时对同曲目的多个版本按规则择优保留'),
    },
    {
      kind: 'multiselect',
      key: 'formatPriority',
      label: '格式优先级',
      group: '音乐洗版',
      ...unimplemented('按优先顺序保留最优格式的版本'),
      options: [
        'FLAC',
        'WAV',
        'AIFF',
        'AIF',
        'APE',
        'M4A',
        'AAC',
        'MP3',
        'OGG',
        'OPUS',
        'TTA',
        'WMV',
        'DTS',
        'WMA',
        'DSF',
        'DFF',
      ],
      defaultValue: ['FLAC', 'WAV', 'AIFF', 'AIF', 'APE', 'M4A', 'AAC', 'MP3', 'OGG', 'OPUS'],
    },
    {
      kind: 'select',
      key: 'sizeRule',
      label: '文件大小规则',
      group: '音乐洗版',
      ...unimplemented(),
      options: ['删除较大文件', '删除较小文件', '不判断'],
      defaultValue: '删除较小文件',
    },
    {
      kind: 'select',
      key: 'bitrateRule',
      label: '比特率规则',
      group: '音乐洗版',
      ...unimplemented(),
      options: ['删除较大比特率', '删除较小比特率', '不判断'],
      defaultValue: '删除较小比特率',
    },
    {
      kind: 'select',
      key: 'sampleRule',
      label: '采样率/位深规则',
      group: '音乐洗版',
      ...unimplemented(),
      options: ['删除较大采样率', '删除较小采样率', '不判断'],
      defaultValue: '不判断',
    },
    {
      kind: 'select',
      key: 'nameRule',
      label: '文件名规则',
      group: '音乐洗版',
      ...unimplemented(),
      options: ['删除含有后缀名', '删除不含后缀名', '不判断'],
      defaultValue: '不判断',
    },
    {
      kind: 'select',
      key: 'deleteStrategy',
      label: '删除策略',
      group: '音乐洗版',
      ...unimplemented('被判定为劣版的重复文件如何处置'),
      options: ['删除', '移动'],
      defaultValue: '删除',
    },
  ],
  index: [
    {
      kind: 'toggles',
      key: 'actions',
      label: '同步动作',
      hint: '至少启用一项；两项都启用时宿主一次全库扫描即可同时完成入库与缺失记录清理',
      options: ['将未入库的文件入库', '删除物理路径文件缺失的曲库记录'],
      optionHints: {
        将未入库的文件入库: '扫描识别本地存在但未录入曲库的音乐文件，按所在目录请求宿主批量入库',
        删除物理路径文件缺失的曲库记录: '请求宿主全库扫描，自动清理物理文件已不存在的曲库记录',
      },
      defaultValue: ['将未入库的文件入库'],
    },
  ],
  loudness: [
    {
      kind: 'select',
      key: 'target',
      label: '目标响度',
      hint: '流媒体平台普遍使用 -14 LUFS',
      options: ['-14 LUFS', '-16 LUFS', '-23 LUFS（广播）'],
      defaultValue: '-14 LUFS',
    },
    {
      kind: 'number',
      key: 'peak',
      label: '峰值上限',
      min: -6,
      max: 0,
      suffix: 'dB',
    },
    {
      kind: 'switch',
      key: 'skipLossy',
      label: '跳过高压缩格式',
      hint: 'MP3 / OGG 二次增益会放大底噪',
    },
  ],
}

/** 子任务设置值的形状：type → 字段键值对 */
export type SubtaskSettings = Partial<Record<SubtaskType, Record<string, SettingValue>>>

/* ------------------------------------------------------------
   批量操作设置：曲库工作台底部操作栏点开抽屉时的表单 schema，
   按操作的 ActionKey 索引；没有配置项的操作不出现在这里
   ------------------------------------------------------------ */

export type BatchActionKey =
  | 'scrape'
  | 'voiceprint'
  | 'organize'
  | 'convert'
  | 'split'
  | 'replace'
  | 'index'
  | 'duplicate'
  | 'zh'
  | 'garbled'
  | 'loudness'
  | 'clean'

export const BATCH_ACTION_SETTINGS: Record<BatchActionKey, SettingField[]> = {
  scrape: SUBTASK_SETTINGS.scrape,
  voiceprint: SUBTASK_SETTINGS.voiceprint,
  organize: SUBTASK_SETTINGS.organize,
  split: SUBTASK_SETTINGS['split-cue'],
  zh: SUBTASK_SETTINGS['zh-convert'],
  garbled: SUBTASK_SETTINGS.garbled,
  convert: [
    {
      kind: 'select',
      key: 'format',
      label: '目标格式',
      hint: '无损之间转码不会二次损失，有损转无损只补容器',
      options: ['FLAC', 'ALAC', 'WAV', 'AIFF', 'MP3', 'AAC', 'OGG'],
      defaultValue: 'FLAC',
    },
    {
      kind: 'select',
      key: 'quality',
      label: '编码质量',
      hint: '仅对 MP3 / AAC / OGG 生效',
      options: ['最高（320 kbps）', '较高（256 kbps）', '标准（192 kbps）', '较小（128 kbps）'],
      defaultValue: '最高（320 kbps）',
    },
    {
      kind: 'switch',
      key: 'keepSource',
      label: '保留源文件',
      hint: '转换成功后不删除原文件；关闭则会在转码成功后删除源文件',
      defaultValue: true,
    },
    {
      kind: 'switch',
      key: 'preserveTags',
      label: '保留全部标签',
      hint: '封面、歌词与自定义字段一并写入',
      defaultValue: true,
    },
  ],
  replace: [
    {
      kind: 'radio',
      key: 'mode',
      label: '替换方式',
      options: ['全文替换', '正则替换'],
      optionHints: {
        全文替换: '按字面文本逐条替换，可区分大小写',
        正则替换: '查找内容按正则表达式解析，支持捕获组 $1',
      },
      defaultValue: '全文替换',
    },
    {
      kind: 'rules',
      key: 'rules',
      label: '替换规则',
      hint: '按顺序逐条执行，上一条的结果会作为下一条的输入',
      modeKey: 'mode',
    },
    {
      kind: 'switch',
      key: 'caseSensitive',
      label: '区分大小写',
      hint: '仅全文替换模式下生效',
      showWhen: { key: 'mode', is: '全文替换' },
    },
    {
      kind: 'multiselect',
      key: 'scope',
      label: '生效范围',
      hint: '勾选哪些字段参与替换',
      options: ['文件名', '标题', '艺术家', '专辑', '专辑艺术家', '歌词'],
      defaultValue: ['文件名', '标题'],
    },
  ],
  duplicate: [
    {
      kind: 'multiselect',
      key: 'mode',
      label: '比对方式',
      hint: '可同时启用多种方式，任意一种命中即视为重复',
      options: ['Hash校验', '文件名校验', '元数据对比', '声纹检查'],
      optionHints: {
        Hash校验: '基于文件内容哈希值检测完全相同的文件',
        文件名校验: '基于文件名相似度检测可能重复的文件',
        元数据对比: '基于音乐收藏中标题、艺术家、专辑等元数据识别重复文件',
        声纹检查: '通过音频特征识别重复文件，精度更高但速度相对较慢',
      },
      defaultValue: ['Hash校验', '文件名校验', '元数据对比', '声纹检查'],
    },
    {
      kind: 'number',
      key: 'similarity',
      label: '相似度阈值',
      hint: '超过阈值即视为同一首',
      min: 50,
      max: 100,
      suffix: '%',
      defaultValue: 80,
    },
  ],
  index: [
    {
      kind: 'toggles',
      key: 'actions',
      label: '同步动作',
      hint: '批量操作模式下固定为「将未入库的文件入库」：把选中音乐所在目录交给宿主扫描入库',
      options: ['将未入库的文件入库', '删除物理路径文件缺失的曲库记录'],
      optionHints: {
        将未入库的文件入库: '扫描选中曲目所在目录，识别未录入曲库的音乐文件并批量入库',
        删除物理路径文件缺失的曲库记录:
          '批量操作下不生效，仅定时任务的「同步曲库」子任务支持清理缺失记录',
      },
      defaultValue: ['将未入库的文件入库'],
    },
  ],
  loudness: SUBTASK_SETTINGS.loudness,
  clean: [
    {
      kind: 'text',
      key: 'excludedDirs',
      label: '排除目录',
      hint: '逗号分隔的目录名，命中的目录及其子目录不会被清理',
      placeholder: '比如：草稿箱, drafts',
    },
  ],
}

/** 单个子任务的运行开关 */
export type SubtaskRunFlags = {
  /** 出错即停止后续子任务 */
  stopOnError: boolean
  /** 演练模式：只预览结果，不写入磁盘 */
  demo: boolean
}

/** 各子任务的运行开关；未配置的子任务按全 false 处理 */
export type SubtaskFlags = Partial<Record<SubtaskType, SubtaskRunFlags>>

/** 间隔执行的单位 */
export type IntervalUnit = 'minute' | 'hour' | 'day'

/** 执行周期配置：五种类型各自带专属字段，由 lib/schedule.ts 负责校验与推算 */
export type ScheduleSpec =
  | { kind: 'interval'; every: number; unit: IntervalUnit }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; weekdays: number[]; time: string }
  | { kind: 'monthly'; days: number[]; time: string }
  | { kind: 'once'; datetime: string }

export type ScheduleTask = {
  id: string
  name: string
  enabled: boolean
  directory: string
  /** 执行周期配置；展示用的周期文案与 cron 由 lib/schedule.ts 派生 */
  schedule: ScheduleSpec
  /** 已启用的子任务，顺序即执行顺序（由 subtaskOrder 过滤得出） */
  subtasks: SubtaskType[]
  /** 全部子任务的位次，连续覆盖 9 项，未启用项也占位 */
  subtaskOrder: SubtaskType[]
  /** 各子任务的设置值，键为子任务 type；未配置的字段在 UI 中回退默认值 */
  subtaskSettings?: SubtaskSettings
  /** 各子任务的运行开关（出错停止 / 演练模式） */
  subtaskFlags?: SubtaskFlags
  lastRun: string
}

export const initialTasks: ScheduleTask[] = [
  {
    id: 'task-1',
    name: '下载目录自动入库',
    enabled: true,
    directory: '待整理',
    schedule: { kind: 'daily', time: '02:00' },
    subtasks: ['garbled', 'split-cue', 'scrape', 'organize'],
    subtaskOrder: [
      'garbled',
      'zh-convert',
      'split-cue',
      'voiceprint',
      'scrape',
      'copy',
      'organize',
      'index',
      'loudness',
    ],
    subtaskSettings: {
      garbled: { encoding: '自动检测', renameFiles: true },
      'split-cue': { outputFormat: 'FLAC', fadeMs: 120, deleteSource: false },
      scrape: {
        matchMode: '标准模式',
        sources: ['QQ音乐', '网易云音乐', 'MusicBrainz'],
        fields: ['标题', '艺术家', '专辑', '专辑封面', '年份', '音轨号'],
        skipMatched: true,
        sameDirAsAlbum: true,
      },
      organize: {
        rootDir: '',
        levels: ['专辑艺术家', '专辑'],
        formatPriority: ['FLAC', 'WAV', 'AIFF', 'APE', 'M4A', 'MP3', 'OGG'],
        sizeRule: '删除较小文件',
        bitrateRule: '删除较小比特率',
        sampleRule: '不判断',
        nameRule: '不判断',
        deleteStrategy: '删除',
      },
    },
    lastRun: '今天 02:00 成功',
  },
  {
    id: 'task-2',
    name: '新专辑匹配与简繁统一',
    enabled: true,
    directory: '华语流行',
    schedule: { kind: 'weekly', weekdays: [1, 4], time: '03:00' },
    subtasks: ['zh-convert', 'scrape', 'organize'],
    subtaskOrder: [
      'garbled',
      'zh-convert',
      'split-cue',
      'voiceprint',
      'scrape',
      'copy',
      'organize',
      'index',
      'loudness',
    ],
    subtaskSettings: {
      'zh-convert': { target: '简体', includeTags: true },
    },
    lastRun: '12-07 03:00 成功',
  },
  {
    id: 'task-3',
    name: 'NAS 备份到移动硬盘',
    enabled: false,
    directory: '',
    schedule: { kind: 'monthly', days: [1, 15], time: '03:30' },
    subtasks: ['copy'],
    subtaskOrder: [
      'garbled',
      'zh-convert',
      'split-cue',
      'voiceprint',
      'scrape',
      'copy',
      'organize',
      'index',
      'loudness',
    ],
    lastRun: '11-01 03:30 失败',
  },
  {
    id: 'task-4',
    name: '现场录音声纹补全',
    enabled: true,
    directory: '古典音乐/影视原声',
    schedule: { kind: 'interval', every: 1, unit: 'hour' },
    subtasks: ['voiceprint', 'scrape'],
    subtaskOrder: [
      'garbled',
      'zh-convert',
      'split-cue',
      'voiceprint',
      'scrape',
      'copy',
      'organize',
      'index',
      'loudness',
    ],
    subtaskSettings: {
      voiceprint: {
        scope: '兜底模式',
        writeBackCover: true,
        acoustidLookup: true,
        threshold: 0.85,
      },
    },
    lastRun: '今天 21:00 成功',
  },
]

export function subtaskLabel(type: SubtaskType) {
  return SUBTASK_CATALOG.find((item) => item.type === type)?.label ?? type
}

/** 运行日志的级别：决定行内图标与配色 */
export type RunLogLevel = 'info' | 'success' | 'warn' | 'error'

/** 一次运行的完整日志，即日志弹窗左侧列表里的一个「批次」 */
export type TaskRunLog = {
  /** 批次 id，用于在批次列表中定位 */
  id: string
  /** 开始时间，展示用 */
  startedAt: string
  /** 结束时间；仍在运行时为空 */
  finishedAt?: string
  duration: string
  status: 'success' | 'failed' | 'running'
  entries: RunLogEntry[]
}

export type RunLogEntry = {
  time: string
  level: RunLogLevel
  /** 产生该行的子任务；缺省表示调度层的记录 */
  subtask?: SubtaskType
  message: string
}

/** 各任务的运行日志，按开始时间倒序；数组里每一项是一次运行的批次 */
export const taskRunLogs: Record<string, TaskRunLog[]> = {
  'task-1': [
    {
      id: 'run-1-1',
      startedAt: '今天 02:00',
      finishedAt: '今天 02:03',
      duration: '3 分 02 秒',
      status: 'success',
      entries: [
        {
          time: '02:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/待整理',
        },
        {
          time: '02:00:01',
          level: 'info',
          subtask: 'garbled',
          message: '发现 128 个文件，其中 3 个文件名疑似乱码',
        },
        {
          time: '02:00:03',
          level: 'success',
          subtask: 'garbled',
          message: '已修复 3 个乱码文件名，跳过 1 个只读文件',
        },
        {
          time: '02:00:04',
          level: 'info',
          subtask: 'split-cue',
          message: '检测到 2 张带 CUE 的整轨专辑',
        },
        {
          time: '02:01:12',
          level: 'success',
          subtask: 'split-cue',
          message: '已按 CUE 切割出 24 首音轨，输出 FLAC',
        },
        { time: '02:01:13', level: 'info', subtask: 'scrape', message: '开始联网检索元数据' },
        {
          time: '02:01:48',
          level: 'warn',
          subtask: 'scrape',
          message: '「雨下一整晚」未匹配到专辑，保留原有标签',
        },
        {
          time: '02:02:10',
          level: 'success',
          subtask: 'scrape',
          message: '24 首曲目已匹配 23 首，写入封面 23 张',
        },
        {
          time: '02:02:11',
          level: 'info',
          subtask: 'organize',
          message: '按「专辑艺术家 / 专辑」层级归位',
        },
        {
          time: '02:02:29',
          level: 'success',
          subtask: 'organize',
          message: '已整理 23 首曲目，清理重复音轨 2 个',
        },
        { time: '02:03:02', level: 'success', message: '任务执行完成，耗时 3 分 02 秒' },
      ],
    },
    {
      id: 'run-1-2',
      startedAt: '12-10 02:00',
      finishedAt: '12-10 02:03',
      duration: '2 分 41 秒',
      status: 'success',
      entries: [
        {
          time: '02:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/待整理',
        },
        {
          time: '02:00:01',
          level: 'info',
          subtask: 'garbled',
          message: '发现 96 个文件，其中 2 个文件名疑似乱码',
        },
        {
          time: '02:00:02',
          level: 'success',
          subtask: 'garbled',
          message: '已修复 2 个乱码文件名',
        },
        {
          time: '02:00:03',
          level: 'info',
          subtask: 'split-cue',
          message: '未检测到带 CUE 的整轨专辑',
        },
        { time: '02:00:04', level: 'info', subtask: 'scrape', message: '开始联网检索元数据' },
        {
          time: '02:00:52',
          level: 'success',
          subtask: 'scrape',
          message: '已匹配 12 张专辑，写入封面 96 张',
        },
        {
          time: '02:01:31',
          level: 'warn',
          subtask: 'scrape',
          message: '「Malibu」缺少发行年份，已回填 1999',
        },
        {
          time: '02:01:32',
          level: 'info',
          subtask: 'organize',
          message: '按「专辑艺术家 / 专辑」层级归位',
        },
        { time: '02:02:41', level: 'success', subtask: 'organize', message: '已整理 96 首曲目' },
        { time: '02:02:41', level: 'success', message: '任务执行完成，耗时 2 分 41 秒' },
      ],
    },
    {
      id: 'run-1-3',
      startedAt: '12-09 02:00',
      finishedAt: '12-09 02:01',
      duration: '1 分 01 秒',
      status: 'failed',
      entries: [
        {
          time: '02:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/待整理',
        },
        {
          time: '02:00:02',
          level: 'info',
          subtask: 'garbled',
          message: '发现 41 个文件，文件名正常',
        },
        {
          time: '02:00:03',
          level: 'info',
          subtask: 'split-cue',
          message: '检测到 1 张带 CUE 的整轨专辑',
        },
        {
          time: '02:00:58',
          level: 'error',
          subtask: 'split-cue',
          message: 'CUE 第 12 行 INDEX 超出音轨长度，切割中止',
        },
        {
          time: '02:01:01',
          level: 'error',
          message: '任务执行失败（已开启「出错停止」），耗时 1 分 01 秒',
        },
      ],
    },
    {
      id: 'run-1-4',
      startedAt: '12-08 02:00',
      finishedAt: '12-08 02:02',
      duration: '1 分 52 秒',
      status: 'success',
      entries: [
        {
          time: '02:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/待整理',
        },
        {
          time: '02:00:01',
          level: 'info',
          subtask: 'garbled',
          message: '发现 63 个文件，未发现乱码',
        },
        {
          time: '02:00:02',
          level: 'info',
          subtask: 'split-cue',
          message: '未检测到带 CUE 的整轨专辑',
        },
        { time: '02:00:03', level: 'info', subtask: 'scrape', message: '开始联网检索元数据' },
        {
          time: '02:00:44',
          level: 'success',
          subtask: 'scrape',
          message: '已匹配 6 张专辑，写入封面 63 张',
        },
        {
          time: '02:01:52',
          level: 'success',
          subtask: 'organize',
          message: '已整理 63 首曲目，清理重复音轨 1 个',
        },
        { time: '02:01:52', level: 'success', message: '任务执行完成，耗时 1 分 52 秒' },
      ],
    },
  ],
  'task-2': [
    {
      id: 'run-2-1',
      startedAt: '12-07 03:00',
      finishedAt: '12-07 03:01',
      duration: '1 分 14 秒',
      status: 'success',
      entries: [
        {
          time: '03:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/华语流行',
        },
        {
          time: '03:00:02',
          level: 'info',
          subtask: 'zh-convert',
          message: '发现 46 个标签含繁体字段',
        },
        {
          time: '03:00:19',
          level: 'success',
          subtask: 'zh-convert',
          message: '已将 46 个标签与文件名转为简体',
        },
        { time: '03:00:20', level: 'info', subtask: 'scrape', message: '开始联网检索元数据' },
        { time: '03:00:58', level: 'success', subtask: 'scrape', message: '8 张专辑全部匹配成功' },
        {
          time: '03:01:14',
          level: 'success',
          subtask: 'organize',
          message: '已整理 8 张专辑到目标目录',
        },
        { time: '03:01:14', level: 'success', message: '任务执行完成，耗时 1 分 14 秒' },
      ],
    },
    {
      id: 'run-2-2',
      startedAt: '12-04 03:00',
      finishedAt: '12-04 03:00',
      duration: '58 秒',
      status: 'success',
      entries: [
        {
          time: '03:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/华语流行',
        },
        {
          time: '03:00:01',
          level: 'info',
          subtask: 'zh-convert',
          message: '发现 18 个标签含繁体字段',
        },
        {
          time: '03:00:12',
          level: 'success',
          subtask: 'zh-convert',
          message: '已将 18 个标签与文件名转为简体',
        },
        { time: '03:00:13', level: 'info', subtask: 'scrape', message: '开始联网检索元数据' },
        { time: '03:00:47', level: 'success', subtask: 'scrape', message: '3 张专辑全部匹配成功' },
        {
          time: '03:00:58',
          level: 'success',
          subtask: 'organize',
          message: '已整理 3 张专辑到目标目录',
        },
        { time: '03:00:58', level: 'success', message: '任务执行完成，耗时 58 秒' },
      ],
    },
    {
      id: 'run-2-3',
      startedAt: '11-30 03:00',
      finishedAt: '11-30 03:02',
      duration: '2 分 06 秒',
      status: 'failed',
      entries: [
        {
          time: '03:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/华语流行',
        },
        {
          time: '03:00:02',
          level: 'info',
          subtask: 'zh-convert',
          message: '发现 24 个标签含繁体字段',
        },
        {
          time: '03:00:15',
          level: 'success',
          subtask: 'zh-convert',
          message: '已将 24 个标签与文件名转为简体',
        },
        { time: '03:00:16', level: 'info', subtask: 'scrape', message: '开始联网检索元数据' },
        {
          time: '03:02:06',
          level: 'error',
          subtask: 'scrape',
          message: '全部数据源请求超时（QQ音乐 / 网易云音乐 / MusicBrainz）',
        },
        { time: '03:02:06', level: 'error', message: '任务执行失败，耗时 2 分 06 秒' },
      ],
    },
  ],
  'task-3': [
    {
      id: 'run-3-1',
      startedAt: '11-01 03:30',
      finishedAt: '11-01 03:34',
      duration: '4 分 51 秒',
      status: 'failed',
      entries: [
        { time: '03:30:00', level: 'info', message: '开始执行，扫描目录 /volume1/媒体库/音乐' },
        {
          time: '03:30:04',
          level: 'info',
          subtask: 'copy',
          message: '待复制文件 3 812 个，合计 148.6 GB',
        },
        {
          time: '03:34:12',
          level: 'error',
          subtask: 'copy',
          message: '目标目录 /mnt/usb/Music 空间不足，剩余 12.4 GB，需要 148.6 GB',
        },
        {
          time: '03:34:15',
          level: 'warn',
          subtask: 'copy',
          message: '已复制 214 个文件，因「出错停止」中止后续子任务',
        },
        { time: '03:34:51', level: 'error', message: '任务执行失败，耗时 4 分 51 秒' },
      ],
    },
    {
      id: 'run-3-2',
      startedAt: '10-15 03:30',
      finishedAt: '10-15 04:16',
      duration: '46 分 18 秒',
      status: 'success',
      entries: [
        { time: '03:30:00', level: 'info', message: '开始执行，扫描目录 /volume1/媒体库/音乐' },
        {
          time: '03:30:06',
          level: 'info',
          subtask: 'copy',
          message: '待复制文件 1 204 个，合计 46.2 GB',
        },
        {
          time: '04:16:18',
          level: 'success',
          subtask: 'copy',
          message: '已复制 1 204 个文件到 /mnt/usb/Music',
        },
        { time: '04:16:18', level: 'success', message: '任务执行完成，耗时 46 分 18 秒' },
      ],
    },
  ],
  'task-4': [
    {
      id: 'run-4-1',
      startedAt: '今天 21:00',
      duration: '正在执行',
      status: 'running',
      entries: [
        {
          time: '21:00:00',
          level: 'info',
          message: '开始执行，扫描目录 /volume1/媒体库/音乐/古典音乐/影视原声',
        },
        { time: '21:00:03', level: 'info', subtask: 'scrape', message: '发现 132 首待处理曲目' },
        {
          time: '21:00:47',
          level: 'success',
          subtask: 'scrape',
          message: '已匹配 118 首，写入封面 118 张',
        },
        {
          time: '21:00:48',
          level: 'info',
          subtask: 'voiceprint',
          message: '按「修正模式」筛出 14 首元数据缺失曲目，开始补齐声纹指纹',
        },
        {
          time: '21:01:26',
          level: 'success',
          subtask: 'voiceprint',
          message: '指纹 14/14 首，匹配到歌词或封面 11 首，回写封面 11 首',
        },
      ],
    },
  ],
}

/* ============================================================
   操作日志：曲库工作台与刮削任务页每一次人工操作 / 系统事件的记录
   ============================================================ */

/** 操作日志的来源模块 */
export type OperationSource = '曲库工作台' | '刮削任务' | '系统'

export type ActivityLogEntry = {
  id: string
  /** 展示用时间，按新到旧排列 */
  time: string
  level: RunLogLevel
  source: OperationSource
  /** 操作摘要 */
  message: string
  /** 操作对象明细，如涉及的目录或失败原因 */
  detail?: string
  runId?: string
  groupId?: string
  groupLabel?: string
  action?: string
  taskId?: string
  entries?: RunLogEntry[]
}

export const activityLogs: ActivityLogEntry[] = [
  {
    id: 'op-01',
    time: '今天 21:32',
    level: 'success',
    source: '曲库工作台',
    message: '批量刮削完成：已为 12 首曲目写入元数据与封面',
    detail: '选中「待整理」及其子文件夹 · 数据源 QQ音乐 → 网易云音乐',
  },
  {
    id: 'op-02',
    time: '今天 21:30',
    level: 'info',
    source: '曲库工作台',
    message: '发起批量刮削，共 12 首曲目',
    detail: '/volume1/媒体库/音乐/待整理',
  },
  {
    id: 'op-03',
    time: '今天 20:58',
    level: 'warn',
    source: '曲库工作台',
    message: '「雨下一整晚.flac」未移动：目标位置已存在同名文件',
    detail: '/volume1/媒体库/音乐/华语流行/周杰伦 - 叶惠美',
  },
  {
    id: 'op-04',
    time: '今天 20:11',
    level: 'success',
    source: '曲库工作台',
    message: '文件整理完成，23 首曲目按「专辑艺术家 / 专辑」归位',
    detail: '/volume1/媒体库/音乐/待整理 → /volume1/媒体库/音乐',
  },
  {
    id: 'op-05',
    time: '今天 18:47',
    level: 'info',
    source: '曲库工作台',
    message: '同步曲库（增量更新）',
    detail: '新增 12 首，更新 3 首，耗时 41 秒',
  },
  {
    id: 'op-06',
    time: '今天 17:02',
    level: 'success',
    source: '刮削任务',
    message: '手动触发「下载目录自动入库」',
  },
  {
    id: 'op-07',
    time: '今天 16:36',
    level: 'error',
    source: '刮削任务',
    message: '任务「NAS 备份到移动硬盘」执行失败',
    detail: '目标目录 /mnt/usb/Music 空间不足',
  },
  {
    id: 'op-08',
    time: '今天 15:20',
    level: 'success',
    source: '曲库工作台',
    message: '修复 3 个乱码文件名',
    detail: 'GBK → UTF-8',
  },
  {
    id: 'op-09',
    time: '昨天 23:41',
    level: 'info',
    source: '曲库工作台',
    message: '创建文件夹「Live 2019」',
    detail: '/volume1/媒体库/音乐/待整理/Live 2019',
  },
  {
    id: 'op-10',
    time: '昨天 22:15',
    level: 'success',
    source: '曲库工作台',
    message: '格式转换完成：5 首 MP3 → FLAC',
  },
  {
    id: 'op-11',
    time: '昨天 21:03',
    level: 'warn',
    source: '系统',
    message: '检测到插件新版本 0.2.0，可在「设置 → 关于」查看',
  },
  {
    id: 'op-12',
    time: '昨天 09:12',
    level: 'info',
    source: '系统',
    message: '曲库根目录扫描完成，共发现 19 首曲目',
    detail: '/volume1/媒体库/音乐',
  },
  {
    id: 'op-13',
    time: '12-09 14:26',
    level: 'success',
    source: '刮削任务',
    message: '任务「新专辑匹配与简繁统一」定时触发成功',
    detail: '每周一、周四 03:00',
  },
  {
    id: 'op-14',
    time: '12-09 14:02',
    level: 'info',
    source: '曲库工作台',
    message: '删除 2 个空文件夹',
    detail: '/volume1/媒体库/音乐/临时缓存',
  },
  {
    id: 'op-15',
    time: '12-08 10:11',
    level: 'error',
    source: '曲库工作台',
    message: 'CUE 解析失败：「2019 红馆演唱会.cue」第 12 行 INDEX 超出音轨长度',
  },
]

/* ============================================================
   设置页：检索源、版本号、通用默认值
   ============================================================ */

/** 关于页展示的版本号：插件版本与 plugin.json 一致，服务端版本对齐最低宿主要求 */
export const PLUGIN_VERSION = '0.1.0'
export const SERVER_VERSION = '1.3.0'
/** 宿主机上用于格式转换 / CUE 切割的 ffmpeg 版本 */
export const FFMPEG_VERSION = '6.1.2'

/** 网络检索源：全局可用的数据源清单，顺序即「联网检索」的查询顺序 */
export type ScrapeSource = {
  id: string
  name: string
  enabled: boolean
}

/** 网络检索源：免凭据源默认开启部分示例；需凭据的源默认停用（与后端 DEFAULT_SOURCES 对齐） */
export const SCRAPE_SOURCES: ScrapeSource[] = [
  { id: 'netease', name: '网易云音乐', enabled: true },
  { id: 'qq', name: 'QQ音乐', enabled: false },
  { id: 'kugou', name: '酷狗音乐', enabled: false },
  { id: 'kuwo', name: '酷我音乐', enabled: false },
  { id: 'migu', name: '咪咕音乐', enabled: false },
  { id: 'itunes', name: 'iTunes', enabled: false },
  { id: 'spotify', name: 'Spotify', enabled: false },
  { id: 'musicbrainz', name: 'MusicBrainz', enabled: false },
]

/** 通用设置的表单 schema：影响任务创建与日志记录的默认行为 */
export const GENERAL_SETTINGS: SettingField[] = [
  {
    kind: 'switch',
    key: 'registerLyricsProvider',
    label: '注册为宿主歌词提供者',
    hint: '宿主播放无歌词歌曲时，用已启用的检索源自动补歌词',
    defaultValue: true,
  },
  {
    kind: 'switch',
    key: 'registerCoversProvider',
    label: '注册为宿主封面提供者',
    hint: '宿主发现无封面歌曲时，用已启用的检索源自动补封面',
    defaultValue: true,
  },
  {
    kind: 'switch',
    key: 'demoByDefault',
    label: '新建任务默认开启演练模式',
    hint: '新建任务时，启用的子任务自动开启演练：只预览结果，不写入磁盘',
    defaultValue: false,
  },
  {
    kind: 'number',
    key: 'logRetention',
    label: '日志保留条数',
    hint: '每类日志超过该条数后，最早的记录会被丢弃',
    min: 100,
    max: 100000,
    suffix: '条',
    defaultValue: 2000,
  },
  {
    kind: 'number',
    key: 'scrapeTimeout',
    label: '单源检索超时',
    hint: '超过该时长未响应时跳过当前数据源；宿主 fetch 超时上限为 30 秒',
    min: 3,
    max: 30,
    suffix: '秒',
    defaultValue: 15,
  },
]
