/* CUE 切割安全测试：转译真实 cue.ts，虚拟 fs/command，不执行 ffmpeg。 */
const fs = require('fs')
const path = require('path')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))
const root = path.resolve(__dirname, '..')

function compile(file) {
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

const cueText = [
  'FILE "album.flac" WAVE',
  '  TRACK 01 AUDIO',
  '    TITLE "First"',
  '    INDEX 01 00:00:00',
  '  TRACK 02 AUDIO',
  '    TITLE "Second"',
  '    INDEX 01 01:00:00',
  '',
].join('\n')

async function main() {
  const files = new Map([
    ['/music/album/album.cue', cueText],
    ['/music/album/album.flac', 'audio'],
    ['/music/album/01 - First.flac', 'existing'],
  ])
  const removed = []
  const commands = []
  let failSecond = true
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ path: '/music', exclude_dirs: [], exclude_paths: [] }),
  })
  const songloft = {
    plugin: { getToken: async () => 'token', getHostUrl: async () => 'http://host' },
    fs: {
      readFile: async (uri, options) => {
        const p = String(uri).replace(/^music:\/\//, '/music/')
        if (!files.has(p)) throw new Error('no such file')
        return options?.encoding === 'utf8' ? files.get(p) : new TextEncoder().encode(files.get(p))
      },
      exists: async (uri) => {
        const p = String(uri).replace(/^music:\/\//, '/music/')
        return files.has(p)
      },
      unlink: async (uri) => {
        const p = String(uri).replace(/^music:\/\//, '/music/')
        removed.push(p)
        files.delete(p)
      },
    },
    command: {
      exec: async (program, args) => {
        commands.push(args)
        if (failSecond && args.some((arg) => String(arg).endsWith('02 - Second.flac'))) {
          return { exitCode: 1, stdout: '', stderr: 'simulated ffmpeg failure' }
        }
        const out = args[args.length - 1]
        files.set(out, 'new audio')
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    },
  }

  // music-root 依赖较多；通过 require 注入真实模块所需的最小宿主与存储。
  const Module = require('module')
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'songloft' || request === '@songloft/plugin-sdk') return songloft
    return originalLoad.apply(this, arguments)
  }
  globalThis.songloft = songloft

  const cueModule = { exports: {} }
  const musicRootPath = path.join(root, 'src/lib/music-root.ts')
  const cueModulePath = path.join(root, 'src/lib/cue.ts')
  require.extensions['.ts'] = function (module, filename) {
    const source = fs.readFileSync(filename, 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    module._compile(js, filename)
  }
  const musicRoot = require(musicRootPath)
  void musicRoot
  const cue = require(cueModulePath)

  const cuePath = '/music/album/album.cue'
  const rootAbs = '/music'
  const options = { outputFormat: 'flac', deleteSource: false }

  const skipped = await cue.splitCueFile(cuePath, { ...options }, rootAbs)
  check('同名第一轨默认跳过', skipped.skippedExisting === 1, skipped)
  check(
    '跳过已有文件时不执行 ffmpeg',
    commands.length === 1 && !commands[0].includes('First'),
    commands,
  )
  check(
    'ffmpeg 默认使用 -n 而非 -y',
    commands[0].includes('-n') && !commands[0].includes('-y'),
    commands[0],
  )
  check('第二轨失败', skipped.ok === false && /第 2 轨/.test(skipped.message ?? ''), skipped)
  check('失败时没有可清理的新产物', skipped.cleanedPartial === 0 && removed.length === 0, {
    skipped,
    removed,
  })
  check('绝不删除预检已存在的第一轨', !removed.some((p) => p.endsWith('01 - First.flac')), removed)
  check(
    '源整轨与 CUE 保留',
    files.has('/music/album/album.flac') && files.has('/music/album/album.cue'),
  )

  files.delete('/music/album/01 - First.flac')
  files.delete('/music/album/02 - Second.flac')
  commands.length = 0
  const partial = await cue.splitCueFile(cuePath, { ...options }, rootAbs)
  check('第二轨失败发生在第一轨成功之后', partial.ok === false && partial.count === 1, partial)
  check('仅清理本次第一轨新产物', partial.cleanedPartial === 1 && removed.length === 1, {
    partial,
    removed,
  })
  check(
    '清理范围仅限本次创建文件',
    removed.every((p) => p.endsWith('01 - First.flac')),
    removed,
  )
  files.delete('/music/album/01 - First.flac')
  files.delete('/music/album/02 - Second.flac')
  removed.length = 0
  failSecond = false
  commands.length = 0
  const success = await cue.splitCueFile(cuePath, { ...options }, rootAbs)
  check('无冲突且全部成功', success.ok === true && success.outputAbsPaths?.length === 2, success)
  check('成功后不删除任何输出', removed.length === 0, removed)

  commands.length = 0
  await cue.splitCueFile(cuePath, { ...options, overwriteExisting: true }, rootAbs)
  check(
    '显式覆盖时使用 -y',
    commands.length === 2 && commands.every((args) => args.includes('-y')),
    commands,
  )

  Module._load = originalLoad
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
