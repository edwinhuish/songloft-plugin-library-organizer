/* 响度同路径替换的备份/回滚故障注入测试。
   用法：node scripts/test-loudness-rollback.cjs */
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

async function runCase(name, options) {
  const renames = []
  const removes = []
  const execCalls = []
  const hashOps = []
  let renameCall = 0
  const measure = JSON.stringify({
    input_i: options.measureI ?? '-20.0',
    input_tp: options.measureTp ?? '-3.0',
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
        exec: async (_cmd, args) => {
          execCalls.push(args)
          return {
            exitCode: 0,
            stdout: '',
            stderr: `loudnorm ${measure}`,
          }
        },
      },
      fs: {},
    },
  }
  vm.createContext(sandbox)
  const musicRoot = load('src/lib/music-root.ts', sandbox, () => ({}))
  const loudness = load('src/lib/loudness.ts', sandbox, (id) => {
    if (id === './hash-cache')
      return {
        dropHashCache: async (p) => hashOps.push(['drop', p]),
        moveHashCache: async (from, to) => hashOps.push(['move', from, to]),
        setHashCache: async (p, size, mtime, digest) =>
          hashOps.push(['set', p, size, mtime, digest]),
        md5FileCached: async () => 'digest',
        getCachedLoudnessMeasure: async () => null,
        putCachedLoudnessMeasure: async (...args) => hashOps.push(['loudness-set', ...args]),
      }
    if (id === './hash-digest') return { md5File: async () => 'new-md5' }
    if (id !== './music-root') throw new Error(`unexpected require ${id}`)
    return {
      pathDirname: (p) => (p.lastIndexOf('/') > 0 ? p.slice(0, p.lastIndexOf('/')) : p),
      statMusicFile: async () => ({ size: 4321, modTime: 1700000000000 }),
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
    options.format ?? 'FLAC',
    {
      target: '-14 LUFS',
      processLossy: options.processLossy ?? false,
    },
    '/music',
  )
  return { name, outcome, renames, removes, execCalls, hashOps, loudness }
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
    backupFailure.removes.some((p) => p.endsWith('.tmp')),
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
    rollback.from.endsWith('.bak') && rollback.to === '/music/Album/01.flac',
    rollback,
  )

  const rollbackFailed = await runCase('rollback', { failRename: 'rollback' })
  check('回滚也失败时仍返回错误', rollbackFailed.outcome.status === 'error', rollbackFailed.outcome)
  check(
    '回滚失败明确保留并报告备份路径',
    /完整备份保留在 .*\.bak/.test(rollbackFailed.outcome.message ?? ''),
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
    backupDeleteFailed.outcome.backupPath?.endsWith('.bak'),
    backupDeleteFailed.outcome,
  )

  // D8：临时/备份文件必须以非音频后缀收尾，ffmpeg 需显式 -f，成功后报告刷新目录
  const success = await runCase('success', {})
  check(
    '替换成功返回受影响目录供刷新扫描',
    success.outcome.status === 'ok' && success.outcome.refreshDir === '/music/Album',
    success.outcome,
  )
  const secondPass = success.execCalls[1]
  const tmpOutput = secondPass[secondPass.length - 1]
  check(
    '临时输出以非音频后缀（.tmp）收尾',
    tmpOutput.endsWith('.tmp') && !tmpOutput.includes('.tmp.flac'),
    tmpOutput,
  )
  check(
    '第二遍 ffmpeg 显式指定输出容器',
    secondPass.includes('-f') && secondPass[secondPass.indexOf('-f') + 1] === 'flac',
    secondPass,
  )
  check(
    '备份文件以非音频后缀（.bak）收尾',
    success.renames[0].to.endsWith('.bak') && !success.renames[0].to.includes('.bak.flac'),
    success.renames,
  )
  // 响度归一化后文件 md5 改变：原路径旧摘要必须删除，并按新文件 stat 立即写入新摘要
  check(
    '成功后删除原路径旧 hash 缓存',
    success.hashOps.some((op) => op[0] === 'drop' && op[1] === '/music/Album/01.flac'),
    success.hashOps,
  )
  check(
    '成功后按新文件大小/mtime 写入新 hash',
    success.hashOps.some(
      (op) =>
        op[0] === 'set' &&
        op[1] === '/music/Album/01.flac' &&
        op[2] === 4321 &&
        op[3] === '1700000000000' &&
        op[4] === 'new-md5',
    ),
    success.hashOps,
  )
  check(
    '失败回滚后恢复原文件 hash 缓存',
    rollbackOk.hashOps.some((op) => op[0] === 'move' && op[2] === '/music/Album/01.flac'),
    rollbackOk.hashOps,
  )

  // 已达标跳过：实测响度在目标容差内且峰值不超上限时不再重写音频
  const matched = await runCase('matched', { measureI: '-14.2', measureTp: '-7.0' })
  check('响度已在目标容差内时返回 skipped', matched.outcome.status === 'skipped', matched.outcome)
  check('跳过时只跑了一遍测量', matched.execCalls.length === 1, matched.execCalls)
  check('跳过时不替换文件', matched.renames.length === 0, matched.renames)
  check('跳过原因包含实测响度', /-14\.2 LUFS/.test(matched.outcome.reason ?? ''), matched.outcome)

  const peakExceeded = await runCase('peak', { measureI: '-14.0', measureTp: '-0.2' })
  check(
    '响度达标但峰值超上限时仍执行归一化',
    peakExceeded.outcome.status === 'ok' && peakExceeded.execCalls.length === 2,
    peakExceeded.outcome,
  )

  const offTarget = await runCase('off', { measureI: '-16.0' })
  check(
    '响度超出容差时仍执行归一化',
    offTarget.outcome.status === 'ok' && offTarget.execCalls.length === 2,
    offTarget.outcome,
  )

  // 高压缩格式开关：processLossy 默认 false 时跳过；显式开启才处理
  const lossySkipped = await runCase('lossy-skip', { format: 'MP3', processLossy: false })
  check(
    '高压缩格式在 processLossy 关闭时跳过',
    lossySkipped.outcome.status === 'skipped',
    lossySkipped.outcome,
  )
  const lossyProcessed = await runCase('lossy-process', { format: 'MP3', processLossy: true })
  check(
    '显式开启 processLossy 时处理高压缩格式',
    lossyProcessed.outcome.status === 'ok' && lossyProcessed.execCalls.length === 2,
    lossyProcessed.outcome,
  )

  // 旧数据兼容：skipLossy 语义相反，true（旧「跳过」）→ 不处理；false → 处理
  const legacyTrue = offTarget.loudness.parseLoudnessSettings({ skipLossy: true })
  check('旧 skipLossy=true 映射为不处理高压缩格式', legacyTrue.processLossy === false, legacyTrue)
  const legacyFalse = offTarget.loudness.parseLoudnessSettings({ skipLossy: false })
  check('旧 skipLossy=false 映射为处理高压缩格式', legacyFalse.processLossy === true, legacyFalse)
  const newDefault = offTarget.loudness.parseLoudnessSettings({})
  check('缺省时 processLossy 为 false', newDefault.processLossy === false, newDefault)

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
