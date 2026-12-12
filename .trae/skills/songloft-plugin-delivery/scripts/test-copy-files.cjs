/* 复制子任务的无依赖单元测试：转译真实 TS 模块并在 vm 中模拟 command/fs。
   用法：node .trae/skills/songloft-plugin-delivery/scripts/test-copy-files.cjs */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../../../../node_modules/typescript'))

const root = path.resolve(__dirname, '../../../../')
function transpile(relativePath) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}
const musicRootJs = transpile('src/lib/music-root.ts')
const copyJs = transpile('src/lib/copy-files.ts')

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

async function makeApi(options = {}) {
  const targets = new Set(options.existing ?? [])
  const commands = []
  const sandbox = {
    console,
    Promise,
    Set,
    Map,
    Array,
    String,
    RegExp,
    Error,
    TypeError,
    setTimeout,
    clearTimeout,
    songloft: {
      command: {
        exec: async (program, args) => {
          commands.push({ program, args })
          if (options.failCopy && program === 'cp') {
            return { exitCode: 1, stdout: '', stderr: 'simulated cp failure' }
          }
          if (program === 'sh' && args[0] === '-c') {
            return { exitCode: targets.has(args[3]) ? 0 : 1, stdout: '', stderr: '' }
          }
          if (args.includes('-Command') && args[3]?.startsWith('if (Test-Path')) {
            return { exitCode: 1, stdout: '', stderr: '' }
          }
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      },
      fs: {},
    },
  }
  sandbox.globalThis = sandbox
  const module = { exports: {} }
  sandbox.module = module
  sandbox.exports = module.exports
  vm.createContext(sandbox)
  const rootModule = { exports: {} }
  const rootWrapper = `(function (module, exports, require) {\n${musicRootJs}\n})`
  vm.runInContext(rootWrapper, sandbox, { filename: 'music-root.cjs' })(
    rootModule,
    rootModule.exports,
    () => ({}),
  )
  vm.runInContext(`(function (module, exports, require) {\n${copyJs}\n})`, sandbox, {
    filename: 'copy-files.cjs',
  })(module, module.exports, (id) => {
    if (id === './music-root') return rootModule.exports
    throw new Error(`unexpected require: ${id}`)
  })
  return { api: module.exports, commands }
}

async function main() {
  const { api } = await makeApi()
  check('路径边界识别兄弟目录', !api.isPathWithin('/music/Album2/a', '/music/Album'))
  check('路径边界包含子目录', api.isPathWithin('/music/Album/Disc2/a', '/music/Album'))
  check('Windows 路径忽略大小写', api.isPathWithin('M:/Music/Album/a', 'm:/music/album'))

  let rejected = false
  try {
    api.assertCopyTargetDisjoint('/music/Album', '/music/Album/backup')
  } catch {
    rejected = true
  }
  check('拒绝复制到源目录内部', rejected)

  const files = [
    { rel: 'Album/Disc 1/01.mp3', name: '01.mp3' },
    { rel: "Album/Artist's song.flac", name: "Artist's song.flac" },
  ]
  const { api: skipApi, commands: skipCommands } = await makeApi({
    existing: ['/backup/Disc 1/01.mp3'],
  })
  const skipped = await skipApi.copyMusicFiles({
    sourceRel: 'Album',
    sourceAbs: '/music/Album',
    targetAbs: '/backup',
    files,
    conflict: '跳过',
    preserveStructure: true,
  })
  check(
    '同名跳过且其他文件继续复制',
    skipped.skipped === 1 && skipped.copied === 1 && skipped.failed === 0,
    skipped,
  )
  check(
    'Unix 存在性检查使用位置参数',
    skipCommands.some((c) => c.program === 'sh' && c.args[3] === '/backup/Disc 1/01.mp3'),
  )
  check(
    'cp 不经过 shell 拼接',
    skipCommands.some(
      (c) => c.program === 'cp' && c.args.includes("/music/Album/Artist's song.flac"),
    ),
  )

  const { api: renameApi, commands: renameCommands } = await makeApi({
    existing: ['/backup/01.mp3', '/backup/01 (1).mp3'],
  })
  const renamed = await renameApi.copyMusicFiles({
    sourceRel: 'Album',
    sourceAbs: '/music/Album',
    targetAbs: '/backup',
    files: [files[0]],
    conflict: '重命名追加序号',
    preserveStructure: false,
  })
  check('追加序号跳过已占用名称', renamed.copied === 1)
  check(
    '实际复制到 01 (2).mp3',
    renameCommands.some(
      (c) => c.program === 'cp' && c.args[c.args.length - 1] === '/backup/01 (2).mp3',
    ),
    renameCommands,
  )

  const { api: failApi } = await makeApi({ failCopy: true })
  const failed = await failApi.copyMusicFiles({
    sourceRel: 'Album',
    sourceAbs: '/music/Album',
    targetAbs: '/backup',
    files: [files[0]],
    conflict: '覆盖',
    preserveStructure: true,
  })
  check(
    '复制命令非零退出计入失败',
    failed.failed === 1 && failed.copied === 0 && failed.failures.length === 1,
    failed,
  )

  const { api: psApi, commands: psCommands } = await makeApi()
  await psApi.copyMusicFiles({
    sourceRel: 'Album',
    sourceAbs: 'M:/Music/Album',
    targetAbs: "D:/Backup/Music's",
    files: [{ rel: "Album/01's.mp3", name: "01's.mp3" }],
    conflict: '跳过',
    preserveStructure: false,
  })
  const psCopy = psCommands.find((c) => c.args[3]?.includes('Copy-Item'))
  check(
    'Windows 使用 PowerShell 且路径字面量转义单引号',
    psCopy?.args[3]?.includes("Music''s") && psCopy?.args[3]?.includes("01''s.mp3"),
    psCopy,
  )

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
