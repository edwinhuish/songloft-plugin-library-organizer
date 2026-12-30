/* 批量操作「替换文本」的扫描提交回归：
   未入库文件逐首重命名时，目录只在循环内收集，整批结束后只提交一次宿主扫描，
   不再 N 个文件提交 N 次扫描请求；目录去重后按目录提交。
   用法：node scripts/test-action-replace-scan.cjs */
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
    console.error('FAIL', name, extra === undefined ? '' : JSON.stringify(extra))
  }
}

const SOURCE = fs.readFileSync(path.join(root, 'src/lib/actions.ts'), 'utf8')
const js = ts.transpileModule(SOURCE, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function makeSandbox() {
  const calls = { scans: [], renames: [], runLog: [], runEntries: [], finalize: [], activity: [] }
  let current = null

  const queue = {
    enqueueJob: () => ({ queued: true, duplicate: false, queueId: 'q', position: 1 }),
    getCurrentRun: () => current,
    RunCancelledError: class RunCancelledError extends Error {},
    setCurrentRun: (next) => {
      current = next
    },
  }
  const logger = {
    appendTaskRunLog: async (taskId, entries, meta) => {
      calls.runLog.push({ taskId, meta })
    },
    appendTaskRunEntries: async (taskId, runId, entries) => {
      calls.runEntries.push({ taskId, runId, entries: entries.slice() })
    },
    finalizeTaskRunBatch: async (taskId, runId, patch) => {
      calls.finalize.push({ taskId, runId, patch })
    },
    logActivity: async (input) => {
      calls.activity.push(input)
    },
  }
  const storage = {
    appendRunSummary: async () => {},
    genId: (prefix) => `${prefix}-test`,
  }
  const musicRoot = {
    buildTrackPathVariants: (paths) => new Set(paths),
    commandPathError: () => ({ message: '' }),
    dedupeTrackPaths: (paths) => [...new Set(paths)],
    isPathUsableByCommand: () => true,
    isSafeLibraryRelative: () => true,
    joinPath: (a, b) => `${a}/${b}`,
    musicFileExists: async () => false,
    normalizePath: (p) => p,
    pathBasename: (p) => p.split('/').pop(),
    pathDirname: (p) => p.split('/').slice(0, -1).join('/'),
    removeMusicFile: async () => {},
    renameMusicFile: async (from, to) => {
      calls.renames.push({ from, to })
    },
    resolveMusicRoot: async () => '/music',
    songPathToLibraryRelative: () => '',
    toAbsolutePath: (p) => p,
    toLibraryRelative: (p) => p,
  }

  const modules = {
    './copy-files': { listMusicFilesRecursively: async () => [] },
    './folder-scope': { folderItemsToActionPaths: (items) => items.map((i) => i.rel) },
    './host-songs': {
      invalidateHostSongsCache: () => {},
      // 空曲库：选中文件都是「未入库」，走直接重命名分支
      listAllHostSongs: async () => [],
    },
    './hash-digest': { md5File: async () => null, sha256File: async () => null },
    './hash-cache': {
      md5FileCached: async () => null,
      dropHashCache: async () => {},
      moveHashCache: async () => {},
      pruneHashCache: async () => {},
    },
    './library-sync': {
      recordLibraryChanges: async (req) => {
        calls.scans.push(req)
        return { status: 'waiting', message: 'ok' }
      },
    },
    './logger': logger,
    './music-root': musicRoot,
    './organize-result': { validateOrganizeResults: () => ({ ok: 0, skipped: 0, failed: 0, errors: [], verifyDirectories: [] }) },
    './run-lock': { withRunLock: async (_kind, fn) => fn() },
    './run-queue': queue,
    './scanner': {},
    './storage': storage,
    './subtasks': { SUBTASK_ADAPTERS: {} },
    './types': {},
  }

  const sandbox = {
    console,
    Promise,
    Set,
    Map,
    Date,
    Error,
    String,
    Number,
    Math,
    Object,
    Array,
    JSON,
    setTimeout,
    clearTimeout,
    songloft: { log: { warn() {}, error() {} } },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  const module = { exports: {} }
  vm.runInContext(`(function (module, exports, require) {\n${js}\n})`, sandbox, {
    filename: 'src/lib/actions.ts',
  })(module, module.exports, (request) => {
    if (request in modules) return modules[request]
    throw new Error(`unexpected require ${request}`)
  })
  return { actions: module.exports, calls }
}

function makeJob(trackPaths, params) {
  const uniquePaths = [...new Set(trackPaths)]
  return {
    queueId: 'q1',
    dedupeKey: 'q1',
    kind: 'action',
    taskId: 'action-replace',
    label: '替换文本',
    demo: false,
    trigger: 'manual',
    queuedAt: new Date().toISOString(),
    actionKey: 'replace',
    payload: {
      req: { action: 'replace', trackPaths: uniquePaths, params },
      uniquePaths,
      trackPaths: new Set(uniquePaths),
      folderPaths: [],
    },
  }
}

async function main() {
  const { actions, calls } = makeSandbox()
  const paths = [
    '/music/downloads/a/旧1.flac',
    '/music/downloads/a/旧2.flac',
    '/music/downloads/a/旧3.flac',
  ]
  await actions.executeActionJob(
    makeJob(paths, { rules: [{ from: '旧', to: '新' }], scope: ['文件名'] }),
  )

  check('三首未入库文件都完成了重命名', calls.renames.length === 3, calls.renames)
  check('整批只提交一次宿主扫描', calls.scans.length === 1, calls.scans)
  check(
    '扫描目录按目录去重后提交',
    calls.scans.length === 1 &&
      Array.isArray(calls.scans[0].directories) &&
      calls.scans[0].directories.length === 1 &&
      calls.scans[0].directories[0] === '/music/downloads/a',
    calls.scans[0]?.directories,
  )

  // 不同目录的两首：仍只提交一次，目录去重为 2 条
  const second = makeSandbox()
  await second.actions.executeActionJob(
    makeJob(['/music/downloads/a/旧1.flac', '/music/downloads/b/旧2.flac'], {
      rules: [{ from: '旧', to: '新' }],
      scope: ['文件名'],
    }),
  )
  check(
    '跨目录多文件也只提交一次扫描（两条目录）',
    second.calls.scans.length === 1 && second.calls.scans[0].directories.length === 2,
    second.calls.scans,
  )

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
