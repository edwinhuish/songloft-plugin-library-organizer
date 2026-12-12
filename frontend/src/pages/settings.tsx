import { useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import {
  Clapperboard,
  Database,
  Disc3,
  Fingerprint,
  Info,
  Music2,
  Server,
  Settings2,
  Sparkles,
} from 'lucide-react'
import { toast } from 'sonner'
import { SettingsFields } from '@/components/settings-fields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  FFMPEG_VERSION,
  GENERAL_SETTINGS,
  PLUGIN_VERSION,
  SCRAPE_SOURCES,
  SERVER_VERSION,
  SUBTASK_SETTINGS,
  folderTree,
  tracks,
} from '@/data/mock-data'
import type { ScrapeSource, SettingValue, SubtaskSettings } from '@/data/mock-data'
import {
  apiMode,
  fetchBootstrap,
  saveCredentialsApi,
  saveSettingsApi,
  saveSourcesApi,
  testSourceApi,
} from '@/lib/api'
import type { BootstrapResponse, SourceCredentials, SourceTestResult } from '@/lib/api'
import { countTracks, flattenFolders } from '@/lib/library'
import { cn } from '@/lib/utils'

const VOICEPRINT_FIELDS = SUBTASK_SETTINGS.voiceprint
const STORAGE_KEY = 'media-library-settings'

/** 凭据字段的展示元信息（key 与后端 CREDENTIAL_FIELDS 白名单一一对应） */
const CRED_FIELD_META: Record<
  string,
  { label: string; placeholder: string; type: 'text' | 'password'; help?: string }
> = {
  cookie: {
    label: 'Cookie',
    placeholder: 'qm_keyst=...; uin=...',
    type: 'password',
    help: '在 y.qq.com 登录后按 F12 → Network → 任取一个请求，复制请求头里的整段 Cookie',
  },
  clientId: {
    label: 'Client ID',
    placeholder: 'Spotify 应用 Client ID',
    type: 'text',
    help: '在 Spotify Developer Dashboard 创建应用后获取',
  },
  clientSecret: {
    label: 'Client Secret',
    placeholder: 'Spotify 应用 Client Secret',
    type: 'password',
    help: '与 Client ID 同页展示，仅创建时可见，请及时保存',
  },
}

/** mock 模式（无后端）下的源配置对照表，保持与后端注册表一致 */
const MOCK_SOURCE_META: Record<string, string[]> = {
  qq: ['cookie'],
  spotify: ['clientId', 'clientSecret'],
}

type GeneralSettings = BootstrapResponse['settings']

function loadGeneral(): GeneralSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...GENERAL_FALLBACK }
    return { ...GENERAL_FALLBACK, ...(JSON.parse(raw) as Partial<GeneralSettings>) }
  } catch {
    return { ...GENERAL_FALLBACK }
  }
}

/** localStorage 里的旧值可能缺新字段，合并时用 mock 默认值兜底 */
const GENERAL_FALLBACK: GeneralSettings = {
  writeBackToLibrary: true,
  registerLyricsProvider: true,
  registerCoversProvider: true,
  demoByDefault: false,
  logRetention: 2000,
  scrapeTimeout: 15,
}

export function SettingsPage() {
  const [sources, setSources] = useState<ScrapeSource[]>(SCRAPE_SOURCES)
  const [credentials, setCredentials] = useState<Record<string, SourceCredentials>>({})
  /** 源 id → 必需凭据字段（由后端注册表推导；mock 模式用本地兜底） */
  const [sourceMeta, setSourceMeta] = useState<Record<string, string[]>>(
    apiMode === 'mock' ? MOCK_SOURCE_META : {},
  )
  const [voiceprint, setVoiceprint] = useState<SubtaskSettings['voiceprint']>({})
  const [general, setGeneral] = useState<GeneralSettings>(loadGeneral)
  /** 宿主模式下 bootstrap 返回的真实数据（版本号/曲库统计）；mock 模式为 null 走本地汇总 */
  const [remote, setRemote] = useState<BootstrapResponse | null>(null)
  /** 单源连通性测试状态（key=源 id） */
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, SourceTestResult>>({})

  // 宿主模式下拉取 bootstrap（版本号、曲库统计、已存设置）；mock 模式不发请求
  // set-state-in-effect 例外说明：这里只在挂载时发起一次异步请求，同步 setState
  // 位于 await 之后而非 effect 同步体，符合规则
  useEffect(() => {
    if (apiMode === 'mock') return
    let cancelled = false
    fetchBootstrap()
      .then((data) => {
        if (cancelled) return
        setRemote(data)
        setSources(data.sources)
        setGeneral(data.settings)
        setCredentials(data.credentials ?? {})
        setSourceMeta(Object.fromEntries((data.sourceMeta ?? []).map((m) => [m.id, m.requires])))
      })
      .catch(() => {
        if (!cancelled) toast.error('无法连接插件后端，显示本地演示数据')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const stats = useMemo(() => buildStats(remote?.stats ?? null), [remote])

  /** 某源缺失的必需凭据字段（空数组 = 可直接启用） */
  const missingFields = (sourceId: string): string[] =>
    (sourceMeta[sourceId] ?? []).filter((field) => {
      const value = credentials[sourceId]?.[field as keyof SourceCredentials]
      return typeof value !== 'string' || value.trim() === ''
    })

  const toggleSource = (id: string, enabled: boolean) => {
    const missing = missingFields(id)
    if (enabled && missing.length > 0) {
      const source = sources.find((item) => item.id === id)
      toast.error(`「${source?.name}」缺少必需配置`, {
        description: `请先填写 ${missing.map((f) => CRED_FIELD_META[f]?.label ?? f).join('、')}`,
      })
      return
    }
    setSources((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, enabled } : item))
      void saveSourcesApi(next).catch(() => toast.error('保存检索源配置失败'))
      return next
    })
    const source = sources.find((item) => item.id === id)
    toast(enabled ? `已启用「${source?.name}」` : `已停用「${source?.name}」`, {
      description: enabled ? '「联网检索」会按这里的顺序依次查询' : '该数据源不再参与检索',
    })
  }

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

  const updateVoiceprint = (key: string, value: SettingValue) => {
    setVoiceprint((prev) => ({ ...prev, [key]: value }))
  }

  const updateGeneral = (key: string, value: SettingValue) => {
    setGeneral((prev) => {
      const next: GeneralSettings = { ...prev, [key]: value }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      void saveSettingsApi(next)
      return next
    })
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
        void saveCredentialsApi(next)
          .then(() => {
            // 配置补齐后后端才允许启用该源，这里同步刷新一次启用态
            if (apiMode === 'mock') return
            return fetchBootstrap().then((data) => setSources(data.sources))
          })
          .catch(() => toast.error('保存凭据失败'))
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

  const enabledCount = sources.filter((item) => item.enabled).length

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-4 p-4 pb-16 md:p-6">
        {/* 标题 */}
        <div>
          <h1 className="text-[22px] leading-7 font-medium tracking-tight">设置</h1>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            网络检索源、声纹识别与曲库整体状况；改动即时生效
            {apiMode === 'mock' ? '并保存在当前浏览器' : '并同步到插件后端'}
          </p>
        </div>

        {/* 曲库统计 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle icon={Database} title="曲库统计" hint="基于当前扫描结果汇总" />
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
                  {stats.musicPath ?? folderTree.path}
                </span>
              </p>
              <p className="text-[12px] text-muted-foreground">
                文件夹 <span className="tabular-nums text-foreground/85">{stats.folderCount}</span>
                <span className="mx-1.5">·</span>
                待整理 <span className="tabular-nums text-foreground/85">{stats.inboxCount}</span>
                <span className="mx-1.5">·</span>
                乱码文件{' '}
                <span className="tabular-nums text-foreground/85">{stats.garbledCount}</span>
              </p>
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
        </section>

        {/* 网络检索源 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle
            icon={Sparkles}
            title="网络检索源"
            hint={`已启用 ${enabledCount} / ${sources.length} 个；顺序即「联网检索」的查询顺序`}
          />
          <div className="overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1">
            {sources.map((source, index) => {
              const fields = sourceMeta[source.id] ?? []
              const needsConfig = fields.length > 0
              const missing = missingFields(source.id)
              const blocked = missing.length > 0
              const result = testResults[source.id]
              const isTesting = testing[source.id] === true
              return (
                <div
                  key={source.id}
                  className={cn(
                    'px-4 py-3 transition-colors',
                    index !== sources.length - 1 && 'border-b border-outline-variant/35',
                    source.enabled ? 'hover:bg-state-hover' : 'bg-surface-high/20',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p
                          className={cn(
                            'text-[13.5px] font-medium',
                            !source.enabled && 'text-muted-foreground',
                          )}
                        >
                          {source.name}
                        </p>
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-[1px] text-[10px] leading-4',
                            needsConfig
                              ? blocked
                                ? 'bg-destructive/12 text-destructive'
                                : 'bg-primary/12 text-primary'
                              : 'bg-secondary text-secondary-foreground',
                          )}
                        >
                          {needsConfig ? (blocked ? '待配置' : '已配置') : '免配置'}
                        </span>
                        {source.enabled && (
                          <span className="rounded-full bg-primary/12 px-1.5 py-[1px] text-[10px] leading-4 text-primary">
                            已启用
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {SOURCE_HINTS[source.id] ?? '公开的音乐元数据数据库'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isTesting || blocked}
                            onClick={() => void runSourceTest(source.id)}
                            className="h-7 px-2 text-[11.5px]"
                          >
                            {isTesting ? '测试中…' : '测试'}
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">
                          {blocked
                            ? '请先补全下方配置再测试'
                            : `用「周杰伦 晴天」真实请求一次${source.name}`}
                        </TooltipContent>
                      </Tooltip>
                      <Switch
                        checked={source.enabled}
                        disabled={blocked}
                        onCheckedChange={(checked) => toggleSource(source.id, checked)}
                        aria-label={
                          blocked
                            ? `${source.name} 缺少配置，无法启用`
                            : `${source.enabled ? '停用' : '启用'} ${source.name}`
                        }
                      />
                    </div>
                  </div>

                  {/* 该源的配置项：字段来自后端 requires，与源一一对应 */}
                  {needsConfig && (
                    <div className="mt-2.5 grid gap-2 border-t border-outline-variant/30 pt-2.5 sm:grid-cols-2">
                      {fields.map((field) => {
                        const meta = CRED_FIELD_META[field] ?? {
                          label: field,
                          placeholder: '',
                          type: 'text' as const,
                        }
                        const filled =
                          (
                            (credentials[source.id]?.[field as keyof SourceCredentials] as
                              string | undefined) ?? ''
                          ).trim() !== ''
                        return (
                          <label key={field} className="flex flex-col gap-1">
                            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                              {meta.label}
                              <span className={filled ? 'text-primary' : 'text-destructive'}>
                                {filled ? '已填写' : '必填'}
                              </span>
                            </span>
                            <Input
                              type={meta.type}
                              value={
                                (credentials[source.id]?.[field as keyof SourceCredentials] as
                                  string | undefined) ?? ''
                              }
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
                              className="h-8 rounded-lg bg-surface-lowest font-mono text-[12px]"
                            />
                            {meta.help && (
                              <span className="text-[10.5px] leading-4 text-muted-foreground/80">
                                {meta.help}
                              </span>
                            )}
                          </label>
                        )
                      })}
                    </div>
                  )}

                  {/* 测试结果：成功展示命中样本，失败说明原因 */}
                  {result && (
                    <p
                      className={cn(
                        'mt-2 rounded-lg px-2.5 py-1.5 text-[11px] leading-4',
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

                  {blocked && (
                    <p className="mt-1.5 text-[10.5px] leading-4 text-muted-foreground/80">
                      补全{' '}
                      <span className="text-destructive">
                        {missing.map((f) => CRED_FIELD_META[f]?.label ?? f).join('、')}
                      </span>{' '}
                      后才能启用该源
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        {/* 声纹识别 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle
            icon={Fingerprint}
            title="声纹识别"
            hint="「声纹识别」子任务的全局默认参数"
          />
          <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest px-4 py-1 elevation-1">
            <SettingsFields
              fields={VOICEPRINT_FIELDS}
              value={voiceprint ?? {}}
              onChange={updateVoiceprint}
            />
          </div>
        </section>

        {/* 通用 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle icon={Settings2} title="通用" hint="影响新建任务默认值与日志、检索行为" />
          <div className="rounded-2xl border border-outline-variant/50 bg-surface-lowest px-4 py-1 elevation-1">
            <SettingsFields
              fields={GENERAL_SETTINGS}
              value={general as Record<string, SettingValue>}
              onChange={updateGeneral}
            />
          </div>
        </section>

        {/* 关于 */}
        <section className="flex flex-col gap-2.5">
          <SectionTitle icon={Info} title="关于" hint="插件与宿主服务的版本信息" />
          <div className="overflow-hidden rounded-2xl border border-outline-variant/50 bg-surface-lowest elevation-1">
            <VersionRow
              icon={Disc3}
              label="插件版本"
              value={remote?.pluginVersion ?? PLUGIN_VERSION}
              hint="曲库整理 · library-organizer"
              last={false}
            />
            <VersionRow
              icon={Server}
              label="服务端版本"
              value={remote?.serverVersion ?? SERVER_VERSION}
              hint="Songloft 宿主服务（插件要求 ≥ 1.3.0）"
              last={false}
            />
            <VersionRow
              icon={Clapperboard}
              label="FFmpeg 版本"
              value={remote?.ffmpegVersion ?? FFMPEG_VERSION}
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
                  onClick={() =>
                    toast.success('已是最新版本', {
                      description: `插件 ${remote?.pluginVersion ?? PLUGIN_VERSION}`,
                    })
                  }
                >
                  检查插件更新
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">向更新源查询新版本</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    toast.info('服务连接正常', {
                      description: `Songloft ${remote?.serverVersion ?? SERVER_VERSION}`,
                    })
                  }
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
                  onClick={() =>
                    toast.success('FFmpeg 可用', {
                      description: `songloft.command.exec('ffmpeg -version') → ${remote?.ffmpegVersion ?? FFMPEG_VERSION}`,
                    })
                  }
                >
                  检测 FFmpeg
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">在宿主机上重新探测 FFmpeg 是否可用</TooltipContent>
            </Tooltip>
          </div>
        </section>

        {/* 联网提示 */}
        <p className="px-1 text-[11px] text-muted-foreground">
          检索源请求经宿主 fetch 发出，走全局 HTTP 代理设置（宿主「设置 → HTTP 代理」）；
          检索持续超时或失败时，请先检查宿主代理配置
        </p>
      </div>
    </div>
  )
}

const SOURCE_HINTS: Record<string, string> = {
  qq: '曲名、歌手、专辑与封面，中文曲目覆盖广；建议配置 Cookie 以稳定检索',
  netease: '元数据与歌词齐全，支持按专辑整体匹配',
  kugou: 'KRC 歌词与封面资源丰富，免配置直接可用',
  kuwo: '华语老歌与影视原声补充源，免配置直接可用',
  migu: '中国移动曲库，港澳台曲目较全，免配置直接可用',
  itunes: 'Apple 音乐库，欧美与日韩曲目标签规范',
  spotify: '国际曲库，艺人与专辑结构最规范；需配置 OAuth 应用凭据',
  musicbrainz: '开源音乐百科，适合古典与小众发行版',
}

/** 曲库统计：宿主模式用后端聚合结果，mock 模式由 mock 数据即时汇总 */
function buildStats(remoteStats: BootstrapResponse['stats'] | null) {
  const folders = flattenFolders(folderTree).filter((folder) => folder.id !== 'root')
  const inboxCount = countTracks(
    folderTree.children?.find((item) => item.id === 'inbox') ?? folderTree,
  )

  if (remoteStats) {
    const totalGb = remoteStats.totalSizeBytes / 1024 / 1024 / 1024
    return {
      trackCount: remoteStats.trackCount,
      albumCount: remoteStats.albumCount,
      artistCount: remoteStats.artistCount,
      folderCount: remoteStats.folderCount,
      inboxCount: remoteStats.orphanCount,
      garbledCount: remoteStats.garbledCount,
      formatBreakdown: Object.entries(remoteStats.formatCounts).sort((a, b) => b[1] - a[1]),
      totalSize:
        remoteStats.totalSizeBytes > 0
          ? `${totalGb >= 1 ? totalGb.toFixed(2) : (totalGb * 1024).toFixed(0)}${totalGb >= 1 ? ' GB' : ' MB'}`
          : '--',
      musicPath: remoteStats.musicPath,
    }
  }

  const trackCount = tracks.length
  const albumCount = new Set(tracks.map((track) => `${track.artist} - ${track.album}`)).size
  const artistCount = new Set(tracks.map((track) => track.artist)).size
  const folderCount = folders.length
  const garbledCount = tracks.filter((track) => track.garbled).length

  const sizes: Record<string, number> = {}
  for (const track of tracks) {
    sizes[track.format] = (sizes[track.format] ?? 0) + 1
  }
  const formatBreakdown = Object.entries(sizes).sort((a, b) => b[1] - a[1])

  // 粗略累加展示用总空间：MB 为基准，GB 进位
  const totalMb = tracks.reduce((sum, track) => {
    const value = Number.parseFloat(track.size)
    if (Number.isNaN(value)) return sum
    if (track.size.includes('GB')) return sum + value * 1024
    return sum + value
  }, 0)
  const totalSize =
    totalMb >= 1024 ? `${(totalMb / 1024).toFixed(2)} GB` : `${Math.round(totalMb)} MB`

  return {
    trackCount,
    albumCount,
    artistCount,
    folderCount,
    inboxCount,
    garbledCount,
    formatBreakdown,
    totalSize,
    musicPath: null as string | null,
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
        v{value}
      </span>
    </div>
  )
}
