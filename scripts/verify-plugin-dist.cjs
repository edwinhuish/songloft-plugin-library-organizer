#!/usr/bin/env node
/* 插件产物断言：dist/_build 必须包含可发布的 main 与清单，且显式报告 JSC 启用状态。
 *
 * songloft-plugin build 会尝试用 @songloft/jsc 把 main.js 编译为 main.jsc
 * 字节码（main 字段随之变为 main.jsc）；jsc 不可用时静默回退 main.js。
 * 本脚本断言产物完整、manifest.main 与实际文件一致，并显式打印 JSC 状态，
 * 避免构建链静默降级而不被察觉。
 *
 * 另断言静态资源引用自洽（构建目录 + 发布 zip 双层）：
 * 发布工具链给部分产物追加二级内容 hash 时只重写 HTML/CSS 引用，绝不重写
 * JS 之间的 import 路径；宿主对缺失文件按 SPA 回退返回 index.html（text/html），
 * 浏览器以 MIME 错误拒载（2026-12 真机 logs 页白屏根因）。引用提取与解析
 * 镜像 builder 的 resolveRef 语义：跳过协议/绝对/data URI，static/ 前缀相对
 * static 根解析，其余相对引用文件自身位置解析。
 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

const buildDir = path.resolve(__dirname, '..', 'dist', '_build')
const staticDir = path.join(buildDir, 'static')

function fail(messages) {
  for (const line of messages) console.error(`[verify-plugin-dist] ${line}`)
  process.exit(1)
}

const REF_EXT = /\.(?:js|mjs|css|woff2?|svg|png|jpe?g|webp|ico)$/i
const SKIP_REF_RE = /^(?:[a-z]+:|\/\/|#|data:|blob:|mailto:)/i

/** 从 HTML/CSS/JS 文本中提取静态文件引用（镜像 builder 重写时关注的形态） */
function extractRefs(text) {
  const refs = new Set()
  const patterns = [
    /\b(?:src|href)\s*=\s*(["'])([^"']+)\1/gi, // HTML src/href 属性
    /\bimport\s*\(\s*(["'])([^"']+)\1\s*\)/g, // JS 动态 import（路由 chunk 断链形态）
    /\bnew\s+URL\s*\(\s*(["'])([^"']+)/g, // JS new URL(...) 资源引用
    /\burl\(\s*(['"]?)([^'")]+)\1\s*\)/gi, // CSS url()
    /\b@import\s+(["'])([^"']+)\1/gi, // CSS @import
  ]
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      if (m[2]) refs.add(m[2])
    }
  }
  return refs
}

/** 把引用解析为相对 static/ 的路径；不可解析（外部/绝对/data URI）返回 null */
function resolveRef(raw, fromFileRel) {
  if (!raw || SKIP_REF_RE.test(raw) || raw.startsWith('/')) return null
  let bare = raw
  const cut = bare.search(/[?#]/)
  if (cut >= 0) bare = bare.slice(0, cut)
  if (!REF_EXT.test(bare)) return null
  if (bare.startsWith('static/')) return bare.slice('static/'.length)
  if (bare.startsWith('./')) bare = bare.slice(2)
  const fromDir = path.posix.dirname(fromFileRel)
  return fromDir === '.' ? bare : path.posix.normalize(path.posix.join(fromDir, bare))
}

function walkFiles(dir, prefix = '') {
  const out = []
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    if (fs.statSync(full).isDirectory()) out.push(...walkFiles(full, rel))
    else out.push(rel)
  }
  return out
}

/** 构建目录内：HTML/CSS/JS 引用的静态文件必须真实存在 */
function staticRefProblems() {
  const files = new Set(walkFiles(staticDir))
  if (!files.has('index.html')) return ['static/index.html 缺失（前端构建产物未就绪）']
  const problems = []
  for (const rel of files) {
    if (!/\.(?:html|css|js|mjs)$/i.test(rel)) continue
    const text = fs.readFileSync(path.join(staticDir, rel), 'utf8')
    for (const raw of extractRefs(text)) {
      const target = resolveRef(raw, rel)
      if (target && !files.has(target)) {
        problems.push(`static/${rel} 引用 ${raw} → static/${target} 不存在`)
      }
    }
  }
  return problems
}

/** 发布 zip 内：index.html 引用与 manifest.main 必须在 zip 内可解析（防打包陈旧产物） */
async function zipRefProblems(manifest) {
  const zipPath = path.resolve(buildDir, '..', `${manifest.entryPath}.jsplugin.zip`)
  if (!fs.existsSync(zipPath)) return [`发布包缺失：${zipPath}（需要重新 npm run build）`]
  const req = createRequire(
    fs.realpathSync(path.join(__dirname, '..', 'node_modules', '@songloft', 'plugin-builder', 'package.json')),
  )
  const JSZip = req('jszip')
  const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
  const problems = []
  const indexEntry = zip.file('static/index.html')
  if (!indexEntry) return ['zip 内缺少 static/index.html']
  if (!zip.file(manifest.main)) problems.push(`zip 内缺少 ${manifest.main}`)
  const html = await indexEntry.async('string')
  for (const raw of extractRefs(html)) {
    const target = resolveRef(raw, 'static/index.html')
    if (target && !zip.file(`static/${target}`)) {
      problems.push(`zip index.html 引用 ${raw} → zip 内 static/${target} 缺失（发布包可能由陈旧产物打包）`)
    }
  }
  return problems
}

async function main() {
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

  if (fs.existsSync(staticDir)) problems.push(...staticRefProblems())
  else problems.push('dist/_build/static 缺失（前端构建产物未打包）')

  if (manifest && manifest.entryPath && manifest.main) {
    problems.push(...(await zipRefProblems(manifest)))
  }

  if (problems.length > 0) {
    fail([`插件产物校验失败（${problems.length} 处）：`, ...problems.map((p) => `  - ${p}`)])
  }

  const entry = manifest.main
  if (hasJsc) {
    console.log(`[verify-plugin-dist] 通过：JSC 已启用（${entry} 字节码产物，entryHash/zipHash 就绪，静态引用与 zip 自洽）`)
  } else {
    console.log(`[verify-plugin-dist] 通过（警告）：JSC 未启用，产物为纯 JS ${entry}`)
    console.log('[verify-plugin-dist] 构建输出应包含 "jsc not available"；排查 @songloft/jsc 平台二进制执行位（npm install 会自动修复）')
  }
}

main().catch((err) => fail([`产物校验脚本异常：${err && err.stack ? err.stack : err}`]))
