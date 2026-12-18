/* 宿主歌曲全量读取缓存行为测试：并发合并、短 TTL 命中、显式失效、拷贝隔离。
   用法：node scripts/test-host-songs-cache.cjs */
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

async function main() {
  let listCalls = 0
  let pagesLeft = []
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    songloft: {
      songs: {
        async list() {
          listCalls++
          const batch = pagesLeft.shift() ?? []
          return batch
        },
      },
    },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)

  const source = fs.readFileSync(path.join(root, 'src/lib/host-songs.ts'), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  // scanner 依赖打桩：记录 invalidateHostSongsCache 是否联动失效扫描缓存
  let scanInvalidations = 0
  const requireImpl = (request) => {
    if (request === './scanner') {
      return {
        invalidateScanCache() {
          scanInvalidations++
        },
      }
    }
    return {}
  }
  vm.runInContext(`(function (module, exports, require) {\n${js}\n})`, sandbox, {
    filename: 'src/lib/host-songs.ts',
  })(module, module.exports, requireImpl)
  const { listAllHostSongs, listAllHostSongsFresh, invalidateHostSongsCache } = module.exports

  // 翻页 id 必须连续，否则触发宿主 offset 保护
  const page = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ id: start + i, title: `t${start + i}` }))

  // 1. 首次读取：两页翻页
  pagesLeft = [page(1000, 0), page(3, 1000)]
  listCalls = 0
  const first = await listAllHostSongs()
  check('首次读取翻两页', listCalls === 2 && first.length === 1003, { listCalls, len: first.length })

  // 2. TTL 内重复读取：命中缓存，不再翻页
  listCalls = 0
  const second = await listAllHostSongs()
  check('TTL 内命中缓存不翻页', listCalls === 0 && second.length === 1003, { listCalls })

  // 3. 返回数组拷贝：原地排序/追加不影响共享数组（song 对象契约只读）
  second.push({ id: 9999 })
  const third = await listAllHostSongs()
  check('返回数组浅拷贝，追加不污染共享数组', third.length === 1003, third.length)

  // 4. 并发合并：失效后三个并发调用只翻页一次
  invalidateHostSongsCache()
  pagesLeft = [page(1000, 0), page(5, 1000)]
  listCalls = 0
  const [a, b, c] = await Promise.all([listAllHostSongs(), listAllHostSongs(), listAllHostSongs()])
  check('并发调用共享一次翻页', listCalls === 2 && a.length === 1005 && b.length === 1005 && c.length === 1005, { listCalls })

  // 5. 显式失效后重新翻页
  listCalls = 0
  pagesLeft = [page(1000, 0), page(7, 1000)]
  await invalidateThenRead(listAllHostSongs, invalidateHostSongsCache)
  check('显式失效后重新翻页', listCalls === 2)
  // 5b. 显式失效联动整库扫描缓存（步骤 4 + 5 各失效一次）
  check('失效联动整库扫描缓存', scanInvalidations === 2, scanInvalidations)

  // 6. fresh 读跳过缓存：立即翻页
  listCalls = 0
  pagesLeft = [page(1000, 0), page(9, 1000)]
  const fresh = await listAllHostSongsFresh()
  check('fresh 读跳过缓存立即翻页', listCalls === 2 && fresh.length === 1009, { listCalls })

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

// 步骤 5 的辅助：先失效再读（避免步骤 4 的缓存仍新鲜被误用）
async function invalidateThenRead(read, invalidate) {
  invalidate()
  return read()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
