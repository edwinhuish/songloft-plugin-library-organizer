/* 曲库同步/延迟删源故障注入测试。
   用法：node scripts/test-library-sync.cjs */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))

const root = path.resolve(__dirname, '../')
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

function loadModule(file, sandbox, requireFn = () => ({})) {
  const source = fs.readFileSync(path.join(root, file), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  vm.runInContext(`(function (module, exports, require) {\n${js}\n})`, sandbox, { filename: file })(
    module,
    module.exports,
    requireFn,
  )
  return module.exports
}

async function main() {
  let batches = []
  let idCounter = 0
  let hostSongs = []
  let scanStatus = 200
  let unlinkErrorFor = null
  const unlinked = []
  const scanBodies = []
  const songListCalls = []

  const storageStub = {
    genId: (prefix) => `${prefix}-${++idCounter}`,
    getLibrarySyncBatches: async () => JSON.parse(JSON.stringify(batches)),
    getLibrarySyncBatchesStrict: async () => JSON.parse(JSON.stringify(batches)),
    setLibrarySyncBatches: async (value) => {
      batches = JSON.parse(JSON.stringify(value))
    },
  }

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: async (url, options) => {
      scanBodies.push({ url, options })
      return {
        ok: scanStatus >= 200 && scanStatus < 300,
        status: scanStatus,
        json: async () => ({ message: 'simulated scan failure' }),
      }
    },
    songloft: {
      plugin: {
        getToken: async () => 'plugin-token',
        getHostUrl: async () => 'http://127.0.0.1:8080',
      },
      songs: {
        localLibrary: async () => ({ root: '/music' }),
        list: async (options = {}) => {
          const offset = options.offset ?? 0
          const limit = options.limit ?? 1000
          const result = hostSongs.slice(offset, offset + limit)
          songListCalls.push({
            options,
            resultLength: result.length,
            isArray: Array.isArray(result),
          })
          return result
        },
      },
      fs: {
        unlink: async (uri) => {
          if (unlinkErrorFor && uri.includes(unlinkErrorFor))
            throw new Error('simulated unlink failure')
          unlinked.push(uri)
        },
      },
      log: { warn: () => {} },
    },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  const fsGuard = loadModule('src/lib/fs-guard.ts', sandbox)
  const musicRoot = loadModule('src/lib/music-root.ts', sandbox, (id) => {
    if (id === './fs-guard') return fsGuard
    return {}
  })
  const hostSongsModule = loadModule('src/lib/host-songs.ts', sandbox, (id) => {
    if (id === './scanner') return { invalidateScanCache: () => {} }
    throw new Error(`unexpected require ${id}`)
  })
  const librarySync = loadModule('src/lib/library-sync.ts', sandbox, (id) => {
    if (id === './music-root') return musicRoot
    if (id === './host-songs') return hostSongsModule
    if (id === './hash-cache') return { dropHashCache: async () => {}, moveHashCache: async () => {} }
    if (id === './run-lock') return { isRunLocked: () => false }
    if (id === './storage') return storageStub
    throw new Error(`unexpected require ${id}`)
  })

  const deferred = [
    {
      oldPath: '/music/Album/full.flac',
      newPaths: ['/music/Album/01.flac', '/music/Album/02.flac'],
    },
    {
      oldPath: '/music/Album/full.cue',
      newPaths: ['/music/Album/01.flac', '/music/Album/02.flac'],
    },
  ]

  scanStatus = 500
  const failedScan = await librarySync.recordLibraryChanges({
    directories: ['/music/Album'],
    musicRoot: '/music',
    deferredDeletes: deferred,
  })
  check(
    '扫描接口失败进入 error 且不删源',
    failedScan.status === 'error' && unlinked.length === 0,
    failedScan,
  )
  check('失败原因持久化', /500/.test(failedScan.lastError ?? ''), failedScan.lastError)

  scanStatus = 200
  songListCalls.length = 0
  const emptyLibrary = await hostSongsModule.listAllHostSongs()
  check('空歌曲首页正常返回而不是误报分页超限', emptyLibrary.length === 0, emptyLibrary)
  const retry = await librarySync.retryLibrarySync(failedScan.id)
  check('手动重试扫描成功后等待路径确认', retry.status === 'waiting', { retry, songListCalls })

  hostSongs = [{ id: 1, file_path: '/music/Album/01.flac' }]
  const partial = await librarySync.verifyBatch(failedScan.id, true)
  check('只确认一轨时不删除整轨或 CUE', partial.status === 'waiting' && unlinked.length === 0, {
    partial,
    unlinked,
  })
  check('等待次数递增', partial.verifyAttempts >= 1, partial.verifyAttempts)

  hostSongs = [
    { id: 1, file_path: '/music/Album/01.flac' },
    { id: 2, file_path: '/music/Album/02.flac' },
  ]
  const allConfirmed = await librarySync.verifyBatch(failedScan.id, true)
  check('全部新轨确认后才删除整轨与 CUE', allConfirmed.status === 'done' && unlinked.length === 2, {
    allConfirmed,
    unlinked,
  })
  check(
    '删除使用 music:// URI 并限制在音乐根',
    unlinked.every((uri) => uri.startsWith('music://Album/')),
    unlinked,
  )
  check('删除旧文件后再次请求扫描清理旧记录', scanBodies.length >= 3, scanBodies.length)
  const lastScan = scanBodies[scanBodies.length - 1]
  check(
    '扫描携带插件 JWT 与目录路径且不 reimport',
    new URL(lastScan.url).searchParams.get('access_token') === 'plugin-token' &&
      JSON.parse(lastScan.options.body).reimport === false &&
      JSON.parse(lastScan.options.body).paths.includes('/music/Album'),
    lastScan,
  )

  // 第二项删除失败时，第一项已完成的不能在下轮重复计数。
  unlinked.length = 0
  hostSongs = [{ id: 3, file_path: '/music/Album/new.mp3' }]
  unlinkErrorFor = 'old.cue'
  const deleteFailure = await librarySync.recordLibraryChanges({
    directories: ['/music/Album'],
    musicRoot: '/music',
    deferredDeletes: [
      { oldPath: '/music/Album/old.flac', newPaths: ['/music/Album/new.mp3'] },
      { oldPath: '/music/Album/old.cue', newPaths: ['/music/Album/new.mp3'] },
    ],
  })
  const afterDeleteFailure = await librarySync.verifyBatch(deleteFailure.id, true)
  check(
    '单个旧文件删除失败会保留该项并报错',
    afterDeleteFailure.status === 'error',
    afterDeleteFailure,
  )
  check(
    '失败项仍待删除且成功项已移除',
    afterDeleteFailure.deferredDeletes.length === 1,
    afterDeleteFailure.deferredDeletes,
  )

  // organize 结果核对。
  const organize = loadModule('src/lib/organize-result.ts', sandbox, (id) =>
    id === './music-root' ? musicRoot : {},
  )
  const requested = [{ id: 10, target_path: 'New/01.flac' }]
  const songs = new Map([[10, { id: 10, file_path: '/music/Old/01.flac' }]])
  const mismatch = organize.validateOrganizeResults(
    requested,
    songs,
    [{ id: 10, status: 'ok', file_path: '/music/Wrong/01.flac' }],
    '/music',
  )
  check('organize 返回路径不一致不计成功', mismatch.ok === 0 && mismatch.failed === 1, mismatch)
  check(
    '异常移动同时登记源目录和目标目录',
    mismatch.verifyDirectories.includes('/music/Old') &&
      mismatch.verifyDirectories.includes('/music/New'),
    mismatch.verifyDirectories,
  )
  const missing = organize.validateOrganizeResults(requested, songs, [], '/music')
  check('宿主漏回一项按失败处理', missing.failed === 1 && missing.errors.length === 1, missing)

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
