#!/usr/bin/env node
/* 前端产物断言：生产构建不得包含 mock 演示数据与 mock 出口。
 *
 * 背景：mock 分支曾用 `apiMode === 'mock'`（detectMode() 的调用结果，rollup
 * 无法常量折叠）判定，配合 vite 的 inlineDynamicImports，全部演示曲库、日志、
 * 任务数据都被打进生产包。现在 mock 分支统一由 MOCK_ENABLED（顶层字面量
 * 常量）守卫，生产构建被折叠剔除；本脚本在 build 后扫描产物兜底防回归。
 *
 * 断言对象：static/ 下所有 .js 与 .html 文本产物。
 */
const fs = require('node:fs')
const path = require('node:path')

const distDir = path.resolve(__dirname, '..', 'static')

if (!fs.existsSync(distDir)) {
  console.error(
    `[verify-frontend-dist] 未找到前端产物目录 ${distDir}，请先运行 npm run build:frontend`,
  )
  process.exit(1)
}

// 这些字符串只出现在 mock 演示数据（曲目/专辑/艺术家/目录）里，真实 UI 不含静态副本。
// 注意：「东风破/周杰伦/叶惠美」是源测试的真实请求样例文案（api.ts/settings.tsx），不能作为标记。
const MOCK_MARKERS = [
  '富士山下',
  '认了吧',
  'Paranoid Android',
  '久石让',
  '千与千寻',
  '华语流行',
  '临时缓存',
]
// mock 运行态 id 前缀（仅 mock 分支生成）
const MOCK_CODE_MARKERS = ['mock-run-', 'mock-act-']

function collectFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(full))
    else if (/\.(js|html)$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = collectFiles(distDir)
const jsFiles = files.filter((file) => file.endsWith('.js'))
if (jsFiles.length === 0) {
  console.error('[verify-frontend-dist] 产物中没有任何 .js 文件，构建可能不完整')
  process.exit(1)
}

const problems = []
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8')
  for (const marker of [...MOCK_MARKERS, ...MOCK_CODE_MARKERS]) {
    if (text.includes(marker))
      problems.push(`${path.relative(distDir, file)} 包含 mock 特征串「${marker}」`)
  }
}

if (problems.length > 0) {
  console.error(`[verify-frontend-dist] 生产产物含 mock 数据/分支（${problems.length} 处）：`)
  for (const line of problems) console.error(`  - ${line}`)
  process.exit(1)
}

console.log(`[verify-frontend-dist] 通过：${files.length} 个产物文件均不含 mock 演示数据与 mock 出口`)
