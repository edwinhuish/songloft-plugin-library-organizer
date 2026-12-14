/* 刮削写回开关测试：加载真实 scrape-task.ts，用假检索源避免网络访问。 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))
const root = path.resolve(__dirname, '..')

function transpile(file) {
  return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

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

async function main() {
  const modules = new Map()
  let updateCalls = 0
  const sandbox = {
    console,
    Promise,
    Map,
    Set,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    RegExp,
    Error,
    TypeError,
    setTimeout,
    clearTimeout,
    fetch: async () => {
      throw new Error('network must not be used')
    },
    songloft: {
      songs: {
        update: async () => {
          updateCalls++
        },
      },
    },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  function load(id, file) {
    const module = { exports: {} }
    const wrapper = new Function(
      'module',
      'exports',
      'require',
      'songloft',
      'fetch',
      transpile(file),
    )
    wrapper(
      module,
      module.exports,
      (request) => {
        const target = request.replace('./', '')
        if (!modules.has(target)) load(target, `src/lib/${target}.ts`)
        return modules.get(target).exports
      },
      sandbox.songloft,
      sandbox.fetch,
    )
    modules.set(id, module)
    return module.exports
  }

  const sources = load('scrape-sources', 'src/lib/scrape-sources.ts')
  const fakeSearch = async () => [{ title: '歌曲', artist: '歌手', album: '专辑' }]
  const def = sources.findSourceDef('网易云音乐')
  const originalSearch = def.search
  def.search = fakeSearch

  const scrape = load('scrape-task', 'src/lib/scrape-task.ts')
  const songs = [{ id: 1, title: '歌曲', artist: '歌手', album: '旧专辑', duration: 180 }]
  const options = { netease: { timeoutSec: 1, retries: 0, cache: false } }
  const settings = {
    sources: ['网易云音乐'],
    fields: ['标题', '艺术家', '专辑'],
    skipMatched: false,
    matchMode: '标准模式',
  }

  let outcome = await scrape.runScrapeSubtask(
    songs,
    settings,
    options,
    false,
    ['网易云音乐'],
    {},
    false,
  )
  check('关闭写回时不更新歌曲', updateCalls === 0, updateCalls)
  check(
    '关闭写回仍报告命中',
    outcome.entries.some((e) => e.message.includes('← 网易云音乐')),
  )
  check('摘要明确仅记录', outcome.entries.at(-1).message.includes('已关闭写回'))

  outcome = await scrape.runScrapeSubtask(songs, settings, options, true, ['网易云音乐'], {}, true)
  check('演练且允许写回也不更新歌曲', updateCalls === 0, updateCalls)

  outcome = await scrape.runScrapeSubtask(songs, settings, options, false, ['网易云音乐'], {}, true)
  check('正式运行且允许写回时更新一次', updateCalls === 1, updateCalls)
  check('正式写回摘要报告更新', outcome.entries.at(-1).message.includes('1 更新'))

  def.search = originalSearch
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
