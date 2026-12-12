/* ============================================================
   音乐文件复制

   宿主 fs.readFile/writeFile 有约 10MB 限制，不能用于整首无损音乐。
   这里使用 command.exec 调用系统 cp / PowerShell Copy-Item，路径全部
   通过 argv 传递，不拼接 shell 命令。只复制，不删除源文件。
   ============================================================ */

import { joinPath, normalizePath } from './music-root'

export type CopyConflictPolicy = '跳过' | '覆盖' | '重命名追加序号'

export type CopyFileItem = {
  /** 相对音乐根的路径，统一 / 分隔 */
  rel: string
  name: string
}

type CommandResult = { exitCode: number; stdout: string; stderr: string }

export type CopyProgress = (processed: number, total: number) => void

export type CopyFilesSummary = {
  copied: number
  skipped: number
  failed: number
  failures: string[]
}

function hostBasename(path: string): string {
  return path.split('/').pop() || path
}

function hostDirname(path: string): string {
  const index = path.lastIndexOf('/')
  if (index <= 0) return index === 0 ? '/' : '.'
  return path.slice(0, index)
}

function pathForCompare(path: string): string {
  let value = normalizePath(path).replace(/\/+$/, '')
  if (/^[A-Za-z]:$/.test(value)) value += '/'
  if (/^[A-Za-z]:\//.test(value)) value = value.toLowerCase()
  return value
}

/** child 是否等于 parent 或位于 parent 内；Windows 盘符路径忽略大小写 */
export function isPathWithin(child: string, parent: string): boolean {
  const c = pathForCompare(child)
  const p = pathForCompare(parent)
  if (!c || !p) return false
  if (p === '/') return c.startsWith('/')
  if (/^[a-z]:\/$/.test(p)) return c.startsWith(p)
  return c === p || c.startsWith(`${p}/`)
}

/** 源目录与目标目录重叠时拒绝，避免把备份复制进自身或覆盖源文件 */
export function assertCopyTargetDisjoint(sourceAbs: string, targetAbs: string): void {
  if (isPathWithin(targetAbs, sourceAbs) || isPathWithin(sourceAbs, targetAbs)) {
    throw new Error('目标目录不能与源目录相同，也不能互为父子目录；请选择独立的备份目录')
  }
}

/** 演练与正式运行共用的写入前校验；不访问文件系统、不执行命令 */
export function validateCopyPlan(options: {
  sourceAbs: string
  targetAbs: string
  files: CopyFileItem[]
  conflict: CopyConflictPolicy
  preserveStructure: boolean
}): void {
  const { sourceAbs, targetAbs, files, conflict, preserveStructure } = options
  assertCopyTargetDisjoint(sourceAbs, targetAbs)
  if (!targetAbs || targetAbs.split('/').includes('..')) {
    throw new Error('目标目录不能为空或包含 .. 路径段')
  }
  if (!preserveStructure && conflict === '覆盖') {
    const names = new Set<string>()
    for (const file of files) {
      if (names.has(file.name)) {
        throw new Error(
          `关闭「保留目录结构」后存在同名文件 ${file.name}；为避免不同专辑文件互相覆盖，请开启目录结构或改用追加序号`,
        )
      }
      names.add(file.name)
    }
  }
}

/** 递归枚举音乐目录；先完成枚举再写入，避免目标位于源内时边复制边扫描 */
export async function listMusicFilesRecursively(rootRel: string): Promise<CopyFileItem[]> {
  const out: CopyFileItem[] = []
  const MAX_DEPTH = 32

  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new Error(`目录层级超过 ${MAX_DEPTH} 层：${rel || '/'}`)
    let items: { name: string; isDir: boolean }[]
    try {
      items = await songloft.fs.readdir(`music://${rel}`)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error(`无法读取源目录 ${rel || '/'}：${detail}`)
    }
    for (const item of items) {
      if (!item.name || item.name === '.' || item.name === '..' || item.name.includes('/')) {
        throw new Error(`源目录包含非法文件名：${item.name}`)
      }
      const childRel = joinPath(rel, item.name)
      if (item.isDir) {
        await walk(childRel, depth + 1)
      } else {
        out.push({ rel: childRel, name: item.name })
      }
    }
  }

  await walk(rootRel, 0)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isMissingCommand(message: string): boolean {
  return /not found|no such file|executable file|ENOENT|找不到|不是内部或外部命令/i.test(message)
}

/** PowerShell 单引号字符串：单引号翻倍后，用户路径无法逃逸为脚本语法 */
function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

const psMkdir = (dir: string) =>
  `try { $ErrorActionPreference = 'Stop'; New-Item -ItemType Directory -Force -Path ${psLiteral(dir)} | Out-Null; exit 0 } catch { Write-Error $_; exit 1 }`
const psExists = (path: string) =>
  `if (Test-Path -LiteralPath ${psLiteral(path)}) { exit 0 } else { exit 1 }`
const psCopy = (from: string, to: string) =>
  `try { $ErrorActionPreference = 'Stop'; Copy-Item -LiteralPath ${psLiteral(from)} -Destination ${psLiteral(to)} -Force; exit 0 } catch { Write-Error $_; exit 1 }`

/**
 * 执行宿主机复制。sourceAbs/targetAbs 可以是音乐根内或管理员可访问的外部备份路径；
 * command 权限由 manifest 单独声明。不存在的目标目录会自动创建。
 */
export async function copyMusicFiles(options: {
  sourceRel: string
  sourceAbs: string
  targetAbs: string
  files: CopyFileItem[]
  conflict: CopyConflictPolicy
  preserveStructure: boolean
  onProgress?: CopyProgress
}): Promise<CopyFilesSummary> {
  const { sourceRel, sourceAbs, targetAbs, files, conflict, preserveStructure, onProgress } =
    options
  validateCopyPlan({ sourceAbs, targetAbs, files, conflict, preserveStructure })

  const windows = /^[A-Za-z]:\//.test(sourceAbs) || /^[A-Za-z]:\//.test(targetAbs)
  let powerShell = windows ? 'powershell' : ''
  const madeDirs = new Set<string>()
  const failures: string[] = []
  let copied = 0
  let skipped = 0
  let failed = 0

  const exec = async (
    program: string,
    args: string[],
    timeout = 300_000,
  ): Promise<CommandResult> => {
    try {
      return await songloft.command.exec(program, args, { timeout })
    } catch (err) {
      if (windows && program === powerShell && isMissingCommand(errorMessage(err))) {
        powerShell = 'pwsh'
        return songloft.command.exec(powerShell, args, { timeout })
      }
      throw err
    }
  }

  const ensureDir = async (dir: string): Promise<void> => {
    if (madeDirs.has(dir)) return
    const result = windows
      ? await exec(powerShell, ['-NoProfile', '-NonInteractive', '-Command', psMkdir(dir)])
      : await exec('mkdir', ['-p', dir], 30_000)
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `创建目录失败（exit ${result.exitCode}）`)
    }
    madeDirs.add(dir)
  }

  /** true=存在，false=不存在；其他错误抛出，避免误判后覆盖 */
  const pathExists = async (path: string): Promise<boolean> => {
    const result = windows
      ? await exec(
          powerShell,
          ['-NoProfile', '-NonInteractive', '-Command', psExists(path)],
          30_000,
        )
      : await exec('sh', ['-c', '[ -e "$1" ]', 'songloft-copy', path], 30_000)
    if (result.exitCode === 0) return true
    if (result.exitCode === 1) return false
    throw new Error(result.stderr.trim() || `检查目标是否存在失败（exit ${result.exitCode}）`)
  }

  const copyOne = async (from: string, to: string, overwrite: boolean): Promise<void> => {
    const result = windows
      ? await exec(powerShell, ['-NoProfile', '-NonInteractive', '-Command', psCopy(from, to)])
      : await exec('cp', overwrite ? ['-p', '-f', from, to] : ['-p', '-n', from, to])
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `复制失败（exit ${result.exitCode}）`)
    }
  }

  const uniqueTarget = async (path: string): Promise<string> => {
    if (!(await pathExists(path))) return path
    const dir = hostDirname(path)
    const name = hostBasename(path)
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    for (let index = 1; index <= 9999; index++) {
      const candidate = `${dir}/${stem} (${index})${ext}`
      if (!(await pathExists(candidate))) return candidate
    }
    throw new Error('同名文件过多，无法生成可用的追加序号文件名')
  }

  for (let index = 0; index < files.length; index++) {
    const file = files[index]
    const relative = preserveStructure
      ? sourceRel
        ? file.rel.startsWith(`${sourceRel}/`)
          ? file.rel.slice(sourceRel.length + 1)
          : file.name
        : file.rel
      : file.name
    if (!relative || relative.split('/').includes('..')) {
      failed++
      failures.push(`${file.rel}：相对路径不安全`)
      onProgress?.(index + 1, files.length)
      continue
    }

    const source = sourceAbs ? joinPath(sourceAbs, relative) : file.rel
    let target = joinPath(targetAbs, relative)
    try {
      await ensureDir(hostDirname(target))
      if (conflict === '跳过' && (await pathExists(target))) {
        skipped++
        onProgress?.(index + 1, files.length)
        continue
      }
      if (conflict === '重命名追加序号') target = await uniqueTarget(target)
      await copyOne(source, target, conflict === '覆盖')
      copied++
    } catch (err) {
      failed++
      if (failures.length < 30) failures.push(`${file.rel}：${errorMessage(err)}`)
    }
    onProgress?.(index + 1, files.length)
    // 大文件复制之间让出 VM，避免进度轮询被长同步段饿死。
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  return { copied, skipped, failed, failures }
}
