/* 批量操作表单持久化纯函数测试：转译真实 TS，并把 @/ 类型 import 擦除后执行。
   用法：node scripts/test-batch-form-store.cjs */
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
    console.error('FAIL', name, extra === undefined ? '' : JSON.stringify(extra))
  }
}

const file = 'frontend/src/lib/batch-form-store.ts'
const source = fs.readFileSync(path.join(root, file), 'utf8')
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

/** 内存版 localStorage，模拟宿主 WebView 存储 */
function makeStorage(initial) {
  const map = new Map(Object.entries(initial ?? {}))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  }
}

function loadModule(localStorageImpl) {
  const testModule = { exports: {} }
  const sandbox = {
    console,
    JSON,
    Map,
    Set,
    Object,
    Array,
    String,
    Number,
    Boolean,
    window: { localStorage: localStorageImpl ?? makeStorage() },
  }
  vm.createContext(sandbox)
  vm.runInContext(`(function(module, exports, require){\n${js}\n})`, sandbox, { filename: file })(
    testModule,
    testModule.exports,
    () => ({}),
  )
  return testModule.exports
}

/** 覆盖全部 kind 的最小 schema：键名与真实 BATCH_ACTION_SETTINGS 同形 */
const fields = [
  { kind: 'select', key: 'format', label: '格式', options: ['FLAC', 'MP3'], defaultValue: 'FLAC' },
  { kind: 'radio', key: 'mode', label: '方式', options: ['全文替换', '正则替换'] },
  { kind: 'text', key: 'keyword', label: '关键字' },
  { kind: 'directory', key: 'targetDir', label: '目标目录' },
  { kind: 'number', key: 'peak', label: '峰值', min: -6, max: 0 },
  { kind: 'switch', key: 'keepSource', label: '保留源文件', defaultValue: true },
  {
    kind: 'multiselect',
    key: 'scope',
    label: '范围',
    options: ['文件名', '标题', '艺术家'],
    defaultValue: ['文件名', '标题'],
  },
  {
    kind: 'levels',
    key: 'levels',
    label: '层级',
    options: ['艺术家', '专辑'],
    defaultValue: ['艺术家'],
  },
  { kind: 'rules', key: 'rules', label: '规则', modeKey: 'mode' },
]

const { loadBatchFormValues, saveBatchFormValues, sanitizeBatchFormValues } = loadModule()

// 1. 空存储：读取返回空对象，全部字段回退 schema 默认
check('空存储读取返回空对象', Object.keys(loadBatchFormValues('convert', fields)).length === 0)

// 2. 保存后回读：各类型值原样往返
saveBatchFormValues('convert', { format: 'MP3', peak: -1.5, keepSource: false }, fields)
const roundtrip = loadBatchFormValues('convert', fields)
check('select 值往返', roundtrip.format === 'MP3', roundtrip)
check('number 值往返', roundtrip.peak === -1.5, roundtrip)
check('switch 值往返', roundtrip.keepSource === false, roundtrip)
check('未触碰字段不落盘', roundtrip.mode === undefined && roundtrip.scope === undefined, roundtrip)

// 3. 非法值在保存与读取两端都被过滤：demo 等运行标记、未知键、类型不符
const dirty = {
  format: 'APE', // 不在当前 options 里
  peak: 'abc', // 类型不符
  keepSource: 'yes', // 类型不符
  scope: ['文件名', '专辑'], // 含不在 options 里的项
  rules: [{ from: 1, to: '' }], // 规则项类型不符
  demo: true, // 运行标记不属于 schema
  ghost: 'x', // 未知键
}
check('sanitize 直接过滤未知键', Object.keys(sanitizeBatchFormValues(dirty, fields)).length === 0)
saveBatchFormValues('replace', dirty, fields)
const cleanedAfterSave = loadBatchFormValues('replace', fields)
check('保存的脏数据不会回读', Object.keys(cleanedAfterSave).length === 0, cleanedAfterSave)

// 4. 规则数组与多选的合法值能往返
const legal = {
  mode: '正则替换',
  scope: ['标题', '艺术家'],
  levels: ['专辑'],
  rules: [
    { from: '\\s+-.*$', to: '$1' },
    { from: 'A', to: 'B' },
  ],
}
saveBatchFormValues('replace', legal, fields)
const legalBack = loadBatchFormValues('replace', fields)
check('radio 值往返', legalBack.mode === '正则替换', legalBack)
check('multiselect 值往返', JSON.stringify(legalBack.scope) === JSON.stringify(legal.scope))
check('levels 值往返', JSON.stringify(legalBack.levels) === JSON.stringify(legal.levels))
check(
  'rules 值往返',
  Array.isArray(legalBack.rules) && legalBack.rules[1].from === 'A' && legalBack.rules[1].to === 'B',
  legalBack.rules,
)

// 5. 按操作隔离：互不覆盖
saveBatchFormValues('convert', { format: 'MP3' }, fields)
saveBatchFormValues('replace', { mode: '全文替换' }, fields)
check(
  '不同操作的持久值互不影响',
  loadBatchFormValues('convert', fields).format === 'MP3' &&
    loadBatchFormValues('replace', fields).mode === '全文替换',
)

// 6. 损坏数据：JSON 解析失败、非对象、数组按无记录处理
const broken = loadModule(makeStorage({ 'media-library-batch-forms': '{not json' }))
check('损坏 JSON 读取不抛错', Object.keys(broken.loadBatchFormValues('convert', fields)).length === 0)
const nonObject = loadModule(makeStorage({ 'media-library-batch-forms': JSON.stringify([1, 2]) }))
check(
  '数组形态的存储按无记录处理',
  Object.keys(nonObject.loadBatchFormValues('convert', fields)).length === 0,
)
const scalarStore = loadModule(makeStorage({ 'media-library-batch-forms': JSON.stringify(42) }))
check(
  '标量形态的存储按无记录处理',
  Object.keys(scalarStore.loadBatchFormValues('convert', fields)).length === 0,
)

// 7. 存储不可用：读取返回空、保存静默失败且不影响已有数据
const throwingStorage = {
  getItem: () => {
    throw new Error('denied')
  },
  setItem: () => {
    throw new Error('quota')
  },
}
const guarded = loadModule(throwingStorage)
check('getItem 抛错时读取返回空对象', Object.keys(guarded.loadBatchFormValues('convert', fields)).length === 0)
let saveThrew = false
try {
  guarded.saveBatchFormValues('convert', { format: 'MP3' }, fields)
} catch {
  saveThrew = true
}
check('setItem 抛错时保存静默失败', saveThrew === false)

// 8. schema 演进：存储里的旧键在新 schema 下被丢弃，不污染提交
const narrowedFields = fields.filter((field) => field.key !== 'peak')
saveBatchFormValues('convert', { format: 'MP3', peak: -3 }, fields)
check(
  '字段从 schema 移除后旧值按未配置处理',
  loadBatchFormValues('convert', narrowedFields).peak === undefined &&
    loadBatchFormValues('convert', narrowedFields).format === 'MP3',
)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
