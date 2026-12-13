/* ============================================================
   宿主扫描配置读取：music_path 的排除目录/排除路径

   宿主自身的曲库扫描会跳过 music_path 配置里的 exclude_dirs /
   exclude_paths（@eaDir、#recycle、downloads 等）。插件此前只写死了
   attachments 与 .@#local，其余排除目录仍会被递归遍历，既慢又会把
   宿主的回收站/缩略图目录当成用户曲库展示出来。

   这里通过宿主主 API GET /api/v1/configs/music_path 读取同一份配置，
   失败时静默回退（老宿主没有该路由 / 无权限），不影响正常扫描。
   ============================================================ */

/** 排除规则缓存：宿主配置改动不频繁，避免每次 readdir 都打一次宿主 API */
const CONFIG_TTL_MS = 5 * 60 * 1000

type HostMusicPathConfig = {
  path?: string
  exclude_dirs?: unknown
  exclude_paths?: unknown
}

export type HostScanExcludes = {
  /** 目录名黑名单，任意层级命中即跳过（宿主的 exclude_dirs 语义） */
  dirNames: Set<string>
  /** 相对音乐根的路径前缀（宿主的 exclude_paths 语义） */
  relPaths: string[]
}

/** 缓存 Promise 而非结果：并发 readdir 时只发一次宿主请求 */
let cache: { at: number; promise: Promise<HostScanExcludes> } | null = null

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
}

/** 排除路径统一成相对音乐根的路径：去掉 music:// 前缀，再剥掉音乐根目录名 */
function toRelative(raw: string, rootNames: string[]): string {
  let rel = raw.trim().replace(/^\/+/, '')
  if (rel.startsWith('music://')) rel = rel.slice('music://'.length)
  // 宿主配置写成 "music/downloads" 这种「根目录名 + 子路径」的形式。
  // 根目录名可能是配置里的 path（music），也可能是绝对路径的末段，两者都尝试。
  for (const name of rootNames) {
    if (name && rel.startsWith(`${name}/`)) {
      rel = rel.slice(name.length + 1)
      break
    }
  }
  return rel.replace(/^\/+|\/+$/g, '')
}

/** 可能出现在排除路径前缀里的音乐根目录名 */
function rootNameCandidates(configPath: unknown, musicRoot: string | null): string[] {
  const names: string[] = []
  if (typeof configPath === 'string' && configPath.trim() !== '') {
    names.push(configPath.trim().replace(/^\/+|\/+$/g, ''))
  }
  if (musicRoot) {
    const tail = musicRoot.replace(/\/+$/, '').split('/').pop()
    if (tail) names.push(tail)
  }
  return names
}

async function fetchHostScanExcludes(musicRoot: string | null): Promise<HostScanExcludes> {
  const value: HostScanExcludes = { dirNames: new Set(), relPaths: [] }
  try {
    const [token, host] = await Promise.all([
      songloft.plugin.getToken(),
      songloft.plugin.getHostUrl(),
    ])
    const res = await fetch(`${host}/api/v1/configs/music_path`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return value
    const body = (await res.json()) as HostMusicPathConfig | { value?: HostMusicPathConfig }
    // 宿主可能直接返回配置对象，也可能包一层 { key, value }
    const config = (body as { value?: HostMusicPathConfig }).value ?? (body as HostMusicPathConfig)
    for (const name of toStringList(config.exclude_dirs)) value.dirNames.add(name)
    const rootNames = rootNameCandidates(config.path, musicRoot)
    for (const raw of toStringList(config.exclude_paths)) {
      const rel = toRelative(raw, rootNames)
      if (rel) value.relPaths.push(rel)
    }
  } catch {
    // 读取失败按「无额外排除」处理：宁可多扫一点，也不要漏掉用户曲库
  }
  return value
}

export function getHostScanExcludes(musicRoot: string | null): Promise<HostScanExcludes> {
  const now = Date.now()
  if (cache && now - cache.at < CONFIG_TTL_MS) return cache.promise
  const promise = fetchHostScanExcludes(musicRoot)
  cache = { at: now, promise }
  return promise
}

/** 相对路径是否命中宿主的排除规则（目录名任意层级匹配 + 路径前缀匹配） */
export function isExcludedByHost(relPath: string, excludes: HostScanExcludes): boolean {
  if (relPath === '') return false
  if (excludes.dirNames.size > 0) {
    for (const segment of relPath.split('/')) {
      if (excludes.dirNames.has(segment)) return true
    }
  }
  for (const prefix of excludes.relPaths) {
    if (relPath === prefix || relPath.startsWith(`${prefix}/`)) return true
  }
  return false
}

export function invalidateHostScanExcludes(): void {
  cache = null
}
