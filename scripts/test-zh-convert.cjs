/* 简繁转换回归用例：opencc-js core + 按需词典（D5）。
   断言输出为官方 full 版 opencc-js 在同配置（cn2t.s2tw / t2cn.t2s）下的实测结果，
   防止按需引入后词典缺漏导致词组级转换降级。
   用法：node scripts/test-zh-convert.cjs */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))
const root = path.resolve(__dirname, '../')
const OPENCC_LIB = path.join(root, 'node_modules/opencc-js/dist/esm-lib')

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

/* opencc-js 发布为 ESM：读源码 → transpile 成 CJS → vm 内执行 */
const esmCache = new Map()
function loadOpenccModule(relFile, sandbox) {
  const abs = path.join(OPENCC_LIB, relFile)
  if (esmCache.has(abs)) return esmCache.get(abs)
  const source = fs.readFileSync(abs, 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  esmCache.set(abs, module.exports) // 先缓存，防循环引用
  vm.runInContext(`(function(module, exports, require){${js}\n})`, sandbox, { filename: abs })(
    module,
    module.exports,
    (id) => {
      const rel = path.posix.normalize(path.posix.join(path.posix.dirname(relFile), id))
      return loadOpenccModule(rel, sandbox)
    },
  )
  return module.exports
}

const sandbox = { console }
vm.createContext(sandbox)
const zhConvert = load('src/lib/zh-convert.ts', sandbox, (id) => {
  if (id === 'opencc-js/core') return loadOpenccModule('core.js', sandbox)
  if (id.startsWith('opencc-js/dict/')) {
    return loadOpenccModule(`dict/${id.slice('opencc-js/dict/'.length)}.js`, sandbox)
  }
  throw new Error(`unexpected require ${id}`)
})

const zh = (text, target) => zhConvert.convertZhText(text, target)

/* s2tw（cn2t 方向）：词组级输出依赖 STPhrases，字符级词典只会得到 頭發 */
check('s2tw 词组级：头发→頭髮', zh('头发', '繁体') === '頭髮', zh('头发', '繁体'))
check('s2tw 字级：硬盘→硬盤', zh('硬盘', '繁体') === '硬盤', zh('硬盘', '繁体'))
check('s2tw 字级：计划→計劃', zh('计划', '繁体') === '計劃', zh('计划', '繁体'))
check('s2tw 字级：图标→圖標', zh('图标', '繁体') === '圖標', zh('图标', '繁体'))
check(
  's2tw 词组级：软件→軟件、内存→內存',
  zh('软件 内存', '繁体') === '軟件 內存',
  zh('软件 内存', '繁体'),
)
check(
  's2tw 整句：简繁转换测试→簡繁轉換測試',
  zh('简繁转换测试', '繁体') === '簡繁轉換測試',
  zh('简繁转换测试', '繁体'),
)
/* normalizationChain：兼容表意文字（U+F900 豈）先归一到标准码位再转换 */
check('s2tw 兼容表意文字归一：U+F900→豈', zh('\uF900', '繁体') === '豈', zh('\uF900', '繁体'))

/* t2s（t2cn 方向）：词组级输出依赖 TSPhrases */
check('t2s 词组级：軟體→软体', zh('軟體', '简体') === '软体', zh('軟體', '简体'))
check('t2s 词组级：記憶體→记忆体', zh('記憶體', '简体') === '记忆体', zh('記憶體', '简体'))
check('t2s 词组级：音樂庫→音乐库', zh('音樂庫', '简体') === '音乐库', zh('音樂庫', '简体'))
check('t2s 词组级：資料夾→资料夹', zh('資料夾', '简体') === '资料夹', zh('資料夾', '简体'))
check(
  't2s 整句：簡繁轉換測試→简繁转换测试',
  zh('簡繁轉換測試', '简体') === '简繁转换测试',
  zh('簡繁轉換測試', '简体'),
)

/* 转换器惰性缓存：同方向重复调用结果稳定 */
check(
  '转换器缓存后重复调用一致',
  zh('头发', '繁体') === '頭髮' && zh('軟體', '简体') === '软体',
  'repeat call mismatch',
)

if (fail > 0) process.exitCode = 1
else console.log(`${pass} passed, 0 failed`)
