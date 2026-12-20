/* 目录包含/排除规则与真实 scanner 遍历测试；全部使用内存目录树。 */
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

function loadPure(file, requireImpl = () => ({})) {
  const module = { exports: {} }
  const sandbox = {
    module,
    exports: module.exports,
    require: requireImpl,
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

function loadFrontendSelection() {
  return loadPure('frontend/src/lib/folder-selection.ts')
}

function makeMemoryFs() {
  const dirs = {
    '': ['Album', 'Other'],
    Album: ['root.mp3', 'Disc1', 'Disc2'],
    'Album/Disc1': ['one.mp3'],
    'Album/Disc2': ['disc-two.mp3', 'Other', 'Bonus'],
    'Album/Disc2/Other': ['nope.mp3'],
    'Album/Disc2/Bonus': ['bonus.mp3'],
    Other: ['other.mp3'],
  }
  return {
    async readdir(uri) {
      const rel = String(uri).replace(/^music:\/\//, '')
      if (!(rel in dirs)) throw new Error(`missing dir ${rel}`)
      return dirs[rel].map((name) => {
        const child = rel ? `${rel}/${name}` : name
        return { name, isDir: child in dirs }
      })
    },
  }
}

async function loadScanner() {
  const scopeFile = 'src/lib/folder-scope.ts'
  const scope = loadPure(scopeFile)
  const songloft = { fs: makeMemoryFs() }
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
    songloft,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(transpile('src/lib/scanner.ts'), sandbox, { filename: 'src/lib/scanner.ts' })
  return { scanner: module.exports, scope }
}

async function main() {
  const selection = loadFrontendSelection()
  let state = selection.EMPTY_FOLDER_SELECTION
  state = selection.toggleFolderSelection(state, 'Album')
  check('首次点击目录为包含', state.included.includes('Album'))
  state = selection.toggleFolderSelection(state, 'Album/Disc2')
  check('父级包含时取消子目录产生排除', state.excluded.includes('Album/Disc2'))
  check('取消子目录不移除父级包含', state.included.includes('Album'))
  state = selection.toggleFolderSelection(state, 'Album/Disc2/Bonus')
  check('排除分支内可重新包含更深子目录', state.included.includes('Album/Disc2/Bonus'))
  check('重新包含不删除排除规则', state.excluded.includes('Album/Disc2'))
  check('最长规则允许 Bonus', selection.selectionAllowsRel(state, 'Album/Disc2/Bonus/a.mp3'))
  check('最长规则排除 Disc2 其它文件', !selection.selectionAllowsRel(state, 'Album/Disc2/a.mp3'))
  check('兄弟目录仍包含', selection.selectionAllowsRel(state, 'Album/Disc1/a.mp3'))

  const beforeRoot = state
  check('根路径切换被忽略', selection.toggleFolderSelection(state, 'music://') === beforeRoot)
  check(
    '请求只提交顶层包含根',
    selection.selectionToRequestPaths(state).includedDirs.length === 1 &&
      selection.selectionToRequestPaths(state).includedDirs[0] === 'Album',
  )

  const reordered = { included: ['A/B'], excluded: ['A'] }
  check('排除父目录后包含子目录：子目录允许', selection.selectionAllowsRel(reordered, 'A/B/a.mp3'))
  check(
    '排除父目录后包含子目录：父目录其它分支拒绝',
    !selection.selectionAllowsRel(reordered, 'A/C/a.mp3'),
  )
  check(
    '未展开的深层路径同样按前缀生效',
    !selection.selectionAllowsRel(state, 'Album/Disc2/Unloaded/Unknown/a.mp3'),
  )

  // UI 展示层：排除规则按未勾选渲染，父目录在已加载子级全部未勾选时也显示未勾选
  const base = selection.toggleFolderSelection(selection.EMPTY_FOLDER_SELECTION, 'Album')
  const withExclusion = selection.toggleFolderSelection(base, 'Album/Disc2')
  const allChildrenOff = selection.toggleFolderSelection(withExclusion, 'Album/Disc1')
  check(
    '展示：排除子目录不显示为半选（按未勾选）',
    selection.displayStateForNode(withExclusion, 'Album/Disc2', [
      'Album/Disc2/Other',
      'Album/Disc2/Bonus',
    ]) === 'excluded',
  )
  check(
    '展示：已加载子级全部未勾选时父目录显示未勾选',
    selection.displayStateForNode(allChildrenOff, 'Album', ['Album/Disc1', 'Album/Disc2']) ===
      'excluded',
  )
  check(
    '展示：存在选中子级时父目录保持半选',
    selection.displayStateForNode(withExclusion, 'Album', ['Album/Disc1', 'Album/Disc2']) ===
      'indeterminate',
  )
  check(
    '展示：规则状态仍标记排除（规则层不变）',
    selection.selectionStateForRel(withExclusion, 'Album/Disc2') === 'excluded',
  )
  check(
    '展示：包含目录显示选中',
    selection.displayStateForNode(base, 'Album/Disc1', []) === 'selected',
  )

  const { scanner, scope } = await loadScanner()
  const scan = async (included, excluded) => {
    const tracks = await scanner.scanTracksIn([], included, excluded)
    return tracks.map((track) => track.path.replace('music://', '')).sort()
  }

  let paths = await scan(['Album'], ['Album/Disc2'])
  check(
    '真实扫描跳过排除子树文件',
    JSON.stringify(paths) === JSON.stringify(['Album/Disc1/one.mp3', 'Album/root.mp3']),
    paths,
  )

  paths = await scan(['Album', 'Album/Disc2/Bonus'], ['Album/Disc2', 'Album/Disc2/Other'])
  check(
    '扫描保留排除目录中的包含例外',
    JSON.stringify(paths) ===
      JSON.stringify(['Album/Disc1/one.mp3', 'Album/Disc2/Bonus/bonus.mp3', 'Album/root.mp3']),
    paths,
  )

  paths = await scan(['Album/Disc2/Bonus'], ['Album'])
  check(
    '独立包含例外可越过排除父目录',
    JSON.stringify(paths) === JSON.stringify(['Album/Disc2/Bonus/bonus.mp3']),
    paths,
  )
  check(
    '绝对路径不会被去掉首斜杠后当成相对路径',
    scope.normalizeFolderScope(['/etc'], []).included.length === 0,
  )
  check('.. 路径被拒绝', scope.normalizeFolderScope(['Album/../../etc'], []).included.length === 0)

  // 整库扫描走 walk('')：根路径不能因空串短路而变成空队列（曾致 /api/stats 全 0）
  const all = (await scanner.scanMusicRoot(''))
    .filter((entry) => !entry.isDir)
    .map((entry) => entry.relPath)
    .sort()
  check(
    '整库扫描从根开始遍历全部文件',
    JSON.stringify(all) ===
      JSON.stringify([
        'Album/Disc1/one.mp3',
        'Album/Disc2/Bonus/bonus.mp3',
        'Album/Disc2/Other/nope.mp3',
        'Album/Disc2/disc-two.mp3',
        'Album/root.mp3',
        'Other/other.mp3',
      ]),
    all,
  )

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
