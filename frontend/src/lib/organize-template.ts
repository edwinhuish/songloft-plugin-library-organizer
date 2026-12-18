/* ============================================================
   文件整理「整理路径」模板：校验、占位符解析与示例预览。
   纯函数模块——无 React 依赖；键与语义和后端 src/lib/organize-name.ts 保持一致，
   两处各自实现（前端不能跨端 import 后端模块），改动需同步。
   ============================================================ */

/** 模板占位符全集（英文键，与后端 ORGANIZE_TEMPLATE_KEYS 同键） */
export const ORGANIZE_TEMPLATE_KEYS = [
  'albumartist',
  'album',
  'artist',
  'year',
  'format',
  'track',
  'title',
  'filename',
] as const

export type OrganizeTemplateKey = (typeof ORGANIZE_TEMPLATE_KEYS)[number]

/** 历史中文键 → 英文键：校验、合成与预览时统一归一，旧数据模板仍可执行与编辑 */
export const ORGANIZE_KEY_ALIASES: Record<string, OrganizeTemplateKey> = {
  专辑艺术家: 'albumartist',
  专辑: 'album',
  艺术家: 'artist',
  年份: 'year',
  格式: 'format',
  音轨号: 'track',
  标题: 'title',
  原文件名: 'filename',
}

/** 示例预览用的样本元数据（值风格与后端解析回退一致：缺失字段有兜底文案） */
export const ORGANIZE_TEMPLATE_SAMPLE: Record<OrganizeTemplateKey, string> = {
  albumartist: '周杰伦',
  album: '范特西',
  artist: '周杰伦',
  year: '2001',
  format: 'FLAC',
  track: '03',
  title: '晴天',
  filename: 'Track03.flac',
}

/** 占位符语法：`{标题}` 等；花括号内不允许再嵌花括号 */
const PLACEHOLDER = /\{([^{}]+)\}/g

/** 文件系统禁止字符（Windows 为主）；/ 是目录分隔符不算非法 */
const ILLEGAL_CHARS = /[*?:<>|\\]/

/** 段名清洗：非法字符替换为下划线并去首尾空白（与后端 sanitizeSegment 同规则） */
function sanitizeSegment(value: string): string {
  return value.replace(/[/\\:*?"<>|]/g, '_').trim()
}

/**
 * 校验整理路径模板，返回错误文案；null 表示合法。
 * 规则：非空；花括号配对；无非法字符；无连续 /；不以 / 结尾（最后一段是文件名）；
 * 不用 . / .. 作目录段；占位符必须在 ORGANIZE_TEMPLATE_KEYS 内。
 */
export function validateOrganizeTemplate(template: string): string | null {
  const trimmed = template.trim()
  if (!trimmed) return '不能为空'
  const opens = (trimmed.match(/\{/g) ?? []).length
  const closes = (trimmed.match(/\}/g) ?? []).length
  if (opens !== closes) return '占位符花括号不配对'
  if (ILLEGAL_CHARS.test(trimmed)) return '含有非法字符 \\ : * ? " < > |'
  const body = trimmed.replace(/^\/+/, '')
  if (!body) return '模板末尾不能是 /，最后一段应为文件名'
  const segments = body.split('/')
  if (segments[segments.length - 1] === '') return '模板末尾不能是 /，最后一段应为文件名'
  if (segments.slice(0, -1).some((seg) => seg === '')) return '目录段中出现连续的 /（空目录段）'
  if (segments.some((seg) => seg === '.' || seg === '..')) return '不能使用 . 或 .. 作为目录段'
  const unknown: string[] = []
  for (const match of trimmed.matchAll(PLACEHOLDER)) {
    const key = ORGANIZE_KEY_ALIASES[match[1]] ?? match[1]
    if (
      !ORGANIZE_TEMPLATE_KEYS.includes(key as OrganizeTemplateKey) &&
      !unknown.includes(match[1])
    ) {
      unknown.push(match[1])
    }
  }
  if (unknown.length > 0) return `存在未识别的占位符 ${unknown.map((key) => `{${key}}`).join('、')}`
  return null
}

/**
 * 旧版「根目录 / 目录层级 / 文件名」三字段合成整理路径模板（读取旧数据兜底，与后端同规则）：
 * 根目录保留原值，层级按位次拼占位符，文件名模板留空时用 {原文件名}。
 */
export function synthesizeOrganizeTemplate(legacy: Record<string, unknown>): string {
  const rootDir = typeof legacy.rootDir === 'string' ? legacy.rootDir.trim() : ''
  const levels = Array.isArray(legacy.levels)
    ? legacy.levels
        .filter((key): key is string => typeof key === 'string')
        .map((key) => ORGANIZE_KEY_ALIASES[key] ?? key)
        .filter(
          (key) =>
            ORGANIZE_TEMPLATE_KEYS.includes(key as OrganizeTemplateKey) && key !== 'filename',
        )
    : []
  if (levels.length === 0) levels.push('albumartist', 'album')
  const fileName = typeof legacy.fileName === 'string' ? legacy.fileName.trim() : ''
  // 文件名模板里的历史中文占位符键同样归一为英文键，保证合成结果整体为英文占位符
  const normalizedFileName = fileName.replace(
    PLACEHOLDER,
    (_, key: string) => `{${ORGANIZE_KEY_ALIASES[key] ?? key}}`,
  )
  return [rootDir, ...levels.map((key) => `{${key}}`), normalizedFileName || '{filename}']
    .filter(Boolean)
    .join('/')
}

/** 归一模板占位符键：历史中文别名 → 英文键；未识别的占位符原样保留 */
export function normalizeOrganizeTemplateKeys(template: string): string {
  return template.replace(PLACEHOLDER, (_, key: string) => `{${ORGANIZE_KEY_ALIASES[key] ?? key}}`)
}

/**
 * 按样本元数据渲染模板示例（调用前须通过 validateOrganizeTemplate）：
 * 目录段逐段解析占位符、清洗非法字符、丢弃空段并合并相邻同值段；
 * 文件名段沿用后端 resolveOrganizeFileName 的扩展名规则（模板未带原扩展名时自动追加）。
 * 返回相对任务「执行目录」的示例路径（不含音乐库根前缀）。
 */
export function previewOrganizeTemplate(template: string): string {
  const body = template.trim().replace(/^\/+/, '')
  const segments = body.split('/')
  const dirSegments = segments.slice(0, -1)
  const namePattern = segments[segments.length - 1]
  const resolve = (key: string) => {
    const normalized = ORGANIZE_KEY_ALIASES[key] ?? key
    return ORGANIZE_TEMPLATE_KEYS.includes(normalized as OrganizeTemplateKey)
      ? ORGANIZE_TEMPLATE_SAMPLE[normalized as OrganizeTemplateKey]
      : ''
  }
  const dirs = dirSegments
    .map((seg) => sanitizeSegment(seg.replace(PLACEHOLDER, (_, key: string) => resolve(key))))
    .filter((seg) => seg !== '' && seg !== '.' && seg !== '..')
  const deduped = dirs.filter((seg, index) => index === 0 || seg !== dirs[index - 1])
  const originalName = ORGANIZE_TEMPLATE_SAMPLE['filename']
  const dot = originalName.lastIndexOf('.')
  const ext = dot > 0 ? originalName.slice(dot) : ''
  const stem = sanitizeSegment(namePattern.replace(PLACEHOLDER, (_, key: string) => resolve(key)))
  let filename = stem || originalName
  if (ext && !filename.toLowerCase().endsWith(ext.toLowerCase())) filename = `${filename}${ext}`
  return [...deduped, filename].join('/')
}
