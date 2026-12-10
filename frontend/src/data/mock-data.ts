/* ============================================================
   演示数据（真实项目里由后端曲库扫描接口返回）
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
  /** 文件名疑似乱码 */
  garbled?: boolean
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
    garbled: true,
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
  },
]

/* ============================================================
   定时任务
   ============================================================ */

export type SubtaskType =
  | 'copy'
  | 'split-cue'
  | 'voiceprint'
  | 'scrape'
  | 'garbled'
  | 'zh-convert'
  | 'organize'

export type SubtaskMeta = {
  type: SubtaskType
  label: string
  description: string
}

export const SUBTASK_CATALOG: SubtaskMeta[] = [
  { type: 'copy', label: '复制文件', description: '按规则把匹配的文件复制到目标目录' },
  { type: 'split-cue', label: '切割CUE音轨', description: '按 .cue 索引把整轨文件拆成单曲' },
  { type: 'voiceprint', label: '声纹识别', description: '用声纹指纹比对，自动补全歌手与曲名' },
  { type: 'scrape', label: '元数据刮削', description: '从音乐数据库抓取封面、专辑、年份等信息' },
  { type: 'garbled', label: '乱码修复', description: '还原 GBK / Big5 被误识别为 UTF-8 的文件名' },
  { type: 'zh-convert', label: '简繁转换', description: '统一标签与文件名为简体或繁体' },
  { type: 'organize', label: '文件整理', description: '按「歌手/专辑/音轨」规则重命名并归类' },
]

export type ScheduleTask = {
  id: string
  name: string
  enabled: boolean
  directory: string
  /** 人类可读的执行周期 */
  cycle: string
  /** cron 表达式，便于展示细节 */
  cron: string
  subtasks: SubtaskType[]
  lastRun: string
}

export const CYCLE_OPTIONS = [
  { value: 'every-hour', label: '每小时整点', cron: '0 * * * *' },
  { value: 'daily-2', label: '每天 02:00', cron: '0 2 * * *' },
  { value: 'daily-4', label: '每天 04:00', cron: '0 4 * * *' },
  { value: 'weekly-mon', label: '每周一 03:00', cron: '0 3 * * 1' },
  { value: 'monthly-1', label: '每月 1 日 03:30', cron: '30 3 1 * *' },
] as const

export const initialTasks: ScheduleTask[] = [
  {
    id: 'task-1',
    name: '下载目录自动入库',
    enabled: true,
    directory: '/volume1/媒体库/音乐/待整理',
    cycle: '每天 02:00',
    cron: '0 2 * * *',
    subtasks: ['garbled', 'split-cue', 'scrape', 'organize'],
    lastRun: '今天 02:00 成功',
  },
  {
    id: 'task-2',
    name: '新专辑刮削与简繁统一',
    enabled: true,
    directory: '/volume1/媒体库/音乐/华语流行',
    cycle: '每周一 03:00',
    cron: '0 3 * * 1',
    subtasks: ['scrape', 'zh-convert', 'organize'],
    lastRun: '12-07 03:00 成功',
  },
  {
    id: 'task-3',
    name: 'NAS 备份到移动硬盘',
    enabled: false,
    directory: '/volume1/媒体库/音乐',
    cycle: '每月 1 日 03:30',
    cron: '30 3 1 * *',
    subtasks: ['copy'],
    lastRun: '11-01 03:30 失败',
  },
  {
    id: 'task-4',
    name: '现场录音声纹补全',
    enabled: true,
    directory: '/volume1/媒体库/音乐/古典音乐/影视原声',
    cycle: '每小时整点',
    cron: '0 * * * *',
    subtasks: ['voiceprint', 'scrape'],
    lastRun: '今天 21:00 成功',
  },
]

export function subtaskLabel(type: SubtaskType) {
  return SUBTASK_CATALOG.find((item) => item.type === type)?.label ?? type
}