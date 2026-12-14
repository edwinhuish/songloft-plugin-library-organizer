/* 曲库索引/缓存清单的容量上限测试（D9：宿主 fs 单文件 10MB 上限）。
   用法：node scripts/test-library-index.cjs */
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

/** 最小 LibraryTrack 工厂：索引只关心 id/title/artist/album/format/path */
function track(id, trackPath) {
  return {
    id: `music://${trackPath}`,
    title: `曲目 ${id}`,
    artist: '歌手',
    album: '专辑',
    format: 'FLAC',
    duration: '--:--',
    size: '--',
    bitrate: '--',
    folderId: 'root',
    path: trackPath,
    hostSongId: null,
  }
}

async function main() {
  const files = new Map()
  let maxWriteBytes = 0
  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    String,
    Error,
    songloft: {
      fs: {
        readFile: async (file) => {
          if (!files.has(file)) throw new Error('not found')
          return files.get(file)
        },
        writeFile: async (file, content) => {
          maxWriteBytes = Math.max(maxWriteBytes, content.length)
          files.set(file, content)
        },
      },
    },
  }
  vm.createContext(sandbox)
  const musicRoot = load('src/lib/music-root.ts', sandbox, () => ({}))
  const libraryIndex = load('src/lib/library-index.ts', sandbox, (id) => {
    if (id !== './music-root') throw new Error(`unexpected require ${id}`)
    return musicRoot
  })

  // 1. 正常全量重建：无截断
  const small = await libraryIndex.writeLibraryIndex(
    '/music',
    Array.from({ length: 100 }, (_, i) => track(i, `music://Album/a${i}.flac`)),
    '全量重建',
  )
  check('小曲库全量重建不截断', small.truncated === 0 && small.written === 100, small)

  // 2. 增量合并超限：当前批次优先保留，旧的合并条目被截断
  //    现有索引 15000 条旧曲目，本次扫描 10000 条新曲目（无交集）
  const oldTracks = Array.from({ length: 15000 }, (_, i) => ({
    path: `Old/o${i}.flac`,
    id: `old-${i}`,
    title: `旧 ${i}`,
    artist: '',
    album: '',
    format: 'FLAC',
    hostSongId: null,
    orphan: false,
  }))
  files.set('library-index.json', JSON.stringify({ generatedAt: '', musicRoot: '/music', trackCount: 15000, tracks: oldTracks }))
  const merged = await libraryIndex.writeLibraryIndex(
    '/music',
    Array.from({ length: 10000 }, (_, i) => track(i, `music://New/n${i}.flac`)),
    '增量更新',
  )
  check('超限时截断旧合并条目', merged.truncated === 10000, merged)
  check('截断后写入数等于容量上限', merged.written === 15000, merged)
  const index = JSON.parse(files.get('library-index.json'))
  check('索引 trackCount 与截断后一致', index.trackCount === 15000, index.trackCount)
  check('当前批次的曲目全部保留', index.tracks.slice(0, 10000).every((t) => t.path.startsWith('New/')), index.tracks[0])
  check('截断的是旧合并条目（保留 5000 条旧曲目）', index.tracks.slice(10000).every((t) => t.path.startsWith('Old/')) && index.tracks.length === 15000, index.tracks[10000])

  // 3. 缓存清单容量上限：50001 首截断到 50000
  const manifest = await libraryIndex.writeCacheManifest(
    Array.from({ length: 50001 }, (_, i) => track(i, `music://W/w${i}.flac`)),
    'waveform',
  )
  check('清单超限截断并报告', manifest.pending === 50000 && manifest.truncated === 1, manifest)
  const manifestJson = JSON.parse(files.get('waveform-cache.json'))
  check('清单文件条目数等于容量上限', manifestJson.pending.length === 50000, manifestJson.pending.length)

  // 4. 容量上限内文件体积不超过宿主 10MB 上限（抽样：15000 条带 CJK 元数据）
  const cjk = await libraryIndex.writeLibraryIndex(
    '/music',
    Array.from({ length: 15000 }, (_, i) => track(i, `music://华语/歌曲${i}（超长专辑名测试）.flac`)),
    '全量重建',
  )
  check('CJK 元数据满容量索引不超过 10MB', maxWriteBytes < 10 * 1024 * 1024, maxWriteBytes)
  check('CJK 满容量无截断', cjk.truncated === 0 && cjk.written === 15000, cjk)

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
