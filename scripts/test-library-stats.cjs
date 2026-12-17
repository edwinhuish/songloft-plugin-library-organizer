/* 曲库统计拆分回归：轻量统计（/api/stats）只聚合宿主歌曲表，不遍历磁盘；
   文件夹数与未入库文件数改由 /api/stats/disk 的整库遍历另行统计。
   转译真实 routes/index.ts，不发起网络请求。 */
const fs = require('fs')
const path = require('path')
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

require.extensions['.ts'] = function (module, filename) {
  const source = fs.readFileSync(filename, 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  module._compile(js, filename)
}

const Module = require('module')
const originalLoad = Module._load
Module._load = function (request) {
  if (request === '@songloft/plugin-sdk') {
    return {
      jsonResponse: (body, status) => ({ statusCode: status ?? 200, body }),
      createRouter: () => ({ handle: async () => null }),
      fs: {},
      songs: {},
      storage: {},
      log: { info() {}, warn() {}, error() {} },
      plugin: { getToken: async () => 'token', getHostUrl: async () => 'http://host' },
    }
  }
  return originalLoad.apply(this, arguments)
}
globalThis.songloft = {
  log: { info() {}, warn() {}, error() {} },
  fs: { readdir: async () => [] },
  songs: { list: async () => [] },
  storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [] },
  plugin: { getToken: async () => 'token', getHostUrl: async () => 'http://host' },
}

const { buildLibraryStats } = require(path.join(root, 'src/routes/index.ts'))

function main() {
  const songs = [
    // 常规本地曲：完整元数据 + 文件大小
    { filePath: 'music/Album/01.mp3', artist: '周杰伦', album: '叶惠美', fileSize: 4_000_000 },
    // 反斜杠路径（宿主可能返回 Windows 分隔符），扩展名应仍能识别
    { filePath: 'music\\Album\\02.flac', artist: '周杰伦', album: '叶惠美', fileSize: 30_000_000 },
    // 未知艺术家 / 未知专辑不计入去重统计
    { filePath: 'music/VA/03.ape', artist: '未知艺术家', album: '未知专辑', fileSize: 10_000_000 },
    { filePath: 'music/VA/04.ape', artist: '', album: '', fileSize: 0 },
    // 宿主记录的异常路径与异常大小：不计入格式分布与占用空间
    { filePath: 'music/无扩展名', artist: '窦唯', album: '山河水', fileSize: -5 },
    { filePath: 'music/05.txt', artist: '窦唯', album: '山河水', fileSize: Number.NaN },
  ]
  const stats = buildLibraryStats(songs, 'music')

  check('trackCount = 宿主歌曲表条数', stats.trackCount === 6, stats.trackCount)
  check('格式分布来自文件名扩展名', stats.formatCounts.MP3 === 1 && stats.formatCounts.FLAC === 1, stats.formatCounts)
  check('反斜杠路径扩展名正常识别', stats.formatCounts.APE === 2, stats.formatCounts)
  check('无扩展名 / 不支持的扩展名不计入分布', stats.formatCounts.WAV === undefined, stats.formatCounts)
  check('艺术家去重且排除未知', stats.artistCount === 2, stats.artistCount)
  check('专辑去重且排除未知', stats.albumCount === 2, stats.albumCount)
  check('占用空间只累加正数 file_size', stats.totalSizeBytes === 44_000_000, stats.totalSizeBytes)
  check('musicPath 原样透传', stats.musicPath === 'music', stats.musicPath)

  // 拆分契约：轻量统计不再携带整库遍历才能得出的字段
  check('轻量统计不含 folderCount/orphanCount', !('folderCount' in stats) && !('orphanCount' in stats), Object.keys(stats))

  const empty = buildLibraryStats([], null)
  check('空歌曲表回退安全值', empty.trackCount === 0 && empty.totalSizeBytes === 0 && empty.musicPath === null, empty)
}

main()
console.log(`${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
