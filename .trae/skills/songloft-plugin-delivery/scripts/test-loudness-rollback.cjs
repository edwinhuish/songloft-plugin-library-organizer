/* 响度同路径替换的备份/回滚故障注入测试。
   用法：node .trae/skills/songloft-plugin-delivery/scripts/test-loudness-rollback.cjs */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../../../../node_modules/typescript'))
const root = path.resolve(__dirname, '../../../../')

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

async function runCase(name, options) {
  const renames = []
  const removes = []
  let renameCall = 0
  const measure = JSON.stringify({
    input_i: '-20.0',
    input_tp: '-3.0',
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
    setTimeout,
    clearTimeout,
    songloft: {
      command: {
        exec: async () => ({
          exitCode: 0,
          stdout: '',
          stderr: `loudnorm ${measure}`,
        }),
      },
      fs: {},
    },
  }
  vm.createContext(sandbox)
  const musicRoot = load('src/lib/music-root.ts', sandbox, () => ({}))
  const loudness = load('src/lib/loudness.ts', sandbox, (id) => {
    if (id !== './music-root') throw new Error(`unexpected require ${id}`)
    return {
      renameMusicFile: async (from, to) => {
        renames.push({ from, to })
        renameCall++
        if (options.failRename === 'backup' && renameCall === 1) throw new Error('backup failed')
        if (
          (options.failRename === 'replace' || options.failRename === 'rollback') &&
          renameCall === 2
        ) {
          throw new Error('replace failed')
        }
        if (options.failRename === 'rollback' && renameCall === 3)
          throw new Error('rollback failed')
      },
      removeMusicFile: async (target) => {
        removes.push(target)
        if (options.failBackupDelete && target.includes('.bak')) throw new Error('backup busy')
      },
    }
  })

  const outcome = await loudness.normalizeFileLoudness(
    '/music/Album/01.flac',
    'FLAC',
    { target: '-14 LUFS', skipLossy: false },
    '/music',
  )
  return { name, outcome, renames, removes }
}

async function main() {
  const backupFailure = await runCase('backup', { failRename: 'backup' })
  check(
    '备份失败时不移动新文件且返回错误',
    backupFailure.outcome.status === 'error' && backupFailure.renames.length === 1,
    backupFailure,
  )
  check(
    '备份失败会清理本次临时输出',
    backupFailure.removes.some((p) => p.includes('.tmp.flac')),
    backupFailure.removes,
  )

  const rollbackOk = await runCase('replace', { failRename: 'replace' })
  check(
    '新文件移入失败后尝试把备份移回原路径',
    rollbackOk.outcome.status === 'error' && rollbackOk.renames.length === 3,
    rollbackOk.renames,
  )
  const rollback = rollbackOk.renames[2]
  check(
    '回滚方向为 .bak → 原始路径',
    rollback.from.includes('.bak.flac') && rollback.to === '/music/Album/01.flac',
    rollback,
  )

  const rollbackFailed = await runCase('rollback', { failRename: 'rollback' })
  check('回滚也失败时仍返回错误', rollbackFailed.outcome.status === 'error', rollbackFailed.outcome)
  check(
    '回滚失败明确保留并报告备份路径',
    /完整备份保留在 .*\.bak\.flac/.test(rollbackFailed.outcome.message ?? ''),
    rollbackFailed.outcome,
  )

  const backupDeleteFailed = await runCase('delete', { failBackupDelete: true })
  check(
    '新文件就位后备份删不掉仍算成功但带警告',
    backupDeleteFailed.outcome.status === 'ok' && Boolean(backupDeleteFailed.outcome.warning),
    backupDeleteFailed.outcome,
  )
  check(
    '警告包含可恢复备份路径',
    backupDeleteFailed.outcome.backupPath?.includes('.bak.flac'),
    backupDeleteFailed.outcome,
  )

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
