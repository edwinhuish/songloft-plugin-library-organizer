/* 无依赖宿主冒烟：在 vm 中加载 dist/_build/main.js，模拟 songloft 桥接。
   用法：先 npm run build，再 node scripts/smoke-host.cjs
   只验证路由/请求体/存储调用，不执行真实 ffmpeg 或写真实曲库。 */
const fs = require('fs')
const vm = require('vm')
const path = require('path')

// scripts/ → 仓库根
const root = path.resolve(__dirname, '../')
const code = fs.readFileSync(path.join(root, 'dist/_build/main.js'), 'utf8')

const storage = new Map()
const files = new Map([
  ['music://Album/01.mp3', 'fake-audio'],
])
const songs = [
  {
    id: 1,
    type: 'local',
    title: '测试曲',
    artist: '歌手',
    album: '专辑',
    duration: 120,
    file_path: '/music/Album/01.mp3',
    file_size: 4_000_000,
    bit_rate: 320_000,
    sample_rate: 44100,
  },
  // 远程歌曲也会被全量分页读取，但曲库扫描会按 type=local 过滤。
  ...Array.from({ length: 1000 }, (_, index) => ({
    id: index + 2,
    type: 'online',
    title: `远程曲 ${index + 1}`,
    file_path: '',
  })),
]
const songListCalls = []

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval: () => {},
  fetch: async () => ({ ok: false, status: 599, json: async () => ({}) }),
  URLSearchParams,
  URL,
  TextEncoder,
  TextDecoder,
  Date,
  Math,
  JSON,
  RegExp,
  Promise,
  Map,
  Set,
  Error,
  TypeError,
  Number,
  String,
  Object,
  Array,
  parseInt,
  parseFloat,
  isNaN,
  encodeURIComponent,
  decodeURIComponent,
}

const fsMock = {
  readFile: async (p) => {
    if (!files.has(p)) throw new Error('no such file')
    return files.get(p)
  },
  writeFile: async (p, content) => void files.set(p, String(content)),
  appendFile: async (p, content) => void files.set(p, (files.get(p) ?? '') + content),
  readdir: async (p) => {
    if (p === 'music://') return [{ name: 'Album', isDir: true }]
    if (p === 'music://Album') return [{ name: '01.mp3', isDir: false }]
    return []
  },
  mkdir: async () => {},
  exists: async (p) => files.has(p),
  unlink: async (p) => {
    if (!files.delete(p)) throw new Error('no such file')
  },
  rename: async (a, b) => {
    if (!files.has(a)) throw new Error('no such file')
    files.set(b, files.get(a))
    files.delete(a)
  },
  stat: async () => ({ size: 1, isDir: false }),
}

sandbox.songloft = {
  log: { info() {}, warn() {}, error() {} },
  storage: {
    get: async (k) => (storage.has(k) ? storage.get(k) : null),
    set: async (k, v) => void storage.set(k, v),
    delete: async (k) => void storage.delete(k),
    keys: async () => [...storage.keys()],
  },
  fs: fsMock,
  songs: {
    list: async (options = {}) => {
      songListCalls.push(options)
      const limit = options.limit ?? 20
      const offset = options.offset ?? 0
      return songs.slice(offset, offset + limit)
    },
    getById: async (id) => songs.find((s) => s.id === id) ?? null,
    update: async (id, patch) => Object.assign(songs.find((s) => s.id === id), patch),
    organize: async () => [{ id: 1, status: 'ok' }],
    localLibrary: async () => ({ root: '/music' }),
  },
  command: {
    exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  },
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(code, sandbox, { filename: 'main.js' })

let pass = 0
let fail = 0
async function call(method, p, body) {
  const req = {
    method,
    path: p,
    headers: {},
    query: '',
    body: body === undefined ? null : new TextEncoder().encode(JSON.stringify(body)),
  }
  const res = await sandbox.onHTTPRequest(req)
  let json = null
  try {
    json = JSON.parse(res.body)
  } catch {}
  return { status: res.statusCode, json }
}
function check(name, cond, extra) {
  if (cond) {
    pass++
    console.log('PASS', name)
  } else {
    fail++
    console.log('FAIL', name, extra ?? '')
  }
}

;(async () => {
  await sandbox.onInit()
  let r = await call('GET', '/api/tasks/current')
  check('GET /api/tasks/current not captured by :id', r.status === 200 && 'current' in r.json, r)

  r = await call('GET', '/api/bootstrap')
  check(
    'bootstrap 200 without blocking scan (no stats)',
    r.status === 200 && r.json?.stats === undefined && Array.isArray(r.json?.sources),
    JSON.stringify({ status: r.status, keys: Object.keys(r.json ?? {}) }),
  )
  check('bootstrap sources array', Array.isArray(r.json?.sources), r.json?.sources)

  r = await call('GET', '/api/stats')
  check(
    'stats endpoint scans library and reports size',
    r.status === 200 && r.json?.stats?.totalSizeBytes === 4_000_000,
    JSON.stringify(r.json?.stats ?? r),
  )
  check(
    'songs.list complete pagination beyond 1000',
    songListCalls.some((call) => call.offset === 1000 && call.limit === 1000),
    songListCalls,
  )

  r = await call('GET', '/api/library/tracks')
  check('tracks 200 (empty disk okay)', r.status === 200 && Array.isArray(r.json.tracks), r)

  r = await call('POST', '/api/actions', { action: 'garbled', trackPaths: [] })
  check('actions empty selection returns started=false', r.status === 200 && r.json.started === false, r)

  r = await call('POST', '/api/actions', { action: 'nope', trackPaths: ['/music/a.mp3'] })
  check('actions unknown key rejected gracefully', r.status === 200 && r.json.started === false, r)

  r = await call('POST', '/api/actions', { action: 'garbled' })
  check('actions invalid body 400', r.status === 400, r)

  r = await call('GET', '/api/actions/current')
  check('GET /api/actions/current', r.status === 200 && r.json.current === null, r)

  r = await call('GET', '/api/nope')
  check('unknown route 404 JSON', r.status === 404 && r.json.error === 'not found', r)

  r = await call('GET', '/api/tasks')
  check('tasks list 200 array', r.status === 200 && Array.isArray(r.json.tasks), r)

  r = await call('POST', '/api/tasks', {
    name: '冒烟任务',
    directory: 'music://',
    enabled: false,
    demo: false,
    subtasks: ['index'],
    subtaskOrder: ['index'],
    schedule: { kind: 'daily', time: '03:00' },
  })
  check('create task 201', r.status === 201 && r.json.task?.id, r)
  const taskId = r.json?.task?.id
  if (taskId) {
    r = await call('GET', `/api/tasks/${taskId}`)
    check('get task by id', r.status === 200 && r.json.task?.id === taskId, r)
    r = await call('GET', `/api/tasks/${taskId}/runs`)
    check('task runs endpoint', r.status === 200 && Array.isArray(r.json.runs), r)
    r = await call('DELETE', `/api/tasks/${taskId}`)
    check('delete task', r.status === 200, r)
  }

  r = await call('GET', '/api/logs?type=activity')
  check('activity logs endpoint', r.status === 200 && Array.isArray(r.json.logs), r)

  r = await call('PUT', '/api/settings', { general: { demoByDefault: true } })
  check('PUT settings parses UTF-8 body', r.status === 200, r)

  r = await call('PUT', '/api/credentials', {
    credentials: { netease: { cookie: '冒烟 Cookie' } },
  })
  check('PUT credentials parses Chinese body', r.status === 200, r)

  r = await call('POST', '/api/actions', {
    action: 'garbled',
    trackPaths: ['music://Album/01.mp3'],
    demo: true,
    params: {},
  })
  check('POST action starts in demo', r.status === 200 && r.json.started === true, r)
  await new Promise((resolve) => setTimeout(resolve, 300))
  r = await call('GET', '/api/actions/current')
  check('action finished and current cleared', r.status === 200 && r.json.current === null, r)

  r = await call('POST', '/lyric-search', { title: '测试', artist: '歌手' })
  check('lyric callback parses body', r.status === 200 && typeof r.json === 'object', r)

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((err) => {
  console.error('SMOKE CRASH', err)
  process.exit(2)
})
