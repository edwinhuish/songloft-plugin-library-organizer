/* 音乐洗版「重复关系」分组回归：hash → 声纹 → 文本键 三条边并入并查集，连通分量即洗版组。
   用法：node scripts/test-song-wash-group.cjs */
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

const { groupWashCandidates, washGroupKey, WASH_FINGERPRINT_DURATION_TOLERANCE } = require(
  path.join(root, 'src/lib/song-wash.ts'),
)

let nextId = 1
function song(over) {
  return {
    id: nextId++,
    type: 'local',
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    file_path: `/music/${nextId}.flac`,
    file_size: 1000,
    format: 'FLAC',
    bit_rate: 1000,
    sample_rate: 44100,
    is_live: false,
    is_video: false,
    ...over,
  }
}

function sizes(groups) {
  return groups.map((g) => g.length).sort((a, b) => a - b)
}

/** 组内 id 集合，便于断言谁和谁同组 */
function idSets(groups) {
  return groups.map((g) => g.map((s) => s.id).sort((a, b) => a - b))
}
function hasGroup(groups, ids) {
  const want = [...ids].sort((a, b) => a - b).join(',')
  return idSets(groups).some((g) => g.join(',') === want)
}

// 1. 纯文本键：旧的同曲分组行为保留
{
  const a = song({ id: 1, title: 'A', artist: 'X', album: 'Y' })
  const b = song({ id: 2, title: 'A', artist: 'X', album: 'Y' })
  const c = song({ id: 3, title: 'B', artist: 'X', album: 'Y' })
  const groups = groupWashCandidates([a, b, c])
  check('文本键：同曲成组', groups.length === 1 && sizes(groups)[0] === 2)
  check('文本键：无关曲不并组', !groups[0].some((s) => s.id === 3))
  check(
    'washGroupKey 归一化',
    washGroupKey(song({ title: ' A ', artist: 'x', album: 'Y' })) === 'a|x|y',
  )
}

// 2. hash 边：内容相同（不同文本键/无指纹）也成组
{
  const a = song({ id: 11, title: 'A', artist: 'X', album: 'Y' })
  const b = song({ id: 12, title: '完全不同的标题', artist: 'Z', album: 'W' })
  const groups = groupWashCandidates([a, b], (s) => (s.id === 11 || s.id === 12 ? 'hash1' : ''))
  check('hash：同 hash 成组（与文本键无关）', groups.length === 1 && sizes(groups)[0] === 2)
  check('hash：无 hash 不影响', groupWashCandidates([a], () => '').length === 0)
}

// 3. 声纹边：同指纹 + 时长容差内成组
{
  const a = song({
    id: 21,
    title: 'A',
    artist: 'X',
    album: 'Y',
    fingerprint: 'fp1',
    fingerprint_duration: 200,
  })
  const b = song({
    id: 22,
    title: '另一首',
    artist: 'Z',
    album: 'W',
    fingerprint: 'fp1',
    fingerprint_duration: 215,
  })
  const groups = groupWashCandidates([a, b])
  check('声纹：同指纹+容差内成组', groups.length === 1 && sizes(groups)[0] === 2)
  check('声纹：容差常量 30', WASH_FINGERPRINT_DURATION_TOLERANCE === 30)
}

// 4. 声纹时长超出容差：不成组（除非文本键命中）
{
  const a = song({
    id: 31,
    title: 'A',
    artist: 'X',
    album: 'Y',
    fingerprint: 'fp2',
    fingerprint_duration: 100,
  })
  const b = song({
    id: 32,
    title: 'B',
    artist: 'Z',
    album: 'W',
    fingerprint: 'fp2',
    fingerprint_duration: 300,
  })
  const groups = groupWashCandidates([a, b])
  check('声纹：超出时长容差不并组', groups.length === 0)
}

// 5. 并查集传递：A-B hash（同 hash），B-C 声纹（同指纹）→ A/B/C 同组
{
  const a = song({ id: 41, title: 'A', artist: 'X', album: 'Y' })
  const b = song({
    id: 42,
    title: 'B',
    artist: 'Z',
    album: 'W',
    fingerprint: 'fp3',
    fingerprint_duration: 100,
  })
  const c = song({
    id: 43,
    title: 'C',
    artist: 'Q',
    album: 'R',
    fingerprint: 'fp3',
    fingerprint_duration: 110,
  })
  const hashOf = (s) => (s.id === 41 || s.id === 42 ? 'h42' : '')
  const groups = groupWashCandidates([a, b, c], hashOf)
  check('并查集传递：hash 边 + 声纹边 连通成一组', groups.length === 1 && groups[0].length === 3)
  check('并查集传递：三首都在同组', hasGroup(groups, [41, 42, 43]))
}

// 6. 全进并查集：文本键也参与连通（A-B 文本键，B-C 声纹 → A/B/C 同组）
{
  const a = song({ id: 51, title: 'T', artist: 'S', album: 'L' })
  const b = song({
    id: 52,
    title: 'T',
    artist: 'S',
    album: 'L',
    fingerprint: 'fp4',
    fingerprint_duration: 100,
  })
  const c = song({
    id: 53,
    title: 'X',
    artist: 'Y',
    album: 'Z',
    fingerprint: 'fp4',
    fingerprint_duration: 105,
  })
  const groups = groupWashCandidates([a, b, c])
  check('文本键+声纹 全进并查集 → 三首同组', groups.length === 1 && groups[0].length === 3)
}

// 7. 空文本键不参与（原有行为），无 hash/指纹时不成组
{
  const a = song({ id: 61, title: '', artist: '', album: '' })
  const b = song({ id: 62, title: '', artist: '', album: '' })
  check('空文本键不参与组', groupWashCandidates([a, b]).length === 0)
}

// 8. 多组并存
{
  const pairs = [
    song({ id: 71, title: 'P1', artist: 'A', album: 'B' }),
    song({ id: 72, title: 'P1', artist: 'A', album: 'B' }),
    song({
      id: 73,
      title: 'P2',
      artist: 'C',
      album: 'D',
      fingerprint: 'fpX',
      fingerprint_duration: 120,
    }),
    song({
      id: 74,
      title: 'P3',
      artist: 'E',
      album: 'F',
      fingerprint: 'fpX',
      fingerprint_duration: 130,
    }),
  ]
  const groups = groupWashCandidates(pairs)
  check('多组并存：文本组 + 声纹组', groups.length === 2 && sizes(groups).join(',') === '2,2')
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
