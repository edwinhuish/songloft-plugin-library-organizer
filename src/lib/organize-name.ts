/* ============================================================
   文件整理命名：目录层级段名解析与目标文件名模板。
   纯函数模块——不依赖宿主能力，scripts/test-organize-name.cjs 直接加载回归。
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'
import { pathBasename } from './music-root'

/** 目录层级 / 文件名占位符 → 段名解析（英文键）。宿主 Song 无专辑艺术家/音轨号独立字段，按可得字段回退 */
export const ORGANIZE_LEVEL_RESOLVERS: Record<string, (song: Song) => string> = {
  albumartist: (song) => song.artist || '未知专辑艺术家',
  album: (song) => song.album || '未知专辑',
  artist: (song) => song.artist || '未知艺术家',
  year: (song) => (song.year > 0 ? String(song.year) : '未知年份'),
  format: (song) => {
    const ext = song.format || pathBasename(song.file_path).split('.').pop() || ''
    return ext.replace(/^\./, '').toUpperCase() || '未知格式'
  },
  track: (song) => {
    // 仅 CUE 切割出的曲目带 cue_track_index，普通曲目无法判断音轨号
    const track = song.cue_track_index
    return track && track > 0 ? String(track).padStart(2, '0') : '未知音轨'
  },
  title: (song) => song.title || '未知标题',
}

/** 历史中文键 → 英文键：解析与合成模板时统一归一到英文，旧数据无需迁移即可继续执行 */
export const ORGANIZE_KEY_ALIASES: Record<string, string> = {
  专辑艺术家: 'albumartist',
  专辑: 'album',
  艺术家: 'artist',
  年份: 'year',
  格式: 'format',
  音轨号: 'track',
  标题: 'title',
  原文件名: 'filename',
}

/** 英文键 → 中文标签（运行日志等展示用） */
export const ORGANIZE_KEY_LABELS: Record<string, string> = {
  albumartist: '专辑艺术家',
  album: '专辑',
  artist: '艺术家',
  year: '年份',
  format: '格式',
  track: '音轨号',
  title: '标题',
  filename: '原文件名',
}

/** 归一占位符键：历史中文别名 → 英文键；未识别的键原样返回 */
export function normalizeTemplateKey(key: string): string {
  return ORGANIZE_KEY_ALIASES[key] ?? key
}

/** 文件系统禁止字符（Windows 为主）统一替换为下划线；空段由调用方决定回退值 */
export function sanitizeSegment(value: string): string {
  return value.replace(/[/\\:*?"<>|]/g, '_').trim()
}

/** 整理路径模板占位符全集：目录层级解析键 + {filename}；与前端 lib/organize-template.ts 保持同一套键 */
export const ORGANIZE_TEMPLATE_KEYS: readonly string[] = [
  ...Object.keys(ORGANIZE_LEVEL_RESOLVERS),
  'filename',
]

/** 文件名占位符语法：`{title}` 等，键与目录层级选项一致；未识别的占位符整体移除 */
const FILE_NAME_PLACEHOLDER = /\{([^{}]+)\}/g

/** 按模板文本解析占位符：{filename} 还原为原始文件名；历史中文键归一后解析；未识别的占位符整体删除 */
export function resolveTemplateText(text: string, song: Song, originalName: string): string {
  return text.replace(FILE_NAME_PLACEHOLDER, (_, rawKey: string) => {
    const key = normalizeTemplateKey(rawKey)
    if (key === 'filename') return originalName
    const resolver = ORGANIZE_LEVEL_RESOLVERS[key]
    return resolver ? resolver(song) : ''
  })
}

/**
 * 旧版「根目录 / 目录层级 / 文件名」三字段合成单一 pathTemplate（读取旧数据时兜底）：
 * 根目录保留原值（库内绝对路径由执行端转相对），层级按位次拼占位符，
 * 文件名模板留空时用 {原文件名}（等价旧「保留原文件名」行为）。
 */
export function synthesizeOrganizeTemplate(legacy: Record<string, unknown>): string {
  const rootDir = typeof legacy.rootDir === 'string' ? legacy.rootDir.trim() : ''
  const levels = Array.isArray(legacy.levels)
    ? legacy.levels
        .filter((key): key is string => typeof key === 'string')
        .map((key) => ORGANIZE_KEY_ALIASES[key] ?? key)
        .filter((key) => key in ORGANIZE_LEVEL_RESOLVERS)
    : []
  if (levels.length === 0) levels.push('albumartist', 'album')
  const fileName = typeof legacy.fileName === 'string' ? legacy.fileName.trim() : ''
  // 文件名模板里的历史中文占位符键同样归一为英文键，保证合成结果整体为英文占位符
  const normalizedFileName = fileName.replace(
    /\{([^{}]+)\}/g,
    (_, key: string) => `{${normalizeTemplateKey(key)}}`,
  )
  return [rootDir, ...levels.map((key) => `{${key}}`), normalizedFileName || '{filename}']
    .filter(Boolean)
    .join('/')
}

/**
 * 按「文件名」模板解析目标文件名：
 * - 占位符复用目录层级的元数据键；未识别的占位符整体删除，不留花括号；
 * - 始终保留原扩展名——模板已自带同扩展名（不区分大小写）时不再追加；
 * - 模板留空或解析结果清洗后为空时保留原文件名（旧行为）。
 */
export function resolveOrganizeFileName(song: Song, pattern: string, originalName: string): string {
  const trimmed = pattern.trim()
  if (!trimmed) return originalName
  const dot = originalName.lastIndexOf('.')
  const ext = dot > 0 ? originalName.slice(dot) : ''
  const stem = sanitizeSegment(resolveTemplateText(trimmed, song, originalName))
  if (!stem) return originalName
  if (ext && stem.toLowerCase().endsWith(ext.toLowerCase())) return stem
  return ext ? `${stem}${ext}` : stem
}
