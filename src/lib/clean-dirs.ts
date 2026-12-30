/* ============================================================
   清理空文件夹核心：定时任务「清理空文件夹」子任务与批量操作
   「清理空文件夹」共用本模块（模式同 ./loudness.ts），保证两条
   入口行为一致：自底向上删除空目录；「无音乐文件的文件夹」
   模式会先删目录内非音频文件再删空目录。
   ============================================================ */

import {
  folderScopeAllows,
  folderScopeShouldTraverse,
  normalizeFolderScope,
  topLevelIncludedRels,
} from './folder-scope'
import { fsReadDir, FsTimeoutError } from './fs-guard'
import { dropHashCache } from './hash-cache'
import { recordLibraryChanges } from './library-sync'
import {
  commandPathError,
  isPathUsableByCommand,
  isSafeLibraryRelative,
  normalizePath,
  isAbsolutePath,
  joinPath,
  pathBasename,
  pathDirname,
  removeEmptyMusicDir,
  removeMusicFile,
  toAbsolutePath,
  toLibraryRelative,
} from './music-root'

function isSameOrOutsideDir(targetAbs: string, rootAbs: string): boolean {
  const target = normalizePath(targetAbs).replace(/\/+$/, '')
  const root = normalizePath(rootAbs).replace(/\/+$/, '')
  if (!target || !root) return true
  if (target === root) return true
  const caseInsensitive = /^[A-Za-z]:/.test(root)
  const t = caseInsensitive ? target.toLowerCase() : target
  const r = caseInsensitive ? root.toLowerCase() : root
  if (t === r || !t.startsWith(`${r}/`)) return true
  const inside = t.slice(r.length + 1)
  if (!inside || inside.split('/').includes('..')) return true
  return false
}

/** 清理范围与参数；includedDirs 原样传入，由本模块归一校验 */
export type CleanDirsOptions = {
  /** 清理范围：music:// 相对路径或库内相对目录；'' 表示音乐根本身 */
  includedDirs: string[]
  /** 文本排除项：目录名（任意层级命中）或相对路径 */
  excludedDirs: string[]
  /** music:// 根相对路径的排除目录（目录树场景） */
  folderExcludedDirs: string[]
  /** true = 「无音乐文件的文件夹」：先删目录内非音频文件再删空目录 */
  removeNonMusic: boolean
  /** true = 「仅输出日志」：只扫描并输出候选目录日志，不删除任何文件或目录 */
  logOnly?: boolean
  rootAbs: string | null
  demo: boolean
  log: (level: 'info' | 'success' | 'warn' | 'error', message: string) => void
}

export type CleanDirsResult = {
  scanned: number
  removedDirs: number
  removedFiles: number
  skippedNotEmpty: number
  failedDirs: number
  failedFiles: number
}

const extOf = (p: string): string => (p.includes('.') ? p.split('.').pop()!.toLowerCase() : '')

/** 执行清理；范围为空（路径不在音乐根内等）时记录警告并原样返回 */
export async function runCleanDirs(options: CleanDirsOptions): Promise<CleanDirsResult> {
  const {
    excludedDirs: requestedExcluded,
    folderExcludedDirs: requestedFolderExcludes,
    removeNonMusic,
    logOnly = false,
    rootAbs,
    demo,
    log,
  } = options
  const counters: CleanDirsResult = {
    scanned: 0,
    removedDirs: 0,
    removedFiles: 0,
    skippedNotEmpty: 0,
    failedDirs: 0,
    failedFiles: 0,
  }

  const includedRels = options.includedDirs
    .map((p) => (p === '' ? '' : toLibraryRelative(p, null)))
    .filter((rel): rel is string => rel !== null && (rel === '' || isSafeLibraryRelative(rel)))
  const excludedRels = requestedFolderExcludes
    .map((p) => toLibraryRelative(p, null))
    .filter(isSafeLibraryRelative)
  const excludedDirNames = new Set<string>()
  // 文本排除项是目录名（可带相对路径），需匹配任意层级的同名目录；
  // 不能直接作为根相对路径加入 scope，否则只有根下同名目录会生效。
  for (const raw of requestedExcluded) {
    const rel = raw
      .replace(/\\/g, '/')
      .replace(/^music:\/\//, '')
      .replace(/^\/+|\/+$/g, '')
    if (!isSafeLibraryRelative(rel)) continue
    if (rel.includes('/')) excludedRels.push(rel)
    else excludedDirNames.add(rel)
  }
  const scope = normalizeFolderScope(includedRels, excludedRels)
  const roots = topLevelIncludedRels(scope.included)
  if (roots.length === 0) {
    log('warn', '无法定位所选目录（宿主未配置音乐根目录或路径不在曲库内），未执行清理')
    return counters
  }

  // 删文件走 fs.unlink（music:// 由宿主解析），但删空目录要调 rmdir，
  // 而 rmdir 在插件数据目录执行；相对音乐根下目标仍是 music/... 形式。
  // 此时仍继续清理非音频文件，只是跳过删目录并一次性说明原因。
  const rootForCommand = rootAbs ?? ''
  const rootUsableForRemoval = isPathUsableByCommand(rootForCommand)
  const dirRemovalUsable = rootUsableForRemoval
  if (!demo && !logOnly && !rootUsableForRemoval) {
    log('warn', commandPathError(rootForCommand, '删除空目录').message)
  }
  const audioExts = new Set([
    'mp3',
    'flac',
    'wav',
    'ape',
    'm4a',
    'aac',
    'ogg',
    'wma',
    'aiff',
    'alac',
    'opus',
    'dsf',
    'dff',
  ])

  type DirNode = {
    rel: string
    files: string[]
    dirs: DirNode[]
    hasAudio: boolean
    /** 被排除的目录不读取、不删除；作为保护标记阻止父级被误判为空。 */
    excluded?: boolean
  }
  const MAX_CLEAN_DEPTH = 32
  let toolUnsupported = false
  const scanDir = async (rel: string, depth: number): Promise<DirNode | null> => {
    if (depth > MAX_CLEAN_DEPTH) {
      log('warn', `目录层级超过 ${MAX_CLEAN_DEPTH} 层，未继续扫描：${rel}`)
      return null
    }
    if (!folderScopeShouldTraverse(scope, rel)) {
      return { rel, files: [], dirs: [], hasAudio: true, excluded: true }
    }
    if (rel && excludedDirNames.has(pathBasename(rel))) {
      return { rel, files: [], dirs: [], hasAudio: true, excluded: true }
    }
    let items: { name: string; isDir: boolean }[] = []
    try {
      items = await fsReadDir(`music://${rel}`)
    } catch (err) {
      // 超时直接中止任务并带上可行动文案；其它错误按目录跳过
      if (err instanceof FsTimeoutError) throw err
      log('warn', `无法读取目录：${rel}（${err instanceof Error ? err.message : String(err)}）`)
      return null
    }
    const allowedHere = folderScopeAllows(scope, rel)
    const node: DirNode = {
      rel,
      files: [],
      dirs: [],
      hasAudio: false,
      ...(allowedHere ? {} : { excluded: true }),
    }
    for (const item of items) {
      // 宿主 fs 按「完整路径子串含 ..」拒绝请求（只校验路径子串，不校验路径段），
      // 目录名里任何位置出现 ..（如 "And Then...Along Comes"）都无法 readdir。
      // 无法读取的目录必须标记为「受保护内容」，否则父目录会把它当作空目录误删；
      // 与 scanner.isSafeEntryName 同口径，但只跳过读取、保留其内容证据。
      if (!item.name || item.name === '.' || item.name === '..') {
        continue
      }
      const childRel = joinPath(rel, item.name)
      if (item.name.includes('/') || item.name.includes('..')) {
        if (item.isDir) {
          node.dirs.push({ rel: childRel, files: [], dirs: [], hasAudio: true, excluded: true })
          node.hasAudio = true
        }
        continue
      }
      if (item.isDir) {
        if (!folderScopeShouldTraverse(scope, childRel)) {
          node.dirs.push({ rel: childRel, files: [], dirs: [], hasAudio: true, excluded: true })
          node.hasAudio = true
          continue
        }
        const child = await scanDir(childRel, depth + 1)
        if (child) {
          node.dirs.push(child)
          if (child.hasAudio) node.hasAudio = true
        }
      } else if (allowedHere && folderScopeAllows(scope, childRel)) {
        node.files.push(childRel)
        if (audioExts.has(extOf(item.name))) node.hasAudio = true
      }
    }
    return node
  }

  /** 返回该目录清理后是否仍应视为「有音乐」，供父目录决定能否继续清理 */
  const walk = async (node: DirNode): Promise<boolean> => {
    const excludedHere = Boolean(node.excluded && !folderScopeAllows(scope, node.rel))
    // 完全排除的边界没有可处理的子节点；若存在重新包含的例外，则先递归例外分支。
    if (excludedHere && node.dirs.length === 0) return true
    let descendantAudio = false
    for (const child of node.dirs) {
      if (await walk(child)) descendantAudio = true
    }
    // 排除目录自身不删文件、不删目录；只允许处理其更具体的包含例外。
    if (excludedHere) return true
    counters.scanned++

    const abs = toAbsolutePath(node.rel, rootAbs)
    const safeForDirRemoval =
      dirRemovalUsable && !isSameOrOutsideDir(abs, rootForCommand) && isAbsolutePath(abs)
    const noAudioInSubtree = !node.hasAudio && !descendantAudio
    // 「仅输出日志」按「没有音乐文件的文件夹」口径列出候选目录（含完全空目录），
    // 只记录日志，不删除任何内容。
    const canRemoveNonMusic = (removeNonMusic || logOnly) && noAudioInSubtree

    if (logOnly) {
      if (noAudioInSubtree) {
        counters.removedDirs++
        counters.removedFiles += node.files.length
        log(
          'info',
          node.files.length > 0
            ? `仅输出日志：将清理目录「${node.rel || '（音乐根）'}」（含 ${node.files.length} 个非音频文件）`
            : `仅输出日志：将清理空目录「${node.rel || '（音乐根）'}」`,
        )
        return false
      }
      return true
    }

    if (canRemoveNonMusic) {
      // 子树内没有音频：先删本目录封面/歌词等文件，再删空目录。
      // 删除失败的文件仍保留，因此最后 rmdir 会安全失败，不会递归删除。
      for (const file of node.files) {
        if (demo) {
          counters.removedFiles++
          continue
        }
        try {
          await removeMusicFile(toAbsolutePath(file, rootAbs), rootAbs)
          await dropHashCache(toAbsolutePath(file, rootAbs))
          counters.removedFiles++
        } catch (err) {
          counters.failedFiles++
          log('warn', `删除失败：${file}（${err instanceof Error ? err.message : String(err)}）`)
        }
      }
    }

    // 「仅删空目录」不删文件；「无音乐」模式若仍有音频/删除失败，rmdir 会非空。
    if (demo) {
      if (noAudioInSubtree && (removeNonMusic || node.files.length === 0)) {
        counters.removedDirs++
        if (removeNonMusic) counters.removedFiles += node.files.length
        return false
      }
      return true
    }
    // 相对音乐根下 rmdir 无法定位目录：跳过（原因已在上方说明），
    // 并告知上层「目录仍在」，避免父目录被当作空目录继续处理。
    if (!safeForDirRemoval) return true

    const result = await removeEmptyMusicDir(abs, rootAbs)
    if (result.status === 'removed') {
      counters.removedDirs++
      return false
    }
    if (result.status === 'not-empty') {
      counters.skippedNotEmpty++
    } else if (result.status === 'unsupported') {
      counters.failedDirs++
      toolUnsupported = true
      log('error', `当前宿主无法执行删空目录命令：${result.message ?? 'rmdir 不可用'}`)
    } else if (result.status === 'failed') {
      counters.failedDirs++
      log('warn', `删除目录失败：${node.rel}${result.message ? `（${result.message}）` : ''}`)
    }
    return node.hasAudio || descendantAudio || node.files.length > 0
  }

  for (const rootRel of roots) {
    const root = await scanDir(rootRel, 0)
    if (root) await walk(root)
  }
  const hasFailure = counters.failedDirs > 0 || counters.failedFiles > 0
  if (toolUnsupported) {
    log('error', '删空目录需要宿主机提供 rmdir（Windows 回退 cmd），本次未完整执行')
  }
  let syncSuffix = ''
  if (!demo && !logOnly && (counters.removedDirs > 0 || counters.removedFiles > 0)) {
    // 被删除的根目录不能再作为扫描起点；提交其父目录，仍在的根目录由宿主递归扫描。
    const scanDirs = roots.map((rel) => {
      const abs = toAbsolutePath(rel, rootAbs)
      return pathDirname(abs) || abs
    })
    try {
      const batch = await recordLibraryChanges({
        directories: scanDirs,
        musicRoot: rootAbs,
        message: '清理操作已删除文件或目录，等待宿主扫描移除旧记录',
      })
      syncSuffix =
        batch.status === 'error'
          ? '；宿主扫描通知失败，请手动扫描'
          : '；已请求宿主扫描以移除旧路径记录'
      if (batch.status === 'error')
        log('error', `扫描通知失败：${batch.lastError ?? batch.message}`)
    } catch (err) {
      syncSuffix = '；扫描同步登记失败，请手动扫描'
      log('error', `扫描同步登记失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  log(
    logOnly ? 'info' : hasFailure ? 'warn' : counters.removedDirs > 0 ? 'success' : 'info',
    logOnly
      ? `仅输出日志：发现 ${counters.removedDirs} 个可清理目录、${counters.removedFiles} 个非音频文件，未删除任何文件或目录`
      : demo
        ? `演练：将删除 ${counters.removedFiles} 个非音频文件、尝试清理 ${counters.removedDirs} 个空目录，未实际写入`
        : `清理完成：删除 ${counters.removedDirs} 个目录${removeNonMusic ? `、${counters.removedFiles} 个非音频文件` : ''}，${counters.skippedNotEmpty} 个非空目录跳过${hasFailure ? `，${counters.failedDirs + counters.failedFiles} 项失败` : ''}${!dirRemovalUsable && !logOnly ? '；已跳过删目录（音乐目录为相对路径，系统命令无法定位）' : ''}${syncSuffix}`,
  )
  return counters
}
