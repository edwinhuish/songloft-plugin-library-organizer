/* 全局串行队列测试：转译真实 run-queue.ts，不启动宿主、不操作文件。 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'src/lib/run-queue.ts'), 'utf8')
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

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

function deferred() {
  let resolve
  const promise = new Promise((r) => (resolve = r))
  return { promise, resolve }
}

async function flush() {
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
}

async function main() {
  const storageJs = ts.transpileModule(
    fs.readFileSync(path.join(root, 'src/lib/storage.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  const modules = new Map()
  const sandbox = {
    console,
    Promise,
    Set,
    Map,
    Date,
    Error,
    String,
    setTimeout,
    clearTimeout,
    songloft: { log: { error() {} } },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  function load(id, code) {
    const module = { exports: {} }
    const wrapper = new Function('module', 'exports', 'require', 'songloft', code)
    wrapper(
      module,
      module.exports,
      (request) => {
        if (request === './storage') return modules.get('storage').exports
        throw new Error(`unexpected require ${request}`)
      },
      sandbox.songloft,
    )
    modules.set(id, module)
    return module.exports
  }

  // storage 顶层仅声明键和函数，genId 在入队时调用；用最小模块替代避免宿主依赖。
  const storageModule = { exports: { genId: (prefix) => `${prefix}-${Math.random()}` } }
  modules.set('storage', storageModule)
  const queue = load('queue', js)

  const events = []
  const gates = []
  queue.registerQueueHandler(async (job) => {
    events.push(`start:${job.dedupeKey}`)
    const gate = deferred()
    gates.push(gate)
    await gate.promise
    events.push(`end:${job.dedupeKey}`)
    if (job.dedupeKey === 'task:bad') throw new Error('simulated failure')
  })

  const first = queue.enqueueJob({
    dedupeKey: 'task:a',
    kind: 'task',
    taskId: 'a',
    label: '任务 A',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  await flush()
  check('首个任务立即执行', events.includes('start:task:a'), events)
  check('首个任务位置为 1', first.position === 1, first)

  const second = queue.enqueueJob({
    dedupeKey: 'act:b',
    kind: 'action',
    taskId: 'action-replace',
    label: '工作台替换',
    demo: true,
    trigger: 'manual',
    payload: {},
  })
  const duplicate = queue.enqueueJob({
    dedupeKey: 'task:a',
    kind: 'task',
    taskId: 'a',
    label: '重复 A',
    demo: false,
    trigger: 'schedule',
    payload: {},
  })
  check('不同来源可排队', second.position === 1 && !second.duplicate, second)
  check('执行中的同 key 任务去重', duplicate.duplicate && duplicate.position === 0, duplicate)
  let snap = queue.getQueueSnapshot()
  check('队列快照包含 1 个等待项', snap.pending.length === 1 && snap.running, snap.pending)
  check('等待项位置从 1 开始', snap.pending[0]?.position === 1, snap.pending)

  // 手动操作插队规则：action 排在其他未完成 action 之后、定时任务之前
  const t1 = queue.enqueueJob({
    dedupeKey: 'task:t1',
    kind: 'task',
    taskId: 't1',
    label: '定时 1',
    demo: false,
    trigger: 'schedule',
    payload: {},
  })
  const t2 = queue.enqueueJob({
    dedupeKey: 'task:t2',
    kind: 'task',
    taskId: 't2',
    label: '定时 2',
    demo: false,
    trigger: 'schedule',
    payload: {},
  })
  const d1 = queue.enqueueJob({
    dedupeKey: 'act:d1',
    kind: 'action',
    taskId: 'action-x',
    label: '操作 1',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  const d2 = queue.enqueueJob({
    dedupeKey: 'act:d2',
    kind: 'action',
    taskId: 'action-x',
    label: '操作 2',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  check('新手动操作排在定时任务之前', d1.position === 2, d1)
  check('后提交的手动操作排在前一个手动操作后面', d2.position === 3, d2)
  check('定时任务保持先进先出', t1.position === 2 && t2.position === 3, { t1, t2 })
  snap = queue.getQueueSnapshot()
  check(
    '等待顺序为 手动操作→定时任务',
    snap.pending.map((job) => job.dedupeKey).join(',') === 'act:b,act:d1,act:d2,task:t1,task:t2',
    snap.pending.map((job) => job.dedupeKey),
  )

  gates[0].resolve()
  await flush()
  check('前一项结束后才执行下一项', events.join(',') === 'start:task:a,end:task:a,start:act:b', events)
  check('当前运行项由队列设置前为空（handler 未设置进度）', queue.getCurrentRun() === null)

  const bad = queue.enqueueJob({
    dedupeKey: 'task:bad',
    kind: 'task',
    taskId: 'bad',
    label: '异常任务',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  const afterBad = queue.enqueueJob({
    dedupeKey: 'task:c',
    kind: 'task',
    taskId: 'c',
    label: '后续任务',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  // bad 与 c 是 task，应排到已有 action 之后
  check('后入的 task 追加到队尾', bad.position === 5 && afterBad.position === 6, { bad, afterBad })
  gates[1].resolve()
  await flush()
  // 依序放行 act:b → act:d1 → act:d2 → task:t1 → task:t2 → task:bad → task:c
  gates[2].resolve()
  await flush()
  gates[3].resolve()
  await flush()
  gates[4].resolve()
  await flush()
  gates[5].resolve()
  await flush()
  gates[6].resolve()
  await flush()
  check(
    '执行顺序遵循 手动操作→定时任务',
    events.join(',') ===
      'start:task:a,end:task:a,start:act:b,end:act:b,start:act:d1,end:act:d1,start:act:d2,end:act:d2,start:task:t1,end:task:t1,start:task:t2,end:task:t2,start:task:bad,end:task:bad,start:task:c',
    events,
  )
  gates[7].resolve()
  await flush()
  snap = queue.getQueueSnapshot()
  check('全部完成后队列清空', !snap.running && snap.pending.length === 0 && snap.current === null)
  check('完成后允许同一任务再次入队', queue.enqueueJob({ ...afterBad, dedupeKey: 'task:a' }).queued)
  gates[8].resolve()
  await flush()

  /* ---------- 取消：等待项出队 + 执行中标记 ---------- */
  const holdRun = queue.enqueueJob({
    dedupeKey: 'task:hold',
    kind: 'task',
    taskId: 'hold',
    label: '取消占位任务',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  await flush()
  const cancelPending1 = queue.enqueueJob({
    dedupeKey: 'act:cancel1',
    kind: 'action',
    taskId: 'action-cancel',
    label: '等待中操作',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  const cancelPending2 = queue.enqueueJob({
    dedupeKey: 'act:cancel2',
    kind: 'action',
    taskId: 'action-cancel2',
    label: '等待中操作 2',
    demo: false,
    trigger: 'manual',
    payload: {},
  })
  await flush()
  check(
    '取消用例：等待项就位',
    queue.getQueueSnapshot().pending.length === 2 && queue.getQueueSnapshot().running,
    queue.getQueueSnapshot().pending,
  )
  check('取消等待项：命中并出队', queue.cancelQueuedJob(cancelPending1.queueId) === true)
  check('重复取消同一等待项：找不到返回 false', queue.cancelQueuedJob(cancelPending1.queueId) === false)
  snap = queue.getQueueSnapshot()
  check(
    '取消后等待项只剩一个',
    snap.pending.length === 1 && snap.pending[0]?.queueId === cancelPending2.queueId,
    snap.pending,
  )
  // 出队即释放 dedupeKey：同一任务可以再次入队
  const requeued = queue.enqueueJob({ ...cancelPending1, dedupeKey: 'act:cancel1' })
  check('取消等待项后允许重新入队', requeued.queued && !requeued.duplicate, requeued)
  queue.cancelQueuedJob(requeued.queueId)

  // 执行中的运行：requestCancelCurrentRun 只打标记，由 handler 自行响应
  queue.setCurrentRun({ runId: holdRun.queueId })
  check(
    '取消执行中运行：设置标记',
    queue.requestCancelCurrentRun() === true && queue.isRunCancelled(holdRun.queueId) === true,
  )
  check(
    '取消标记可由 handler 清除后失效',
    (() => {
      const run = queue.getCurrentRun()
      if (!run) return false
      run.cancelRequested = false
      return queue.isRunCancelled(holdRun.queueId) === false
    })(),
  )
  check('非当前 runId 不视为已取消', queue.isRunCancelled('other-run') === false)
  queue.setCurrentRun(null)
  check('无当前运行时请求取消返回 false', queue.requestCancelCurrentRun() === false)
  gates[9].resolve()
  await flush()

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
