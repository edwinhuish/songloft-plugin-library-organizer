/* fs 桥超时护栏回归：race 直通、超时抛 FsTimeoutError（文案含可行动提示、
   定时器被 finally 清掉）、scanner readDirOnce 的超时传播 / 非超时吞错、
   后台 walk 对挂死子树的「跳过并告警」。全部使用可控时钟，不真实等待。
   用法：node scripts/test-fs-guard.cjs */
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

/** 可控时钟：fs-guard 的超时定时器交给测试手动触发，避免真实等待 15s */
function makeClock() {
  const pending = []
  let seq = 0
  return {
    setTimeout(fn, ms) {
      const timer = { id: ++seq, fn, ms: ms ?? 0 }
      pending.push(timer)
      return timer.id
    },
    clearTimeout(id) {
      const index = pending.findIndex((t) => t.id === id)
      if (index >= 0) pending.splice(index, 1)
    },
    /** 触发 ms 及以内到期的全部定时器，返回触发数量 */
    fire(ms) {
      const due = pending.filter((t) => t.ms <= ms)
      for (const t of due) {
        const index = pending.indexOf(t)
        if (index >= 0) pending.splice(index, 1)
      }
      for (const t of due) t.fn()
      return due.length
    },
    pendingCount: () => pending.length,
  }
}

const SANDBOX_BUILTINS = {
  console,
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
}

function loadFsGuard(songloftRef, clock) {
  const module = { exports: {} }
  const sandbox = {
    module,
    exports: module.exports,
    require: () => {
      throw new Error('fs-guard has no deps')
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ...SANDBOX_BUILTINS,
    songloft: songloftRef,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(transpile('src/lib/fs-guard.ts'), sandbox, { filename: 'src/lib/fs-guard.ts' })
  return module.exports
}

/** 装载真实 scanner（依赖 fs-guard 的超时语义）；walk 让出 VM 用真实 setTimeout */
function loadScanner(songloftRef, fsGuard) {
  const scope = (function loadPure(file) {
    const module = { exports: {} }
    const sandbox = {
      module,
      exports: module.exports,
      require: () => ({}),
      ...SANDBOX_BUILTINS,
    }
    sandbox.globalThis = sandbox
    vm.createContext(sandbox)
    vm.runInContext(transpile(file), sandbox, { filename: file })
    return module.exports
  })('src/lib/folder-scope.ts')
  const modules = new Map([
    ['./folder-scope', scope],
    ['./fs-guard', fsGuard],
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
    setTimeout,
    clearTimeout,
    ...SANDBOX_BUILTINS,
    Date: { now: () => 1_000_000 },
    songloft: songloftRef,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(transpile('src/lib/scanner.ts'), sandbox, { filename: 'src/lib/scanner.ts' })
  return module.exports
}

async function main() {
  /* ---------- 1. fs-guard 直通与超时 ---------- */
  {
    const clock = makeClock()
    const calls = []
    const songloft = {
      fs: {
        readdir: async (p) => {
          calls.push(p)
          return [{ name: 'a', isDir: false }]
        },
        readFile: () => new Promise(() => {}),
        writeFile: async () => {},
        appendFile: async () => {},
        unlink: async () => {},
        exists: async () => true,
        mkdir: async () => {},
        stat: async () => ({ size: 1, modTime: 1, isDir: false }),
        rename: async () => {},
      },
    }
    const guard = loadFsGuard(songloft, clock)
    check('导出 FS_TIMEOUT_MS = 15000', guard.FS_TIMEOUT_MS === 15_000, guard.FS_TIMEOUT_MS)
    for (const name of [
      'fsReadDir',
      'fsReadFile',
      'fsWriteFile',
      'fsAppendFile',
      'fsUnlink',
      'fsExists',
      'fsMkdir',
      'fsStat',
      'fsRename',
    ]) {
      check(`导出包装 ${name}`, typeof guard[name] === 'function', typeof guard[name])
    }

    const entries = await guard.fsReadDir('music://')
    check('race 直通：底层结果原样返回', entries.length === 1 && entries[0].name === 'a')
    check('race 直通：定时器已被 finally 清掉', clock.pendingCount() === 0, clock.pendingCount())

    const timeoutPromise = guard.fsReadFile('music://big/cue.cue', { encoding: 'utf8' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const fired = clock.fire(15_000)
    check('超时定时器到期并触发', fired === 1, fired)
    let timeoutErr = null
    try {
      await timeoutPromise
    } catch (err) {
      timeoutErr = err
    }
    check('挂起调用按时钟超时拒绝', timeoutErr instanceof guard.FsTimeoutError, timeoutErr?.name)
    check(
      '错误名与提示文案',
      timeoutErr?.name === 'FsTimeoutError' && timeoutErr.message.includes('音乐目录可能不可达'),
      timeoutErr?.message,
    )
    check(
      '错误文案带 label 与路径',
      timeoutErr?.message.includes('读取文件 music://big/cue.cue'),
      timeoutErr?.message,
    )
    check('超时后定时器同样被清理', clock.pendingCount() === 0, clock.pendingCount())
  }

  /* ---------- 2. scanner readDirOnce：超时传播 / 非超时吞错 ---------- */
  {
    const clock = makeClock()
    let hang = true
    const songloft = {
      fs: {
        readdir: (p) => {
          if (hang) return new Promise(() => {})
          throw new Error('missing dir')
        },
      },
      log: { info() {}, warn() {}, error() {} },
    }
    const guard = loadFsGuard(songloft, clock)
    const scanner = loadScanner(songloft, guard)

    const pending = scanner.listMusicDir('')
    await new Promise((resolve) => setTimeout(resolve, 5))
    clock.fire(15_000)
    let err = null
    try {
      await pending
    } catch (e) {
      err = e
    }
    check('目录树读取超时向上传播 FsTimeoutError', err instanceof guard.FsTimeoutError, err?.name)
    check('超时文案可供前端直接展示', err?.message.includes('检查宿主音乐目录'), err?.message)

    hang = false
    const entries = await scanner.listMusicDir('')
    check('目录被删/无权限仍按空处理', entries.length === 0, entries.length)
  }

  /* ---------- 3. 后台 walk：挂死子树跳过并告警，健康子树照常收录 ---------- */
  {
    const clock = makeClock()
    const songloft = {
      fs: {
        readdir: (p) => {
          const rel = String(p).replace(/^music:\/\//, '')
          if (rel === 'dead') return new Promise(() => {})
          if (rel === '') {
            return Promise.resolve([
              { name: 'alive', isDir: true },
              { name: 'dead', isDir: true },
            ])
          }
          if (rel === 'alive') return Promise.resolve([{ name: 'f.mp3', isDir: false }])
          return Promise.resolve([])
        },
      },
      log: {
        info() {},
        warn(message) {
          warnings.push(String(message))
        },
        error() {},
      },
    }
    const warnings = []
    const guard = loadFsGuard(songloft, clock)
    const scanner = loadScanner(songloft, guard)

    const scan = scanner.scanMusicRoot('')
    // walk 批次间用真实 setTimeout 让出 VM；每轮顺手触发已到期的 fs 超时
    let settled = false
    scan.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    for (let i = 0; i < 100 && !settled; i++) {
      clock.fire(15_000)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const out = await scan
    const rels = out.map((e) => e.relPath).sort()
    check('挂死子树的文件未被收录', !rels.some((r) => r.startsWith('dead/')), JSON.stringify(rels))
    check('健康子树照常收录', rels.includes('alive/f.mp3'), JSON.stringify(rels))
    check(
      '跳过时输出告警日志',
      warnings.some((w) => w.includes('目录读取超时') && w.includes('dead')),
      JSON.stringify(warnings),
    )
    // 根层两条目录条目（含 dead 自身，来自根 listing）+ 健康子树的 1 个文件
    check(
      '扫描整体正常完成（不因单目录挂起而失败）',
      settled && out.length === 3,
      JSON.stringify(rels),
    )
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
