/* 批量操作实时日志回归测试：executeActionJob 复用子任务适配器时，
   必须像 executor 一样在运行开始落 running 批次头、节流追加逐条日志、
   结束回填批次头并写运行摘要；适配器经 ctx.log 上报的条目只记录一次。
   用法：node scripts/test-action-live-log.cjs */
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
  const calls = {
    runLog: [],
    runEntries: [],
    finalize: [],
    summaries: [],
    activity: [],
  }
  let current = null
  let adapterImpl = null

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
      calls.runLog.push({ taskId, entries: entries.slice(), meta })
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
    appendRunSummary: async (summary) => {
      calls.summaries.push(summary)
    },
    genId: (prefix) => `${prefix}-test`,
  }
  const subtasks = {
    SUBTASK_ADAPTERS: {
      organize: async (ctx) => {
        if (adapterImpl) return adapterImpl(ctx)
        ctx.reportProgress({ processed: 0, total: 1 })
        ctx.log({ time: '12:00:01', level: 'info', subtask: 'organize', message: 'A → B' })
        ctx.reportProgress({ processed: 1, total: 1 })
        return { entries: [] }
      },
    },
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
    renameMusicFile: async () => {},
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
      listAllHostSongs: async () => [],
    },
    './hash-digest': { md5File: async () => null, sha256File: async () => null },
    './hash-cache': {
      md5FileCached: async () => null,
      dropHashCache: async () => {},
      moveHashCache: async () => {},
      pruneHashCache: async () => {},
    },
    './library-sync': { recordLibraryChanges: async () => ({}) },
    './logger': logger,
    './music-root': musicRoot,
    './organize-result': { validateOrganizeResults: () => [] },
    './run-lock': { withRunLock: async (_kind, fn) => fn() },
    './run-queue': queue,
    './scanner': {},
    './storage': storage,
    './subtasks': subtasks,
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
  vm.runInContext(
    `(function (module, exports, require) {\n${js}\n})`,
    sandbox,
    { filename: 'src/lib/actions.ts' },
  )(module, module.exports, (request) => {
    if (request in modules) return modules[request]
    throw new Error(`unexpected require ${request}`)
  })
  return { actions: module.exports, calls, setAdapter: (fn) => (adapterImpl = fn) }
}

async function main() {
  const { actions, calls } = makeSandbox()
  await actions.executeActionJob({
    queueId: 'q1',
    dedupeKey: 'q1',
    kind: 'action',
    taskId: 'action-organize',
    label: '整理文件 · 1 首',
    demo: false,
    trigger: 'manual',
    queuedAt: new Date().toISOString(),
    actionKey: 'organize',
    payload: {
      req: { action: 'organize', trackPaths: ['music://a.flac'], params: {} },
      uniquePaths: ['music://a.flac'],
      trackPaths: new Set(['music://a.flac']),
      folderPaths: [],
    },
  })

  const header = calls.runLog[0]
  check('运行开始落 running 批次头', !!header, calls.runLog)
  check('批次头 taskId 为 action-organize', header && header.taskId === 'action-organize', header)
  check('批次头状态为 running', header && header.meta.status === 'running', header)
  check('批次头 id 与 CurrentRun.runId 一致', header && header.meta.id === 'act-test', header)
  check(
    '批次头包含开始日志',
    header && header.entries.some((e) => e.message.includes('批量操作「整理文件」开始')),
    header,
  )

  const appended = calls.runEntries.flatMap((item) => item.entries)
  check(
    '适配器 ctx.log 经 appendTaskRunEntries 流式写入',
    appended.some((e) => e.message === 'A → B'),
    appended,
  )
  check(
    '结束日志经强制冲刷写入运行文件',
    appended.some((e) => e.message.includes('批量操作「整理文件」完成')),
    appended,
  )
  check('回填批次头为 success', calls.finalize[0]?.patch?.status === 'success', calls.finalize)
  check(
    '运行摘要 taskId 为 action-organize',
    calls.summaries[0]?.taskId === 'action-organize' && calls.summaries[0]?.status === 'success',
    calls.summaries,
  )

  const activityEntries = calls.activity[0]?.entries ?? []
  const adapterMatches = activityEntries.filter((e) => e.message === 'A → B')
  check('操作日志中适配器条目只记录一次（无重复）', adapterMatches.length === 1, activityEntries)
  check(
    '操作日志保留完整开始与结束条目',
    activityEntries.some((e) => e.message.includes('开始')) &&
      activityEntries.some((e) => e.message.includes('完成')),
    activityEntries,
  )

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
