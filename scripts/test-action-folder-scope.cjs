/* 目录树批量操作范围测试：只加载真实 types.ts 的格式判断与等价过滤逻辑。 */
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

require.extensions['.ts'] = function (module, filename) {
  const source = fs.readFileSync(filename, 'utf8')
  module._compile(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    filename,
  )
}

const { folderItemsToActionPaths } = require(path.join(root, 'src/lib/folder-scope.ts'))

const items = [
  { rel: 'Album/01.flac', name: '01.flac' },
  { rel: 'Album/01.cue', name: '01.cue' },
  { rel: 'Album/cover.jpg', name: 'cover.jpg' },
  { rel: 'Album/front.lrc', name: 'front.lrc' },
]

function main() {
  const musicPaths = folderItemsToActionPaths('organize', items)
  check('普通文件级操作只保留音频与 CUE', musicPaths.length === 2, musicPaths)
  check('目录条目统一为 music:// 根相对路径', musicPaths[0] === 'music://Album/01.flac')
  const copyPaths = folderItemsToActionPaths('copy', items)
  check('复制操作保留封面和歌词等附属文件', copyPaths.length === 4, copyPaths)
  check('空目录结果为空', folderItemsToActionPaths('scrape', []).length === 0)

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
