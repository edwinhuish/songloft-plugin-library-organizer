#!/usr/bin/env node
/* 修复 @songloft/jsc 平台二进制在 pnpm/npm 安装后丢失可执行位的问题。
 *
 * 背景：songloft-plugin build 用该 Go 二进制把 main.js 编译为 main.jsc
 * 字节码；包内 bin/jsc 的 mode 是 0644，安装后 execFileSync 直接 EACCES，
 * 构建静默回退纯 JS（输出 "jsc not available, keeping main.js"）。
 * 本脚本在 postinstall 阶段补齐执行位，让 JSC 始终可用。
 * Windows 上 chmod 是无操作，脚本自身永远不失败以免阻断安装。
 */
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const nodeModules = path.join(root, 'node_modules')
const candidates = []

// pnpm 布局：node_modules/.pnpm/@songloft+jsc-<platform>@<ver>/node_modules/@songloft/jsc-<platform>/bin/jsc
const pnpmDir = path.join(nodeModules, '.pnpm')
if (fs.existsSync(pnpmDir)) {
  for (const entry of fs.readdirSync(pnpmDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('@songloft+jsc-')) continue
    // "@songloft+jsc-linux-x64@2.28.1" → "@songloft/jsc-linux-x64"
    const pkg = '@' + entry.name.split('@')[1].replace('+', '/')
    candidates.push(path.join(pnpmDir, entry.name, 'node_modules', pkg, 'bin', 'jsc'))
  }
}

// npm 布局兜底：node_modules/@songloft/jsc-<platform>/bin/jsc
const scopeDir = path.join(nodeModules, '@songloft')
if (fs.existsSync(scopeDir)) {
  for (const entry of fs.readdirSync(scopeDir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^jsc-/.test(entry.name))
      candidates.push(path.join(scopeDir, entry.name, 'bin', 'jsc'))
  }
}

let ready = 0
let fixed = 0
for (const bin of candidates) {
  if (!fs.existsSync(bin)) continue
  try {
    fs.accessSync(bin, fs.constants.X_OK)
    ready++
  } catch {
    fs.chmodSync(bin, 0o755)
    fixed++
    console.log(`[fix-jsc-perms] 已补执行位: ${path.relative(root, bin)}`)
  }
}

if (ready + fixed === 0) {
  console.log('[fix-jsc-perms] 未找到 @songloft/jsc 平台二进制（可选依赖未安装？）')
} else {
  console.log(`[fix-jsc-perms] jsc 可执行位就绪（修复 ${fixed}，已就绪 ${ready}）`)
}
