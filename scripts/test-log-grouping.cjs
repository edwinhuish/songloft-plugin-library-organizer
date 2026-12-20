/* 日志聚合纯函数测试：转译真实 TS，并把 @/ 类型 import 擦除后执行。
   用法：node scripts/test-log-grouping.cjs */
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
const { buildOperationGroups, buildTaskGroups, filterLogGroups, flattenRuns } = testModule.exports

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
    action: 'loudness',
    entries: [{ time: '12:00:00', level: 'success', message: '完成 C' }],
  },
  {
    id: 'task-event',
    time: '2026-12-13T13:00:00.000Z',
    level: 'info',
    source: '刮削任务',
    message: '定时触发任务「夜间整理」',
    runId: 'schedule-run',
    groupId: 'task:t9',
    groupLabel: '夜间整理',
    action: 'schedule-trigger',
    taskId: 't9',
  },
  {
    id: 'legacy1',
    time: '2026-12-13T09:00:00.000Z',
    level: 'info',
    source: '刮削任务',
    message: '创建任务「夜间整理」',
  },
  {
    id: 'legacy2',
    time: '2026-12-13T09:01:00.000Z',
    level: 'info',
    source: '刮削任务',
    message: '更新任务「夜间整理」',
  },
  {
    id: 'system1',
    time: '2026-12-13T08:00:00.000Z',
    level: 'info',
    source: '系统',
    message: '操作日志已清空',
    groupId: 'action:clear',
    groupLabel: '清空日志',
  },
]

const groups = buildOperationGroups(activity)
const workbench = groups.find((group) => group.key === 'source:曲库工作台')
check(
  '不同操作类型不再拆组，统一按来源聚合',
  workbench?.title === '曲库工作台' &&
    workbench.runs.length === 3 &&
    !groups.some((group) => group.key.startsWith('action:')),
  groups.map((g) => ({ key: g.key, title: g.title, runs: g.runs.length })),
)
check(
  '同一来源的每次 runId 仍是一次执行',
  workbench.runs.map((run) => run.key).join(',') === 'run-3,run-2,run-1',
  workbench?.runs.map((r) => r.key),
)
check(
  '运行按最新在前',
  workbench.runs[0].key === 'run-3' && workbench.runs[1].key === 'run-2',
  workbench.runs.map((r) => r.key),
)
check(
  '结构化 entries 进入同次执行',
  workbench.runs[1].rows.some((row) => row.message.includes('重命名失败')),
  workbench.runs[1].rows,
)
check('错误数按逐条日志统计', workbench.runs[1].errorCount === 1, workbench.runs[1].errorCount)

const taskEvent = groups.find((group) => group.key === 'task:t9')
check(
  '有 taskId 的操作日志按任务 ID 与任务名归组',
  taskEvent?.taskId === 't9' &&
    taskEvent.title === '夜间整理' &&
    taskEvent.runs[0].key === 'schedule-run',
  taskEvent,
)

const legacyTask = groups.find((group) => group.key === 'source:刮削任务' && !group.taskId)
check('旧任务事件没有 taskId 时按来源兼容归组', legacyTask?.runs.length === 2, legacyTask)
check(
  '旧日志无 runId 时每条独立批次且保留详情',
  legacyTask.runs.every((run) => run.rows.length === 1),
)
check(
  '无 taskId 的系统日志按来源归组',
  groups.some((group) => group.key === 'source:系统' && group.title === '系统'),
)

const sharedRunGroups = buildOperationGroups([
  {
    id: 'shared-1',
    time: '2026-12-13T14:00:00.000Z',
    level: 'info',
    source: '曲库工作台',
    message: '同一执行的第一条摘要',
    runId: 'shared-run',
  },
  {
    id: 'shared-2',
    time: '2026-12-13T14:00:01.000Z',
    level: 'info',
    source: '曲库工作台',
    message: '同一执行的第二条摘要',
    runId: 'shared-run',
  },
])
check(
  '相同 runId 的多条记录合并为一次执行',
  sharedRunGroups.length === 1 &&
    sharedRunGroups[0].runs.length === 1 &&
    sharedRunGroups[0].runs[0].rows.length === 2,
  sharedRunGroups,
)

const errorOnly = filterLogGroups(groups, { query: '', levels: ['error'] })
const errorWorkbench = errorOnly.groups.find((group) => group.key === 'source:曲库工作台')
check(
  '错误级别筛选只保留错误行',
  errorOnly.rows.length === 1 &&
    errorWorkbench?.runs.length === 1 &&
    errorWorkbench.runs[0].rows.every((row) => row.level === 'error'),
  errorOnly,
)
check(
  '错误筛选不把其他成功批次或来源带出',
  !errorOnly.groups.some((group) => group.key !== 'source:曲库工作台'),
  errorOnly.groups.map((g) => g.key),
)

const searched = filterLogGroups(groups, { query: '夜间整理', levels: [] })
check(
  '搜索任务名同时命中任务组与旧来源组并保留对应执行',
  searched.groups.some((group) => group.key === 'source:刮削任务' && group.runs.length === 2) &&
    searched.groups.some((group) => group.key === 'task:t9' && group.runs.length === 1),
  searched.groups,
)
const searchedEntry = filterLogGroups(groups, { query: '重命名失败：B', levels: [] })
check(
  '搜索逐条错误可定位所属来源与执行',
  searchedEntry.groups[0]?.key === 'source:曲库工作台' && searchedEntry.runCount === 1,
)

const timeline = filterLogGroups(groups, { query: '', levels: [] })
const timelineMessages = timeline.rows.map((row) => row.message)
check(
  '平铺跨分组按执行时间全局新到旧排列',
  timelineMessages[0] === '定时触发任务「夜间整理」' &&
    timelineMessages[1] === '完成 C' &&
    timelineMessages[2] === '重命名失败：B' &&
    timelineMessages[3] === '已重命名 A' &&
    timelineMessages[4] === '开始处理' &&
    timelineMessages[5] === '更新任务「夜间整理」' &&
    timelineMessages[6] === '创建任务「夜间整理」',
  timelineMessages,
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
    entries: [
      { time: '03:00:01', level: 'info', message: '开始' },
      { time: '03:00:03', level: 'success', message: '完成' },
    ],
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
const r3Rows = taskGroups.find((group) => group.taskId === 't2')?.runs[0].rows
check(
  '运行内日志行序新到旧（最新在最上面）',
  r3Rows?.length === 2 &&
    r3Rows[0].message === '完成' &&
    r3Rows[1].message === '开始' &&
    r3Rows[0].id.endsWith('03:00:03'),
  r3Rows?.map((row) => row.message),
)

// 列表页主从布局：flattenRuns 跨分组摊平执行，全局新到旧，并携带分组上下文
const flat = flattenRuns(groups)
check(
  '列表摊平跨分组按执行时间全局新到旧',
  flat.map((item) => item.run.key).join(',') ===
    'schedule-run,run-3,run-2,run-1,legacy:legacy2,legacy:legacy1,legacy:system1',
  flat.map((item) => `${item.group.key}/${item.run.key}`),
)
check(
  '列表项携带所属分组上下文',
  flat[0].group.title === '夜间整理' && flat[1].group.title === '曲库工作台',
  flat.slice(0, 2).map((item) => item.group.title),
)
const flatTask = flattenRuns(taskGroups)
check(
  '任务日志列表摊平同样全局新到旧',
  flatTask.map((item) => item.run.key).join(',') === 'r3,r2,r1',
  flatTask.map((item) => `${item.group.title}/${item.run.key}`),
)

if (fail > 0) process.exitCode = 1
else console.log(`${pass} passed, 0 failed`)
