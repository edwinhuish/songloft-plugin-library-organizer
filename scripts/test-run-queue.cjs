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
  gates[1].resolve()
  await flush()
  // bad 与 c 连续启动，gates[2]=bad，gates[3]=c。
  gates[2].resolve()
  await flush()
  check('单个任务异常不会中断队列', events.includes('start:task:c'), events)
  gates[3].resolve()
  await flush()
  snap = queue.getQueueSnapshot()
  check('全部完成后队列清空', !snap.running && snap.pending.length === 0 && snap.current === null)
  check('完成后允许同一任务再次入队', queue.enqueueJob({ ...afterBad, dedupeKey: 'task:a' }).queued)
  gates[4].resolve()
  await flush()

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
