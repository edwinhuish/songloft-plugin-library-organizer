/* 文件整理 + 音乐洗版前置回归测试。
   开启洗版时，同曲多版本在整理前先按规则择优处置，整理阶段不再纳入劣版，
   因此演练模式与实际执行模式都不应再出现「批内目标撞名」冲突警告。
   用法：node scripts/test-song-wash-organize.cjs */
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

function song(overrides) {
  return {
    id: 1,
    type: 'local',
    title: '当爱已成往事',
    artist: '李宗盛、林忆莲',
    album: '当爱已成往事',
    year: 1993,
    genre: '',
    duration: 300,
    file_path: '/music/downloads/new/当爱已成往事 - 李宗盛、林忆莲.m4a',
    url: '',
    cover_url: '',
    file_size: 10_000_000,
    format: 'M4A',
    bit_rate: 320,
    sample_rate: 44100,
    is_live: false,
    is_video: false,
    added_at: '',
    updated_at: '',
    ...overrides,
  }
}

const KEEP = song({ id: 100 })
const LOSER = song({
  id: 12825,
  file_path: '/music/downloads/old/当爱已成往事 - 李宗盛、林忆莲.m4a',
  file_size: 5_000_000,
  bit_rate: 128,
})

/** 内存宿主桩：歌曲列表、预览/整理撞名检测、fs 删除、storage、扫描通知 */
function makeHost(songs) {
  const storage = new Map()
  const removed = []
  const renamed = []
  const organizeCalls = []
  const previewCalls = []
  let fetchCalls = 0

  const preview = (items) => {
    const seen = new Map()
    return items.map((item) => {
      const songRow = songs.find((s) => s.id === item.id)
      const base = {
        id: item.id,
        old_path: songRow?.file_path ?? '',
        new_path: item.target_path,
      }
      const prev = seen.get(item.target_path)
      if (prev !== undefined) {
        return {
          ...base,
          status: 'conflict',
          error: `target conflicts with song ${prev} in this batch`,
        }
      }
      seen.set(item.target_path, item.id)
      return { ...base, status: 'ok' }
    })
  }

  const host = {
    storage: {
      get: async (key) => (storage.has(key) ? storage.get(key) : null),
      set: async (key, value) => {
        storage.set(key, value)
      },
      delete: async (key) => {
        storage.delete(key)
      },
    },
    persistentStorage: {
      get: async () => null,
      set: async () => {},
    },
    plugin: {
      getToken: async () => 'token',
      getHostUrl: async () => 'http://host',
    },
    songs: {
      localLibrary: async () => ({ root: '/music' }),
      list: async ({ limit = 1000, offset = 0 } = {}) => songs.slice(offset, offset + limit),
      ensureFingerprint: async ({ song_id }) => {
        const row = songs.find((s) => s.id === song_id)
        if (!row || !row.fingerprint) return { fingerprint: '' }
        return { fingerprint: row.fingerprint, fingerprint_duration: row.fingerprint_duration ?? 0 }
      },
      organizePreview: async (items) => {
        previewCalls.push(items.map((i) => i.id))
        return preview(items)
      },
      organize: async (items) => {
        organizeCalls.push(items.map((i) => i.id))
        const previewed = preview(items)
        return previewed.map((p) =>
          p.status === 'ok'
            ? { id: p.id, status: 'ok', file_path: p.new_path }
            : { id: p.id, status: 'error', error: p.error ?? 'target already exists' },
        )
      },
    },
    fs: {
      exists: async () => false,
      // 洗版 hash 证据依赖 stat；测试宿主无可读文件，按无法 stat 处理
      stat: async () => {
        throw new Error('no file')
      },
      unlink: async (uri) => {
        removed.push(String(uri))
      },
      rename: async (from, to) => {
        renamed.push([String(from), String(to)])
      },
      readdir: async () => [],
    },
  }

  globalThis.fetch = async () => {
    fetchCalls++
    return { ok: true, status: 200, json: async () => ({}) }
  }

  return {
    host,
    removed,
    renamed,
    organizeCalls,
    previewCalls,
    getFetchCalls: () => fetchCalls,
  }
}

function makeCtx({ demo, settings, log, taskDirectory = '/music/downloads' }) {
  return {
    task: { id: 't1', name: '整理', directory: taskDirectory },
    demo,
    settings,
    reportProgress: () => {},
    ...(log ? { log } : {}),
  }
}

async function main() {
  const Module = require('module')
  const originalLoad = Module._load
  let currentHost = null
  Module._load = function (request, parent, isMain) {
    if (request === 'songloft' || request === '@songloft/plugin-sdk') {
      if (currentHost) return currentHost
    }
    return originalLoad.apply(this, arguments)
  }

  require.extensions['.ts'] = function (module, filename) {
    const source = fs.readFileSync(filename, 'utf8')
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    module._compile(js, filename)
  }

  const baseSettings = {
    pathTemplate: '{albumartist}/{album}/{filename}',
    songWash: true,
    formatPriority: ['FLAC', 'WAV', 'AIFF', 'AIF', 'APE', 'M4A', 'AAC', 'MP3', 'OGG', 'OPUS'],
    sizeRule: '删除较小文件',
    bitrateRule: '删除较小比特率',
    sampleRule: '不判断',
    nameRule: '不判断',
    deleteStrategy: '删除',
  }

  // 模块首次加载会捕获 songloft 引用；后续每个用例切换 currentHost 前需重新加载
  const loadAdapter = () => {
    const subtasksPath = path.join(root, 'src/lib/subtasks.ts')
    delete require.cache[require.resolve(subtasksPath)]
    const hostSongsPath = path.join(root, 'src/lib/host-songs.ts')
    delete require.cache[require.resolve(hostSongsPath)]
    return require(subtasksPath).SUBTASK_ADAPTERS
  }

  // 1. 演练模式 + 开启洗版：劣版被过滤，预览不再出现批内撞名冲突
  {
    const h = makeHost([KEEP, LOSER])
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const result = await SUBTASK_ADAPTERS.organize(makeCtx({ demo: true, settings: baseSettings }))
    const text = result.entries.map((e) => e.message).join('\n')
    check(
      '演练：洗版开启时只预览保留版',
      h.previewCalls.length === 1 &&
        h.previewCalls[0].length === 1 &&
        h.previewCalls[0][0] === KEEP.id,
      h.previewCalls,
    )
    check('演练：不出现批内撞名冲突警告', !/target conflicts|冲突：/.test(text), text)
    check('演练：洗版先于整理并记录处置预测', /音乐洗版（演练）/.test(text), text)
    check('演练：洗版不写盘', h.removed.length === 0 && h.organizeCalls.length === 0, {
      removed: h.removed,
      organizeCalls: h.organizeCalls,
    })
  }

  // 2. 实际执行 + 开启洗版：先删劣版，再仅整理保留版
  {
    const h = makeHost([KEEP, LOSER])
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const result = await SUBTASK_ADAPTERS.organize(makeCtx({ demo: false, settings: baseSettings }))
    const text = result.entries.map((e) => e.message).join('\n')
    check(
      '实际：洗版先删除劣版文件',
      h.removed.length === 1 && h.removed[0].endsWith('old/当爱已成往事 - 李宗盛、林忆莲.m4a'),
      h.removed,
    )
    check(
      '实际：整理只提交保留版',
      h.organizeCalls.length === 1 &&
        h.organizeCalls[0].length === 1 &&
        h.organizeCalls[0][0] === KEEP.id,
      h.organizeCalls,
    )
    check('实际：不出现批内撞名冲突警告', !/target conflicts|冲突：/.test(text), text)
    check('实际：整理成功无失败', result.failed !== true, result)
  }

  // 3. 对照：关闭洗版时，宿主预览仍如实报出批内撞名冲突
  {
    const h = makeHost([KEEP, LOSER])
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const result = await SUBTASK_ADAPTERS.organize(
      makeCtx({ demo: true, settings: { ...baseSettings, songWash: false } }),
    )
    const text = result.entries.map((e) => e.message).join('\n')
    check(
      '对照：洗版关闭时两条歌曲都进入预览',
      h.previewCalls.length === 1 && h.previewCalls[0].length === 2,
      h.previewCalls,
    )
    check('对照：洗版关闭时冲突警告仍保留', /target conflicts with song/.test(text), text)
  }

  // 4. 规则并列：洗版保留整组，无法消除的撞名冲突仍应保留警告
  {
    const h = makeHost([
      KEEP,
      song({
        id: 12825,
        file_path: '/music/downloads/old/当爱已成往事 - 李宗盛、林忆莲.m4a',
      }),
    ])
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const result = await SUBTASK_ADAPTERS.organize(makeCtx({ demo: true, settings: baseSettings }))
    const text = result.entries.map((e) => e.message).join('\n')
    check('并列：洗版整组保留', /规则并列且内容不同，整组保留/.test(text), text)
    check(
      '并列：两条歌曲仍进入预览并保留冲突警告',
      h.previewCalls.length === 1 &&
        h.previewCalls[0].length === 2 &&
        /target conflicts with song/.test(text),
      { calls: h.previewCalls, text },
    )
  }

  // 5. 默认策略 = 移动：未显式指定 deleteStrategy 时，劣版应移入 _washed 而非删除
  {
    const h = makeHost([KEEP, LOSER])
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const noStrategy = { ...baseSettings }
    delete noStrategy.deleteStrategy
    const result = await SUBTASK_ADAPTERS.organize(makeCtx({ demo: false, settings: noStrategy }))
    const text = result.entries.map((e) => e.message).join('\n')
    check('默认策略：不删除任何文件', h.removed.length === 0, h.removed)
    check(
      '默认策略：劣版被移动到 _washed',
      h.renamed.length === 1 && /_washed/.test(h.renamed[0][1]),
      h.renamed,
    )
    check('默认策略：日志显示移动劣版', /移动劣版到 _washed/.test(text), text)
  }

  // 6. 同内容重复记录（规则全平局、同指纹）：洗版按规则择一保留并处置其余，
  //    新下载的副本不得因「规则并列」而再次进入整理并撞上已整理的目标
  {
    const EXISTING = song({
      id: 4382,
      file_path: '/music/favorite/巫小七/飞到巴黎铁塔/飞到巴黎铁塔 - 巫小七.m4a',
      title: '飞到巴黎铁塔',
      artist: '巫小七',
      album: '飞到巴黎铁塔',
      file_size: 6792091,
      format: 'M4A',
      bit_rate: 263,
      sample_rate: 44100,
      added_at: '2026-10-13T14:27:15Z',
      fingerprint: 'FP-SAME',
      fingerprint_duration: 206.08,
    })
    const DOWNLOADED = song({
      id: 21214,
      file_path: '/music/downloads/music/飞到巴黎铁塔 - 巫小七.m4a',
      title: '飞到巴黎铁塔',
      artist: '巫小七',
      album: '飞到巴黎铁塔',
      file_size: 6792091,
      format: 'M4A',
      bit_rate: 263,
      sample_rate: 44100,
      added_at: '2026-12-30T04:01:01Z',
      fingerprint: 'FP-SAME',
      fingerprint_duration: 206.08,
    })
    const h = makeHost([EXISTING, DOWNLOADED])
    // 宿主全库列表含两条记录；执行目录只命中新下载副本
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const result = await SUBTASK_ADAPTERS.organize(
      makeCtx({
        demo: false,
        // 执行目录只含新下载副本；已整理版本位于 favorite/，通过全库同曲版本参与比较
        taskDirectory: '/music/downloads',
        settings: {
          ...baseSettings,
          pathTemplate: 'favorite/{albumartist}/{album}/{title} - {albumartist}',
        },
      }),
    )
    const text = result.entries.map((e) => e.message).join('\n')
    // 任务设置为「删除」策略（baseSettings.deleteStrategy），劣版应被删除而非移动
    check(
      '同内容重复：洗版保留已整理版本并按删除策略处置新下载副本',
      h.removed.length === 1 && h.removed[0].includes('downloads/music/飞到巴黎铁塔 - 巫小七.m4a'),
      { removed: h.removed, text },
    )
    check('同内容重复：不再出现目标已存在错误', !/target already exists/.test(text), text)
    check(
      '同内容重复：执行目录内无待整理歌曲且无待核对失败',
      h.organizeCalls.length === 0 && result.failed !== true,
      { calls: h.organizeCalls, text },
    )
  }

  // 7. 规则并列但内容不同（无指纹、大小相同）：仍整组保留，不处置
  {
    const A = song({
      id: 501,
      file_path: '/music/downloads/a/歌 - 甲.flac',
      title: '歌',
      artist: '甲',
      album: '专辑',
      fingerprint: 'FP-A',
      fingerprint_duration: 200,
    })
    const B = song({
      id: 502,
      file_path: '/music/downloads/b/歌 - 甲.flac',
      title: '歌',
      artist: '甲',
      album: '专辑',
      fingerprint: 'FP-B',
      fingerprint_duration: 200,
    })
    const h = makeHost([A, B])
    currentHost = h.host
    globalThis.songloft = h.host
    const SUBTASK_ADAPTERS = loadAdapter()

    const result = await SUBTASK_ADAPTERS.organize(makeCtx({ demo: false, settings: baseSettings }))
    const text = result.entries.map((e) => e.message).join('\n')
    check('内容不同并列：不处置任何文件', h.renamed.length === 0 && h.removed.length === 0, {
      renamed: h.renamed,
      removed: h.removed,
    })
    check('内容不同并列：日志说明整组保留', /规则并列且内容不同，整组保留/.test(text), text)
  }

  Module._load = originalLoad
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
