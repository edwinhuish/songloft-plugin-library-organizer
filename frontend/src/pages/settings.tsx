import { useEffect, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import {
  Clapperboard,
  Database,
  Disc3,
  Fingerprint,
  FolderSearch,
  HardDrive,
  Info,
  KeyRound,
  Loader2,
  Music2,
  RefreshCw,
  Server,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { SettingsFields } from '@/components/settings-fields'
import { StatChip } from '@/components/stat-chip'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { MultiSelect } from '@/components/ui/multi-select'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { GENERAL_SETTINGS, SCRAPE_SOURCES } from '@/data/mock-data'
import type { ScrapeSource, SettingValue, SubtaskSettings } from '@/data/mock-data'
import {
  apiMode,
  fetchBootstrap,
  fetchWashedSummaryApi,
  MOCK_ENABLED,
  purgeWashedApi,
  saveAcoustIdKeyApi,
  saveCredentialsApi,
  saveSettingsApi,
  saveSourceOptionsApi,
  retryLibrarySyncApi,
  testAcoustIdKeyApi,
  testSourceApi,
} from '@/lib/api'
import type {
  AcoustIdTestResult,
  BootstrapResponse,
  ItunesCustomOptions,
  KugouCustomOptions,
  KuwoCustomOptions,
  LibraryStatsSummary,
  MiguCustomOptions,
  MusicBrainzCustomOptions,
  NeteaseCustomOptions,
  QQCustomOptions,
  SourceCredentials,
  SourceOptions,
  SourceTestResult,
  SpotifyCustomOptions,
  WashedSummary,
} from '@/lib/api'
import { invalidateLibraryStats, useLibraryStats } from '@/lib/use-library-stats'
import { cn, formatBytes } from '@/lib/utils'

const STORAGE_KEY = 'media-library-settings'

/** 网易云自有配置默认值（与后端 DEFAULT_NETEASE_OPTIONS 一致） */
const DEFAULT_NETEASE: Required<NeteaseCustomOptions> = {
  searchLimit: 10,
  lyricFormats: ['基础歌词'],
}

/** QQ 音乐自有配置默认值（与后端 DEFAULT_QQ_OPTIONS 一致） */
const DEFAULT_QQ: Required<QQCustomOptions> = {
  searchLimit: 10,
  lyricEnabled: true,
}

/** Spotify 自有配置默认值（与后端 DEFAULT_SPOTIFY_OPTIONS 一致） */
const DEFAULT_SPOTIFY: Required<SpotifyCustomOptions> = {
  searchLimit: 10,
  market: 'US',
}

/** MusicBrainz 自有配置默认值（与后端 DEFAULT_MUSICBRAINZ_OPTIONS 一致） */
const DEFAULT_MUSICBRAINZ: Required<MusicBrainzCustomOptions> = {
  searchLimit: 10,
  userAgent: 'MusicTagSystem/1.0',
  requestIntervalSec: 1,
}

/** 咪咕音乐自有配置默认值（与后端 DEFAULT_MIGU_OPTIONS 一致） */
const DEFAULT_MIGU: Required<MiguCustomOptions> = {
  searchLimit: 10,
  requestTimeoutSec: 10,
  lyricEnabled: true,
}

/** 酷我音乐自有配置默认值（与后端 DEFAULT_KUWO_OPTIONS 一致） */
const DEFAULT_KUWO: Required<KuwoCustomOptions> = {
  searchLimit: 10,
  lyricEnabled: true,
}

/** 酷狗音乐自有配置默认值（与后端 DEFAULT_KUGOU_OPTIONS 一致） */
const DEFAULT_KUGOU: Required<KugouCustomOptions> = {
  searchLimit: 10,
  lyricEnabled: true,
}

/** iTunes 自有配置默认值（与后端 DEFAULT_ITUNES_OPTIONS 一致） */
const DEFAULT_ITUNES: Required<ItunesCustomOptions> = {
  searchLimit: 10,
  country: 'US',
  mediaType: 'music',
}

/** 媒体类型候选（iTunes Search API 支持的常见值） */
const ITUNES_MEDIA_TYPES = ['music', 'podcast', 'audiobook', 'movie', 'tvShow'] as const

/** 网易云歌词格式优先级选项（与后端 NETEASE_LYRIC_FORMATS 一致） */
const NETEASE_LYRIC_FORMATS = [
  '基础歌词',
  '翻译歌词',
  '基础歌词+翻译歌词',
  '罗马音歌词',
  '逐字歌词',
] as const

/** 声纹自有配置默认值（与后端 DEFAULT_VOICEPRINT_SETTINGS 一致；阈值用 0-1 分数） */
const DEFAULT_VOICEPRINT = { threshold: 0.8 }

/** 基础的每源默认值（与后端 DEFAULT_SOURCE_OPTIONS 一致） */
const DEFAULT_SOURCE_OPTIONS = { timeoutSec: 15, retries: 1, cache: true }

/** 数字输入：空串或非法值回退 fallback，越界则截断到区间内 */
function clampNumber(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/** 帮助文案中的外链：新标签页打开，样式与 muted 帮助文本协调 */
function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </a>
  )
}

/** 凭据字段的展示元信息（key 与后端 CREDENTIAL_FIELDS 白名单一一对应） */
const CRED_FIELD_META: Record<
  string,
  { label: string; placeholder: string; type: 'text' | 'password'; help?: ReactNode }
> = {
  cookie: {
    label: 'Cookie',
    placeholder: 'qm_keyst=...; uin=...（选填）',
    type: 'password',
    help: '选填。QQ 音乐免登录即可检索，填入登录 Cookie 可提升命中率并降低游客频控概率',
  },
  clientId: {
    label: 'Client ID',
    placeholder: 'Spotify 应用 Client ID',
    type: 'text',
    help: (
      <>
        在{' '}
        <ExtLink href="https://developer.spotify.com/dashboard">
          Spotify Developer Dashboard
        </ExtLink>{' '}
        创建应用后获取
      </>
    ),
  },
  clientSecret: {
    label: 'Client Secret',
    placeholder: 'Spotify 应用 Client Secret',
    type: 'password',
    help: '与 Client ID 同页展示，仅创建时可见，请及时保存',
  },
}

/** 有自有配置的源 id（这些卡片不会显示「无需额外配置」提示） */
const CUSTOM_CONFIG_SOURCES = new Set([
  'netease',
  'qq',
  'spotify',
  'musicbrainz',
  'migu',
  'kuwo',
  'kugou',
  'itunes',
])

/** 可选凭据字段（不参与「待配置」判定；留空也能免登录检索） */
const OPTIONAL_CRED_FIELDS: Record<string, string[]> = {
  qq: ['cookie'],
}

type GeneralSettings = BootstrapResponse['settings']

function loadGeneral(): GeneralSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...GENERAL_FALLBACK }
    const stored = JSON.parse(raw) as Partial<GeneralSettings>
    const merged = {
      ...GENERAL_FALLBACK,
      ...stored,
      voiceprint: { ...GENERAL_FALLBACK.voiceprint, ...stored.voiceprint },
    }
    // 旧版本把阈值按百分数存（50-95），统一折算成 0-1 分数
    const thr = merged.voiceprint.threshold
    merged.voiceprint.threshold = thr > 1 ? thr / 100 : thr
    return merged
  } catch {
    return { ...GENERAL_FALLBACK }
  }
}

/** localStorage 里的旧值可能缺新字段，合并时用 mock 默认值兜底 */
const GENERAL_FALLBACK: GeneralSettings = {
  registerLyricsProvider: true,
  registerCoversProvider: true,
  demoByDefault: true,
  logRetentionDays: 7,
  scrapeTimeout: 15,
  voiceprint: { threshold: 0.9 },
}

export function SettingsPage() {
  /** 源卡片外壳本地优先：SCRAPE_SOURCES 目录提供首帧的 id+name，bootstrap 到达后整体替换为后端注册表清单（后端仍是权威，兼容源增删） */
  const [sources, setSources] = useState<ScrapeSource[]>(SCRAPE_SOURCES)
  const [credentials, setCredentials] = useState<Record<string, SourceCredentials>>({})
  /** 源 id → 必需凭据字段（由后端注册表推导，见 bootstrap.sourceMeta） */
  const [sourceMeta, setSourceMeta] = useState<Record<string, string[]>>({})
  /** 声纹全局默认值（与 general.voiceprint 同源，改动即时落库） */
  const [voiceprint, setVoiceprint] = useState<SubtaskSettings['voiceprint']>(
    () => loadGeneral().voiceprint ?? {},
  )
  const [general, setGeneral] = useState<GeneralSettings>(loadGeneral)
  /** bootstrap 返回的真实数据（版本号/源清单/同步批次） */
  const [remote, setRemote] = useState<BootstrapResponse | null>(null)
  const [retryingSyncId, setRetryingSyncId] = useState<string | null>(null)
  /** 洗版回收区（_washed）概况与清空状态 */
  const [washed, setWashed] = useState<WashedSummary | null>(null)
  const [washedLoading, setWashedLoading] = useState(false)
  const [purgeOpen, setPurgeOpen] = useState(false)
  const [purging, setPurging] = useState(false)
  /** 单源连通性测试状态（key=源 id） */
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, SourceTestResult>>({})
  /** AcoustID client key（声纹反查歌名歌手用；必填，防抖保存） */
  const [acoustidKey, setAcoustidKey] = useState('')
  // 曲库统计独立拉取（模块缓存 + 操作完成后失效刷新）：bootstrap 只回配置与版本。
  // 磁盘概况（文件夹/待整理）延后拉取，不让整库遍历挤占首屏配置请求
  const {
    stats: remoteStats,
    disk: remoteDisk,
    loaded: statsLoaded,
    refreshing: statsRefreshing,
  } = useLibraryStats()
  const statsState = buildStats(remoteStats)
  /** AcoustID 密钥测试状态与最近一次结论 */
  const [acoustidTesting, setAcoustidTesting] = useState(false)
  const [acoustidResult, setAcoustidResult] = useState<AcoustIdTestResult | null>(null)
  /** 每源基础配置（key=源 id，声纹用 'voiceprint'） */
  const [sourceOptions, setSourceOptions] = useState<Record<string, SourceOptions>>({})
  /** 设置保存状态：任意一次后台保存失败即进入 error，提供重试入口 */
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'error'>('idle')
  /** 保存串行链与最近载荷：失败重试时重放最后一次保存 */
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve())
  const lastSaveRef = useRef<(() => Promise<unknown>) | null>(null)

  /** 后台保存统一入口：串行执行、失败置 error 并保留重试入口 */
  const enqueueSave = (op: () => Promise<unknown>) => {
    lastSaveRef.current = op
    setSaveStatus('saving')
    const run = async () => {
      try {
        await op()
        // 链上若有更早的失败，保持 error 直到重试成功
        setSaveStatus((prev) => (prev === 'error' ? 'error' : 'idle'))
      } catch {
        setSaveStatus('error')
      }
    }
    saveChainRef.current = saveChainRef.current.then(run, run)
  }

  // 挂载时拉取 bootstrap（版本号、已存设置、源清单、同步批次）
  // set-state-in-effect 例外说明：这里只在挂载时发起一次异步请求，同步 setState
  // 位于 await 之后而非 effect 同步体，符合规则
  useEffect(() => {
    let cancelled = false
    fetchBootstrap()
      .then((data) => {
        if (cancelled) return
        setRemote(data)
        // 后端注册表清单覆盖本地目录（sourceMeta/凭据/每源配置随同一响应填充）
        setSources(data.sources)
        setCredentials(data.credentials ?? {})
        setAcoustidKey(data.acoustidKey ?? '')
        setSourceOptions(data.sourceOptions ?? {})
        setSourceMeta(Object.fromEntries((data.sourceMeta ?? []).map((m) => [m.id, m.requires])))
        // mock 模式下后端保存是空操作，本地存储才是唯一真源，不能被演示默认值覆盖
        if (!MOCK_ENABLED) {
          setGeneral(data.settings)
          // threshold 前后端统一用 0-1 分数，与设置页输入框口径一致
          setVoiceprint({
            ...data.settings.voiceprint,
            threshold:
              typeof data.settings.voiceprint?.threshold === 'number'
                ? data.settings.voiceprint.threshold
                : 0.8,
          })
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        toast.error('无法连接插件后端', {
          description: err instanceof Error ? err.message : '检索源与设置暂不可用',
        })
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 洗版回收区（_washed）概况：仅宿主模式下拉取（mock/开发态无后端，跳过）
  useEffect(() => {
    if (apiMode !== 'host') return
    let cancelled = false
    fetchWashedSummaryApi()
      .then((summary) => {
        if (!cancelled) setWashed(summary)
      })
      .catch(() => {
        // 后端不可用时不展示回收区数据，不打断设置页
      })
    return () => {
      cancelled = true
    }
  }, [])

  const stats = statsLoaded ? statsState : null

  /** 某源缺失的必需凭据字段（空数组 = 可直接启用） */
  const missingFields = (sourceId: string): string[] =>
    (sourceMeta[sourceId] ?? []).filter((field) => {
      const value = credentials[sourceId]?.[field as keyof SourceCredentials]
      return typeof value !== 'string' || value.trim() === ''
    })

  /** 单源连通性测试：用输入框里的草稿凭据实测一次 */
  const runSourceTest = async (sourceId: string) => {
    setTesting((prev) => ({ ...prev, [sourceId]: true }))
    try {
      const result = await testSourceApi(sourceId, credentials[sourceId])
      setTestResults((prev) => ({ ...prev, [sourceId]: result }))
      const source = sources.find((item) => item.id === sourceId)
      if (result.ok) {
        toast.success(`「${source?.name}」可用`, {
          description: `命中 ${result.count} 条 · ${result.elapsedMs}ms${
            result.sample ? ` · 首条「${result.sample.title}」` : ''
          }`,
        })
      } else if (result.reason === 'missing-credentials') {
        toast.error(`「${source?.name}」配置不完整`, {
          description: `缺少 ${(result.missing ?? []).join('、')}`,
        })
      } else {
        toast.error(`「${source?.name}」测试失败`, { description: result.message ?? '无返回结果' })
      }
    } catch (err) {
      toast.error('连通性测试请求失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setTesting((prev) => ({ ...prev, [sourceId]: false }))
    }
  }

  /** 声纹设置：与通用设置同源持久化（localStorage 兜底 + 后端 settings.voiceprint） */
  const updateVoiceprint = (key: string, value: SettingValue) => {
    const next = { ...general, voiceprint: { ...general.voiceprint, [key]: value } }
    setGeneral(next)
    setVoiceprint((prev) => ({ ...(prev ?? {}), [key]: value }))
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    enqueueSave(() => saveSettingsApi(next))
  }

  /** AcoustID key：防抖 800ms 保存（与凭据同节奏，避免每敲一个字符打一次请求） */
  const acoustidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const updateAcoustIdKey = (value: string) => {
    setAcoustidKey(value)
    // 密钥一改就清掉旧测试结论，避免误导
    setAcoustidResult(null)
    if (acoustidTimerRef.current) clearTimeout(acoustidTimerRef.current)
    acoustidTimerRef.current = setTimeout(() => {
      enqueueSave(() => saveAcoustIdKeyApi(value.trim()))
    }, 800)
  }

  /** 用当前草稿密钥真实请求一次 AcoustID */
  const runAcoustIdTest = async () => {
    setAcoustidTesting(true)
    try {
      const result = await testAcoustIdKeyApi(acoustidKey.trim())
      setAcoustidResult(result)
      if (result.ok) {
        toast.success('「声纹识别」可用', {
          description: `${result.message ?? 'API 密钥有效'}${
            result.elapsedMs !== undefined ? ` · ${result.elapsedMs}ms` : ''
          }`,
        })
      } else {
        toast.error('「声纹识别」测试失败', { description: result.message ?? '无返回结果' })
      }
    } catch (err) {
      toast.error('连通性测试请求失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setAcoustidTesting(false)
    }
  }

  /** 单源基础配置：改动即保存（数值输入已在 onChange 里 clamp） */
  const updateSourceOption = (
    sourceId: string,
    key: keyof SourceOptions,
    value: SourceOptions[keyof SourceOptions],
  ) => {
    setSourceOptions((prev) => {
      const next = { ...prev, [sourceId]: { ...prev[sourceId], [key]: value } }
      enqueueSave(() => saveSourceOptionsApi(next))
      return next
    })
  }

  /** 单源自有配置：与基础三项同一条存储键，deep-merge 到 custom 上 */
  const updateSourceCustom = (
    sourceId: string,
    patch: NeteaseCustomOptions &
      QQCustomOptions &
      SpotifyCustomOptions &
      MusicBrainzCustomOptions &
      MiguCustomOptions &
      KuwoCustomOptions &
      KugouCustomOptions &
      ItunesCustomOptions,
  ) => {
    setSourceOptions((prev) => {
      const current = prev[sourceId] ?? {}
      const next = {
        ...prev,
        [sourceId]: { ...current, custom: { ...current.custom, ...patch } },
      }
      enqueueSave(() => saveSourceOptionsApi(next))
      return next
    })
  }

  const updateGeneral = (key: string, value: SettingValue) => {
    const next: GeneralSettings = { ...general, [key]: value }
    setGeneral(next)
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    enqueueSave(() => saveSettingsApi(next))
  }

  /** 凭据输入变更：防抖 800ms 后整体保存（QQ Cookie / Spotify OAuth） */
  const credTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const updateCredential = (sourceId: string, field: keyof SourceCredentials, value: string) => {
    setCredentials((prev) => {
      const next = {
        ...prev,
        [sourceId]: { ...prev[sourceId], [field]: value },
      }
      if (credTimerRef.current) clearTimeout(credTimerRef.current)
      credTimerRef.current = setTimeout(() => {
        enqueueSave(() =>
          saveCredentialsApi(next).then(() => {
            // 配置补齐后后端才允许启用该源，这里同步刷新一次启用态
            if (MOCK_ENABLED) return
            return fetchBootstrap().then((data) => setSources(data.sources))
          }),
        )
      }, 800)
      return next
    })
    // 配置一改就清掉旧测试结论，避免误导
    setTestResults((prev) => {
      if (!prev[sourceId]) return prev
      const next = { ...prev }
      delete next[sourceId]
      return next
    })
  }

  /** AcoustID 反查是否开启（关闭时 key 输入仅作留存，不影响运行） */

  /** 重新统计 _washed 回收区概况 */
  const loadWashed = async () => {
    if (apiMode !== 'host') return
    setWashedLoading(true)
    try {
      setWashed(await fetchWashedSummaryApi())
    } catch {
      // 保留上次统计，不打断设置页
    } finally {
      setWashedLoading(false)
    }
  }

  /** 清空 _washed（二次确认后调用，不可恢复） */
  const runPurgeWashed = async () => {
    setPurging(true)
    try {
      const r = await purgeWashedApi()
      toast.success('已清空 _washed 回收区', {
        description: `删除 ${r.removedFiles} 个文件、${r.removedDirs} 个目录${
          r.failed ? `，${r.failed} 项失败` : ''
        }`,
      })
      setPurgeOpen(false)
      await loadWashed()
    } catch (err) {
      toast.error('清空 _washed 失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPurging(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-5 p-3 pb-10 sm:p-4 sm:pb-16 md:p-6">
        {/* 后台保存反馈：进行中/失败/重试（串行链，见 enqueueSave） */}
        {saveStatus !== 'idle' && (
          <div
            className={cn(
              'flex shrink-0 items-center gap-2 self-start rounded-full border px-3 py-1.5 text-[12px]',
              saveStatus === 'saving'
                ? 'border-outline-variant/60 bg-surface-lowest text-muted-foreground'
                : 'border-destructive/30 bg-destructive/5 text-destructive',
            )}
          >
            {saveStatus === 'saving' ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                <span>保存中…</span>
              </>
            ) : (
              <>
                <span>部分设置保存失败</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[12px]"
                  onClick={() => {
                    const retry = lastSaveRef.current
                    if (retry) enqueueSave(retry)
                  }}
                >
                  重试
                </Button>
              </>
            )}
          </div>
        )}

        {/* 曲库概况（首屏概览：轻量聚合，响应恒快） */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle icon={Database} title="曲库统计" hint="由宿主歌曲表实时聚合" />
          {/* 曲库汇总：沿用工作台原来的胶囊样式与「重新扫描」入口 */}
          <div className="flex flex-wrap items-center gap-2">
            <StatChip icon={Music2} label={stats ? `${stats.trackCount} 首歌曲` : '歌曲数统计中'} />
            <StatChip
              icon={FolderSearch}
              label={
                remoteDisk && remoteDisk.folderCount !== null
                  ? `${remoteDisk.folderCount} 个文件夹`
                  : '文件夹统计中'
              }
            />
            <StatChip
              icon={HardDrive}
              label={
                stats
                  ? `${formatBytes(stats.totalSizeBytes)} / ${stats.albumCount} 张专辑`
                  : '大小统计中'
              }
            />
            <button
              type="button"
              onClick={() => invalidateLibraryStats({ refreshDisk: true })}
              disabled={statsRefreshing}
              title="重新扫描曲库"
              className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container px-3 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw
                className={cn('size-3.5', statsRefreshing && 'animate-spin')}
                strokeWidth={1.8}
              />
              {statsRefreshing ? '扫描中' : '重新扫描'}
            </button>
          </div>
          {stats ? (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard icon={Music2} label="曲目总数" value={`${stats.trackCount}`} unit="首" />
                <StatCard icon={Disc3} label="专辑数量" value={`${stats.albumCount}`} unit="张" />
                <StatCard
                  icon={Fingerprint}
                  label="艺术家数量"
                  value={`${stats.artistCount}`}
                  unit="位"
                />
                <StatCard icon={Database} label="占用空间" value={stats.totalSize} unit="" />
              </div>
              <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest p-4 elevation-1">
                <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                  <p className="text-[12px] text-muted-foreground">
                    根目录
                    <span className="ml-2 font-mono text-[11.5px] text-foreground/85">
                      {stats.musicPath ?? '未配置'}
                    </span>
                  </p>
                  {remoteDisk !== null &&
                    remoteDisk.folderCount !== null &&
                    remoteDisk.orphanCount !== null && (
                      <p className="text-[12px] text-muted-foreground">
                        文件夹{' '}
                        <span className="tabular-nums text-foreground/85">
                          {remoteDisk.folderCount}
                        </span>
                        <span className="mx-1.5">·</span>
                        待整理{' '}
                        <span className="tabular-nums text-foreground/85">
                          {remoteDisk.orphanCount}
                        </span>
                      </p>
                    )}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {stats.formatBreakdown.map(([format, count]) => (
                    <span
                      key={format}
                      className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-[11px] text-secondary-foreground"
                    >
                      {format}
                      <span className="tabular-nums opacity-70">{count}</span>
                    </span>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest p-6 text-center text-[12.5px] text-muted-foreground elevation-1">
              {statsLoaded ? '曲库统计加载失败，请检查插件后端连接' : '正在汇总曲库统计…'}
            </div>
          )}
        </section>

        {/* 洗版回收区（_washed） */}
        {apiMode === 'host' && (
          <section className="flex flex-col gap-2.5">
            <SectionTitle
              icon={Trash2}
              title="洗版回收区（_washed）"
              hint="音乐洗版默认把劣版移到这里，可随时恢复；确认无用后可手动清空"
            />
            <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest p-4 elevation-1">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatChip
                    icon={FolderSearch}
                    label={
                      washedLoading
                        ? '回收区统计中'
                        : !washed || !washed.exists
                          ? '回收区为空'
                          : `${washed.files} 个文件`
                    }
                  />
                  {washed?.exists && (
                    <StatChip icon={HardDrive} label={formatBytes(washed.bytes)} />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={washedLoading}
                    onClick={() => void loadWashed()}
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', washedLoading && 'animate-spin')} />
                    刷新
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={purging || !washed?.exists || washed.files === 0}
                    onClick={() => setPurgeOpen(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    清空 _washed
                  </Button>
                </div>
              </div>
              <p className="mt-2 text-[11.5px] text-muted-foreground">
                仅清理音乐库根目录下 <span className="font-mono text-foreground/80">_washed</span>{' '}
                内的文件，不触及曲库其他位置；清空后不可恢复。
              </p>
            </div>

            <Dialog open={purgeOpen} onOpenChange={setPurgeOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>确认清空 _washed 回收区？</DialogTitle>
                  <DialogDescription>
                    将永久删除回收区内 {washed?.files ?? 0} 个文件（
                    {formatBytes(washed?.bytes ?? 0)}），操作不可恢复。
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setPurgeOpen(false)} disabled={purging}>
                    取消
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => void runPurgeWashed()}
                    disabled={purging}
                  >
                    {purging ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    确认清空
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </section>
        )}

        {/* 网络检索源（含声纹识别） */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle
            icon={Sparkles}
            title="网络检索源"
            hint="免配置源始终参与检索；需凭据的源在配置补齐前自动跳过"
          />
          {/* 源卡片平铺：两列，卡片高度随自有配置自然增长 */}
          <div className="columns-1 gap-3 md:columns-2 xl:columns-3 [&>*]:mb-3 [&>*]:break-inside-avoid">
            {sources.map((source) => {
              const fields = sourceMeta[source.id] ?? []
              // 可选凭据（QQ Cookie）不参与「待配置」判定，缺省也能免登录检索
              const optionalFields = OPTIONAL_CRED_FIELDS[source.id] ?? []
              // 凭据行：必填在前、可选在后，共用同一套渲染
              const credRows = [
                ...fields.map((field) => ({ field, optional: false })),
                ...optionalFields.map((field) => ({ field, optional: true })),
              ]
              const needsConfig = fields.length > 0
              const missing = missingFields(source.id)
              const ready = missing.length === 0
              const result = testResults[source.id]
              const isTesting = testing[source.id] === true
              const opts = sourceOptions[source.id] ?? {}
              // 已选歌词格式：数组顺序即优先级顺序（先选的高）
              const selectedFormats = opts.custom?.lyricFormats ?? DEFAULT_NETEASE.lyricFormats
              // QQ 音乐的搜索数量与歌词开关（与网易云同名的 searchLimit 各自独立）
              const qqSearchLimit = opts.custom?.searchLimit ?? DEFAULT_QQ.searchLimit
              const qqLyricEnabled = opts.custom?.lyricEnabled ?? DEFAULT_QQ.lyricEnabled
              // Spotify 的搜索数量与市场地区
              const spotifySearchLimit = opts.custom?.searchLimit ?? DEFAULT_SPOTIFY.searchLimit
              const spotifyMarket = opts.custom?.market ?? DEFAULT_SPOTIFY.market
              // MusicBrainz 的搜索数量、UA 与请求间隔
              const mbSearchLimit = opts.custom?.searchLimit ?? DEFAULT_MUSICBRAINZ.searchLimit
              const mbUserAgent = opts.custom?.userAgent ?? DEFAULT_MUSICBRAINZ.userAgent
              const mbInterval =
                opts.custom?.requestIntervalSec ?? DEFAULT_MUSICBRAINZ.requestIntervalSec
              // 咪咕音乐的搜索数量、请求超时与歌词开关
              const miguSearchLimit = opts.custom?.searchLimit ?? DEFAULT_MIGU.searchLimit
              const miguTimeout = opts.custom?.requestTimeoutSec ?? DEFAULT_MIGU.requestTimeoutSec
              const miguLyricEnabled = opts.custom?.lyricEnabled ?? DEFAULT_MIGU.lyricEnabled
              // 酷我音乐的搜索数量与歌词开关
              const kuwoSearchLimit = opts.custom?.searchLimit ?? DEFAULT_KUWO.searchLimit
              const kuwoLyricEnabled = opts.custom?.lyricEnabled ?? DEFAULT_KUWO.lyricEnabled
              // 酷狗音乐的搜索数量与歌词开关
              const kugouSearchLimit = opts.custom?.searchLimit ?? DEFAULT_KUGOU.searchLimit
              const kugouLyricEnabled = opts.custom?.lyricEnabled ?? DEFAULT_KUGOU.lyricEnabled
              // iTunes 的搜索数量、国家代码与媒体类型
              const itunesSearchLimit = opts.custom?.searchLimit ?? DEFAULT_ITUNES.searchLimit
              const itunesCountry = opts.custom?.country ?? DEFAULT_ITUNES.country
              const itunesMediaType = opts.custom?.mediaType ?? DEFAULT_ITUNES.mediaType
              return (
                <div
                  key={source.id}
                  className="flex flex-col rounded-2xl border border-outline-variant/50 bg-surface-lowest p-4 elevation-1"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-[13.5px] font-medium">{source.name}</p>
                        {/* 仅缺必填项时提示待配置；免配置与已配置都不再挂标签 */}
                        {needsConfig && !ready && (
                          <span className="rounded-full bg-destructive/12 px-1.5 py-[1px] text-[10px] leading-4 text-destructive">
                            待配置
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                        {SOURCE_HINTS[source.id] ?? '公开的音乐元数据数据库'}
                      </p>
                    </div>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isTesting || !ready}
                          onClick={() => void runSourceTest(source.id)}
                          className="h-7 shrink-0 px-2.5 text-[11.5px]"
                        >
                          {isTesting ? '测试中…' : '测试'}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        {ready
                          ? `用「周杰伦 东风破」真实请求一次${source.name}`
                          : '请先补全该源配置再测试'}
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  {/* 基础配置：标签在左、控件在右，宽度随内容，不留大片空白 */}
                  <dl className="mt-3 flex flex-col gap-2 border-t border-outline-variant/35 pt-3">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[11.5px] text-muted-foreground">匹配超时</dt>
                      <dd className="flex items-baseline gap-1">
                        <Input
                          type="number"
                          min={1}
                          max={300}
                          value={String(opts.timeoutSec ?? general.scrapeTimeout)}
                          onChange={(event) =>
                            updateSourceOption(
                              source.id,
                              'timeoutSec',
                              clampNumber(event.target.value, 1, 300, general.scrapeTimeout),
                            )
                          }
                          aria-label={`${source.name} 匹配超时（秒）`}
                          className="h-7 w-16 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                        />
                        <span className="text-[10.5px] text-muted-foreground">秒</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[11.5px] text-muted-foreground">重试次数</dt>
                      <dd className="flex items-baseline gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={5}
                          value={String(opts.retries ?? DEFAULT_SOURCE_OPTIONS.retries)}
                          onChange={(event) =>
                            updateSourceOption(
                              source.id,
                              'retries',
                              clampNumber(event.target.value, 0, 5, DEFAULT_SOURCE_OPTIONS.retries),
                            )
                          }
                          aria-label={`${source.name} 重试次数`}
                          className="h-7 w-12 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                        />
                        <span className="text-[10.5px] text-muted-foreground">次</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[11.5px] text-muted-foreground">缓存结果</dt>
                      <dd>
                        <Switch
                          checked={opts.cache ?? DEFAULT_SOURCE_OPTIONS.cache}
                          onCheckedChange={(checked) =>
                            updateSourceOption(source.id, 'cache', checked)
                          }
                          aria-label={`${source.name} 缓存结果`}
                        />
                      </dd>
                    </div>
                  </dl>

                  {/* 该源自有配置 */}
                  <div className="mt-3 flex flex-col gap-2 border-t border-outline-variant/35 pt-3">
                    <span className="flex items-center gap-1 text-[11px] font-medium text-foreground/75">
                      <KeyRound className="size-3" aria-hidden />
                      该源配置
                    </span>
                    {/* 网易云音乐自有配置：搜索结果数量 + 歌词格式优先级 */}
                    {source.id === 'netease' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(
                                opts.custom?.searchLimit ?? DEFAULT_NETEASE.searchLimit,
                              )}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_NETEASE.searchLimit,
                                  ),
                                })
                              }
                              aria-label="网易云音乐 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <div className="flex flex-col gap-1">
                          <span className="text-[11.5px] text-muted-foreground">
                            歌词格式优先级
                          </span>
                          {/* 保序多选：先勾选的序号小、优先级高；卡片高度不随选择数量变化 */}
                          <MultiSelect
                            ordered
                            options={[...NETEASE_LYRIC_FORMATS]}
                            value={selectedFormats}
                            // 至少保留一项，否则歌词将完全取不到
                            onChange={(next) =>
                              next.length > 0 &&
                              updateSourceCustom(source.id, { lyricFormats: next })
                            }
                            placeholder="至少选择一种格式"
                            aria-label="网易云音乐 歌词格式优先级"
                            className="h-7 min-h-7 items-center overflow-hidden bg-surface-high/40 py-0 text-[12px]"
                          />
                          <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                            先选的在前面，取第一个有内容的格式；悬停 +N 可查看全部已选
                          </span>
                        </div>
                      </div>
                    )}
                    {/* QQ 音乐自有配置：搜索结果数量 + 是否启用歌词 */}
                    {source.id === 'qq' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(qqSearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_QQ.searchLimit,
                                  ),
                                })
                              }
                              aria-label="QQ音乐 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <div className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              启用歌词功能
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              关闭后该源不参与歌词检索
                            </span>
                          </span>
                          <Switch
                            checked={qqLyricEnabled}
                            onCheckedChange={(checked) =>
                              updateSourceCustom(source.id, { lyricEnabled: checked })
                            }
                            aria-label="QQ音乐 启用歌词功能"
                          />
                        </div>
                      </div>
                    )}
                    {/* Spotify 自有配置：搜索结果数量 + 市场地区 */}
                    {source.id === 'spotify' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(spotifySearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_SPOTIFY.searchLimit,
                                  ),
                                })
                              }
                              aria-label="Spotify 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">市场地区</span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              两位地区代码，如 US / CN / JP
                            </span>
                          </span>
                          <Input
                            value={spotifyMarket}
                            maxLength={2}
                            onChange={(event) =>
                              updateSourceCustom(source.id, {
                                market: event.target.value.toUpperCase().replace(/[^A-Z]/g, ''),
                              })
                            }
                            aria-label="Spotify 市场地区"
                            className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-center text-[12px] tracking-wider uppercase"
                          />
                        </label>
                      </div>
                    )}
                    {/* MusicBrainz 自有配置：搜索结果数量 + User Agent + 请求间隔 */}
                    {source.id === 'musicbrainz' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(mbSearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_MUSICBRAINZ.searchLimit,
                                  ),
                                })
                              }
                              aria-label="MusicBrainz 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-[11.5px] text-muted-foreground">
                            User Agent 字符串
                          </span>
                          <Input
                            value={mbUserAgent}
                            placeholder={DEFAULT_MUSICBRAINZ.userAgent}
                            onChange={(event) =>
                              updateSourceCustom(source.id, { userAgent: event.target.value })
                            }
                            aria-label="MusicBrainz User Agent"
                            className="h-7 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-[12px]"
                          />
                          <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                            官方限流时会按 UA 联系，建议保留应用名与版本
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">请求间隔</span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              官方限速 1 次/秒，调小可能被限流
                            </span>
                          </span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={0}
                              max={10}
                              value={String(mbInterval)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  requestIntervalSec: clampNumber(
                                    event.target.value,
                                    0,
                                    10,
                                    DEFAULT_MUSICBRAINZ.requestIntervalSec,
                                  ),
                                })
                              }
                              aria-label="MusicBrainz 请求间隔"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">秒</span>
                          </span>
                        </label>
                      </div>
                    )}
                    {/* 咪咕音乐自有配置：搜索结果数量 + 请求超时 + 歌词开关 */}
                    {source.id === 'migu' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(miguSearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_MIGU.searchLimit,
                                  ),
                                })
                              }
                              aria-label="咪咕音乐 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              请求超时时间
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              仅作用于咪咕接口，留空回退上方匹配超时
                            </span>
                          </span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={60}
                              value={String(miguTimeout)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  requestTimeoutSec: clampNumber(
                                    event.target.value,
                                    1,
                                    60,
                                    DEFAULT_MIGU.requestTimeoutSec,
                                  ),
                                })
                              }
                              aria-label="咪咕音乐 请求超时时间"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">秒</span>
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              启用歌词功能
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              关闭后该源不参与歌词检索
                            </span>
                          </span>
                          <Switch
                            checked={miguLyricEnabled}
                            onCheckedChange={(checked) =>
                              updateSourceCustom(source.id, { lyricEnabled: checked })
                            }
                            aria-label="咪咕音乐 启用歌词功能"
                          />
                        </label>
                      </div>
                    )}
                    {/* 酷我音乐自有配置：搜索结果数量 + 歌词开关 */}
                    {source.id === 'kuwo' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(kuwoSearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_KUWO.searchLimit,
                                  ),
                                })
                              }
                              aria-label="酷我音乐 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              启用歌词功能
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              关闭后该源不参与歌词检索
                            </span>
                          </span>
                          <Switch
                            checked={kuwoLyricEnabled}
                            onCheckedChange={(checked) =>
                              updateSourceCustom(source.id, { lyricEnabled: checked })
                            }
                            aria-label="酷我音乐 启用歌词功能"
                          />
                        </label>
                      </div>
                    )}
                    {/* 酷狗音乐自有配置：搜索结果数量 + 歌词开关 */}
                    {source.id === 'kugou' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(kugouSearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_KUGOU.searchLimit,
                                  ),
                                })
                              }
                              aria-label="酷狗音乐 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              启用歌词功能
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              关闭后该源不参与歌词检索
                            </span>
                          </span>
                          <Switch
                            checked={kugouLyricEnabled}
                            onCheckedChange={(checked) =>
                              updateSourceCustom(source.id, { lyricEnabled: checked })
                            }
                            aria-label="酷狗音乐 启用歌词功能"
                          />
                        </label>
                      </div>
                    )}
                    {/* iTunes 自有配置：搜索数量 + Store 国家代码 + 媒体类型 */}
                    {source.id === 'itunes' && (
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-[11.5px] text-muted-foreground">搜索结果数量</span>
                          <span className="flex items-baseline gap-1">
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={String(itunesSearchLimit)}
                              onChange={(event) =>
                                updateSourceCustom(source.id, {
                                  searchLimit: clampNumber(
                                    event.target.value,
                                    1,
                                    50,
                                    DEFAULT_ITUNES.searchLimit,
                                  ),
                                })
                              }
                              aria-label="iTunes 搜索结果数量"
                              className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                            />
                            <span className="text-[10.5px] text-muted-foreground">条</span>
                          </span>
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              iTunes Store 国家代码
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              两位代码，不同地区曲库不同
                            </span>
                          </span>
                          <Input
                            value={itunesCountry}
                            maxLength={2}
                            onChange={(event) => {
                              // 只保留字母并转大写，避免拼出不存在的 Store 路径
                              const next = event.target.value
                                .replace(/[^A-Za-z]/g, '')
                                .toUpperCase()
                              updateSourceCustom(source.id, {
                                country: next || DEFAULT_ITUNES.country,
                              })
                            }}
                            aria-label="iTunes Store 国家代码"
                            className="h-7 w-14 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-center text-[12px] uppercase"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-3">
                          <span className="flex flex-col">
                            <span className="text-[11.5px] text-muted-foreground">
                              媒体类型过滤
                            </span>
                            <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                              仅匹配该类型，默认 music
                            </span>
                          </span>
                          <select
                            value={itunesMediaType}
                            onChange={(event) =>
                              updateSourceCustom(source.id, { mediaType: event.target.value })
                            }
                            aria-label="iTunes 媒体类型过滤"
                            className="h-7 cursor-pointer rounded-md border border-outline-variant/50 bg-surface-high/40 px-1.5 text-[12px] outline-none focus-visible:border-primary"
                          >
                            {ITUNES_MEDIA_TYPES.map((media) => (
                              <option key={media} value={media}>
                                {media}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                    {credRows.length > 0
                      ? credRows.map(({ field, optional }) => {
                          const meta = CRED_FIELD_META[field] ?? {
                            label: field,
                            placeholder: '',
                            type: 'text' as const,
                          }
                          const value =
                            (credentials[source.id]?.[field as keyof SourceCredentials] as
                              string | undefined) ?? ''
                          const filled = value.trim() !== ''
                          const isQqOptionalCookie =
                            source.id === 'qq' && field === 'cookie' && optional && !filled
                          return (
                            <label key={field} className="flex flex-col gap-1">
                              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                {meta.label}
                                <span
                                  className={cn(
                                    isQqOptionalCookie &&
                                      'rounded-full bg-primary-container/60 px-1.5 py-px text-[10px] font-medium text-on-primary-container',
                                    filled
                                      ? 'text-primary'
                                      : optional
                                        ? 'text-muted-foreground/80'
                                        : 'text-destructive',
                                  )}
                                >
                                  {filled ? '已填写' : optional ? '选填' : '必填'}
                                </span>
                              </span>
                              <Input
                                type={meta.type}
                                value={value}
                                onChange={(event) =>
                                  updateCredential(
                                    source.id,
                                    field as keyof SourceCredentials,
                                    event.target.value,
                                  )
                                }
                                placeholder={meta.placeholder}
                                aria-label={`${source.name} ${meta.label}`}
                                autoComplete="off"
                                className="h-8 rounded-lg border-outline-variant/50 bg-surface-high/40 font-mono text-[12px]"
                              />
                              {meta.help && (
                                <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                                  {meta.help}
                                </span>
                              )}
                            </label>
                          )
                        })
                      : // 免凭据且没有自有配置的源才提示「无需额外配置」
                        !CUSTOM_CONFIG_SOURCES.has(source.id) && (
                          <p className="text-[11.5px] text-muted-foreground">
                            公开接口，无需额外配置
                          </p>
                        )}
                  </div>

                  {result && (
                    <p
                      className={cn(
                        'mt-3 rounded-lg px-2.5 py-1.5 text-[11px] leading-4',
                        result.ok
                          ? 'bg-primary/8 text-foreground/80'
                          : 'bg-destructive/8 text-destructive',
                      )}
                    >
                      {result.ok
                        ? `可用：命中 ${result.count} 条 · ${result.elapsedMs}ms${
                            result.sample
                              ? ` · 「${result.sample.title}」${result.sample.artist ? ` / ${result.sample.artist}` : ''}`
                              : ''
                          }`
                        : result.reason === 'missing-credentials'
                          ? `配置不完整：缺少 ${(result.missing ?? []).join('、')}`
                          : `不可用：${result.message ?? '无返回结果'}`}
                    </p>
                  )}
                </div>
              )
            })}

            {/* 声纹识别：与检索源同规格卡片 */}
            {(() => {
              const opts = sourceOptions.voiceprint ?? {}
              const ready = acoustidKey.trim() !== ''
              return (
                <div className="flex flex-col rounded-2xl border border-outline-variant/50 bg-surface-lowest p-4 elevation-1">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-[13.5px] font-medium">声纹识别</p>
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-[1px] text-[10px] leading-4',
                            ready
                              ? 'bg-primary/12 text-primary'
                              : 'bg-destructive/12 text-destructive',
                          )}
                        >
                          {ready ? '已配置' : '待配置'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                        指纹匹配歌词与封面；AcoustID 反查歌名、歌手与专辑
                      </p>
                    </div>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={acoustidTesting || !ready}
                          onClick={() => void runAcoustIdTest()}
                          className="h-7 shrink-0 px-2.5 text-[11.5px]"
                        >
                          {acoustidTesting ? '测试中…' : '测试'}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        {ready ? '用当前密钥真实请求一次 AcoustID' : '请先填写 AcoustID API 密钥'}
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <dl className="mt-3 flex flex-col gap-2 border-t border-outline-variant/35 pt-3">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[11.5px] text-muted-foreground">匹配超时</dt>
                      <dd className="flex items-baseline gap-1">
                        <Input
                          type="number"
                          min={1}
                          max={300}
                          value={String(opts.timeoutSec ?? general.scrapeTimeout)}
                          onChange={(event) =>
                            updateSourceOption(
                              'voiceprint',
                              'timeoutSec',
                              clampNumber(event.target.value, 1, 300, general.scrapeTimeout),
                            )
                          }
                          aria-label="声纹识别 匹配超时（秒）"
                          className="h-7 w-16 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                        />
                        <span className="text-[10.5px] text-muted-foreground">秒</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[11.5px] text-muted-foreground">重试次数</dt>
                      <dd className="flex items-baseline gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={5}
                          value={String(opts.retries ?? DEFAULT_SOURCE_OPTIONS.retries)}
                          onChange={(event) =>
                            updateSourceOption(
                              'voiceprint',
                              'retries',
                              clampNumber(event.target.value, 0, 5, DEFAULT_SOURCE_OPTIONS.retries),
                            )
                          }
                          aria-label="声纹识别 重试次数"
                          className="h-7 w-12 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                        />
                        <span className="text-[10.5px] text-muted-foreground">次</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-[11.5px] text-muted-foreground">缓存结果</dt>
                      <dd>
                        <Switch
                          checked={opts.cache ?? DEFAULT_SOURCE_OPTIONS.cache}
                          onCheckedChange={(checked) =>
                            updateSourceOption('voiceprint', 'cache', checked)
                          }
                          aria-label="声纹识别 缓存结果"
                        />
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-3 flex flex-col gap-2 border-t border-outline-variant/35 pt-3">
                    <span className="flex items-center gap-1 text-[11px] font-medium text-foreground/75">
                      <Fingerprint className="size-3" aria-hidden />
                      该源配置
                    </span>
                    <label className="flex items-center justify-between gap-3">
                      <span className="flex flex-col">
                        <span className="flex items-center gap-1 text-[11.5px] text-muted-foreground">
                          AcoustID API 密钥
                          <span
                            className={acoustidKey.trim() ? 'text-primary' : 'text-destructive'}
                          >
                            {acoustidKey.trim() ? '已填写' : '必填'}
                          </span>
                        </span>
                        <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                          用指纹反查歌名、歌手与专辑；在{' '}
                          <ExtLink href="https://acoustid.org/my-applications">
                            acoustid.org
                          </ExtLink>{' '}
                          注册应用后获取
                        </span>
                      </span>
                      <Input
                        id="acoustid-key"
                        type="password"
                        value={acoustidKey}
                        onChange={(event) => updateAcoustIdKey(event.target.value)}
                        placeholder="请输入内容"
                        aria-label="声纹识别 AcoustID API 密钥"
                        autoComplete="off"
                        className="h-7 w-[150px] rounded-md border-outline-variant/50 bg-surface-high/40 font-mono text-[12px]"
                      />
                    </label>
                    {acoustidResult && (
                      <p
                        className={cn(
                          'rounded-lg px-2.5 py-1.5 text-[11px] leading-4',
                          acoustidResult.ok
                            ? 'bg-primary/8 text-foreground/80'
                            : 'bg-destructive/8 text-destructive',
                        )}
                      >
                        {acoustidResult.ok
                          ? `可用：${acoustidResult.message ?? 'API 密钥有效'}${
                              acoustidResult.elapsedMs !== undefined
                                ? ` · ${acoustidResult.elapsedMs}ms`
                                : ''
                            }`
                          : `不可用：${acoustidResult.message ?? '无返回结果'}`}
                      </p>
                    )}
                    <label className="flex items-center justify-between gap-3">
                      <span className="flex flex-col">
                        <span className="text-[11.5px] text-muted-foreground">匹配置信度阈值</span>
                        <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                          低于该值不回写，避免写错元数据
                        </span>
                      </span>
                      <Input
                        type="number"
                        min={0}
                        max={1}
                        step={0.05}
                        value={String(voiceprint?.threshold ?? DEFAULT_VOICEPRINT.threshold)}
                        onChange={(event) => {
                          const parsed = Number(event.target.value)
                          updateVoiceprint(
                            'threshold',
                            Number.isFinite(parsed)
                              ? Math.min(1, Math.max(0, Math.round(parsed * 100) / 100))
                              : DEFAULT_VOICEPRINT.threshold,
                          )
                        }}
                        aria-label="声纹识别 匹配置信度阈值"
                        className="h-7 w-16 rounded-md border-outline-variant/50 bg-surface-high/40 px-1.5 text-right text-[12px] tabular-nums"
                      />
                    </label>
                  </div>
                </div>
              )
            })()}
          </div>
        </section>

        {/* 通用 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle icon={Settings2} title="通用" hint="影响新建任务默认值与日志、检索行为" />
          <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest px-4 py-1 elevation-1">
            <SettingsFields
              fields={GENERAL_SETTINGS}
              value={general as unknown as Record<string, SettingValue>}
              onChange={updateGeneral}
            />
          </div>
        </section>

        {/* 文件变更后的宿主扫描 / 延迟删源 */}
        {apiMode === 'host' && (remote?.librarySync?.length ?? 0) > 0 && (
          <section className="flex flex-col gap-2.5">
            <SectionTitle
              icon={RefreshCw}
              title="曲库同步待处理"
              hint="扫描受理不等于数据库已更新；源文件只会在新路径确认入库后删除"
            />
            <div className="flex flex-col gap-2">
              {remote?.librarySync?.map((batch) => (
                <div
                  key={batch.id}
                  className="rounded-2xl border border-outline-variant/50 bg-surface-lowest p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] font-medium text-foreground">{batch.message}</p>
                      <p className="mt-1 break-all text-[11px] text-muted-foreground">
                        {batch.directories.join('、') || '整个音乐库'}
                        {(batch.deferredDeletes?.length ?? 0) > 0
                          ? ` · ${batch.deferredDeletes?.length} 个旧文件等待确认后删除`
                          : ''}
                      </p>
                      {batch.lastError && (
                        <p className="mt-1 break-all text-[11px] text-error">{batch.lastError}</p>
                      )}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={retryingSyncId === batch.id}
                      onClick={async () => {
                        setRetryingSyncId(batch.id)
                        try {
                          const next = await retryLibrarySyncApi(batch.id)
                          setRemote((current) =>
                            current
                              ? {
                                  ...current,
                                  librarySync: (current.librarySync ?? [])
                                    .filter((item) => item.id !== next.id)
                                    .concat(next.status === 'done' ? [] : [next]),
                                }
                              : current,
                          )
                          toast.success(
                            next.status === 'error' ? '同步仍失败，请查看原因' : '已重新请求同步',
                            { description: next.message },
                          )
                        } catch (err) {
                          toast.error('重试失败', {
                            description: err instanceof Error ? err.message : String(err),
                          })
                        } finally {
                          setRetryingSyncId(null)
                        }
                      }}
                    >
                      <RefreshCw
                        className={cn('h-3.5 w-3.5', retryingSyncId === batch.id && 'animate-spin')}
                      />
                      立即重试
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 关于 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle icon={Info} title="关于" hint="插件与宿主服务的版本信息" />
          <div className="overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1">
            <VersionRow
              icon={Disc3}
              label="插件版本"
              value={remote?.pluginVersion ?? '读取中…'}
              hint="曲库整理 · library-organizer"
              last={false}
            />
            <VersionRow
              icon={Server}
              label="服务端版本"
              value={remote?.serverVersion ?? '读取中…'}
              hint="Songloft 宿主服务（插件要求 ≥ 1.3.0）"
              last={false}
            />
            <VersionRow
              icon={Clapperboard}
              label="FFmpeg 版本"
              value={remote?.ffmpegVersion ?? '读取中…'}
              hint="宿主机音视频工具，用于格式转换与 CUE 切割（songloft.command 检测）"
              last
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 px-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled
                  title="插件清单未配置 updateUrl，暂不支持在线检查"
                >
                  检查插件更新
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">未配置更新源（plugin.json updateUrl 为空）</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    try {
                      const data = await fetchBootstrap()
                      setRemote(data)
                      toast.success('服务连接正常', {
                        description: `Songloft ${data.serverVersion ?? '—'}`,
                      })
                    } catch (err) {
                      toast.error('服务连接失败', {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }
                  }}
                >
                  检查服务状态
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">探测宿主服务可达性</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    try {
                      const data = await fetchBootstrap()
                      setRemote(data)
                      if (data.ffmpegVersion) {
                        toast.success('FFmpeg 可用', { description: data.ffmpegVersion })
                      } else {
                        toast.error('未检测到 FFmpeg', {
                          description: '格式转换、CUE 切割与响度归一化将无法执行',
                        })
                      }
                    } catch (err) {
                      toast.error('FFmpeg 检测失败', {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }
                  }}
                >
                  检测 FFmpeg
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">在宿主机上重新探测 FFmpeg 是否可用</TooltipContent>
            </Tooltip>
          </div>
        </section>
      </div>
    </div>
  )
}

const SOURCE_HINTS: Record<string, string> = {
  qq: '曲名、歌手、专辑与封面，中文曲目覆盖广；免登录可用，Cookie 选填',
  netease: '元数据与歌词齐全，支持按专辑整体匹配',
  kugou: 'KRC 歌词与封面资源丰富，免配置直接可用',
  kuwo: '华语老歌与影视原声补充源，免配置直接可用',
  migu: '中国移动曲库，港澳台曲目较全，免配置直接可用',
  itunes: 'Apple 音乐库，欧美与日韩曲目标签规范',
  spotify: '国际曲库，艺人与专辑结构最规范；需配置 OAuth 应用凭据',
  musicbrainz: '开源音乐百科，适合古典与小众发行版',
}

/** 曲库统计（轻量聚合）：只在拿到后端结果时展示，未加载/失败均为空 */
function buildStats(remoteStats: LibraryStatsSummary | null) {
  if (!remoteStats) return null
  const totalGb = remoteStats.totalSizeBytes / 1024 / 1024 / 1024
  return {
    trackCount: remoteStats.trackCount,
    albumCount: remoteStats.albumCount,
    artistCount: remoteStats.artistCount,
    formatBreakdown: Object.entries(remoteStats.formatCounts).sort((a, b) => b[1] - a[1]),
    totalSizeBytes: remoteStats.totalSizeBytes,
    totalSize:
      remoteStats.totalSizeBytes > 0
        ? `${totalGb >= 1 ? totalGb.toFixed(2) : (totalGb * 1024).toFixed(0)}${totalGb >= 1 ? ' GB' : ' MB'}`
        : '--',
    musicPath: remoteStats.musicPath,
  }
}

function SectionTitle({
  icon: Icon,
  title,
  hint,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  title: string
  hint: string
}) {
  return (
    <div className="flex items-baseline gap-2 px-1">
      <h2 className="flex items-center gap-1.5 text-[14px] font-medium">
        <Icon className="size-4 text-primary" strokeWidth={1.9} />
        {title}
      </h2>
      <span className="text-[11px] text-muted-foreground">{hint}</span>
    </div>
  )
}

function StatCard({
  icon: Icon,
  label,
  value,
  unit,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  label: string
  value: string
  unit: string
}) {
  return (
    <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest p-4 elevation-1">
      <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <Icon className="size-3.5" strokeWidth={1.9} />
        {label}
      </p>
      <p className="mt-1.5 text-[20px] leading-7 font-medium tabular-nums">
        {value}
        {unit && (
          <span className="ml-1 text-[11.5px] font-normal text-muted-foreground">{unit}</span>
        )}
      </p>
    </div>
  )
}

function VersionRow({
  icon: Icon,
  label,
  value,
  hint,
  last,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  label: string
  value: string
  hint: string
  last: boolean
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-state-hover',
        !last && 'border-b border-outline-variant/35',
      )}
    >
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[13.5px] font-medium">
          <Icon className="size-4 text-muted-foreground" strokeWidth={1.9} />
          {label}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p>
      </div>
      <span className="rounded-full bg-secondary px-3 py-1 font-mono text-[12px] text-secondary-foreground tabular-nums">
        {/* 服务端版本自带 v 前缀（/api/v1/version 返回 v2.13.15），避免拼成 vv2.x */}
        {value === '读取中…' || value.startsWith('v') ? value : `v${value}`}
      </span>
    </div>
  )
}
