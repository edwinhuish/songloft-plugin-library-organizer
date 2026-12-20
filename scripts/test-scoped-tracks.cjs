/* 曲目范围扫描调度测试：pending 首响应、缓存 done、TTL 过期重扫、
   shouldStop 取消旧扫描、LRU 上限。全部使用内存目录树与可控时钟。
   用法：node scripts/test-scoped-tracks.cjs */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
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

function transpile(file) {
  return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

/** 装载真实 fs-guard：scanner 的 readDirOnce/walk 依赖其超时语义 */
function loadFsGuard(songloftRef) {
  const module = { exports: {} }
  const sandbox = {
    module,
    exports: module.exports,
    require: () => {
      throw new Error('fs-guard has no deps')
    },
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Math,
    Map,
    Set,
    Array,
    String,
    Number,
    Object,
    Boolean,
    RegExp,
    Error,
    songloft: songloftRef,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(transpile('src/lib/fs-guard.ts'), sandbox, { filename: 'src/lib/fs-guard.ts' })
  return module.exports
}

/* 内存目录树 */
const dirs = {
  '': ['music', 'Other'],
  music: ['a.mp3', 'sub'],
  'music/sub': ['b.mp3'],
  Other: ['d.mp3'],
}
let readdirCount = 0
const memoryFs = {
  async readdir(uri) {
    readdirCount++
    const rel = String(uri).replace(/^music:\/\//, '')
    if (!(rel in dirs)) throw new Error(`missing dir ${rel}`)
    return dirs[rel].map((name) => {
      const child = rel ? `${rel}/${name}` : name
      return { name, isDir: child in dirs }
    })
  },
}

/** 可控时钟 */
const clock = { now: 1_000_000 }

function loadScanner() {
  const scope = (function loadPure(file) {
    const module = { exports: {} }
    const sandbox = {
      module,
      exports: module.exports,
      require: () => ({}),
      console,
      Map,
      Set,
      Array,
      String,
      Object,
      Boolean,
      RegExp,
      JSON,
    }
    vm.createContext(sandbox)
    vm.runInContext(transpile(file), sandbox, { filename: file })
    return module.exports
  })('src/lib/folder-scope.ts')
  const songloft = { fs: memoryFs, log: { info() {}, warn() {}, error() {} } }
  const modules = new Map([
    ['./folder-scope', scope],
    ['./fs-guard', loadFsGuard(songloft)],
  ])
  const module = { exports: {} }
  const sandbox = {
    module,
    exports: module.exports,
    require(request) {
      if (modules.has(request)) return modules.get(request)
      if (request === './host-scan-config') {
        return { getHostScanExcludes: async () => [], isExcludedByHost: () => false }
      }
      if (request === './music-root') {
        return {
          normalizePath: (value) => String(value).replace(/\\/g, '/'),
          resolveMusicRoot: async () => null,
          buildTrackPathVariants: (paths) =>
            new Set(paths.map((p) => String(p).replace(/\\/g, '/'))),
        }
      }
      if (request === './types') {
        return { formatFromFilename: (name) => (name.endsWith('.mp3') ? 'mp3' : null) }
      }
      throw new Error(`unexpected require ${request}`)
    },
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    Array,
    String,
    Number,
    Object,
    Boolean,
    RegExp,
    Error,
    Date: { now: () => clock.now },
    songloft,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(transpile('src/lib/scanner.ts'), sandbox, { filename: 'src/lib/scanner.ts' })
  return { scanner: module.exports }
}

/** 轮询等待范围扫描落地到缓存（getScopedTracks 从 pending 收敛到 done） */
async function waitForDone(scanner, fetchSongs, dirs, label) {
  const deadline = clock.now + 2000
  for (;;) {
    const outcome = scanner.getScopedTracks(fetchSongs, dirs, [])
    if (outcome.kind === 'done') return outcome
    if (clock.now > deadline) throw new Error(`waitFor 超时：${label}`)
    clock.now += 5
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function main() {
  const fetchSongs = async () => []

  // 1. 首次请求 pending 首响应，后台扫描落地后变 done
  {
    const { scanner } = loadScanner()
    const first = scanner.getScopedTracks(fetchSongs, ['music'], [])
    check('首次请求返回 pending 不阻塞', first.kind === 'pending', first.kind)
    const done = await waitForDone(scanner, fetchSongs, ['music'], '范围扫描落地')
    check('后台扫描落地后返回 done', done.kind === 'done')
    check('music 子树曲目数正确（含子目录）', done.tracks.length === 2, done.tracks.length)
    const before = readdirCount
    const again = scanner.getScopedTracks(fetchSongs, ['music'], [])
    check('TTL 内命中缓存不再扫描', again.kind === 'done' && readdirCount === before)

    // 2. TTL 过期后重新扫描（readdir 计数增加）
    clock.now += 61_000
    const expired = scanner.getScopedTracks(fetchSongs, ['music'], [])
    check('TTL 过期回到 pending', expired.kind === 'pending', expired.kind)
    await waitForDone(scanner, fetchSongs, ['music'], '过期重扫落地')
    check('TTL 过期后重新遍历目录', readdirCount > before, `${before} -> ${readdirCount}`)

    // 3. 取代语义：扫描进行中切到不同 key，旧扫描被取消、新 key 落地
    scanner.invalidateScanCache()
    check('失效后 pending', scanner.getScopedTracks(fetchSongs, ['music'], []).kind === 'pending')
    // 立即切换 key：旧 walk 应在批次边界退出
    const switched = scanner.getScopedTracks(fetchSongs, ['Other'], [])
    check('切换 key 仍 pending（取代旧扫描）', switched.kind === 'pending')
    const otherDone = await waitForDone(scanner, fetchSongs, ['Other'], 'Other 落地')
    check('新 key 扫描落地', otherDone.kind === 'done' && otherDone.tracks.length === 1)
    // 旧 key 未被落地（被取消）
    const oldKey = scanner.getScopedTracks(fetchSongs, ['music'], [])
    check('被取代的旧 key 回到 pending 重新扫', oldKey.kind === 'pending', oldKey.kind)
  }

  // 4. LRU 上限：超过 TRACKS_CACHE_MAX 后最旧的被淘汰（间接验证不报错且仍能 done）
  {
    const { scanner } = loadScanner()
    const keys = [['music'], ['Other'], ['music/sub']]
    for (const k of keys) {
      await waitForDone(scanner, fetchSongs, k, `LRU ${k[0]}`)
    }
    const last = scanner.getScopedTracks(fetchSongs, ['music/sub'], [])
    check('LRU 内仍命中缓存', last.kind === 'done', last.kind)
  }

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
