/* logger 双通道日志回归：每运行一文件布局、流式追加、批次回填、
   按天清扫（runs 前缀 / 非法名首行 / 旧布局批次裁剪 / activity 裁剪）、
   字节守卫、条数轮转与清空。
   宿主 fs 用内存桩；单文件字节上限以源码替换注入小值来触发守卫。
   用法：node scripts/test-logger-retention.cjs */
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

const SOURCE = fs.readFileSync(path.join(root, 'src/lib/logger.ts'), 'utf8')

function loadLogger(sandbox, { maxFileBytes = null, maxEntries = null } = {}) {
  let source = SOURCE
  if (maxFileBytes !== null) {
    source = source.replace(
      'const MAX_FILE_BYTES = 8 * 1024 * 1024',
      `const MAX_FILE_BYTES = ${maxFileBytes}`,
    )
  }
  if (maxEntries !== null) {
    source = source.replace(
      'const MAX_ENTRIES_PER_FILE = 5000',
      `const MAX_ENTRIES_PER_FILE = ${maxEntries}`,
    )
  }
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  vm.runInContext(`(function (module, exports, require) {\n${js}\n})`, sandbox, {
    filename: 'src/lib/logger.ts',
  })(module, module.exports, () => ({}))
  return module.exports
}

/** 内存 fs 桩：文件存 Map，目录由文件路径推导 */
function makeFsStub() {
  const files = new Map()
  const stub = {
    files,
    async mkdir() {},
    async appendFile(file, data) {
      files.set(file, (files.get(file) ?? '') + data)
    },
    async readFile(file) {
      if (!files.has(file)) throw new Error(`ENOENT: ${file}`)
      return files.get(file)
    },
    async writeFile(file, data) {
      files.set(file, data)
    },
    async readdir(dir) {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`
      const names = new Set()
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        names.add(rest.split('/')[0])
      }
      if (names.size === 0) throw new Error(`ENOENT: ${dir}`)
      return [...names]
    },
    async unlink(file) {
      if (!files.delete(file)) throw new Error(`ENOENT: ${file}`)
    },
  }
  return stub
}

function makeSandbox() {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    songloft: {
      log: { warn: () => {}, error: () => {} },
      fs: makeFsStub(),
    },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  return sandbox
}

function runEntry(message, level = 'info') {
  return { time: '12:00:00', level, message }
}

function runMeta(id, taskId, startedAtISO, status = 'running') {
  return {
    id,
    taskId,
    startedAt: startedAtISO,
    duration: '—',
    status,
    trigger: 'manual',
    demo: false,
  }
}

const DAY = 86_400_000
function isoDaysAgo(days, hourOffsetMs = 0) {
  return new Date(Date.now() - days * DAY + hourOffsetMs).toISOString()
}

async function main() {
  /* ---------- A/B/C/D：分文件布局 + 流式 + 回填 + 多批次 ---------- */
  {
    const sandbox = makeSandbox()
    const logger = loadLogger(sandbox)
    const fsStub = sandbox.songloft.fs
    const startedAt = isoDaysAgo(0, -1000)

    await logger.appendTaskRunLog(
      'task-1',
      [runEntry('运行开始')],
      runMeta('run-1', 'task-1', startedAt),
    )
    const runFiles = [...fsStub.files.keys()].filter((f) => f.startsWith('logs/runs/task-1/'))
    check('A 分文件布局：运行日志落在 logs/runs/<taskId>/ 下', runFiles.length === 1, runFiles)
    check(
      'A 文件名前缀为 startedMs',
      /^logs\/runs\/task-1\/\d+-run-1\.jsonl$/.test(runFiles[0] ?? ''),
      runFiles[0],
    )

    let batches = await logger.readTaskRuns('task-1')
    check(
      'B 读回批次头',
      batches.length === 1 &&
        batches[0].meta.id === 'run-1' &&
        batches[0].meta.status === 'running',
      JSON.stringify(batches[0]?.meta ?? null),
    )
    check(
      'B 首条日志随批次读回',
      batches[0]?.entries.length === 1 && batches[0].entries[0].message === '运行开始',
    )

    await logger.appendTaskRunEntries('task-1', 'run-1', [runEntry('第一条'), runEntry('第二条')])
    batches = await logger.readTaskRuns('task-1')
    check('B 流式追加读回', batches[0].entries.length === 3, batches[0].entries.length)
    check('B 追加顺序保持', batches[0].entries[2].message === '第二条')

    await logger.finalizeTaskRunBatch('task-1', 'run-1', {
      finishedAt: isoDaysAgo(0, 500),
      duration: '1s',
      status: 'success',
    })
    batches = await logger.readTaskRuns('task-1')
    check(
      'C 回填后状态与耗时',
      batches[0].meta.status === 'success' &&
        batches[0].meta.duration === '1s' &&
        typeof batches[0].meta.finishedAt === 'string',
      JSON.stringify(batches[0].meta),
    )

    // 同任务第二个运行：新文件；读回按开始时间升序
    const startedAt2 = isoDaysAgo(0, 1000)
    await logger.appendTaskRunLog(
      'task-1',
      [runEntry('第二次运行')],
      runMeta('run-2', 'task-1', startedAt2),
    )
    batches = await logger.readTaskRuns('task-1')
    check('D 每运行一文件：两批次', batches.length === 2, batches.length)
    check(
      'D 按开始时间升序',
      batches[0].meta.id === 'run-1' && batches[1].meta.id === 'run-2',
      batches.map((b) => b.meta.id),
    )
    check(
      'D run-1 不受 run-2 影响',
      batches[0].entries.length === 3 && batches[1].entries.length === 1,
    )
  }

  /* ---------- E：字节守卫（小上限注入） ---------- */
  {
    const sandbox = makeSandbox()
    const logger = loadLogger(sandbox, { maxFileBytes: 2048 })
    const startedAt = isoDaysAgo(0)
    await logger.appendTaskRunLog(
      'task-cap',
      [runEntry('运行开始')],
      runMeta('run-cap', 'task-cap', startedAt),
    )
    const pushed = []
    for (let i = 0; i < 20; i++) pushed.push(runEntry(`明细 ${i}：${'x'.repeat(100)}`))
    await logger.appendTaskRunEntries('task-cap', 'run-cap', pushed)
    const batches = await logger.readTaskRuns('task-cap')
    const entries = batches[0].entries
    // 守卫语义：初始批次（header + 运行开始）已写入，超限批「整批丢弃」+ 一条留痕
    check(
      'E 超限批整批丢弃并留痕',
      entries.length === 2 &&
        entries[0].message === '运行开始' &&
        entries[1].message.includes('运行明细超过单文件字节上限'),
      JSON.stringify(entries.map((e) => e.message)),
    )
    check('E 留痕为 warn 级', entries[1].level === 'warn')
    // capped 后再追加是无操作
    await logger.appendTaskRunEntries('task-cap', 'run-cap', [runEntry('守卫后仍应丢弃')])
    const batches2 = await logger.readTaskRuns('task-cap')
    check(
      'E capped 后追加无操作',
      batches2[0].entries.length === entries.length,
      batches2[0].entries.length,
    )
  }

  /* ---------- F：activity 条数轮转 + 缓存一致性 ---------- */
  {
    const sandbox = makeSandbox()
    // 操作日志固定护栏注入 100：种 110 条 → 读回裁到 100 并重写文件
    const logger = loadLogger(sandbox, { maxEntries: 100 })
    logger.initLogger({ getRetentionDays: async () => 0 })
    const fsStub = sandbox.songloft.fs
    for (let i = 0; i < 110; i++) {
      await logger.logActivity({ level: 'info', source: '系统', message: `操作 ${i}` })
    }
    const logs = await logger.readActivityLogs()
    check(
      'F 条数轮转：只留最新 100 条',
      logs.length === 100 && logs[0].message === '操作 10' && logs[99].message === '操作 109',
      `${logs.length} ${logs[0]?.message}`,
    )
    const fileLines = (fsStub.files.get('logs/activity.jsonl') ?? '').trim().split('\n').length
    check('F 轮转已重写文件', fileLines === 100, fileLines)
    await logger.logActivity({ level: 'info', source: '系统', message: '操作 110' })
    const logs2 = await logger.readActivityLogs()
    check(
      'F 追加进缓存且轮转生效',
      logs2.length === 100 && logs2[99].message === '操作 110',
      `${logs2.length} ${logs2[99]?.message}`,
    )
  }

  /* ---------- G：按天清扫（runs 前缀 / 非法名 / 旧布局 / activity） ---------- */
  {
    const sandbox = makeSandbox()
    const logger = loadLogger(sandbox)
    const fsStub = sandbox.songloft.fs
    const oldMs = Date.now() - 8 * DAY
    const newMs = Date.now() - 1 * DAY
    // 新布局：旧前缀文件应删、新前缀保留、无前缀按首行 header 判断
    await fsStub.appendFile(
      `logs/runs/task-1/${oldMs}-run-old.jsonl`,
      `${JSON.stringify({ ...runMeta('run-old', 'task-1', isoDaysAgo(8)), kind: 'run-header' })}\n`,
    )
    await fsStub.appendFile(
      `logs/runs/task-1/${newMs}-run-new.jsonl`,
      `${JSON.stringify({ ...runMeta('run-new', 'task-1', isoDaysAgo(1)), kind: 'run-header' })}\n`,
    )
    await fsStub.appendFile(
      'logs/runs/task-2/bogus.jsonl',
      `${JSON.stringify({ ...runMeta('run-legacy', 'task-2', isoDaysAgo(9)), kind: 'run-header' })}\n`,
    )
    // 旧布局：两个批次（旧 + 新）→ 只裁掉旧批次；全旧 → 整文件删除
    await fsStub.appendFile(
      'logs/task-3.jsonl',
      [
        `${JSON.stringify({ ...runMeta('run-l1', 'task-3', isoDaysAgo(9)), kind: 'run-header' })}`,
        `${JSON.stringify({ ...runEntry('旧批次日志'), kind: 'run-entry' })}`,
        `${JSON.stringify({ ...runMeta('run-l2', 'task-3', isoDaysAgo(1)), kind: 'run-header' })}`,
        `${JSON.stringify({ ...runEntry('新批次日志'), kind: 'run-entry' })}`,
        '',
      ].join('\n'),
    )
    await fsStub.appendFile(
      'logs/task-4.jsonl',
      [
        `${JSON.stringify({ ...runMeta('run-l3', 'task-4', isoDaysAgo(9)), kind: 'run-header' })}`,
        `${JSON.stringify({ ...runEntry('全部过期'), kind: 'run-entry' })}`,
        '',
      ].join('\n'),
    )
    // activity：旧行裁掉、新行保留
    await fsStub.appendFile(
      'logs/activity.jsonl',
      [
        `${JSON.stringify({ id: 'a-old', time: isoDaysAgo(9), level: 'info', source: '系统', message: '旧操作' })}`,
        `${JSON.stringify({ id: 'a-new', time: isoDaysAgo(1), level: 'info', source: '系统', message: '新操作' })}`,
        '',
      ].join('\n'),
    )

    logger.initLogger({ getRetentionDays: async () => 7 })
    // initLogger 的清扫是后台任务，轮询等待其完成
    for (let i = 0; i < 50; i++) {
      if (!fsStub.files.has('logs/runs/task-1/old.jsonl') && !fsStub.files.has('logs/task-4.jsonl'))
        break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const names = [...fsStub.files.keys()]
    check('G 旧前缀运行文件已删', !names.some((f) => f.includes(`${oldMs}-run-old.jsonl`)), names)
    check(
      'G 新前缀运行文件保留',
      names.some((f) => f.includes(`${newMs}-run-new.jsonl`)),
      names,
    )
    check('G 非法名按首行 header 清理', !names.includes('logs/runs/task-2/bogus.jsonl'), names)
    const legacy = fsStub.files.get('logs/task-3.jsonl') ?? ''
    check('G 旧布局只留未过期批次', legacy.includes('run-l2') && !legacy.includes('run-l1'), legacy)
    check('G 全过期旧布局整文件删除', !names.includes('logs/task-4.jsonl'), names)
    const activity = fsStub.files.get('logs/activity.jsonl') ?? ''
    check(
      'G activity 按天裁剪',
      activity.includes('新操作') && !activity.includes('旧操作'),
      activity,
    )
  }

  /* ---------- H：清空（单任务 + 全部） ---------- */
  {
    const sandbox = makeSandbox()
    const logger = loadLogger(sandbox)
    const fsStub = sandbox.songloft.fs
    const now = Date.now()
    await fsStub.appendFile(
      `logs/runs/task-1/${now}-run-a.jsonl`,
      `${JSON.stringify({ ...runMeta('run-a', 'task-1', isoDaysAgo(0)), kind: 'run-header' })}\n`,
    )
    await fsStub.appendFile(
      `logs/runs/task-2/${now}-run-b.jsonl`,
      `${JSON.stringify({ ...runMeta('run-b', 'task-2', isoDaysAgo(0)), kind: 'run-header' })}\n`,
    )
    await fsStub.appendFile(
      'logs/task-2.jsonl',
      `${JSON.stringify({ ...runMeta('run-c', 'task-2', isoDaysAgo(0)), kind: 'run-header' })}\n`,
    )
    await fsStub.appendFile(
      'logs/task-3.jsonl',
      `${JSON.stringify({ ...runMeta('run-d', 'task-3', isoDaysAgo(0)), kind: 'run-header' })}\n`,
    )
    await fsStub.appendFile(
      'logs/activity.jsonl',
      `${JSON.stringify({ id: 'a-1', time: isoDaysAgo(0), level: 'info', source: '系统', message: 'x' })}\n`,
    )

    await logger.clearTaskRunLogs('task-1')
    check(
      'H 清空单任务运行日志',
      ![...fsStub.files.keys()].some((f) => f.startsWith('logs/runs/task-1/')),
    )

    await logger.clearAllTaskRunLogs()
    const left = [...fsStub.files.keys()]
    check(
      'H 清空全部运行日志（双布局）',
      !left.some((f) => f.startsWith('logs/runs/') || /^logs\/task-.+\.jsonl$/.test(f)),
      left,
    )
    check('H 清空不影响 activity', left.includes('logs/activity.jsonl'), left)

    await logger.clearActivityLogs()
    check('H 清空 activity', !fsStub.files.has('logs/activity.jsonl'))
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
