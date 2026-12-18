/* 文件整理「文件名」模板解析回归：占位符、扩展名保留、非法字符清洗、留空回退。
   用法：node scripts/test-organize-name.cjs */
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

function buildOrganizeName() {
  const sandbox = { console, Date, Math, JSON, String, Error, songloft: {} }
  vm.createContext(sandbox)
  const musicRoot = load('src/lib/music-root.ts', sandbox, () => ({}))
  return load('src/lib/organize-name.ts', sandbox, (id) => {
    if (id !== './music-root') throw new Error(`unexpected require ${id}`)
    return musicRoot
  })
}

function main() {
  const {
    ORGANIZE_LEVEL_RESOLVERS,
    ORGANIZE_TEMPLATE_KEYS,
    resolveOrganizeFileName,
    resolveTemplateText,
    sanitizeSegment,
    synthesizeOrganizeTemplate,
  } = buildOrganizeName()
  const song = (over) => ({
    id: 1,
    file_path: '/music/周杰伦/叶惠美/01 晴天.flac',
    artist: '周杰伦',
    album: '叶惠美',
    year: 2003,
    title: '晴天',
    format: 'FLAC',
    ...over,
  })

  check('留空保留原文件名', resolveOrganizeFileName(song(), '', '01 晴天.flac') === '01 晴天.flac')
  check(
    '占位符解析并自动追加扩展名',
    resolveOrganizeFileName(song({ cue_track_index: 3 }), '{track}. {title}', '01 晴天.flac') ===
      '03. 晴天.flac',
  )
  check(
    '音轨号缺省回退未知音轨',
    resolveOrganizeFileName(song(), '{track}. {title}', 'x.flac') === '未知音轨. 晴天.flac',
  )
  check(
    '模板自带扩展名不重复追加（不区分大小写）',
    resolveOrganizeFileName(song(), '{标题}.FLAC', '01 晴天.flac') === '晴天.FLAC',
  )
  check(
    '非法字符清洗为下划线',
    resolveOrganizeFileName(song({ artist: 'AC/DC' }), '{albumartist} - {album}', 'x.flac') ===
      'AC_DC - 叶惠美.flac',
  )
  check(
    '模板中的斜杠同样被安全化，不构成路径穿越',
    resolveOrganizeFileName(song(), '{albumartist}/{album}', 'x.flac') === '周杰伦_叶惠美.flac',
  )
  check(
    '未识别占位符整体移除',
    resolveOrganizeFileName(song(), '{genre} - {标题}', 'x.flac') === '- 晴天.flac',
  )
  check(
    '解析结果为空回退原文件名',
    resolveOrganizeFileName(song(), '{genre}', '01.flac') === '01.flac',
  )
  check('无扩展名文件不追加扩展名', resolveOrganizeFileName(song(), '{标题}', 'track') === '晴天')
  check(
    '格式占位符取大写格式名并保留原扩展名',
    resolveOrganizeFileName(song(), '{format}', 'a.m4a') === 'FLAC.m4a',
  )
  check('sanitizeSegment 空白清洗为空串', sanitizeSegment('  ') === '')
  check('sanitizeSegment 禁用字符替换', sanitizeSegment(' a/b\\c:d ') === 'a_b_c_d')
  check(
    '目录层级解析器齐全（与 schema 选项同键）',
    ['albumartist', 'album', 'artist', 'year', 'format', 'track', 'title'].every(
      (key) => typeof ORGANIZE_LEVEL_RESOLVERS[key] === 'function',
    ),
  )
  check(
    '模板占位符全集包含 filename',
    ORGANIZE_TEMPLATE_KEYS.length === 8 && ORGANIZE_TEMPLATE_KEYS.includes('filename'),
  )
  check(
    'resolveTemplateText 解析 filename 占位符',
    resolveTemplateText('{album}/{filename}', song(), '01 晴天.flac') === '叶惠美/01 晴天.flac',
  )
  check(
    'resolveTemplateText 兼容历史中文占位符键',
    resolveTemplateText('{专辑}/{原文件名}', song(), '01 晴天.flac') === '叶惠美/01 晴天.flac',
  )
  check(
    'resolveTemplateText 未识别占位符整体删除',
    resolveTemplateText('a{genre}b', song(), 'x.flac') === 'ab',
  )
  check(
    'synthesize：库内绝对根 + 两级层级 + 文件名模板',
    synthesizeOrganizeTemplate({
      rootDir: '/music/华语流行',
      levels: ['year', 'album'],
      fileName: '{track}. {title}',
    }) === '/music/华语流行/{year}/{album}/{track}. {title}',
  )
  check(
    'synthesize：历史中文层级键归一为英文占位符',
    synthesizeOrganizeTemplate({
      rootDir: '/music/华语流行',
      levels: ['年份', '专辑'],
      fileName: '{音轨号}. {标题}',
    }) === '/music/华语流行/{year}/{album}/{track}. {title}',
  )
  check(
    'synthesize：空根目录 + 空文件名回退原文件名占位符',
    synthesizeOrganizeTemplate({ rootDir: '', levels: ['albumartist', 'album'], fileName: '' }) ===
      '{albumartist}/{album}/{filename}',
  )
  check(
    'synthesize：无效层级剔除后回退默认两级',
    synthesizeOrganizeTemplate({ rootDir: '', levels: ['不存在'], fileName: '{title}' }) ===
      '{albumartist}/{album}/{title}',
  )

  if (fail > 0) process.exitCode = 1
  else console.log(`${pass} passed, 0 failed`)
}

main()
