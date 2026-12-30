/* 清理空文件夹核心回归测试：全空文件夹 / 没有音乐文件的文件夹 / 仅输出日志 / 演练。
   用法：node scripts/test-clean-dirs.cjs */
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
    console.error('FAIL', name, extra === undefined ? '' : JSON.stringify(extra))
  }
}

function normalizeRel(rel) {
  return String(rel)
    .replace(/^music:\/\//, '')
    .replace(/^\/+|\/+$/g, '')
}

function makeTree() {
  const dirs = new Set([
    '',
    'EmptyA',
    'EmptyA/Inner',
    'NonMusic',
    'NonMusic/SubEmpty',
    'Audio',
    'Audio/EmptyChild',
    'Excluded',
    'Excluded/Inner',
  ])
  const files = new Map([
    ['NonMusic', ['cover.jpg', 'notes.txt']],
    ['Audio', ['song.mp3', 'cover.jpg']],
  ])
  return { dirs, files }
}

function loadCleanDirs(tree, options = {}) {
  const removedFiles = []
  const removedDirs = []
  const synced = []
  const logs = []
  const fail = (msg) => {
    throw new Error(msg)
  }
  const toRel = (p) => {
    const s = String(p).replace(/\\/g, '/')
    const abs = s.startsWith('/music') ? s.slice('/music'.length).replace(/^\/+/, '') : s
    return normalizeRel(abs)
  }
  const mock = {
    './folder-scope': {
      normalizeFolderScope(included, excluded) {
        return { included: included.map(normalizeRel), excluded: excluded.map(normalizeRel) }
      },
      folderScopeAllows(scope, rel) {
        const r = normalizeRel(rel)
        const rules = [
          ...scope.included.map((p) => ({ path: p, include: true })),
          ...scope.excluded.map((p) => ({ path: p, include: false })),
        ]
        let best = null
        for (const rule of rules) {
          if (rule.path === '' || r === rule.path || r.startsWith(`${rule.path}/`)) {
            if (!best || rule.path.length >= best.path.length) best = rule
          }
        }
        return Boolean(best && best.include)
      },
      folderScopeShouldTraverse(scope, rel) {
        const r = normalizeRel(rel)
        if (mock['./folder-scope'].folderScopeAllows(scope, r)) return true
        return scope.included.some((p) => p !== r && p.startsWith(`${r}/`))
      },
      topLevelIncludedRels(included) {
        return included.filter(
          (rel) =>
            !included.some(
              (other) => other !== rel && (rel === other || rel.startsWith(`${other}/`)),
            ),
        )
      },
    },
    './fs-guard': {
      FsTimeoutError: class FsTimeoutError extends Error {},
      async fsReadDir(uri) {
        const rel = normalizeRel(String(uri).replace(/^music:\/\//, ''))
        // 宿主 fs 桥按「完整路径子串含 ..」拒绝请求（与真实宿主一致）
        if (String(uri).includes('..')) throw new Error("fs.readdir: path cannot contain '..'")
        if (!tree.dirs.has(rel)) throw new Error(`missing dir ${rel}`)
        const prefix = rel ? `${rel}/` : ''
        const items = []
        for (const dir of tree.dirs) {
          if (dir === rel || !dir.startsWith(prefix)) continue
          const rest = dir.slice(prefix.length)
          if (!rest.includes('/')) items.push({ name: rest, isDir: true })
        }
        for (const [dir, names] of tree.files) {
          if (dir !== rel) continue
          for (const name of names) items.push({ name, isDir: false })
        }
        return items
      },
    },
    './hash-cache': { async dropHashCache() {} },
    './library-sync': {
      async recordLibraryChanges(input) {
        synced.push(input)
        return { status: 'ok', message: '' }
      },
    },
    './music-root': {
      commandPathError: (p, purpose) => new Error(`${purpose}需要绝对路径，当前为「${p}」`),
      isPathUsableByCommand: (p) => /^\/|^[A-Za-z]:\//.test(String(p)),
      isSafeLibraryRelative: (rel) =>
        typeof rel === 'string' && !rel.startsWith('/') && !rel.split('/').includes('..'),
      isAbsolutePath: (p) => /^\/|^[A-Za-z]:\//.test(String(p)),
      normalizePath: (p) => String(p).replace(/\\/g, '/'),
      joinPath: (dir, name) => (dir ? `${dir}/${name}` : name),
      pathBasename: (p) => String(p).split('/').pop() || String(p),
      pathDirname: (p) => {
        const s = String(p)
        const i = s.lastIndexOf('/')
        return i < 0 ? '' : s.slice(0, i)
      },
      async removeMusicFile(absPath) {
        const rel = toRel(absPath)
        const i = rel.lastIndexOf('/')
        const dir = i < 0 ? '' : rel.slice(0, i)
        const name = i < 0 ? rel : rel.slice(i + 1)
        const names = tree.files.get(dir) || []
        if (!names.includes(name)) throw new Error(`missing file ${rel}`)
        tree.files.set(
          dir,
          names.filter((item) => item !== name),
        )
        removedFiles.push(rel)
      },
      async removeEmptyMusicDir(absPath) {
        const rel = toRel(absPath)
        const prefix = rel ? `${rel}/` : ''
        const hasChildDir = [...tree.dirs].some((d) => d !== rel && d.startsWith(prefix))
        const hasFiles = (tree.files.get(rel) || []).length > 0
        if (hasChildDir || hasFiles) return { status: 'not-empty' }
        tree.dirs.delete(rel)
        removedDirs.push(rel)
        return { status: 'removed' }
      },
      toAbsolutePath: (rel, rootAbs) => {
        const root = String(rootAbs || '/music').replace(/\/+$/, '')
        return normalizeRel(rel) ? `${root}/${normalizeRel(rel)}` : root
      },
      toLibraryRelative: (p) => {
        const rel = normalizeRel(String(p))
        if (!rel || rel.startsWith('/') || rel.split('/').includes('..'))
          return rel === '' ? '' : null
        return rel
      },
    },
  }
  const source = fs.readFileSync(path.join(root, 'src/lib/clean-dirs.ts'), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  const sandbox = {
    console,
    Promise,
    Set,
    Map,
    Array,
    String,
    Number,
    Object,
    Boolean,
    RegExp,
    Error,
    Math,
    JSON,
  }
  vm.createContext(sandbox)
  vm.runInContext(`(function(module, exports, require){${js}\n})`, sandbox, {
    filename: 'src/lib/clean-dirs.ts',
  })(module, module.exports, (id) => {
    if (!mock[id]) fail(`unexpected require ${id}`)
    return mock[id]
  })
  return { runCleanDirs: module.exports.runCleanDirs, removedFiles, removedDirs, synced, logs }
}

async function main() {
  // 1. 全空文件夹：只删除完全空的目录，保留含非音频文件的目录
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: false,
      rootAbs: '/music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check('全空文件夹：删除空目录计数', result.removedDirs === 6, result)
    check('全空文件夹：不删非音频文件', result.removedFiles === 0 && mod.removedFiles.length === 0)
    check('全空文件夹：含非音频文件的目录保留', tree.dirs.has('NonMusic'), [...tree.dirs])
    check('全空文件夹：音频目录保留', tree.dirs.has('Audio'))
    check('全空文件夹：非音频文件保留', tree.files.get('NonMusic')?.includes('cover.jpg'))
    check('全空文件夹：触发宿主扫描', mod.synced.length === 1)
  }

  // 2. 没有音乐文件的文件夹：删非音频文件再删空目录，含音频的目录不动
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: true,
      rootAbs: '/music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check('无音乐模式：删除非音频文件计数', result.removedFiles === 2, result)
    check(
      '无音乐模式：删除无音乐目录',
      !tree.dirs.has('NonMusic') && !tree.dirs.has('NonMusic/SubEmpty'),
    )
    check(
      '无音乐模式：音频目录及其非音频文件保留',
      tree.dirs.has('Audio') && tree.files.get('Audio')?.includes('cover.jpg'),
    )
    check('无音乐模式：触发宿主扫描', mod.synced.length === 1)
  }

  // 3. 仅输出日志：不删除任何文件/目录，只记录候选并触发不写盘
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: false,
      logOnly: true,
      rootAbs: '/music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check('仅输出日志：不删除任何目录', mod.removedDirs.length === 0 && tree.dirs.has('EmptyA'))
    check(
      '仅输出日志：不删除任何文件',
      mod.removedFiles.length === 0 && tree.files.get('NonMusic')?.length === 2,
    )
    check(
      '仅输出日志：报告候选目录与非音频文件数',
      result.removedDirs === 7 && result.removedFiles === 2,
      result,
    )
    check('仅输出日志：不触发宿主扫描', mod.synced.length === 0)
    check(
      '仅输出日志：输出候选目录日志',
      mod.logs.some(([, message]) => message.includes('仅输出日志：将清理')),
    )
    check(
      '仅输出日志：汇总说明未删除',
      mod.logs.some(([, message]) => message.includes('未删除任何文件或目录')),
    )
  }

  // 4. 演练模式：不写盘，只统计将删除的内容
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: false,
      rootAbs: '/music',
      demo: true,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check('演练：不删除任何目录', mod.removedDirs.length === 0 && tree.dirs.has('EmptyA'))
    check('演练：报告将清理空目录数', result.removedDirs === 6, result)
    check('演练：不触发宿主扫描', mod.synced.length === 0)
  }

  // 5. 排除目录不参与清理
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: ['Excluded'],
      folderExcludedDirs: [],
      removeNonMusic: false,
      rootAbs: '/music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check('排除目录保留', tree.dirs.has('Excluded'))
    check('排除目录不计入删除', result.removedDirs === 4, result)
  }

  // 6. 音乐根是绝对路径时正常清理，且不会尝试删除音乐根本身
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: false,
      rootAbs: '/music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check(
      '绝对根：只删除根内空目录',
      mod.removedDirs.length === 6 && !mod.removedDirs.includes(''),
      mod.removedDirs,
    )
    check('绝对根：不尝试删除音乐根本身', result.removedDirs === 6, result)
  }

  // 7. 目录名含 ..（如 "And Then...Along Comes"）：宿主 fs 拒绝读取，
  //    目录被当作受保护内容跳过，父目录不得被误判为空而删除
  {
    const tree = makeTree()
    tree.dirs.add('favorite/The Association')
    tree.dirs.add('favorite/The Association/And Then...Along Comes')
    tree.files.set('favorite/The Association/And Then...Along Comes', ['01.mp3'])
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: ['favorite'],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: true,
      rootAbs: '/music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check(
      '含 .. 的目录不会被读取',
      !mod.logs.some(([, message]) => message.includes("path cannot contain '..'")),
      mod.logs,
    )
    check(
      '含 .. 目录的父目录保留（不误判为空）',
      tree.dirs.has('favorite/The Association') &&
        tree.dirs.has('favorite/The Association/And Then...Along Comes') &&
        !mod.removedDirs.includes('favorite/The Association'),
      { dirs: [...tree.dirs], removed: mod.removedDirs },
    )
    check(
      '含 .. 目录不计数为删除或失败',
      result.removedDirs === 0 && result.failedDirs === 0,
      result,
    )
  }

  // 8. 根目录本身即使配置错误为相对路径，也不删除任何目录且保留原有提示
  {
    const tree = makeTree()
    const mod = loadCleanDirs(tree)
    const result = await mod.runCleanDirs({
      includedDirs: [''],
      excludedDirs: [],
      folderExcludedDirs: [],
      removeNonMusic: false,
      rootAbs: 'music',
      demo: false,
      log: (level, message) => mod.logs.push([level, message]),
    })
    check('相对根：跳过空目录删除', result.removedDirs === 0 && tree.dirs.has('EmptyA'), result)
    check(
      '相对根：输出绝对路径提示',
      mod.logs.some(([level, message]) => level === 'warn' && message.includes('需要绝对路径')),
      mod.logs,
    )
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
