/* ============================================================
   文件内容摘要工具：md5 / sha256（借助宿主 command.exec 调系统工具）。
   重复检查（Hash 校验）与音乐洗版分组共用；工具缺失或读取失败返回 null，调用方自行降级。
   ============================================================ */

/** 命令不存在类错误（可换下一个实现重试）；读取/权限失败不属于此列 */
function isMissingCommandError(message: string): boolean {
  return /not found|no such file|executable file|ENOENT|找不到|不是内部或外部命令/i.test(message)
}

/** 从 md5sum / md5 -q / certutil 输出中提取 32 位十六进制摘要 */
function parseMd5Output(stdout: string): string | null {
  const direct = /\b([a-f0-9]{32})\b/i.exec(stdout)
  if (direct) return direct[1].toLowerCase()
  // 某些 Windows 版本的 certutil 会把摘要按两个十六进制字符分组并用空格分隔。
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!/^[a-f0-9\s-]{16,}$/i.test(trimmed)) continue
    const compact = trimmed.replace(/[^a-f0-9]/gi, '')
    if (/^[a-f0-9]{32}$/i.test(compact)) return compact.toLowerCase()
  }
  return null
}

/** 从 sha256sum / shasum / certutil 输出中提取 64 位十六进制摘要 */
function parseSha256Output(stdout: string): string | null {
  const direct = /\b([a-f0-9]{64})\b/i.exec(stdout)
  if (direct) return direct[1].toLowerCase()
  // 某些 Windows 版本的 certutil 会把摘要按两个十六进制字符分组并用空格分隔。
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!/^[a-f0-9\s-]{32,}$/i.test(trimmed)) continue
    const compact = trimmed.replace(/[^a-f0-9]/gi, '')
    if (/^[a-f0-9]{64}$/i.test(compact)) return compact.toLowerCase()
  }
  return null
}

/** 命令存在（exitCode 非 127）但读取/校验失败时，换另一个实现通常也无济于事 */
function usableExit(run: { exitCode: number; stdout: string }): boolean {
  return run.exitCode !== 127
}

/** 计算文件 MD5；工具缺失或读取失败返回 null，不中断整批处理 */
export async function md5File(absPath: string): Promise<string | null> {
  const windows = /^[A-Za-z]:\//.test(absPath)
  const attempts = windows
    ? [
        { program: 'certutil', args: ['-hashfile', absPath, 'MD5'] },
        { program: 'md5sum', args: [absPath] },
        { program: 'md5', args: ['-q', absPath] },
      ]
    : [
        { program: 'md5sum', args: [absPath] },
        { program: 'md5', args: ['-q', absPath] },
        { program: 'certutil', args: ['-hashfile', absPath, 'MD5'] },
      ]

  for (const attempt of attempts) {
    let run: { exitCode: number; stdout: string; stderr: string }
    try {
      run = await songloft.command.exec(attempt.program, attempt.args, { timeout: 300_000 })
    } catch (err) {
      if (isMissingCommandError(err instanceof Error ? err.message : String(err))) continue
      return null
    }
    const digest = parseMd5Output(run.stdout)
    if (run.exitCode === 0 && digest) return digest
    if (usableExit(run)) return null
  }
  return null
}

/** 计算文件 SHA-256；工具缺失或读取失败返回 null，不中断整批重复检查 */
export async function sha256File(absPath: string): Promise<string | null> {
  const windows = /^[A-Za-z]:\//.test(absPath)
  const attempts = windows
    ? [
        { program: 'certutil', args: ['-hashfile', absPath, 'SHA256'] },
        { program: 'sha256sum', args: [absPath] },
        { program: 'shasum', args: ['-a', '256', absPath] },
      ]
    : [
        { program: 'sha256sum', args: [absPath] },
        { program: 'shasum', args: ['-a', '256', absPath] },
        { program: 'certutil', args: ['-hashfile', absPath, 'SHA256'] },
      ]

  for (const attempt of attempts) {
    let run: { exitCode: number; stdout: string; stderr: string }
    try {
      run = await songloft.command.exec(attempt.program, attempt.args, { timeout: 300_000 })
    } catch (err) {
      if (isMissingCommandError(err instanceof Error ? err.message : String(err))) continue
      return null
    }
    const digest = parseSha256Output(run.stdout)
    if (run.exitCode === 0 && digest) return digest
    if (usableExit(run)) return null
  }
  return null
}
