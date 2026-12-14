#!/usr/bin/env node
/* 插件产物断言：dist/_build 必须包含可发布的 main 与清单，且显式报告 JSC 启用状态。
 *
 * songloft-plugin build 会尝试用 @songloft/jsc 把 main.js 编译为 main.jsc
 * 字节码（main 字段随之变为 main.jsc）；jsc 不可用时静默回退 main.js。
 * 本脚本断言产物完整、manifest.main 与实际文件一致，并显式打印 JSC 状态，
 * 避免构建链静默降级而不被察觉。
 */
const fs = require('node:fs')
const path = require('node:path')

const buildDir = path.resolve(__dirname, '..', 'dist', '_build')

function fail(messages) {
  for (const line of messages) console.error(`[verify-plugin-dist] ${line}`)
  process.exit(1)
}

if (!fs.existsSync(buildDir)) {
  fail([`未找到插件构建目录 ${buildDir}，请先运行 npm run build:plugin`])
}

const problems = []
let manifest = null
try {
  manifest = JSON.parse(fs.readFileSync(path.join(buildDir, 'plugin.json'), 'utf8'))
} catch (err) {
  problems.push(`plugin.json 读取/解析失败: ${err.message}`)
}

if (manifest) {
  if (!manifest.main) problems.push('plugin.json 缺少 main 字段')
  else if (!fs.existsSync(path.join(buildDir, manifest.main)))
    problems.push(`plugin.json main 指向 ${manifest.main}，但该文件不存在`)
  if (!manifest.entryHash || !manifest.zipHash)
    problems.push('plugin.json 缺少 entryHash/zipHash（需要重新 songloft-plugin build）')
}

const hasJsc = fs.existsSync(path.join(buildDir, 'main.jsc'))
const hasJs = fs.existsSync(path.join(buildDir, 'main.js'))
if (!hasJsc && !hasJs) problems.push('产物中既没有 main.jsc 也没有 main.js')

if (problems.length > 0) fail([`插件产物校验失败（${problems.length} 处）：`, ...problems.map((p) => `  - ${p}`)])

const entry = manifest.main
if (hasJsc) {
  console.log(`[verify-plugin-dist] 通过：JSC 已启用（${entry} 字节码产物，entryHash/zipHash 就绪）`)
} else {
  console.log(`[verify-plugin-dist] 通过（警告）：JSC 未启用，产物为纯 JS ${entry}`)
  console.log('[verify-plugin-dist] 构建输出应包含 "jsc not available"；排查 @songloft/jsc 平台二进制执行位（npm install 会自动修复）')
}
