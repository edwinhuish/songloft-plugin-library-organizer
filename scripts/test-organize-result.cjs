/* songs.organize 结果核对的路径形态统一与大小写折叠测试（D7）。
   用法：node scripts/test-organize-result.cjs */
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

function buildValidate() {
  const sandbox = { console, Date, Math, JSON, String, Error, songloft: {} }
  vm.createContext(sandbox)
  const musicRoot = load('src/lib/music-root.ts', sandbox, () => ({}))
  const organizeResult = load('src/lib/organize-result.ts', sandbox, (id) => {
    if (id !== './music-root') throw new Error(`unexpected require ${id}`)
    return musicRoot
  })
  return organizeResult.validateOrganizeResults
}

async function main() {
  const validate = buildValidate()
  const song = (id, filePath) => ({ id, file_path: filePath })

  // 1. 形态统一：宿主返回 music:// URI，目标是相对路径 + 绝对根 → 视为一致
  {
    const summary = await validate(
      [{ id: 1, target_path: 'Album/01.flac' }],
      new Map([song(1, '/music/Album/01.flac')]),
      [{ id: 1, status: 'ok', file_path: 'music://Album/01.flac' }],
      '/music',
    )
    check(
      'music:// 返回形态与绝对路径目标统一后一致',
      summary.ok === 1 && summary.failed === 0 && summary.verifyDirectories.length === 0,
      summary,
    )
  }

  // 2. macOS 大小写不敏感：/Users 家目录，宿主返回目录大小写与目标不同仍视为一致
  {
    const summary = await validate(
      [{ id: 1, target_path: 'Album/01.flac' }],
      new Map([song(1, '/Users/x/Music/Album/01.flac')]),
      [{ id: 1, status: 'ok', file_path: '/Users/x/Music/album/01.FLAC' }],
      '/Users/x/Music',
    )
    check(
      'macOS /Users 家目录折叠大小写后视为一致',
      summary.ok === 1 && summary.failed === 0,
      summary,
    )
  }

  // 3. Windows 折叠大小写 + 反斜杠统一
  {
    const summary = await validate(
      [{ id: 1, target_path: 'Album/01.flac' }],
      new Map([song(1, 'C:/Music/Album/01.flac')]),
      [{ id: 1, status: 'ok', file_path: 'c:\\music\\ALBUM\\01.FLAC' }],
      'C:/Music',
    )
    check(
      'Windows 盘符路径折叠大小写并统一分隔符',
      summary.ok === 1 && summary.failed === 0,
      summary,
    )
  }

  // 4. Linux 保持精确比较：大小写差异必须如实上报为失败
  {
    const summary = await validate(
      [{ id: 1, target_path: 'Album/01.flac' }],
      new Map([song(1, '/home/x/Music/Album/01.flac')]),
      [{ id: 1, status: 'ok', file_path: '/home/x/Music/album/01.flac' }],
      '/home/x/Music',
    )
    check(
      'Linux 大小写差异不折叠，按失败处理',
      summary.ok === 0 && summary.failed === 1 && summary.verifyDirectories.length === 1,
      summary,
    )
  }

  // 5. 老 host 不返回 file_path：只按 status=ok 计数
  {
    const summary = await validate(
      [{ id: 1, target_path: 'Album/01.flac' }],
      new Map([song(1, '/music/Album/01.flac')]),
      [{ id: 1, status: 'ok' }],
      '/music',
    )
    check('无 file_path 时仅按 status 计数', summary.ok === 1 && summary.failed === 0, summary)
  }

  // 6. 非 ok 状态：failed 计数并登记核对目录
  {
    const summary = await validate(
      [{ id: 1, target_path: 'Album/01.flac' }],
      new Map([song(1, '/music/Album/01.flac')]),
      [{ id: 1, status: 'error', message: 'disk full' }],
      '/music',
    )
    check(
      '非 ok 状态按失败处理并登记核对目录',
      summary.failed === 1 && summary.verifyDirectories.includes('/music/Album'),
      summary,
    )
  }

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
