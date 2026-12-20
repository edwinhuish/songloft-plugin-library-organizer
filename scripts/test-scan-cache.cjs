/* 磁盘概况扫描调度测试：缓存命中、TTL 过期后台刷新、pending 首响应、
   失效联动与「名字含 .. 的目录不参与遍历」。全部使用内存目录树与可控时钟。
   用法：node scripts/test-scan-cache.cjs */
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

function loadPure(file) {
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
}

/* 内存目录树：we..ird 的名字含 ..，宿主 fs 桥按子串拒绝，扫描必须跳过 */
const dirs = {
  '': ['music', 'we..ird', 'Other'],
  music: ['a.mp3', 'sub'],
  'music/sub': ['b.mp3'],
  'we..ird': ['c.mp3'],
  Other: ['d.mp3'],
}
const readdirUris = []
const memoryFs = {
  async readdir(uri) {
    readdirUris.push(String(uri))
    const rel = String(uri).replace(/^music:\/\//, '')
    if (!(rel in dirs)) throw new Error(`missing dir ${rel}`)
    return dirs[rel].map((name) => {
      const child = rel ? `${rel}/${name}` : name
      return { name, isDir: child in dirs }
    })
  },
}

/** 可控时钟：scanner 的缓存 TTL 判断只依赖 Date.now */
const clock = { now: 1_000_000 }

function loadScanner() {
  const scope = loadPure('src/lib/folder-scope.ts')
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

/** 轮询等待后台扫描落地（getLibraryDiskScan 从 pending/stale 收敛到 fresh） */
async function waitForFresh(scanner, fetchSongs, label) {
  const deadline = Date.now() + 2000
  for (;;) {
    const outcome = scanner.getLibraryDiskScan(fetchSongs)
    if (outcome.kind === 'fresh') return outcome
    if (Date.now() > deadline) throw new Error(`waitFor 超时：${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function countDirs(node) {
  let n = 0
  for (const c of node.children ?? []) n += 1 + countDirs(c)
  return n
}

async function main() {
  const { scanner } = loadScanner()
  const fetchSongs = async () => []

  // 1. 首次请求 pending 首响应，后台扫描落地后变 fresh
  check(
    '首次请求返回 pending 不阻塞',
    scanner.getLibraryDiskScan(fetchSongs).kind === 'pending',
    scanner.getLibraryDiskScan(fetchSongs).kind,
  )
  const first = await waitForFresh(scanner, fetchSongs, '首次扫描落地')
  check('后台扫描落地后返回 fresh', first.kind === 'fresh')
  check(
    '目录数正确（排除名含 .. 的目录）',
    countDirs(first.result.tree) === 3,
    countDirs(first.result.tree),
  )
  check('曲目数正确', first.result.tracks.length === 3, first.result.tracks.length)
  check(
    '名含 .. 的目录从未被 readdir',
    !readdirUris.some((u) => u.includes('..')),
    readdirUris.join(','),
  )

  // 2. TTL 内重复请求直接命中缓存，不重新扫描
  const again = scanner.getLibraryDiskScan(fetchSongs)
  check('TTL 内命中缓存', again.kind === 'fresh' && again.result === first.result, again.kind)

  // 3. 失效后回到 pending；进行中的扫描不会叠加第二次遍历
  scanner.invalidateScanCache()
  check('失效后回到 pending', scanner.getLibraryDiskScan(fetchSongs).kind === 'pending')
  check('扫描进行中不启动第二次扫描', scanner.getLibraryDiskScan(fetchSongs).kind === 'pending')
  const rescanned = await waitForFresh(scanner, fetchSongs, '失效后重扫落地')
  check('失效后重新扫描落地 fresh', countDirs(rescanned.result.tree) === 3)

  // 4. TTL 过期返回旧值（stale）并后台刷新，刷新落地后回到 fresh
  clock.now += 10 * 60_000 + 1
  const stale = scanner.getLibraryDiskScan(fetchSongs)
  check(
    'TTL 过期返回 stale 旧值',
    stale.kind === 'stale' && countDirs(stale.result.tree) === 3,
    stale.kind,
  )
  const refreshed = await waitForFresh(scanner, fetchSongs, '过期缓存后台刷新落地')
  check('过期缓存由后台扫描刷新', refreshed.kind === 'fresh')

  // 5. forceRefresh 跳过 TTL 强制重扫（重新扫描曲库按钮）
  const forced = scanner.getLibraryDiskScan(fetchSongs, { forceRefresh: true })
  check('强制刷新不直接回 fresh', forced.kind !== 'fresh', forced.kind)
  const after = await waitForFresh(scanner, fetchSongs, '强制重扫落地')
  check('强制重扫后回到 fresh', after.kind === 'fresh')

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
