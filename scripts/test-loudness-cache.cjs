/* 响度测量缓存（以文件内容 md5 为键）回归：
   - 内容与目标参数不变时复用上次测量结果，不再调用 ffmpeg 第一遍测量；
   - 目标响度/峰值变化或文件内容变化时重新测量；
   - 缓存整表在 flush 时落盘，跨会话（重新加载模块）仍可命中。
   用法：node scripts/test-loudness-cache.cjs */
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

function load(file, sandbox, requireFn) {
  const source = fs.readFileSync(path.join(root, file), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  vm.runInContext(`(function(module, exports, require){${js}\n})`, sandbox, { filename: file })(
    module,
    module.exports,
    requireFn,
  )
  return module.exports
}

function makeEnv(storageData) {
  const execCalls = []
  const state = {
    digest: 'digest-aaa',
    measureI: '-14.2',
    measureTp: '-7.0',
    size: 1000,
    mtime: 1700000000000,
    statNull: false,
  }
  const measure = () =>
    JSON.stringify({
      input_i: state.measureI,
      input_tp: state.measureTp,
      input_lra: '5.0',
      input_thresh: '-30.0',
      target_offset: '0.5',
    })
  const sandbox = {
    console,
    Date,
    Math,
    Number,
    JSON,
    String,
    Error,
    Promise,
    Set,
    Map,
    Object,
    Array,
    setTimeout,
    clearTimeout,
    songloft: {
      storage: {
        get: async (key) => (key in storageData ? storageData[key] : null),
        set: async (key, value) => {
          storageData[key] = value
        },
      },
      command: {
        exec: async (_cmd, args) => {
          execCalls.push(args)
          return { exitCode: 0, stdout: '', stderr: `loudnorm ${measure()}` }
        },
      },
      fs: {},
    },
  }
  vm.createContext(sandbox)
  const musicRoot = {
    normalizePath: (p) => p.replace(/\\/g, '/').replace(/\/{2,}/g, '/'),
    pathDirname: (p) => (p.lastIndexOf('/') > 0 ? p.slice(0, p.lastIndexOf('/')) : p),
    statMusicFile: async () => (state.statNull ? null : { size: state.size, modTime: state.mtime }),
    toAbsolutePath: (p) => p,
    renameMusicFile: async () => {},
    removeMusicFile: async () => {},
  }
  const hashDigest = { md5File: async () => state.digest }
  const hashCache = load('src/lib/hash-cache.ts', sandbox, (id) => {
    if (id === './hash-digest') return hashDigest
    if (id === './music-root') return musicRoot
    throw new Error(`unexpected require ${id}`)
  })
  const loudness = load('src/lib/loudness.ts', sandbox, (id) => {
    if (id === './hash-cache') return hashCache
    if (id === './hash-digest') return hashDigest
    if (id === './music-root') return musicRoot
    throw new Error(`unexpected require ${id}`)
  })
  return { loudness, hashCache, state, execCalls }
}

async function run(env, options = {}) {
  return env.loudness.normalizeFileLoudness(
    '/music/Album/01.flac',
    options.format ?? 'FLAC',
    {
      target: options.target ?? '-14 LUFS',
      ...(options.peak !== undefined ? { peak: options.peak } : {}),
      processLossy: options.processLossy ?? false,
    },
    '/music',
  )
}

async function main() {
  const storageData = {}
  const env = makeEnv(storageData)
  const measureCalls = () => env.execCalls.filter((args) => args.includes('null')).length

  // 1. 首次：内容摘要未命中 → 跑一遍 ffmpeg 测量；已达标 → 跳过重写并写入缓存
  const first = await run(env)
  check('首次测量后因已达标跳过重写', first.status === 'skipped', first)
  check('首次只跑一遍 ffmpeg 测量', measureCalls() === 1 && env.execCalls.length === 1, env.execCalls)
  await env.hashCache.flushLoudnessCache()
  check(
    'flush 后缓存按内容摘要落盘',
    Boolean(storageData.cache__loudness && storageData.cache__loudness['digest-aaa']),
    storageData.cache__loudness,
  )
  check(
    '缓存记录带测量参数与测量值',
    storageData.cache__loudness['digest-aaa'].lufs === -14 &&
      storageData.cache__loudness['digest-aaa'].peak === -6 &&
      storageData.cache__loudness['digest-aaa'].measured.input_i === '-14.2',
    storageData.cache__loudness['digest-aaa'],
  )

  // 2. 同一文件再跑：命中缓存，不再调用 ffmpeg 测量
  const second = await run(env)
  check('再次运行命中缓存且仍判定已达标', second.status === 'skipped', second)
  check('命中缓存时不再调用 ffmpeg 测量', measureCalls() === 1, env.execCalls)

  // 3. 目标响度变化：参数不一致 → 未命中，重新测量并按新目标归一化
  const retarget = await run(env, { target: '-16 LUFS' })
  check(
    '目标响度变化时重新测量并按新目标归一化',
    retarget.status === 'ok' && measureCalls() === 2,
    { outcome: retarget, calls: env.execCalls.length },
  )
  check(
    '新参数下的测量结果写入缓存',
    (await env.hashCache.getCachedLoudnessMeasure('digest-aaa', -16, -6)) !== null &&
      (await env.hashCache.getCachedLoudnessMeasure('digest-aaa', -14, -6)) === null,
    storageData.cache__loudness['digest-aaa'],
  )

  // 4. 文件内容变化（摘要改变）：即使参数相同也要重新测量
  env.state.digest = 'digest-bbb'
  env.state.mtime = 1700000001000
  const changed = await run(env, { target: '-16 LUFS' })
  check(
    '文件内容变化后重新测量',
    changed.status === 'ok' && measureCalls() === 3,
    { outcome: changed, measureCalls: measureCalls() },
  )

  // 5. 跨会话：重新加载模块后仍能从 storage 命中缓存（不重复测量）
  await env.hashCache.flushLoudnessCache()
  const reloaded = makeEnv(storageData)
  const cachedAgain = await run(reloaded, { target: '-16 LUFS' })
  check(
    '重新加载模块后仍命中已落盘的测量缓存',
    cachedAgain.status === 'ok' &&
      reloaded.execCalls.filter((args) => args.includes('null')).length === 0,
    { outcome: cachedAgain, calls: reloaded.execCalls.length },
  )

  // 6. 取不到 stat 时不使用缓存键（退回每次都测量，不冒错误命中的风险）
  const noStatStorage = {}
  const noStat = makeEnv(noStatStorage)
  noStat.state.statNull = true
  await run(noStat)
  await run(noStat)
  check(
    '取不到 stat 时每次重新测量且不写缓存',
    noStat.execCalls.length === 2 && !noStatStorage.cache__loudness,
    { calls: noStat.execCalls.length, cache: noStatStorage.cache__loudness },
  )

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
