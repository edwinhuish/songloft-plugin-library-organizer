/* storage 读取保护 + 同步批次淘汰语义 + 库同步写链串行测试。
   用法：node scripts/test-storage-guard.cjs */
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
  vm.runInContext(
    `(function (module, exports, require) {\n${js}\n})`,
    sandbox,
    { filename: file },
  )(module, module.exports, requireFn)
  return module.exports
}

function makeBatch(id, status) {
  return {
    id,
    createdAt: `t-${id}`,
    updatedAt: `t-${id}`,
    directories: ['/music'],
    status,
    scanRequested: status === 'waiting',
    message: '',
    attempts: 0,
    ...(status === 'waiting'
      ? { deferredDeletes: [{ oldPath: `/music/${id}.flac`, newPaths: [`/music/new-${id}.flac`] }] }
      : {}),
  }
}

async function main() {
  // 可控宿主 storage：数据放 Map，get 可注入瞬时故障
  const data = new Map()
  let getShouldThrow = false
  let setCalls = 0
  // persistentStorage 独立命名空间（凭据类数据落点），与普通 storage 分开计数
  const persistentData = new Map()
  const deleteCalls = []
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    songloft: {
      log: { warn: () => {}, error: () => {} },
      plugin: {
        getToken: async () => 'plugin-token',
        getHostUrl: async () => 'http://127.0.0.1:8080',
      },
      storage: {
        async get(key) {
          if (getShouldThrow) throw new Error('storage 瞬时故障')
          return data.has(key) ? data.get(key) : null
        },
        async set(key, value) {
          setCalls++
          data.set(key, value)
        },
        async delete(key) {
          deleteCalls.push(key)
          data.delete(key)
        },
      },
      persistentStorage: {
        async get(key) {
          return persistentData.has(key) ? persistentData.get(key) : null
        },
        async set(key, value) {
          persistentData.set(key, value)
        },
      },
    },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  // storage.ts 运行时依赖 scrape-sources、organize-name 与 types；被测函数不触及其值，用最小桩
  const storage = loadModule('src/lib/storage.ts', sandbox, (id) => {
    if (id === './scrape-sources') return { findSourceDefById: () => null }
    if (id === './organize-name') return { synthesizeOrganizeTemplate: () => '' }
    if (id === './types') {
      return {
        DEFAULT_GENERAL_SETTINGS: {},
        DEFAULT_SOURCE_OPTIONS: {},
        DEFAULT_VOICEPRINT_SETTINGS: {},
      }
    }
    throw new Error(`unexpected require ${id}`)
  })

  /* ---------- 淘汰语义：条数上限只裁剪已完成批次 ---------- */

  const interleaved = []
  for (let i = 0; i < 120; i++) {
    if (i < 5) interleaved.push(makeBatch(`w${i}`, 'waiting'))
    interleaved.push(makeBatch(`d${i}`, 'done'))
  }
  await storage.setLibrarySyncBatches(interleaved)
  const kept = await storage.getLibrarySyncBatchesStrict()
  check('waiting 批次全量保留', kept.filter((b) => b.status === 'waiting').length === 5, kept.length)
  check('done 批次裁剪到 100', kept.filter((b) => b.status === 'done').length === 100, kept.length)
  check(
    '被裁的是最旧 done（d0..d19）',
    !kept.some((b) => /^d([0-9]|1[0-9])$/.test(b.id)) && kept.some((b) => b.id === 'd20'),
    kept.slice(0, 5).map((b) => b.id),
  )
  check(
    'waiting 的延迟删源凭据保留',
    (kept.find((b) => b.id === 'w2')?.deferredDeletes?.length ?? 0) === 1,
  )

  const underLimit = []
  for (let i = 0; i < 99; i++) underLimit.push(makeBatch(`u${i}`, 'done'))
  underLimit.push(
    makeBatch('x0', 'waiting'),
    makeBatch('x1', 'error'),
    makeBatch('x2', 'pending'),
    makeBatch('x3', 'scanning'),
    makeBatch('x4', 'waiting'),
  )
  await storage.setLibrarySyncBatches(underLimit)
  const kept2 = await storage.getLibrarySyncBatchesStrict()
  check('总数 104 但 done 未超上限时不裁剪', kept2.length === 104, kept2.length)
  check('全部未完成状态原样保留', kept2.filter((b) => b.status !== 'done').length === 5)

  /* ---------- 严格读：键缺失回退默认值 ---------- */

  // 淘汰测试已写入批次键，清空后再验证「键不存在」分支
  data.clear()
  check(
    '键不存在时严格读回退默认值',
    JSON.stringify(await storage.getTasksStrict()) === '[]' &&
      JSON.stringify(await storage.getRunHistoryStrict()) === '{}' &&
      JSON.stringify(await storage.getLibrarySyncBatchesStrict()) === '[]',
  )

  /* ---------- 严格读：storage 故障时抛错且不写回 ---------- */

  data.set('tasks__definitions', [
    {
      id: 't1',
      name: '任务一',
      enabled: true,
      subtasks: ['scrape'],
      schedule: { kind: 'daily', time: '02:00' },
    },
  ])
  data.set('tasks__run_history', {
    t1: [
      {
        id: 'r0',
        taskId: 't1',
        startedAt: 'x',
        duration: '1s',
        status: 'success',
        trigger: 'manual',
        demo: false,
        entryCount: 0,
      },
    ],
  })
  data.set('library__sync_batches', [makeBatch('b1', 'waiting')])

  getShouldThrow = true
  setCalls = 0
  let threw = false
  try {
    await storage.getTasksStrict()
  } catch {
    threw = true
  }
  check('storage 故障时 getTasksStrict 抛错', threw)
  threw = false
  try {
    await storage.appendRunSummary({
      id: 'r1',
      taskId: 't1',
      startedAt: 'x',
      duration: '1s',
      status: 'success',
      trigger: 'manual',
      demo: false,
      entryCount: 0,
    })
  } catch {
    threw = true
  }
  check('storage 故障时 appendRunSummary 拒绝写入', threw && setCalls === 0, { threw, setCalls })
  const historyAfter = data.get('tasks__run_history')
  check(
    '运行历史未被空对象覆盖',
    historyAfter.t1.length === 1 && historyAfter.t1[0].id === 'r0',
    historyAfter,
  )
  const tasksAfter = await storage.getTasks() // 宽松读对照
  check(
    '宽松读在故障时回退默认值（展示路径可用）',
    Array.isArray(tasksAfter) && tasksAfter.length === 0,
    tasksAfter,
  )
  getShouldThrow = false

  /* ---------- 库同步写链：并发登记不丢批次 ---------- */

  const librarySync = loadModule('src/lib/library-sync.ts', sandbox, (id) => {
    if (id === './storage') return storage
    if (id === './host-songs') {
      return { listAllHostSongs: async () => [], invalidateHostSongsCache: () => {} }
    }
    if (id === './music-root') {
      return {
        normalizePath: (p) => p,
        removeMusicFile: async () => {},
        resolveMusicRoot: async () => '/music',
      }
    }
    if (id === './run-lock') return { isRunLocked: () => false }
    if (id === './hash-cache') return { dropHashCache: async () => {}, moveHashCache: async () => {} }
    throw new Error(`unexpected require ${id}`)
  })

  const [r1, r2] = await Promise.all([
    librarySync.recordLibraryChanges({ directories: ['/music/A'] }),
    librarySync.recordLibraryChanges({ directories: ['/music/B'] }),
  ])
  const all = await storage.getLibrarySyncBatchesStrict()
  check(
    '并发登记批次互不覆盖（写链串行）',
    all.length === 3 &&
      all.some((b) => b.id === 'b1') &&
      all.some((b) => b.id === r1.id) &&
      all.some((b) => b.id === r2.id),
    all.map((b) => b.id),
  )
  check('登记后扫描已受理进入 waiting', r1.status === 'waiting' && r2.status === 'waiting', [
    r1.status,
    r2.status,
  ])

  /* ---------- 严格读贯通到库同步写路径 ---------- */

  getShouldThrow = true
  setCalls = 0
  threw = false
  let message = ''
  try {
    await librarySync.retryLibrarySync('b1')
  } catch (err) {
    threw = true
    message = err instanceof Error ? err.message : String(err)
  }
  check('storage 故障时 retryLibrarySync 抛出真实错误', threw && !message.includes('不存在'), message)
  check('storage 故障时不发生批次写回', setCalls === 0, setCalls)
  threw = false
  try {
    await librarySync.verifyBatch('b1')
  } catch {
    threw = true
  }
  check('storage 故障时 verifyBatch 拒绝而不是按空列表跳过', threw && setCalls === 0, {
    threw,
    setCalls,
  })
  getShouldThrow = false

  const finalBatches = await storage.getLibrarySyncBatchesStrict()
  check(
    '故障期间批次数据原样保留',
    finalBatches.length === 3 && finalBatches.every((b) => b.status === 'waiting'),
    finalBatches.map((b) => `${b.id}:${b.status}`),
  )

  /* ---------- 凭据类数据持久化（persistentStorage 跨插件重装保留） ---------- */

  // 写入必须落到 persistentStorage，且普通 storage 的旧键被清理
  await storage.setAcoustIdKey('key-after-save')
  check(
    'AcoustID key 写入 persistentStorage',
    persistentData.get('settings__acoustid_key') === 'key-after-save',
  )
  check(
    '写入后普通 storage 不再保留 AcoustID 旧键',
    !data.has('settings__acoustid_key') && deleteCalls.includes('settings__acoustid_key'),
    [...deleteCalls],
  )

  // 旧数据迁移：普通 storage 有旧键、persistent 为空 → 读时迁入并删旧键
  // 先清掉上一段写入留下的 persistent 值，模拟「重装后持久存储为空」的场景
  persistentData.clear()
  data.set('settings__acoustid_key', 'legacy-key')
  const migratedKey = await storage.getAcoustIdKey()
  check(
    '旧普通键值读出并迁入 persistent',
    migratedKey === 'legacy-key' &&
      persistentData.get('settings__acoustid_key') === 'legacy-key',
  )
  check('迁移后删除普通旧键', !data.has('settings__acoustid_key'), [...deleteCalls])

  // persistent 已有值时不再回读普通键（避免被残留旧数据覆盖）
  data.set('settings__acoustid_key', 'stale')
  check('persistent 优先于残留旧键', (await storage.getAcoustIdKey()) === 'legacy-key')

  // 检索源凭据同构验证
  await storage.setSourceCredentials({ qq: { cookie: 'qm_keyst=x' } })
  check(
    '检索源凭据写入 persistentStorage',
    JSON.stringify(persistentData.get('settings__credentials')) ===
      JSON.stringify({ qq: { cookie: 'qm_keyst=x' } }),
  )
  data.set('settings__credentials', { kugou: { appid: 'old' } })
  const creds = await storage.getSourceCredentials()
  check(
    '凭据读取以 persistent 为准，不回读普通键',
    creds.qq?.cookie === 'qm_keyst=x' && creds.kugou === undefined,
    JSON.stringify(creds),
  )

  /* ---------- 配置与刮削任务跨重装保留 ---------- */

  // 写入后模拟「卸载重装」：普通 storage 全部清空，persistentStorage 保留
  await storage.setGeneralSettings({ scrapeTimeout: 12, demoByDefault: true })
  await storage.setSourceOptionsMap({ netease: { timeoutSec: 9, retries: 2, cache: true } })
  await storage.setTasks([
    {
      id: 'task-1',
      name: '夜间刮削',
      enabled: true,
      directory: '/music/华语',
      demo: false,
      subtasks: ['scrape'],
      subtaskOrder: ['scrape'],
      subtaskSettings: { scrape: { matchMode: '严格' } },
      schedule: { kind: 'daily', time: '02:00' },
      lastRunAt: null,
    },
  ])
  data.clear()
  const settingsAfterReinstall = await storage.getGeneralSettings()
  check(
    '通用设置重装后保留',
    settingsAfterReinstall.scrapeTimeout === 12 && settingsAfterReinstall.demoByDefault === true,
    JSON.stringify(settingsAfterReinstall),
  )
  const optionsAfterReinstall = await storage.getSourceOptionsMap()
  check(
    '每源选项重装后保留',
    optionsAfterReinstall.netease?.timeoutSec === 9 && optionsAfterReinstall.netease?.retries === 2,
    JSON.stringify(optionsAfterReinstall),
  )
  const tasksAfterReinstall = await storage.getTasksStrict()
  check(
    '刮削任务重装后原样保留',
    tasksAfterReinstall.length === 1 &&
      tasksAfterReinstall[0].id === 'task-1' &&
      tasksAfterReinstall[0].name === '夜间刮削' &&
      tasksAfterReinstall[0].directory === '/music/华语' &&
      tasksAfterReinstall[0].schedule.time === '02:00' &&
      JSON.stringify(tasksAfterReinstall[0].subtaskSettings) ===
        JSON.stringify({ scrape: { matchMode: '严格' } }),
    JSON.stringify(tasksAfterReinstall),
  )

  // 旧版本普通 storage 里的配置与任务：升级后首次读取迁入 persistent 并删旧键
  persistentData.clear()
  data.clear()
  data.set('settings__general', { scrapeTimeout: 21 })
  data.set('tasks__definitions', [
    {
      id: 'legacy-task',
      name: '旧任务',
      enabled: true,
      directory: '',
      subtasks: [],
      subtaskOrder: [],
      schedule: { kind: 'daily', time: '03:00' },
    },
  ])
  const migratedGeneral = await storage.getGeneralSettings()
  const migratedTasks = await storage.getTasks()
  check(
    '旧普通键的配置与任务迁入 persistent',
    migratedGeneral.scrapeTimeout === 21 &&
      migratedTasks.length === 1 &&
      migratedTasks[0].id === 'legacy-task' &&
      persistentData.get('settings__general')?.scrapeTimeout === 21 &&
      Array.isArray(persistentData.get('tasks__definitions')),
  )
  check(
    '迁移后普通旧键被删除',
    !data.has('settings__general') && !data.has('tasks__definitions'),
    [...data.keys()],
  )

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
