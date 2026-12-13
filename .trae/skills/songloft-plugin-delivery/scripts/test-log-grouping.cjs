/* 日志聚合纯函数测试：转译真实 TS，并把 @/ 类型 import 擦除后执行。
   用法：node .trae/skills/songloft-plugin-delivery/scripts/test-log-grouping.cjs */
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

const file = 'frontend/src/lib/log-grouping.ts'
const source = fs.readFileSync(path.join(root, file), 'utf8')
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const testModule = { exports: {} }
const sandbox = { console, Date, Map, Set, Array, String, Number, Boolean }
vm.createContext(sandbox)
vm.runInContext(`(function(module, exports, require){\n${js}\n})`, sandbox, { filename: file })(
  testModule,
  testModule.exports,
  () => ({}),
)
const { buildOperationGroups, buildTaskGroups, filterLogGroups } = testModule.exports

const activity = [
  {
    id: 'a1',
    time: '2026-12-13T10:00:00.000Z',
    level: 'success',
    source: '曲库工作台',
    message: '批量操作完成：文本替换（3 首）',
    runId: 'run-1',
    groupId: 'action:replace',
    groupLabel: '文本替换',
    action: 'replace',
    entries: [
      { time: '10:00:00', level: 'info', message: '开始处理' },
      { time: '10:00:01', level: 'success', message: '已重命名 A' },
    ],
  },
  {
    id: 'a2',
    time: '2026-12-13T11:00:00.000Z',
    level: 'error',
    source: '曲库工作台',
    message: '批量操作失败：文本替换（2 首）',
    runId: 'run-2',
    groupId: 'action:replace',
    groupLabel: '文本替换',
    action: 'replace',
    entries: [{ time: '11:00:00', level: 'error', message: '重命名失败：B' }],
  },
  {
    id: 'a3',
    time: '2026-12-13T12:00:00.000Z',
    level: 'success',
    source: '曲库工作台',
    message: '批量操作完成：响度归一化（1 首）',
    runId: 'run-3',
    groupId: 'action:loudness',
    groupLabel: '响度归一化',
    entries: [{ time: '12:00:00', level: 'success', message: '完成 C' }],
  },
  {
    id: 'legacy1',
    time: '2026-12-13T09:00:00.000Z',
    level: 'info',
    source: '刮削任务',
    message: `创建任务「夜间整理」`,
  },
  {
    id: 'legacy2',
    time: '2026-12-13T09:01:00.000Z',
    level: 'info',
    source: '刮削任务',
    message: `更新任务「夜间整理」`,
  },
]

const groups = buildOperationGroups(activity)
const replace = groups.find((group) => group.key === 'action:replace')
check(
  '同操作聚合为一组',
  replace?.title === '文本替换' && groups.length === 3,
  groups.map((g) => g.title),
)
check('同操作的两次执行分成两个运行组', replace.runs.length === 2, replace?.runs.length)
check(
  '运行按最新在前',
  replace.runs[0].key === 'run-2',
  replace.runs.map((r) => r.key),
)
check(
  '结构化 entries 进入同次执行',
  replace.runs[0].rows.some((row) => row.message.includes('重命名失败')),
  replace.runs[0].rows,
)
check('错误数按逐条日志统计', replace.runs[0].errorCount === 1, replace.runs[0].errorCount)

const legacyTask = groups.find((group) => group.title === '夜间整理')
check('旧任务日志按任务名兼容聚合', legacyTask?.runs.length === 2, legacyTask)
check(
  '旧日志无 runId 时每条独立批次且保留详情',
  legacyTask.runs.every((run) => run.rows.length === 1),
)

const errorOnly = filterLogGroups(groups, { query: '', levels: ['error'] })
const errorReplace = errorOnly.groups.find((group) => group.key === 'action:replace')
check(
  '错误级别筛选保留错误行',
  errorReplace?.runs[0].rows.every((row) => row.level === 'error'),
  errorReplace,
)
check('错误筛选不把其他成功批次带出', errorReplace?.runs.length === 1, errorReplace?.runs.length)
check('无错误的操作组被过滤', !errorOnly.groups.some((group) => group.key === 'action:loudness'))

const searched = filterLogGroups(groups, { query: '夜间整理', levels: [] })
check(
  '搜索任务名可命中兼容旧组',
  searched.groups.some((group) => group.title === '夜间整理' && group.runs.length === 2),
  searched.groups,
)
const searchedEntry = filterLogGroups(groups, { query: '重命名失败：B', levels: [] })
check(
  '搜索逐条错误可定位所属操作',
  searchedEntry.groups[0]?.key === 'action:replace' && searchedEntry.runCount === 1,
)

const taskRuns = [
  {
    id: 'r1',
    taskId: 't1',
    taskName: '夜间整理',
    startedAt: '2026-12-12T02:00:00.000Z',
    duration: '10 秒',
    status: 'success',
    trigger: 'schedule',
    demo: false,
    entries: [{ time: '02:00:01', level: 'success', subtask: 'organize', message: '整理完成' }],
  },
  {
    id: 'r2',
    taskId: 't1',
    taskName: '夜间整理',
    startedAt: '2026-12-13T02:00:00.000Z',
    duration: '12 秒',
    status: 'failed',
    trigger: 'schedule',
    demo: true,
    entries: [{ time: '02:00:01', level: 'error', subtask: 'scrape', message: '刮削失败' }],
  },
  {
    id: 'r3',
    taskId: 't2',
    taskName: '新曲刮削',
    startedAt: '2026-12-13T03:00:00.000Z',
    duration: '3 秒',
    status: 'success',
    trigger: 'manual',
    demo: false,
    entries: [{ time: '03:00:01', level: 'info', message: '开始' }],
  },
]
const taskGroups = buildTaskGroups(taskRuns)
const night = taskGroups.find((group) => group.taskId === 't1')
check(
  '任务日志按任务聚合',
  taskGroups.length === 2 && night?.runs.length === 2,
  taskGroups.map((g) => g.title),
)
check(
  '任务每次运行独立且最新在前',
  night?.runs[0].key === 'r2',
  night?.runs.map((r) => r.key),
)
check(
  '运行保留状态、耗时、触发与演练标记',
  night?.runs[0].status === 'failed' &&
    night.runs[0].demo === true &&
    night.runs[0].duration === '12 秒',
  night?.runs[0],
)
const taskSearch = filterLogGroups(taskGroups, { query: '夜间整理', levels: [] })
check(
  '搜索任务名保留该任务全部运行',
  taskSearch.groups.length === 1 && taskSearch.groups[0].runs.length === 2,
  taskSearch,
)

if (fail > 0) process.exitCode = 1
else console.log(`${pass} passed, 0 failed`)
