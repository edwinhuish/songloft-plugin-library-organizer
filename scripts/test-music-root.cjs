/* music:// 相对音乐根安全解析测试：转译真实 music-root.ts，不发起网络请求。
   重点：定时任务目录统一走 resolveTaskDirectory，music://../ 不得绕过音乐根边界。 */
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
  if (request === 'songloft' || request === '@songloft/plugin-sdk') {
    return {
      fs: {},
      songs: {},
      storage: {},
      log: { info() {}, warn() {}, error() {} },
      plugin: { getToken: async () => 'token', getHostUrl: async () => 'http://host' },
    }
  }
  return originalLoad.apply(this, arguments)
}
let configuredMusicPath = 'music'
globalThis.songloft = {
  fetch: async () => ({
    ok: true,
    json: async () => ({
      path: configuredMusicPath,
      exclude_dirs: [],
      exclude_paths: [],
    }),
  }),
}

const musicRoot = require(path.join(root, 'src/lib/music-root.ts'))
const hostScanConfig = require(path.join(root, 'src/lib/host-scan-config.ts'))
const ROOT = '/music'

async function main() {
  // music:// 前缀：剥掉 scheme 后按音乐根相对路径处理
  check('music:// 相对目录正常解析', musicRoot.resolveTaskDirectory('music://Album', ROOT) === 'Album')
  check('music:// 根目录解析为空串（允许扫全库）', musicRoot.resolveTaskDirectory('music://', ROOT) === '')
  // .. 与越界路径必须被拒绝，不得因 music:// 前缀剥除而绕过校验
  check('music://../ 不得绕过校验', musicRoot.resolveTaskDirectory('music://../etc', ROOT) === null)
  check('music:///../ 不得绕过校验', musicRoot.resolveTaskDirectory('music:///../etc', ROOT) === null)
  check('相对 .. 路径被拒绝', musicRoot.resolveTaskDirectory('../etc', ROOT) === null)
  check('相对路径正常解析', musicRoot.resolveTaskDirectory('Album/Disc1', ROOT) === 'Album/Disc1')
  // 绝对路径必须位于音乐根内
  check('根内绝对路径正常解析', musicRoot.resolveTaskDirectory('/music/Album', ROOT) === 'Album')
  check('根外绝对路径被拒绝', musicRoot.resolveTaskDirectory('/etc/passwd', ROOT) === null)
  check('根路径本身解析为空串', musicRoot.resolveTaskDirectory('/music', ROOT) === '')
  // 空值与空白
  check('空目录被拒绝', musicRoot.resolveTaskDirectory('', ROOT) === null)
  check('纯空白目录被拒绝', musicRoot.resolveTaskDirectory('   ', ROOT) === null)

  // 统一管线：toLibraryRelative 是原始转换，安全门禁由 isSafeLibraryRelative 把关
  const rel = musicRoot.toLibraryRelative('music://..', ROOT)
  check('toLibraryRelative 保留 .. 供安全层判定', rel === '..', rel)
  check('isSafeLibraryRelative 拦截 ..', musicRoot.isSafeLibraryRelative(rel) === false)
  check('isSafeLibraryRelative 放行正常相对路径', musicRoot.isSafeLibraryRelative('Album/a.mp3'))

  // 根配置为相对目录名（宿主实测形态）：file_path 已带「根名 + 子路径」，
  // 不能再拼一次根（会得到 music/music/...）
  check('相对根 + 已带根名路径不重复拼接', musicRoot.toAbsolutePath('music/Album/a.mp3', 'music') === 'music/Album/a.mp3')
  check('相对根 + 纯子路径正常拼接', musicRoot.toAbsolutePath('Album/a.mp3', 'music') === 'music/Album/a.mp3')
  check('相对根 + music:// 前缀剥 scheme', musicRoot.toAbsolutePath('music://Album/a.mp3', 'music') === 'music/Album/a.mp3')
  check('music:// 中与根同名的子目录不能被剥掉', musicRoot.toAbsolutePath('music://music/a.mp3', 'music') === 'music/music/a.mp3')
  check('根相对路径显式拼接保留同名子目录', musicRoot.rootRelativeToHostPath('music/a.mp3', 'music') === 'music/music/a.mp3')
  check('宿主相对 file_path 去掉一次根名', musicRoot.songPathToLibraryRelative('music/Album/a.mp3', 'music') === 'Album/a.mp3')
  check('宿主同名子目录 file_path 只去一次根名', musicRoot.songPathToLibraryRelative('music/music/a.mp3', 'music') === 'music/a.mp3')
  check('music:// 不按宿主 file_path 规则去根名', musicRoot.songPathToLibraryRelative('music://music/a.mp3', 'music') === 'music/a.mp3')
  check('绝对路径原样返回', musicRoot.toAbsolutePath('/media/Music/Album/a.mp3', 'music') === '/media/Music/Album/a.mp3')
  check('绝对根仍正常拼接', musicRoot.toAbsolutePath('Album/a.mp3', '/media/Music') === '/media/Music/Album/a.mp3')

  // 绝对根 + 「根名+子路径」相对 file_path（相对根配置下保存的记录）：
  // 按根名末段剥一次前缀，与相对根同一语义，不能拼出 /app/music/music/...
  check('绝对根 + 已带根名路径剥一次根名', musicRoot.toAbsolutePath('music/Album/a.mp3', '/app/music') === '/app/music/Album/a.mp3')
  check('绝对根 + 纯子路径正常拼接', musicRoot.toAbsolutePath('Album/a.mp3', '/app/music') === '/app/music/Album/a.mp3')
  check('绝对根宿主相对 file_path 去掉一次根名', musicRoot.songPathToLibraryRelative('music/Album/a.mp3', '/app/music') === 'Album/a.mp3')
  check('绝对根宿主同名子目录 file_path 只去一次根名', musicRoot.songPathToLibraryRelative('music/music/a.mp3', '/app/music') === 'music/a.mp3')
  check('绝对根 music:// 不按根名剥除', musicRoot.toAbsolutePath('music://music/a.mp3', '/app/music') === '/app/music/music/a.mp3')

  // 变体集合：宿主 file_path 是绝对路径时，扫描条目（根相对路径）也能命中
  const variants = musicRoot.buildTrackPathVariants(['/media/Music/Album/a.mp3'], '/media/Music')
  check('绝对 file_path 生成根相对变体', variants.has('Album/a.mp3'))
  check('绝对 file_path 生成 music:// 变体', variants.has('music://Album/a.mp3'))
  const relVariants = musicRoot.buildTrackPathVariants(['music/Album/a.mp3'], 'music')
  check('相对根名 file_path 不产生 music/music 变体', !relVariants.has('music/music/Album/a.mp3'))
  check('相对根名 file_path 保留原样变体', relVariants.has('music/Album/a.mp3'))

  // 外部命令只能收到绝对路径：相对音乐根下 command.exec（cwd 为插件数据目录）
  // 无法定位文件，必须显式判定为不可用，不能静默失败
  check('绝对路径可供外部命令使用', musicRoot.isPathUsableByCommand('/media/Music/Album/a.mp3'))
  check('Windows 盘符路径可供外部命令使用', musicRoot.isPathUsableByCommand('M:/Music/Album/a.mp3'))
  check('相对音乐根拼出的路径不可供外部命令使用', !musicRoot.isPathUsableByCommand('music/Album/a.mp3'))
  check('music:// 路径不可供外部命令使用', !musicRoot.isPathUsableByCommand('music://Album/a.mp3'))
  check(
    '命令路径错误信息包含原始路径与用途',
    (() => {
      const err = musicRoot.commandPathError('music/Album', '复制源目录')
      return err.message.includes('music/Album') && err.message.includes('复制源目录')
    })(),
  )

  // 命令用绝对根推导（resolveCommandRoot）：宿主把 music_path 配成相对目录名时，
  // pwd 给出插件数据目录绝对路径，剥 data/jsplugins_data/{entryPath} 后缀得宿主
  // cwd，拼相对根名并 test -d 校验；推导失败返回 null，调用方走 commandPathError
  configuredMusicPath = 'music'
  globalThis.songloft.command = {
    exec: async () => ({ exitCode: 0, stdout: '/srv/somewhere\n' }),
  }
  check('绝对根原样返回', (await musicRoot.resolveCommandRoot('/media/Music')) === '/media/Music')
  check('根未知返回 null', (await musicRoot.resolveCommandRoot(null)) === null)
  check('pwd 输出不含插件数据目录后缀时放弃推导', (await musicRoot.resolveCommandRoot('music')) === null)

  globalThis.songloft.command = {
    exec: async (program, args) => {
      if (program === 'pwd') return { exitCode: 0, stdout: '/app/data/jsplugins_data/library-organizer\n' }
      if (program === 'test') return { exitCode: args[1] === '/app/music' ? 0 : 1, stdout: '', stderr: '' }
      throw new Error(`unexpected program ${program}`)
    },
  }
  check('相对根推导出命令可用绝对根', (await musicRoot.resolveCommandRoot('music')) === '/app/music')
  check(
    '宿主配置为根下子目录时仍推导真实音乐根',
    hostScanConfig.resolveHostMusicRootPath('music/downloads', 'music') === 'music',
  )
  configuredMusicPath = 'music/downloads'
  let probedPath = ''
  globalThis.songloft.command = {
    exec: async (program, args) => {
      if (program === 'pwd') return { exitCode: 0, stdout: '/app/data/jsplugins_data/library-organizer\n' }
      if (program === 'test') {
        probedPath = args[1]
        return { exitCode: args[1] === '/app/music' ? 0 : 1, stdout: '', stderr: '' }
      }
      throw new Error(`unexpected program ${program}`)
    },
  }
  check(
    'music/downloads 配置使用真实音乐根而不是子目录根',
    (await musicRoot.resolveCommandRoot('music')) === '/app/music' && probedPath === '/app/music',
  )
  configuredMusicPath = 'music'
  globalThis.songloft.command = {
    exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }),
  }
  check('候选根目录不存在时放弃推导', (await musicRoot.resolveCommandRoot('music')) === null)
  globalThis.songloft.command = {
    exec: async () => {
      throw new Error('/bin/test: not found')
    },
  }
  check('校验命令缺失时信任推导结果', (await musicRoot.resolveCommandRoot('music')) === '/app/music')

  Module._load = originalLoad
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
