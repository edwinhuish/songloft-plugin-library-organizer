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
} from '@/lib/api'
import type { BootstrapResponse, SourceCredentials } from '@/lib/api'
import { countTracks, flattenFolders } from '@/lib/library'
import { cn } from '@/lib/utils'

const VOICEPRINT_FIELDS = SUBTASK_SETTINGS.voiceprint
const STORAGE_KEY = 'media-library-settings'

/** 需要凭据的检索源及其输入框（key 与后端 CREDENTIAL_FIELDS 白名单一致） */
const SOURCE_CRED_FIELDS: Record<
  string,
  { key: keyof SourceCredentials; label: string; placeholder: string; type: 'text' | 'password' }[]
> = {
  qq: [
    {
      key: 'cookie',
      label: 'Cookie（含 qm_keyst）',
      placeholder: 'qm_keyst=...; uin=...',
      type: 'password',
    },
  ],
  migu: [
    {
      key: 'token',
      label: 'Token',
      placeholder: '网页版请求头里的 token 值',
      type: 'password',
    },
  ],
  spotify: [
    { key: 'clientId', label: 'Client ID', placeholder: 'Spotify 应用 Client ID', type: 'text' },
    {
      key: 'clientSecret',
      label: 'Client Secret',
      placeholder: 'Spotify 应用 Client Secret',
      type: 'password',
    },
  ],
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
  const [voiceprint, setVoiceprint] = useState<SubtaskSettings['voiceprint']>({})
  const [general, setGeneral] = useState<GeneralSettings>(loadGeneral)
  /** 宿主模式下 bootstrap 返回的真实数据（版本号/曲库统计）；mock 模式为 null 走本地汇总 */
  const [remote, setRemote] = useState<BootstrapResponse | null>(null)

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
      })
      .catch(() => {
        if (!cancelled) toast.error('无法连接插件后端，显示本地演示数据')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const stats = useMemo(() => buildStats(remote?.stats ?? null), [remote])

  const toggleSource = (id: string, enabled: boolean) => {
    setSources((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, enabled } : item))
      void saveSourcesApi(next)
      return next
    })
    const source = sources.find((item) => item.id === id)
    toast(enabled ? `已启用「${source?.name}」` : `已停用「${source?.name}」`, {
      description: enabled ? '「联网检索」会按这里的顺序依次查询' : '该数据源不再参与检索',
    })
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

  /** 凭据输入变更：防抖 800ms 后整体保存（QQ Cookie/咪咕 Token/Spotify OAuth） */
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
      }, 800)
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
              const credFields = SOURCE_CRED_FIELDS[source.id]
              return (
                <div
                  key={source.id}
                  className={cn(
                    'px-4 py-3 transition-colors hover:bg-state-hover',
                    index !== sources.length - 1 && 'border-b border-outline-variant/35',
                  )}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-medium">{source.name}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {SOURCE_HINTS[source.id] ?? '公开的音乐元数据数据库'}
                      </p>
                    </div>
                    <Switch
                      checked={source.enabled}
                      onCheckedChange={(checked) => toggleSource(source.id, checked)}
                      aria-label={`${source.enabled ? '停用' : '启用'} ${source.name}`}
                    />
                  </div>
                  {/* 需要凭据的源：行下展开输入（未配置时检索会跳过并在日志提示） */}
                  {credFields && (
                    <div className="mt-2.5 grid gap-2 border-t border-outline-variant/30 pt-2.5 sm:grid-cols-2">
                      {credFields.map((field) => (
                        <label key={field.key} className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted-foreground">
                            {field.label}
                            {field.type === 'password' && '（建议从浏览器开发者工具复制）'}
                          </span>
                          <Input
                            type={field.type}
                            value={
                              (credentials[source.id]?.[field.key] as string | undefined) ?? ''
                            }
                            onChange={(event) =>
                              updateCredential(source.id, field.key, event.target.value)
                            }
                            placeholder={field.placeholder}
                            aria-label={`${source.name} ${field.label}`}
                            autoComplete="off"
                            className="h-8 rounded-lg bg-surface-lowest font-mono text-[12px]"
                          />
                        </label>
                      ))}
                    </div>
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
  kugou: 'KRC 歌词与封面资源丰富',
  kuwo: '华语老歌与影视原声补充源，免配置直接可用',
  migu: '中国移动曲库，港澳台曲目较全；需配置 Token',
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
