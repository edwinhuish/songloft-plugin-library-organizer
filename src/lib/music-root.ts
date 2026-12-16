/* ============================================================
   路径工具：音乐根目录推导 + 相对路径 / music:// / 绝对路径互转

   宿主事实（见 internal/jsplugin/api_bridge_fs.go）：
   - music_path 配置就是一段目录名，宿主返回的 path 是相对值（如 "music"），
     不会给出绝对路径；歌曲 file_path 同样是相对该配置的路径
     （如 music/Album/a.mp3）
   - songloft.fs 的 music:// 由宿主解析为 {music_path}/<rel>
   - songs.organize / organizePreview 的 target_path 必须是相对 music_path 的路径
   - songloft.command.exec 是裸进程执行，不解析 music://；传入相对路径时由
     宿主进程 cwd 解析，因此不能假定拿到的是绝对路径
   ============================================================ */

import type { Song } from '@songloft/plugin-sdk'
import { getHostMusicPath, invalidateHostScanExcludes } from './host-scan-config'

let cachedRoot: string | null = null

/** 统一为 / 分隔，避免 Windows 反斜杠影响前缀判断 */
export function normalizePath(p: string): string {
  const s = p.replace(/\\/g, '/')
  // 单独保护开头的 music:// 等 scheme，避免合并重复斜杠时变成 music:/
  const scheme = /^[a-zA-Z][\w+.-]*:\/\//.exec(s)?.[0] ?? ''
  const rest = scheme ? s.slice(scheme.length) : s
  return scheme + rest.replace(/\/{2,}/g, '/')
}

export function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:\//.test(p)
}

/** 跨平台取文件名；宿主可能返回 Windows 反斜杠路径 */
export function pathBasename(p: string): string {
  return normalizePath(p).split('/').pop() || p
}

/** 跨平台取目录部分，统一返回 / 分隔；根目录/无目录时返回空串 */
export function pathDirname(p: string): string {
  const normalized = normalizePath(p)
  const index = normalized.lastIndexOf('/')
  if (index < 0) return ''
  if (index === 0) return '/'
  // Windows 盘符根（M:/）保留为 M:，由调用方按需补斜杠。
  if (/^[A-Za-z]:$/.test(normalized.slice(0, index))) return `${normalized.slice(0, index)}/`
  return normalized.slice(0, index)
}

function stripMusicScheme(p: string): string {
  return p.replace(/^music:\/\//, '')
}

function cleanRelative(rel: string): string {
  let s = stripMusicScheme(normalizePath(rel))
  s = s.replace(/^\.\//, '')
  // 去掉首尾斜杠（music:///Album/x 这类写法）
  s = s.replace(/^\/+/, '').replace(/\/+$/, '')
  return s
}

/** 拼接目录与相对文件名（自动处理斜杠） */
export function joinPath(dir: string, name: string): string {
  if (!dir) return name
  return `${dir.replace(/\/+$/, '')}/${name.replace(/^\/+/, '')}`
}

/** 相对路径是否已带上音乐根自身（宿主把根配成目录名 "music" 时，
    file_path 形如 music/Album/a.mp3，再拼一次根会得到 music/music/...） */
function relativeAlreadyUnderRoot(rel: string, rootAbs: string): boolean {
  const root = normalizePath(rootAbs).replace(/\/+$/, '')
  if (!root) return false
  // 只处理相对形式的根（如 "music"、"Media/Music"）；绝对根由 isAbsolutePath 分支处理
  if (isAbsolutePath(root)) return false
  return rel === root || rel.startsWith(`${root}/`)
}

function stripRootPrefix(rel: string, rootAbs: string | null): string {
  const clean = cleanRelative(rel)
  if (!rootAbs) return clean
  const root = normalizePath(rootAbs).replace(/\/+$/, '')
  // 绝对根由调用方的绝对路径分支处理；这里只处理相对根名。
  if (!root || isAbsolutePath(root)) return clean
  return relativeAlreadyUnderRoot(clean, root) ? clean.slice(root.length + 1) : clean
}

/**
 * 宿主歌曲 file_path → 音乐根相对路径。
 * 与前端/目录树传入的 music:// 不同：相对 music_path 配置下，数据库可能保存
 * 「根目录名 + 子路径」（如 music/Album/a.mp3），必须去掉一次根名；
 * 而 music://music/a.mp3 的根相对路径就是 music/a.mp3，不能走这里。
 */
export function songPathToLibraryRelative(filePath: string, rootAbs: string | null): string | null {
  const p = normalizePath(filePath)
  if (p.startsWith('music://')) return cleanRelative(p)
  if (isAbsolutePath(p)) return toLibraryRelative(p, rootAbs)
  const rel = cleanRelative(p)
  if (!isSafeLibraryRelative(rel)) return rel
  return stripRootPrefix(rel, rootAbs)
}

/** 已知路径是「相对音乐根」时使用：无条件拼到根下，不做根名前缀猜测 */
export function rootRelativeToHostPath(rel: string, rootAbs: string | null): string {
  const clean = cleanRelative(rel)
  if (!rootAbs) return clean
  const root = normalizePath(rootAbs).replace(/\/+$/, '')
  return clean ? joinPath(root, clean) : root
}

export function toAbsolutePath(filePath: string, rootAbs: string | null): string {
  const p = normalizePath(filePath)
  if (isAbsolutePath(p)) return p
  const isMusicUri = p.startsWith('music://')
  const rel = cleanRelative(p)
  if (!rootAbs) return rel
  if (isMusicUri) return rootRelativeToHostPath(rel, rootAbs)
  if (relativeAlreadyUnderRoot(rel, rootAbs)) return rel
  return rootRelativeToHostPath(rel, rootAbs)
}

/**
 * 转为相对 music_path 的路径（organize target_path / fs music:// 用）。
 * - music:// 直接去掉 scheme
 * - 绝对路径必须位于 rootAbs 之内，否则返回 null（不能把绝对路径当相对路径提交）
 * - 根未知且输入是绝对路径时返回 null
 */
export function toLibraryRelative(filePath: string, rootAbs: string | null): string | null {
  const p = normalizePath(filePath)
  if (p.startsWith('music://')) return cleanRelative(p)
  if (isAbsolutePath(p)) {
    if (!rootAbs) return null
    const root = normalizePath(rootAbs).replace(/\/+$/, '')
    if (p === root) return ''
    if (p.startsWith(`${root}/`)) return p.slice(root.length + 1)
    return null
  }
  return cleanRelative(p)
}

/** organize/文件操作要求目标是非空且不含 .. 的安全相对路径；音乐根空串不在此列 */
export function isSafeLibraryRelative(rel: string | null): rel is string {
  if (!rel) return false
  if (rel.startsWith('../') || rel.includes('/../') || rel === '..') return false
  return true
}

/**
 * 外部命令（rmdir / cp / ffmpeg / sha256）只能收到绝对路径。
 * songloft.command.exec 在插件数据目录执行（宿主 api_bridge_command.go
 * 里 cmd.Dir = pluginDataDir），而宿主 music_path 允许配置成相对值（如
 * "music"）。此时 music/Album/a.mp3 会被解析到插件数据目录下，命令必然
 * 找不到文件——必须显式报错，不能静默失败。
 */
export function isPathUsableByCommand(p: string): boolean {
  return isAbsolutePath(normalizePath(p))
}

export function commandPathError(p: string, purpose: string): Error {
  return new Error(
    `${purpose}需要绝对路径，当前为「${p}」：宿主把音乐目录配置成了相对路径，系统命令无法定位文件，请在宿主设置中改为绝对路径`,
  )
}

/** 判断相对路径是否位于目录内（目录自身也算命中），避免 /music/A 误匹配 /music/AB */
export function isRelativePathWithin(rel: string, dirRel: string): boolean {
  const file = cleanRelative(rel)
  const dir = cleanRelative(dirRel)
  if (!dir) return Boolean(file) && !file.startsWith('../')
  return file === dir || file.startsWith(`${dir}/`)
}

/**
 * 解析定时任务的执行目录。返回 null 表示目录不在音乐根内或路径不安全；
 * 空串表示音乐根。调用方不得把 null 当作「全库」继续处理。
 */
export function resolveTaskDirectory(directory: string, rootAbs: string | null): string | null {
  if (typeof directory !== 'string' || !directory.trim()) return null
  const rel = toLibraryRelative(directory.trim(), rootAbs)
  if (rel === null) return null
  const normalized = cleanRelative(rel)
  // 空串只在「任务扫描范围」语境表示整个音乐根；文件删除/移动仍禁止空相对路径。
  if (normalized === '') return ''
  return isSafeLibraryRelative(normalized) ? normalized : null
}

/** 歌曲是否在任务目录范围内；file_path 无法映射到音乐根时不命中 */
export function isSongInTaskDirectory(
  filePath: string,
  rootAbs: string | null,
  directoryRel: string,
): boolean {
  const rel = songPathToLibraryRelative(filePath, rootAbs)
  if (rel === null || !rel || rel.startsWith('../') || rel.includes('/../')) return false
  return isRelativePathWithin(rel, directoryRel)
}

/**
 * 选中路径 → 匹配集合。
 * 前端可能传绝对路径（扫描成功解析出 root），也可能传 music:// 相对路径；
 * 宿主 songs.list 的 file_path 是绝对路径。把每种写法的变体都放进集合，
 * 适配器仍可用 `trackPaths.has(song.file_path)` 直接命中。
 */
export function buildTrackPathVariants(paths: string[], rootAbs: string | null): Set<string> {
  const variants = new Set<string>()
  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw) continue
    const p = normalizePath(raw)
    variants.add(raw)
    variants.add(p)
    const rel = toLibraryRelative(p, rootAbs)
    if (rel !== null) {
      variants.add(rel)
      if (rel) {
        variants.add(`music://${rel}`)
        // 无论输入是哪种形式都补上另一种写法；toAbsolutePath 会处理
        // 「相对根名已带根前缀」的情况，避免拼出 music/music/...
        if (rootAbs) variants.add(toAbsolutePath(rel, rootAbs))
      }
    } else {
      variants.add(stripMusicScheme(p))
    }
    if (rootAbs && !isAbsolutePath(p)) {
      variants.add(toAbsolutePath(p, rootAbs))
    }
  }
  return variants
}

/** 去重并统一路径写法（保留原始顺序） */
export function dedupeTrackPaths(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw) continue
    const key = normalizePath(raw)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(raw)
  }
  return out
}

/**
 * 音乐根目录推导，优先级：
 * 1. 宿主设置接口 GET /api/v1/settings/music-path 的 path（权威值）
 * 2. 宿主 localLibrary 桥接（部分版本提供）
 * 3. 「已入库歌曲公共目录前缀」启发式（老宿主兜底）
 *
 * 宿主的 path 可能是相对目录名（如 "music"），此时歌曲 file_path 也是
 * 同一相对形式（music/Album/a.mp3），必须原样采用，不能拼成绝对路径，
 * 否则与 song.file_path 对不上。
 */
export async function resolveMusicRoot(): Promise<string | null> {
  if (cachedRoot) return cachedRoot

  // localLibrary 是宿主歌曲服务实际使用的 root，优先于设置接口：
  // 某些宿主会把设置里的相对 music_path 在运行时解析成绝对路径。
  try {
    const songsApi = songloft.songs as typeof songloft.songs & {
      localLibrary?: (params?: { includeTracks?: boolean }) => Promise<{ root?: string }>
    }
    if (typeof songsApi.localLibrary === 'function') {
      const result = await songsApi.localLibrary({ includeTracks: false })
      const root = result?.root ? normalizePath(result.root) : ''
      if (root) {
        cachedRoot = root.replace(/\/+$/, '')
        return cachedRoot
      }
    }
  } catch {
    // 老版本宿主无此桥接或未配置音乐目录，继续尝试设置接口
  }

  try {
    const hostPath = await getHostMusicPath()
    if (hostPath) {
      cachedRoot = hostPath
      return cachedRoot
    }
  } catch {
    // 老宿主无此路由 / 未配置音乐目录，继续往下尝试
  }

  const songs = await songloft.songs.list({ limit: 100 })
  const localPaths = songs
    .filter((s: Song) => s.type === 'local' && s.file_path && s.file_path.includes('/'))
    .map((s: Song) => normalizePath(s.file_path))
  if (localPaths.length === 0) return null

  // 按目录部分分组，取歌曲数最多的目录链
  const dirs = localPaths.map((p) => {
    const idx = p.lastIndexOf('/')
    return idx > 0 ? p.slice(0, idx) : p
  })

  // 两两求公共前缀目录，收敛到单一根
  let common = dirs[0]
  for (const dir of dirs.slice(1)) {
    common = commonPrefixDir(common, dir)
    if (common === '') break
  }
  if (common === '' || common === '/') return null
  cachedRoot = common
  return common
}

/** 两个绝对路径的最长公共目录前缀 */
function commonPrefixDir(a: string, b: string): string {
  const as = a.split('/')
  const bs = b.split('/')
  let i = 0
  while (i < as.length && i < bs.length && as[i] === bs[i]) i++
  if (i === 0) return ''
  return as.slice(0, i).join('/') || '/'
}

/** 清除缓存（文件整理等操作后路径结构变化时调用） */
export function invalidateMusicRoot(): void {
  cachedRoot = null
  invalidateHostScanExcludes()
}

/* ============================================================
   跨平台文件操作
   优先 songloft.fs.rename/unlink（支持 music://、受路径穿越防护），
   避免依赖 cat/mv/rm 等 Unix 工具；绝对路径必须能映射回音乐根。
   ============================================================ */

function toMusicUri(absPath: string, rootAbs: string | null): string | null {
  const rel = toLibraryRelative(absPath, rootAbs)
  return isSafeLibraryRelative(rel) ? `music://${rel}` : null
}

/** 读取音乐目录内的文本文件（CUE/索引等），最大 10MB 由宿主保证 */
export async function readMusicTextFile(absPath: string, rootAbs: string | null): Promise<string> {
  const uri = toMusicUri(absPath, rootAbs)
  if (!uri) throw new Error('文件不在音乐根目录内，无法读取')
  return songloft.fs.readFile(uri, { encoding: 'utf8' })
}

/** 删除音乐目录内的文件；文件不存在视为成功（幂等清理） */
export async function removeMusicFile(absPath: string, rootAbs: string | null): Promise<void> {
  const uri = toMusicUri(absPath, rootAbs)
  if (!uri) throw new Error('文件不在音乐根目录内，无法删除')
  try {
    await songloft.fs.unlink(uri)
  } catch (err) {
    // 宿主对不存在的文件会返回错误；清理临时文件时忽略这类情况
    if (err instanceof Error && /no such file|not exist|不存在/i.test(err.message)) return
    throw err
  }
}

/** 重命名/移动音乐目录内的文件（宿主 MoveFile 支持跨设备） */
export async function renameMusicFile(
  absFrom: string,
  absTo: string,
  rootAbs: string | null,
): Promise<void> {
  const from = toMusicUri(absFrom, rootAbs)
  const to = toMusicUri(absTo, rootAbs)
  if (!from || !to) throw new Error('源路径或目标路径不在音乐根目录内，无法移动')
  await songloft.fs.rename(from, to)
}

/** 判断音乐目录内文件是否存在；无法映射到音乐根时返回 false */
export async function musicFileExists(absPath: string, rootAbs: string | null): Promise<boolean> {
  const uri = toMusicUri(absPath, rootAbs)
  if (!uri) return false
  try {
    return await songloft.fs.exists(uri)
  } catch {
    return false
  }
}

export type RemoveEmptyDirResult = {
  status: 'removed' | 'not-empty' | 'unsupported' | 'failed' | 'outside-root'
  message?: string
}

/** 判断命令启动失败（区别于命令存在但因目录非空返回非零） */
function isCommandMissing(message: string): boolean {
  return /not found|no such file|executable file|ENOENT|找不到|不是内部或外部命令/i.test(message)
}

/**
 * 删除空目录。宿主 fs 没有 rmdir，只能调用系统命令。
 * 仅允许音乐根之内的绝对路径；不带 /s 等递归参数，非空目录不会被删除。
 * Windows 的 rmdir 是 cmd 内建命令，直接启动失败时回退 `cmd /c rmdir`。
 */
export async function removeEmptyMusicDir(
  absPath: string,
  rootAbs: string | null,
): Promise<RemoveEmptyDirResult> {
  const rel = toLibraryRelative(absPath, rootAbs)
  if (!isSafeLibraryRelative(rel)) return { status: 'outside-root' }
  const target = toAbsolutePath(rel, rootAbs)

  let run: { exitCode: number; stdout: string; stderr: string }
  try {
    run = await songloft.command.exec('rmdir', [target], { timeout: 10_000 })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (!isCommandMissing(message)) return { status: 'failed', message }
    try {
      run = await songloft.command.exec('cmd', ['/c', 'rmdir', target], { timeout: 10_000 })
    } catch (cmdErr) {
      return {
        status: 'unsupported',
        message: cmdErr instanceof Error ? cmdErr.message : String(cmdErr),
      }
    }
  }

  if (run.exitCode === 0) return { status: 'removed' }
  const detail = `${run.stderr || run.stdout}`.trim()
  if (/not empty|directory not empty|目录不是空的|目录非空|非空/i.test(detail)) {
    return { status: 'not-empty' }
  }
  return { status: 'failed', message: detail || `rmdir exit ${run.exitCode}` }
}
