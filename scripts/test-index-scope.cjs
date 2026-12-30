/* 同步曲库（index 子任务）扫描范围回归：
   - 定时任务只扫「执行目录」，不再无条件推音乐根做全库扫描；
   - 一次运行只提交一次宿主扫描请求（同目录多个文件不重复提交）；
   - 「清理缺失记录」仍是全库级动作，需要音乐根；
   - 执行目录解析失败时报错跳过，绝不退回全库。
   用法：node scripts/test-index-scope.cjs */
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

/** 内存宿主桩：storage + 扫描接口 fetch 捕获 */
function makeHost(songs) {
  const storage = new Map()
  const scanRequests = []
  const host = {
    storage: {
      get: async (key) => (storage.has(key) ? storage.get(key) : null),
      set: async (key, value) => {
        storage.set(key, value)
      },
      delete: async (key) => {
        storage.delete(key)
      },
    },
    persistentStorage: {
      get: async () => null,
      set: async () => {},
    },
    plugin: {
      getToken: async () => 'token',
      getHostUrl: async () => 'http://host',
    },
    songs: {
      localLibrary: async () => ({ root: '/music' }),
      list: async ({ limit = 1000, offset = 0 } = {}) => songs.slice(offset, offset + limit),
    },
    fs: {
      exists: async () => false,
      readdir: async () => [],
    },
  }
  globalThis.fetch = async (url, init) => {
    scanRequests.push({ url: String(url), body: JSON.parse(init?.body ?? '{}') })
    return { ok: true, status: 200, json: async () => ({}) }
  }
  return { host, scanRequests }
}

function song(id, filePath) {
  return {
    id,
    type: 'local',
    title: `曲目${id}`,
    artist: '歌手',
    album: '专辑',
    file_path: filePath,
    file_size: 1000,
    duration: 100,
  }
}

function makeCtx({ directory, settings, demo = false, trackPaths }) {
  return {
    task: { id: 't1', name: '同步', directory },
    demo,
    settings,
    reportProgress: () => {},
    ...(trackPaths ? { trackPaths: new Set(trackPaths) } : {}),
  }
}

async function main() {
  const Module = require('module')
  const originalLoad = Module._load
  let currentHost = null
  Module._load = function (request, parent, isMain) {
    if (request === 'songloft' || request === '@songloft/plugin-sdk') {
      if (currentHost) return currentHost
    }
    return originalLoad.apply(this, arguments)
  }
  require.extensions['.ts'] = function (module, filename) {
    const source = fs.readFileSync(filename, 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    module._compile(js, filename)
  }

  // 模块首次加载会捕获 songloft 引用；每个用例切换 host 前重新加载 subtasks
  const loadAdapter = () => {
    for (const rel of ['src/lib/subtasks.ts', 'src/lib/host-songs.ts', 'src/lib/library-sync.ts']) {
      const full = path.join(root, rel)
      delete require.cache[require.resolve(full)]
    }
    return require(path.join(root, 'src/lib/subtasks.ts')).SUBTASK_ADAPTERS
  }

  // 1. 定时任务 + 只入库：只扫执行目录，且只提交一次
  {
    const h = makeHost([song(1, '/music/downloads/a/01.flac'), song(2, '/music/downloads/a/02.flac')])
    currentHost = h.host
    globalThis.songloft = h.host
    const adapters = loadAdapter()
    const result = await adapters.index(
      makeCtx({
        directory: '/music/downloads',
        settings: { actions: ['将未入库的文件入库'] },
      }),
    )
    const paths = h.scanRequests[0]?.body?.paths ?? []
    check('定时任务只提交一次宿主扫描', h.scanRequests.length === 1, h.scanRequests)
    check(
      '扫描目录为任务执行目录而非音乐根',
      paths.length === 1 && paths[0] === '/music/downloads',
      paths,
    )
    const text = result.entries.map((e) => e.message).join('\n')
    check('日志写明扫描目录', text.includes('/music/downloads'), text)
  }

  // 2. 执行目录是音乐根：扫描起点就是音乐根
  {
    const h = makeHost([])
    currentHost = h.host
    globalThis.songloft = h.host
    const adapters = loadAdapter()
    await adapters.index(
      makeCtx({ directory: '/music', settings: { actions: ['将未入库的文件入库'] } }),
    )
    const paths = h.scanRequests[0]?.body?.paths ?? []
    check(
      '执行目录为音乐根时扫描音乐根',
      h.scanRequests.length === 1 && paths.length === 1 && paths[0] === '/music',
      paths,
    )
  }

  // 3. 执行目录不在音乐根内：报错跳过，不提交扫描
  {
    const h = makeHost([])
    currentHost = h.host
    globalThis.songloft = h.host
    const adapters = loadAdapter()
    const result = await adapters.index(
      makeCtx({ directory: '/elsewhere', settings: { actions: ['将未入库的文件入库'] } }),
    )
    check('执行目录越界时不提交扫描', h.scanRequests.length === 0, h.scanRequests)
    check(
      '执行目录越界时报错并标记失败',
      result.failed === true && /不在音乐根内或无法解析/.test(JSON.stringify(result.entries)),
      result,
    )
  }

  // 4. 勾选「清理缺失记录」：全库级动作仍扫音乐根，一次提交
  {
    const h = makeHost([])
    currentHost = h.host
    globalThis.songloft = h.host
    const adapters = loadAdapter()
    await adapters.index(
      makeCtx({
        directory: '/music/downloads',
        settings: { actions: ['将未入库的文件入库', '删除物理路径文件缺失的曲库记录'] },
      }),
    )
    const paths = h.scanRequests[0]?.body?.paths ?? []
    check(
      '清理缺失记录时扫描音乐根且只提交一次',
      h.scanRequests.length === 1 && paths.length === 1 && paths[0] === '/music',
      { count: h.scanRequests.length, paths },
    )
  }

  // 5. 批量模式：选中曲目同目录多个文件 → 目录去重后只提交一次
  {
    const h = makeHost([])
    currentHost = h.host
    globalThis.songloft = h.host
    const adapters = loadAdapter()
    await adapters.index(
      makeCtx({
        directory: '',
        settings: { actions: ['将未入库的文件入库'] },
        trackPaths: ['/music/downloads/a/01.flac', '/music/downloads/a/02.flac', '/music/downloads/a/03.flac'],
      }),
    )
    const paths = h.scanRequests[0]?.body?.paths ?? []
    check(
      '批量模式同目录多文件只提交一次扫描且目录已去重',
      h.scanRequests.length === 1 && paths.length === 1 && paths[0] === '/music/downloads/a',
      { count: h.scanRequests.length, paths },
    )
  }

  // 6. 演练模式：说明扫描范围，但不提交扫描
  {
    const h = makeHost([])
    currentHost = h.host
    globalThis.songloft = h.host
    const adapters = loadAdapter()
    const result = await adapters.index(
      makeCtx({
        directory: '/music/downloads',
        settings: { actions: ['将未入库的文件入库'] },
        demo: true,
      }),
    )
    const text = result.entries.map((e) => e.message).join('\n')
    check('演练模式不提交扫描', h.scanRequests.length === 0, h.scanRequests)
    check('演练日志写明将扫描的执行目录', text.includes('/music/downloads'), text)
  }

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
