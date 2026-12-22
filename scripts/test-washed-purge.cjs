/* 洗版回收区（_washed）回归测试：
   - scanWashed 正确统计文件数 / 子目录数 / 字节数；
   - purgeWashed(demo) 只统计不删除；
   - purgeWashed 递归删除回收区内的文件与空目录，且不波及回收区外的文件。
   用法：node scripts/test-washed-purge.cjs */
const fs = require('fs')
const path = require('path')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))
const root = path.resolve(__dirname, '..')

let pass = 0
let fail = 0
function check(name, condition, extra) {
  if (condition) {
    pass++
    console.log('PASS', name)
  } else {
    fail++
    console.error('FAIL', name, extra ?? '')
  }
}

const ROOT = '/music'

/** 虚拟文件系统：相对 ROOT 的路径 → { isDir, size } */
const entries = new Map()
const add = (rel, isDir, size) => entries.set(rel, { isDir, size: size || 0 })
add('_washed', true)
add('_washed/sub', true)
add('_washed/a.flac', false, 100)
add('_washed/sub/b.mp3', false, 50)
add('downloads', true)
add('downloads/keep.flac', false, 999) // 回收区外文件，必须保留

function relOf(uri) {
  const s = String(uri)
  return s.startsWith('music://') ? s.slice('music://'.length).replace(/^\/+/, '') : s
}

const host = {
  songs: {
    localLibrary: async () => ({ root: ROOT }),
    list: async () => [],
  },
  fs: {
    readdir: async (uri) => {
      const rel = relOf(uri)
      const node = entries.get(rel)
      if (!node || !node.isDir) throw new Error(`no such file or directory: ${uri}`)
      const prefix = rel ? `${rel}/` : ''
      const out = []
      for (const [k, v] of entries) {
        if (k === rel || !k.startsWith(prefix)) continue
        const rest = k.slice(prefix.length)
        if (rest.includes('/')) continue
        out.push({ name: rest, isDir: v.isDir })
      }
      return out
    },
    stat: async (uri) => {
      const node = entries.get(relOf(uri))
      if (!node) throw new Error('no such file')
      return { size: node.size }
    },
    unlink: async (uri) => {
      const rel = relOf(uri)
      if (!entries.has(rel)) throw new Error('no such file')
      entries.delete(rel)
    },
  },
  command: {
    exec: async (cmd, args) => {
      if (cmd === 'rmdir') {
        const target = args[args.length - 1]
        const rel = target.startsWith(`${ROOT}/`) ? target.slice(ROOT.length + 1) : target
        const prefix = rel ? `${rel}/` : ''
        const hasChild = [...entries.keys()].some((k) => k !== rel && k.startsWith(prefix))
        if (hasChild) return { exitCode: 1, stdout: '', stderr: 'Directory not empty' }
        entries.delete(rel)
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  },
  log: { info() {}, warn() {}, error() {} },
}

async function main() {
  const Module = require('module')
  const originalLoad = Module._load
  Module._load = function (request) {
    if (request === 'songloft' || request === '@songloft/plugin-sdk') return host
    return originalLoad.apply(this, arguments)
  }
  require.extensions['.ts'] = function (module, filename) {
    const source = fs.readFileSync(filename, 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    module._compile(js, filename)
  }
  globalThis.songloft = host

  const { scanWashed, purgeWashed, WASHED_DIR } = require(path.join(root, 'src/lib/washed.ts'))
  check('回收目录名为 _washed', WASHED_DIR === '_washed', WASHED_DIR)

  const before = await scanWashed()
  check('scanWashed 存在', before.exists === true, before)
  check('scanWashed 文件数 = 2', before.files === 2, before)
  check('scanWashed 子目录数 = 1', before.dirs === 1, before)
  check('scanWashed 字节 = 150', before.bytes === 150, before)

  const demo = await purgeWashed({ demo: true })
  check(
    'demo 只统计不删除',
    demo.removedFiles === 2 && demo.removedDirs === 1 && entries.has('_washed/a.flac'),
    demo,
  )

  const r = await purgeWashed()
  check('purge 删除 2 个文件', r.removedFiles === 2, r)
  check('purge 删除子目录', r.removedDirs >= 1, r)
  check(
    '回收区内文件已删除',
    !entries.has('_washed/a.flac') && !entries.has('_washed/sub/b.mp3'),
    [...entries.keys()],
  )
  check('回收区外文件保留', entries.has('downloads/keep.flac'), [...entries.keys()])

  const after = await scanWashed()
  check('清空后 scanWashed 文件数 = 0', after.files === 0, after)

  Module._load = originalLoad
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
