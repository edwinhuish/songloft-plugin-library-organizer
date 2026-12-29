/* 文件摘要缓存（md5）回归：命中复用、size/mtime 变化失效、移动迁移、失效清理。
   用法：node scripts/test-hash-cache.cjs */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.resolve(__dirname, '../node_modules/typescript'))
const root = path.resolve(__dirname, '..')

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

async function main() {
  let storageData = {}
  let md5Calls = 0
  const sandbox = {
    console,
    Promise,
    Set,
    Map,
    Object,
    Array,
    String,
    Number,
    JSON,
    songloft: {
      storage: {
        get: async (key) => (key in storageData ? storageData[key] : null),
        set: async (key, value) => {
          storageData[key] = value
        },
      },
    },
  }
  vm.createContext(sandbox)

  const musicRoot = load('src/lib/music-root.ts', sandbox, () => ({}))
  let statResult = { size: 1000, modTime: 1700000000000 }
  musicRoot.statMusicFile = async () => statResult
  const hashDigest = {
    md5File: async () => {
      md5Calls++
      return `digest-${md5Calls}`
    },
    sha256File: async () => null,
  }
  const hashCache = load('src/lib/hash-cache.ts', sandbox, (id) => {
    if (id === './hash-digest') return hashDigest
    if (id === './music-root') return musicRoot
    throw new Error(`unexpected require ${id}`)
  })

  // 1. 首次计算 → 第二次命中缓存（不再调用 md5File）
  const d1 = await hashCache.md5FileCached('/music/a.flac', 1000, '2026-01-01T00:00:00Z')
  const callsAfterFirst = md5Calls
  const d2 = await hashCache.md5FileCached('/music/a.flac', 1000, '2026-01-01T00:00:00Z')
  check('首次计算得到摘要', d1 === 'digest-1')
  check('相同 size+mtime 命中缓存不重算', md5Calls === callsAfterFirst && d2 === d1)

  // 2. mtime 变化 → 失效重算
  const d3 = await hashCache.md5FileCached('/music/a.flac', 1000, '2026-02-01T00:00:00Z')
  check('mtime 变化失效重算', d3 === 'digest-2' && md5Calls === 2)
  check(
    '新摘要已回写缓存',
    storageData[hashCache.HASH_CACHE_KEY]['/music/a.flac'].digest === 'digest-2',
  )

  // 3. size 变化 → 失效重算
  const d4 = await hashCache.md5FileCached('/music/a.flac', 2000, '2026-02-01T00:00:00Z')
  check('size 变化失效重算', d4 === 'digest-3' && md5Calls === 3)

  // 4. 移动迁移：旧键迁到新键，带同一 digest
  await hashCache.moveHashCache('/music/a.flac', '/music/b.flac')
  const cache = storageData[hashCache.HASH_CACHE_KEY]
  check('移动后旧键已清', !('/music/a.flac' in cache))
  check('移动后新键带同摘要', cache['/music/b.flac']?.digest === 'digest-3')
  const d5 = await hashCache.md5FileCached('/music/b.flac', 2000, '2026-02-01T00:00:00Z')
  check('新路径命中缓存不重算', d5 === 'digest-3' && md5Calls === 3)

  // 5. prune：不在存活集合里的键被删
  await hashCache.pruneHashCache(['/music/b.flac'])
  check('prune 保留存活路径', '/music/b.flac' in storageData[hashCache.HASH_CACHE_KEY])
  await hashCache.pruneHashCache([])
  check('prune 空集合清空全部', Object.keys(storageData[hashCache.HASH_CACHE_KEY]).length === 0)

  // 6. drop：删除文件后移除其记录
  const callsBeforeC = md5Calls
  const d6 = await hashCache.md5FileCached('/music/c.flac', 500, '2026-03-01T00:00:00Z')
  check('计算 c 摘要', d6.startsWith('digest-') && md5Calls === callsBeforeC + 1)
  await hashCache.dropHashCache('/music/c.flac')
  check('drop 后键不存在', !('/music/c.flac' in (storageData[hashCache.HASH_CACHE_KEY] || {})))

  // 7. setHashCache：内容改变后主动写入新摘要；md5MusicFileCached 以磁盘 stat 校验
  await hashCache.setHashCache('/music/d.flac', 3000, '1700000000000', 'digest-new')
  statResult = { size: 3000, modTime: 1700000000000 }
  const callsBeforeD = md5Calls
  const d7 = await hashCache.md5MusicFileCached('/music/d.flac', '/music', 999, 'old-mtime')
  check(
    '磁盘 stat 与写入的摘要匹配时命中缓存',
    d7 === 'digest-new' && md5Calls === callsBeforeD,
    { d7, md5Calls, cache: storageData[hashCache.HASH_CACHE_KEY] },
  )
  statResult = { size: 3001, modTime: 1700000000000 }
  const d8 = await hashCache.md5MusicFileCached('/music/d.flac', '/music', 3000, '1700000000000')
  check(
    '磁盘 stat 变化后旧摘要失效重算',
    d8 === `digest-${callsBeforeD + 1}` && md5Calls === callsBeforeD + 1,
    { d8, md5Calls },
  )

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
