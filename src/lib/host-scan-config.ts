/* ============================================================
   宿主扫描配置读取：music_path 的目录值与排除规则

   宿主语义（用户确认，以 192.168.23.51 服务器为准）：
   - path：相对宿主进程 cwd（/app）的音乐目录名，如 "music" = /app/music。
     music:// URI 的根就是这个目录本身（music://A-Lin = /app/music/A-Lin）。
   - exclude_dirs：目录名黑名单，任意层级命中即跳过
   - exclude_paths：相对宿主 cwd（/app）的相对路径，一致即忽略，
     如 "music/@eaDir" = /app/music/@eaDir = music://@eaDir。
     剥掉首段音乐目录名后与 music:// 根相对路径同口径（toRelative）。
   - auto_create_exclude_dirs：仅「创建歌单」场景排除，列目录/扫描曲库不适用。
   ============================================================ */

type HostMusicPathConfig = {
  path?: string
  exclude_dirs?: unknown
  exclude_paths?: unknown
  /** 宿主「创建歌单」场景自动排除的目录名；列目录/扫描曲库不适用，忽略 */
  auto_create_exclude_dirs?: unknown
}

export type HostScanExcludes = {
  /** 目录名黑名单，任意层级命中即跳过（宿主的 exclude_dirs 语义） */
  dirNames: Set<string>
  /** 相对音乐根的路径前缀（宿主的 exclude_paths 语义） */
  relPaths: string[]
}

type HostMusicPath = {
  /** 宿主配置的 music_path；相对形式（如 "music"）原样返回 */
  path: string | null
  excludes: HostScanExcludes
}

/** 缓存 Promise 而非结果：并发 readdir 与音乐根推导共用同一次宿主请求；
 *  完成后立即清空，不做时间缓存——宿主配置改动必须实时生效 */
let cache: { promise: Promise<HostMusicPath> } | null = null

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

/** 可能出现在排除路径前缀里的音乐根目录名（宿主配置 "music/downloads" 的首段） */
function rootNameCandidates(configPath: unknown): string[] {
  if (typeof configPath !== 'string' || configPath.trim() === '') return []
  const path = configPath.trim().replace(/\/+$/, '')
  return [path, path.split('/').pop() ?? ''].filter((name) => name !== '')
}

async function fetchHostMusicPath(): Promise<HostMusicPath> {
  const value: HostMusicPath = { path: null, excludes: { dirNames: new Set(), relPaths: [] } }
  try {
    const [token, host] = await Promise.all([
      songloft.plugin.getToken(),
      songloft.plugin.getHostUrl(),
    ])
    // 宿主鉴权中间件只认 Authorization 头或 access_token 查询参数；插件出站
    // fetch 带不上 Authorization，统一用 query 形式。注意宿主 polyfill 的
    // URL.searchParams.set() 不回写 href，必须手工拼串。
    const base = `${host.replace(/\/+$/, '')}/api/v1/settings/music-path`
    const res = await fetch(`${base}?access_token=${encodeURIComponent(token)}`)
    if (!res.ok) return value
    const body = (await res.json()) as HostMusicPathConfig | { value?: HostMusicPathConfig }
    // 宿主可能直接返回配置对象，也可能包一层 { key, value }
    const config = (body as { value?: HostMusicPathConfig }).value ?? (body as HostMusicPathConfig)
    if (typeof config.path === 'string' && config.path.trim() !== '') {
      value.path = config.path.trim().replace(/\/+$/, '')
    }
    for (const name of toStringList(config.exclude_dirs)) value.excludes.dirNames.add(name)
    const rootNames = rootNameCandidates(config.path)
    for (const raw of toStringList(config.exclude_paths)) {
      const rel = toRelative(raw, rootNames)
      if (rel) value.excludes.relPaths.push(rel)
    }
  } catch {
    // 读取失败按「无额外排除」处理：宁可多扫一点，也不要漏掉用户曲库
  }
  return value
}

/** 并发去重共享：同一 tick 的多个 readdir 只打一次宿主 API，完成即清空 */
function loadHostMusicPath(): Promise<HostMusicPath> {
  if (!cache) {
    const promise = fetchHostMusicPath().finally(() => {
      if (cache?.promise === promise) cache = null
    })
    cache = { promise }
  }
  return cache.promise
}

/** 宿主配置的音乐根；未配置或读取失败时为 null */
export async function getHostMusicPath(): Promise<string | null> {
  return (await loadHostMusicPath()).path
}

/**
 * 把宿主 music_path 配置解析成真正的音乐根（相对宿主 cwd）。
 * 老配置直接写 "music"；新配置为了排除它时可能写成 "music/downloads"，
 * 此时 /api/v1/settings/music-path 返回的 `music/downloads` 是子目录，
 * 不能直接当成 music:// 的根，需要从另一处推导出的根 "music" 中剥离后缀。
 */
export function resolveHostMusicRootPath(hostPath: string, knownRoot: string): string {
  const configPath = normalizeRootPath(hostPath)
  const root = normalizeRootPath(knownRoot)
  if (!configPath) return root
  if (!root || configPath === root) return configPath
  const suffix = `/${configPath}`
  if (root.endsWith(suffix)) return root.slice(0, -suffix.length)
  return root
}

function normalizeRootPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\/+/, '')
}

export async function getHostScanExcludes(): Promise<HostScanExcludes> {
  return (await loadHostMusicPath()).excludes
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
