import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import type { Track } from '@/data/library'
import {
  fetchLyricApi,
  coverSrcUrl,
  saveLyricApi,
  fetchSongMetaApi,
  saveSongMetaApi,
  songDownloadUrl,
} from '@/lib/api'
import type { SongMeta, TrackMetaPatch } from '@/lib/api'
import { cn } from '@/lib/utils'

/** 进出场动画时长（与面板上的 duration-200 保持一致，超时后卸载） */
const TRANSITION_MS = 200
/** 触发关闭的最小拖拽距离占视口宽度比例 */
const CLOSE_RATIO = 0.35
/** 快速轻扫也能关闭的速度阈值（px/ms） */
const FLICK_VELOCITY = 0.45
/** 起手判定为横向手势的位移阈值（px） */
const AXIS_THRESHOLD = 8

/** 分类信息单选项 */
const GENRE_OPTIONS = [
  '流行',
  '摇滚',
  '说唱',
  '民谣',
  '电子',
  '爵士',
  '纯音乐',
  '金属',
  '古典',
  '独立',
  'Blues',
]
const LANGUAGE_OPTIONS = ['中文', '英文', '日文', '韩文', '法文', '泰文', '未知']
const ALBUM_TYPE_OPTIONS = ['普通', 'EP', '合集', '现场', '混音', '原声', '演示', '单曲']

function formatDate(value?: string): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** music:// 根/…/文件.mp3 → 文件名（含扩展名） */
function fileNameOf(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx >= 0 ? path.slice(idx + 1) : path
}

/** 宿主 artist 单字符串（多艺术家以 ' / ' 连接）→ tag 列表 */
function splitArtists(artist: string): string[] {
  return artist
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

/** "3:25" / "205"（秒）→ 秒数；无法解析返回 null */
function parseDuration(text: string): number | null {
  const t = text.trim()
  if (!t) return null
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t)
  const m = t.match(/^(\d+):(\d{1,2})(\.\d+)?$/)
  if (m) return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) : 0)
  return null
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 抽屉编辑的完整表单值（全部文本化，保存时归一化） */
type FormValue = {
  title: string
  artists: string[]
  artistInput: string
  album: string
  albumArtist: string
  year: string
  genre: string
  language: string
  albumType: string
  intro: string
  description: string
  discNumber: string
  trackNumber: string
  totalTracks: string
  totalDiscs: string
  lyricApi: string
  lyricFile: string
}

/** Material 3 filled 文本框：浮起标签 + 底部指示线（聚焦变 primary），白底可编辑 */
function M3TextField({
  label,
  value,
  onChange,
  placeholder,
  disabled,
  type,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  type?: 'text' | 'number'
}) {
  return (
    <label className="block">
      <div className="rounded-t-md border-b-2 border-outline-variant/70 bg-white transition-colors duration-150 focus-within:border-primary dark:bg-surface-container">
        <span className="block px-3.5 pt-1.5 text-[11px] font-medium leading-4 text-primary">
          {label}
        </span>
        <input
          value={value}
          type={type}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full bg-transparent px-3.5 pb-1.5 text-[14px] leading-5 text-foreground outline-none placeholder:text-muted-foreground/60 disabled:text-muted-foreground"
        />
      </div>
    </label>
  )
}

/** 多行文本框（简介/描述）：白底直编 */
function M3Textarea({
  label,
  value,
  onChange,
  placeholder,
  disabled,
  rows,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  rows?: number
}) {
  return (
    <label className="block">
      <div className="rounded-t-md border-b-2 border-outline-variant/70 bg-white transition-colors duration-150 focus-within:border-primary dark:bg-surface-container">
        <span className="block px-3.5 pt-1.5 text-[11px] font-medium leading-4 text-primary">
          {label}
        </span>
        <textarea
          value={value}
          rows={rows ?? 4}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full resize-y bg-transparent px-3.5 pb-1.5 text-[13.5px] leading-5 text-foreground outline-none placeholder:text-muted-foreground/60 disabled:text-muted-foreground"
        />
      </div>
    </label>
  )
}

/** 单选 chip 组（分类信息）：选中实底，未选中描边 */
function M3Chips({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string
  options: readonly string[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <div className="space-y-1.5">
      <span className="block px-1 text-[12px] font-medium tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {options.map((opt) => (
          <button
            key={opt}
            type="button"
            disabled={disabled}
            onClick={() => onChange(value === opt ? '' : opt)}
            className={cn(
              'rounded-full border px-3 py-1 text-[12.5px] transition-colors disabled:opacity-50',
              value === opt
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-outline-variant/70 bg-white text-foreground hover:bg-surface-container dark:bg-surface-container',
            )}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  )
}

/** 艺术家 tag 编辑：chip 可删除，输入框回车/逗号提交 */
function ArtistTagInput({
  artists,
  input,
  onInput,
  onAdd,
  onRemove,
  disabled,
}: {
  artists: string[]
  input: string
  onInput: (value: string) => void
  onAdd: () => void
  onRemove: (index: number) => void
  disabled?: boolean
}) {
  return (
    <label className="block">
      <div className="rounded-t-md border-b-2 border-outline-variant/70 bg-white px-2 pt-1 transition-colors duration-150 focus-within:border-primary dark:bg-surface-container">
        <span className="block px-1.5 pt-1.5 text-[11px] font-medium leading-4 text-primary">
          艺术家
        </span>
        <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1.5">
          {artists.map((a, i) => (
            <span
              key={`${a}-${i}`}
              className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-[12.5px] text-primary"
            >
              {a}
              {!disabled && (
                <button
                  type="button"
                  aria-label={`删除艺术家 ${a}`}
                  onClick={() => onRemove(i)}
                  className="rounded-full p-0.5 hover:bg-primary/20"
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))}
          <input
            value={input}
            disabled={disabled}
            placeholder={artists.length === 0 ? '未知艺术家' : '添加艺术家…'}
            onChange={(e) => {
              const v = e.target.value
              if (v.endsWith(',') || v.endsWith('，')) {
                onInput(v.slice(0, -1))
                onAdd()
              } else {
                onInput(v)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                onAdd()
              } else if (e.key === 'Backspace' && input === '' && artists.length > 0) {
                onRemove(artists.length - 1)
              }
            }}
            className="min-w-[80px] flex-1 bg-transparent py-0.5 text-[14px] leading-5 text-foreground outline-none placeholder:text-muted-foreground/60"
          />
        </div>
      </div>
    </label>
  )
}

function M3Switch({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="视频画面"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-8 w-[52px] shrink-0 rounded-full border-2 transition-colors duration-200 disabled:opacity-60',
        checked
          ? 'border-primary bg-primary'
          : 'border-outline-variant/70 bg-white dark:bg-surface-container',
      )}
    >
      <span
        className={cn(
          'absolute top-1/2 -translate-y-1/2 rounded-full transition-all duration-200',
          checked
            ? 'left-[26px] size-4 bg-primary-foreground'
            : 'left-[6px] size-4 bg-muted-foreground',
        )}
      />
    </button>
  )
}

function InfoRow({ label, value, mono }: { label: string; value: string | null; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <span className="shrink-0 text-[13px] text-muted-foreground">{label}</span>
      <span
        className={cn(
          'min-w-0 text-right text-[13px] leading-5 text-foreground',
          mono && 'break-all font-mono text-[12px] leading-4',
          !mono && 'break-words',
        )}
      >
        {value ?? '—'}
      </span>
    </div>
  )
}

/* ============================================================
   歌词时间轴编辑器
   ============================================================ */

type LyricLine = { time: number | null; text: string; enabled: boolean }

/** LRC 文本 → 行列表；无时间戳的行 enabled=false（保存时去掉时间戳） */
function parseLrc(text: string): LyricLine[] {
  return text.split(/\r?\n/).map((raw) => {
    const m = raw.match(/^\s*\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*(.*)$/)
    if (!m) return { time: null, text: raw, enabled: false }
    const ms = m[3] ? Number(m[3].padEnd(3, '0')) : 0
    return {
      time: Number(m[1]) * 60 + Number(m[2]) + ms / 1000,
      text: m[4] ?? '',
      enabled: true,
    }
  })
}

/** 行列表 → LRC 文本；未启用行只保留文本 */
function serializeLrc(lines: LyricLine[]): string {
  return lines
    .map((line) => {
      if (!line.enabled || line.time == null) return line.text
      const m = Math.floor(line.time / 60)
      const s = Math.floor(line.time % 60)
      const cs = Math.round((line.time - Math.floor(line.time)) * 100)
      return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]${line.text}`
    })
    .join('\n')
}

/** 行时间显示：mm:ss.xx；未启行为空 */
function displayTime(line: LyricLine): string {
  if (!line.enabled || line.time == null) return ''
  const m = Math.floor(line.time / 60)
  const s = Math.floor(line.time % 60)
  const cs = Math.round((line.time - Math.floor(line.time)) * 100)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/**
 * 歌词时间轴编辑器（浮层）：左侧 LRC 全文编辑，右侧逐行时间轴。
 * 快捷键：Space 播放/暂停、Enter 打轴跳下一行、Esc 取消。
 */
function LyricTimelineEditor({
  title,
  lyric,
  durationSec,
  audioUrl,
  onCancel,
  onSave,
}: {
  title: string
  lyric: string
  durationSec: number | null
  audioUrl?: string
  onCancel: () => void
  onSave: (lyric: string) => void
}) {
  const [lines, setLines] = useState<LyricLine[]>(() => parseLrc(lyric))
  const [activeIdx, setActiveIdx] = useState<number | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [playingSec, setPlayingSec] = useState(0)

  /** 左栏全文编辑（同步重解析） */
  const handleText = useCallback((text: string) => {
    const next = parseLrc(text)
    setLines(next)
    setActiveIdx(null)
  }, [])

  const handlePlayToggle = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play()
    else audio.pause()
  }, [])

  const seekBy = useCallback((delta: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.max(0, audio.currentTime + delta)
  }, [])

  /** 单行时间/文本编辑 */
  const patchLine = (idx: number, patch: Partial<LyricLine>) => {
    setLines((prev) => prev.map((line, i) => (i === idx ? { ...line, ...patch } : line)))
  }

  const removeLine = (idx: number) => {
    setLines((prev) => prev.filter((_, i) => i !== idx))
    setActiveIdx(null)
  }

  /** Enter 打轴：以当前播放位置（无播放用平均）标记当前行，跳下一行 */
  const stampCurrent = () => {
    const audio = audioRef.current
    const t = audio && !audio.paused ? audio.currentTime : playingSec
    setActiveIdx((idx) => {
      const target = idx ?? lines.findIndex((line) => !line.enabled || line.time == null)
      if (target < 0 || target >= lines.length) return null
      patchLine(target, { time: t, enabled: true })
      return Math.min(target + 1, lines.length - 1)
    })
  }

  /** 平均分配时间：启用行在 0..duration 均分 */
  const distributeEvenly = () => {
    const enabled = lines.filter((l) => l.enabled).length
    if (enabled === 0 || durationSec == null) {
      toast.error('没有可分配的行或时长未知')
      return
    }
    let count = 0
    setLines((prev) =>
      prev.map((line) => {
        if (!line.enabled) return line
        const t = (count * durationSec) / Math.max(enabled, 1)
        count++
        return { ...line, time: t }
      }),
    )
  }

  /** 按行号重置时钟：启用行以行号秒数重置 */
  const resetClock = () => {
    let count = 0
    setLines((prev) => prev.map((line) => (line.enabled ? { ...line, time: count++ } : line)))
  }

  // Space 播放 / Esc 取消
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return
      if (e.code === 'Space') {
        e.preventDefault()
        handlePlayToggle()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [handlePlayToggle, onCancel])

  const activeLineIdx =
    lines.findIndex(
      (l) => l.enabled && l.time != null && playingSec >= l.time - 0.15 && lines.some(() => true),
    ) >= 0
      ? lines.reduce(
          (best, l, i) => (l.enabled && l.time != null && l.time <= playingSec + 0.15 ? i : best),
          -1,
        )
      : -1

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-surface-lowest">
      <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-2">
        <button
          type="button"
          onClick={onCancel}
          aria-label="关闭歌词编辑器"
          className="rounded-full p-1.5 text-muted-foreground hover:bg-surface-container hover:text-foreground"
        >
          <X className="size-5" />
        </button>
        <h2 className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium">歌词编辑 · {title}</h2>
        <button
          type="button"
          onClick={() => onSave(serializeLrc(lines))}
          className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-[13px] font-medium text-primary-foreground"
        >
          <Check className="size-4" aria-hidden /> 保存
        </button>
      </div>

      {/* 播放条 */}
      {audioUrl && (
        <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="none"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(e) => setPlayingSec(e.currentTarget.currentTime)}
          />
          <button
            type="button"
            onClick={handlePlayToggle}
            aria-label={playing ? '暂停' : '播放'}
            className="rounded-full bg-primary p-2 text-primary-foreground"
          >
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          </button>
          <button
            type="button"
            onClick={() => seekBy(-5)}
            aria-label="后退 5 秒"
            className="rounded-full border border-outline-variant/70 px-2 py-1 text-[12px] text-muted-foreground hover:bg-surface-container"
          >
            -5s
          </button>
          <button
            type="button"
            onClick={() => seekBy(5)}
            aria-label="前进 5 秒"
            className="rounded-full border border-outline-variant/70 px-2 py-1 text-[12px] text-muted-foreground hover:bg-surface-container"
          >
            +5s
          </button>
          <span className="ml-auto font-mono text-[12px] text-muted-foreground">
            {formatSeconds(playingSec)}
            {durationSec != null ? ` / ${formatSeconds(durationSec)}` : ''}
          </span>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3 md:grid-cols-2 md:overflow-hidden">
        {/* 左：LRC 全文 */}
        <div className="flex min-h-0 flex-col gap-1.5">
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-medium text-muted-foreground">LRC 文本</span>
            <button
              type="button"
              onClick={stampCurrent}
              className="rounded-full border border-outline-variant/70 px-2.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-surface-container"
            >
              打轴（Enter）
            </button>
          </div>
          <textarea
            value={serializeLrc(lines)}
            onChange={(e) => handleText(e.target.value)}
            spellCheck={false}
            placeholder="支持 [mm:ss.xx] 歌词行；mm:ss 或秒数均可"
            className="min-h-[180px] flex-1 resize-none rounded-lg border border-outline-variant/70 bg-white p-2.5 font-mono text-[12.5px] leading-5 text-foreground outline-none focus:border-primary dark:bg-surface-container"
          />
        </div>

        {/* 右：时间轴行 */}
        <div className="flex min-h-0 flex-col gap-1.5 md:overflow-hidden">
          <div className="flex items-center gap-2 px-1">
            <span className="flex-1 text-[12px] font-medium text-muted-foreground">时间轴</span>
            <button
              type="button"
              onClick={distributeEvenly}
              className="inline-flex items-center gap-1 rounded-full border border-outline-variant/70 px-2.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-surface-container"
            >
              <Timer className="size-3" aria-hidden /> 平均分配
            </button>
            <button
              type="button"
              onClick={resetClock}
              className="rounded-full border border-outline-variant/70 px-2.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-surface-container"
            >
              <RotateCcw className="size-3" aria-hidden /> 重置
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto rounded-lg border border-outline-variant/70 bg-white p-1.5 dark:bg-surface-container">
            {lines.map((line, i) => (
              <div
                key={i}
                className={cn(
                  'flex items-center gap-1.5 rounded-md px-1.5 py-1',
                  i === activeLineIdx && 'bg-primary/10',
                  i === activeIdx && 'ring-1 ring-primary',
                )}
              >
                <button
                  type="button"
                  aria-label={line.enabled ? '禁用此行' : '启用此行'}
                  onClick={() => patchLine(i, { enabled: !line.enabled })}
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded border',
                    line.enabled
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-outline-variant/70',
                  )}
                >
                  {line.enabled && <Check className="size-3" />}
                </button>
                <input
                  value={displayTime(line)}
                  placeholder="--:--"
                  onChange={(e) => {
                    const sec = parseDuration(e.target.value)
                    patchLine(i, sec != null ? { time: sec, enabled: true } : { enabled: false })
                  }}
                  className="w-[64px] shrink-0 rounded border border-outline-variant/50 bg-transparent px-1 font-mono text-[11.5px] text-foreground outline-none focus:border-primary"
                />
                <input
                  value={line.text}
                  onChange={(e) => patchLine(i, { text: e.target.value })}
                  className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-[12.5px] text-foreground outline-none focus:border-primary"
                />
                <button
                  type="button"
                  aria-label="删除此行"
                  onClick={() => removeLine(i)}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted/60 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
            {lines.length === 0 && (
              <p className="px-2 py-6 text-center text-[12px] text-muted-foreground">
                暂无歌词行，在左侧输入或粘贴 LRC 文本
              </p>
            )}
          </div>
          <p className="px-1 text-[11px] leading-4 text-muted-foreground">
            快捷键：Space 播放/暂停 · Enter 打轴跳下一行 · Esc 关闭；未勾选行保存时去掉时间戳
          </p>
        </div>
      </div>
    </div>
  )
}

/* ============================================================
   抽屉主体
   ============================================================ */

/** 抽屉渲染阶段：track 在退场动画期间保留内容，offscreen 表示手势已滑出屏幕 */
type DrawerPhase = {
  track: Track | null
  closing: boolean
  offscreen: boolean
}

export type TrackMetadataDrawerProps = {
  /** 当前展示元数据的曲目；null 表示关闭 */
  track: Track | null
  /** 关闭回调；需传入稳定引用（useCallback），供历史/手势 effect 依赖 */
  onClose: () => void
  /**
   * 保存元数据编辑回调（工作台负责 API 调用与列表状态同步）。
   * 未入库曲目（无 hostSongId）不传也不可编辑；抛错时抽屉保持编辑态并 toast。
   */
  onSave?: (track: Track, patch: TrackMetaPatch) => Promise<void>
}

/**
 * 曲目元数据抽屉（五大分区：基本信息 / 媒体信息 / 歌词信息 / 分类信息 / 附加信息 / 技术信息）：
 * - 桌面端（≥768px）从页面左侧滑出定宽抽屉；移动端全屏页面，支持系统返回与右滑手势关闭；
 * - 标题栏为「歌曲 - 歌手」；全部内容默认即可编辑，明亮主题下输入区白底；
 *   内容被修改后「恢复默认」「保存」启用；
 * - 有未保存修改时：点击蒙版 / Esc / 返回键不直接退出，弹确认对话框；
 * - 两种歌词均支持时间轴编辑器（LRC 文本 + 逐行打轴）。
 */
export function TrackMetadataDrawer({ track, onClose, onSave }: TrackMetadataDrawerProps) {
  const [phase, setPhase] = useState<DrawerPhase>(() => ({
    track,
    closing: false,
    offscreen: false,
  }))
  const [prevTrackProp, setPrevTrackProp] = useState<Track | null>(track)
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  const [saving, setSaving] = useState(false)
  /** 表单草稿；null 表示初始值尚未构建（曲目刚打开） */
  const [form, setForm] = useState<FormValue | null>(null)
  /** 异步数据（歌词 + 扩展元数据）加载状态（false=加载中） */
  const [asyncReady, setAsyncReady] = useState(false)
  /** 歌词基线（异步加载完成后记录），dirty 对比用 */
  const [lyricBase, setLyricBase] = useState<{ api: string; file: string } | null>(null)
  /** 扩展元数据基线 */
  const [metaBase, setMetaBase] = useState<SongMeta | null>(null)
  /** 有未保存修改时拦截退出，展示确认对话框 */
  const [confirmClose, setConfirmClose] = useState(false)
  /** 时间轴编辑器：'api' | 'file' | null */
  const [lyricEditor, setLyricEditor] = useState<'api' | 'file' | null>(null)
  const closeGuardRef = useRef(false)
  const panelRef = useRef<HTMLDivElement>(null)

  // 关闭回调作为 effect 依赖，必须稳定；按 React 官方"prop 变化调整状态"模式同步渲染内容
  if (prevTrackProp !== track) {
    const isDifferentTrack = prevTrackProp?.id !== track?.id
    setPrevTrackProp(track)
    setPhase((prev) =>
      track !== null
        ? { track, closing: false, offscreen: false }
        : { track: prev.track, closing: true, offscreen: false },
    )
    // 切换到另一首歌（含关闭）时重建表单初值、丢弃基线与确认框；
    // 同一曲目因保存而更新引用时保持草稿
    if (isDifferentTrack) {
      setForm(
        track
          ? {
              title: track.title,
              artists: splitArtists(track.artist),
              artistInput: '',
              album: track.album,
              albumArtist: '',
              year: '',
              genre: '',
              language: '',
              albumType: '',
              intro: '',
              description: '',
              discNumber: '',
              trackNumber: '',
              totalTracks: '',
              totalDiscs: '',
              lyricApi: '',
              lyricFile: '',
            }
          : null,
      )
      setLyricBase(null)
      setMetaBase(null)
      setAsyncReady(false)
      setConfirmClose(false)
      setLyricEditor(null)
    }
  }

  const shown = phase.track !== null && !phase.closing

  /** 表单初始值（不含异步数据：歌词/扩展元数据加载后单独并入草稿与基线） */
  const initialBase = useMemo(() => {
    if (!phase.track) return null
    return {
      title: phase.track.title,
      artists: splitArtists(phase.track.artist),
      artistInput: '',
      album: phase.track.album,
      albumArtist: '',
      year: '',
      genre: '',
      language: '',
      albumType: '',
      intro: '',
      description: '',
      discNumber: '',
      trackNumber: '',
      totalTracks: '',
      totalDiscs: '',
    }
  }, [phase.track])

  // 打开曲目后异步加载两种歌词 + 扩展元数据（回调内 setState，非 effect 体同步调用）
  useEffect(() => {
    if (!shown || !phase.track) return
    const songId = phase.track.hostSongId
    if (songId == null || !onSave) return
    let alive = true
    Promise.all([
      fetchLyricApi(songId, 'api').catch(() => ({ lyric: '' })),
      fetchLyricApi(songId, 'file').catch(() => ({ lyric: '', exists: false })),
      fetchSongMetaApi(songId).catch((): SongMeta => ({})),
    ])
      .then(([api, file, meta]) => {
        if (!alive) return
        const apiLyric = api.lyric
        const fileLyric = file.exists ? (file.lyric ?? '') : ''
        setLyricBase({ api: apiLyric, file: fileLyric })
        setMetaBase(meta)
        setAsyncReady(true)
        setForm((prev) =>
          prev && prev.title === phase.track!.title
            ? {
                ...prev,
                lyricApi: apiLyric,
                lyricFile: fileLyric,
                albumArtist: meta.albumArtist ?? '',
                year: meta.year ? String(meta.year) : '',
                genre: meta.genre ?? '',
                language: meta.language ?? '',
                albumType: meta.albumType ?? '',
                intro: meta.intro ?? '',
                description: meta.description ?? '',
                discNumber: meta.discNumber ? String(meta.discNumber) : '',
                trackNumber: meta.trackNumber ? String(meta.trackNumber) : '',
                totalTracks: meta.totalTracks ? String(meta.totalTracks) : '',
                totalDiscs: meta.totalDiscs ? String(meta.totalDiscs) : '',
              }
            : prev,
        )
      })
      .finally(() => {
        if (alive) setAsyncReady(true)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, phase.track?.id])

  /** 是否有未保存的修改（与打开时的初始值 / 异步基线对比） */
  const dirty = useMemo(() => {
    if (!form || !initialBase) return false
    if (form.title !== initialBase.title) return true
    if (form.artists.join(' / ') !== initialBase.artists.join(' / ')) return true
    if (form.album !== initialBase.album) return true
    if (!metaBase) return false // 扩展数据尚未加载完，其余字段不视为脏
    if (
      form.albumArtist !== (metaBase.albumArtist ?? '') ||
      form.year !== (metaBase.year ? String(metaBase.year) : '') ||
      form.genre !== (metaBase.genre ?? '') ||
      form.language !== (metaBase.language ?? '') ||
      form.albumType !== (metaBase.albumType ?? '') ||
      form.intro !== (metaBase.intro ?? '') ||
      form.description !== (metaBase.description ?? '') ||
      form.discNumber !== (metaBase.discNumber ? String(metaBase.discNumber) : '') ||
      form.trackNumber !== (metaBase.trackNumber ? String(metaBase.trackNumber) : '') ||
      form.totalTracks !== (metaBase.totalTracks ? String(metaBase.totalTracks) : '') ||
      form.totalDiscs !== (metaBase.totalDiscs ? String(metaBase.totalDiscs) : '')
    ) {
      return true
    }
    if (!lyricBase) return false // 歌词尚未加载完，不视为脏
    return form.lyricApi !== lyricBase.api || form.lyricFile !== lyricBase.file
  }, [form, initialBase, lyricBase, metaBase])

  const requestClose = useCallback(() => {
    if (closeGuardRef.current) return
    // 有未保存修改：不退出，弹确认框（含蒙版点击 / Esc / 手机返回键）
    if (dirty) {
      setConfirmClose(true)
      return
    }
    closeGuardRef.current = true
    try {
      // 打开时压入过历史记录：先回退它，再由 popstate 统一触发关闭
      if (history.state?.trackMetadataDrawer) {
        history.back()
        return
      }
    } catch {
      // 历史不可用时直接走回调关闭
    }
    onClose()
  }, [dirty, onClose])

  /** 确认放弃修改后的关闭（丢弃草稿，跳过 dirty 拦截） */
  const forceClose = useCallback(() => {
    setConfirmClose(false)
    setForm(null)
    closeGuardRef.current = true
    try {
      if (history.state?.trackMetadataDrawer) {
        history.back()
        return
      }
    } catch {
      // 历史不可用时直接走回调关闭
    }
    onClose()
  }, [onClose])

  // 桌面 / 移动布局跟随视口切换
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)')
    const onChange = (e: MediaQueryListEvent) => setDesktop(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // 退场动画播完后卸载内容，并复位关闭标记
  useEffect(() => {
    if (!phase.closing) return
    const timer = window.setTimeout(() => {
      setPhase({ track: null, closing: false, offscreen: false })
      closeGuardRef.current = false
    }, TRANSITION_MS)
    return () => window.clearTimeout(timer)
  }, [phase.closing])

  /** 恢复默认：回到打开时的初始值（含歌词与扩展元数据基线） */
  const handleReset = useCallback(() => {
    if (!initialBase) return
    setForm((prev) =>
      prev
        ? {
            ...prev,
            ...initialBase,
            albumArtist: metaBase?.albumArtist ?? '',
            year: metaBase?.year ? String(metaBase.year) : '',
            genre: metaBase?.genre ?? '',
            language: metaBase?.language ?? '',
            albumType: metaBase?.albumType ?? '',
            intro: metaBase?.intro ?? '',
            description: metaBase?.description ?? '',
            discNumber: metaBase?.discNumber ? String(metaBase.discNumber) : '',
            trackNumber: metaBase?.trackNumber ? String(metaBase.trackNumber) : '',
            totalTracks: metaBase?.totalTracks ? String(metaBase.totalTracks) : '',
            totalDiscs: metaBase?.totalDiscs ? String(metaBase.totalDiscs) : '',
            lyricApi: lyricBase?.api ?? '',
            lyricFile: lyricBase?.file ?? '',
          }
        : prev,
    )
  }, [initialBase, lyricBase, metaBase])

  /** 保存：基本信息走 onSave；扩展元数据走 meta 接口；两种歌词各自走歌词接口 */
  const handleSave = useCallback(async () => {
    if (!onSave || !phase.track || !form || !initialBase) return
    const title = form.title.trim()
    if (!title) {
      toast.error('标题不能为空')
      return
    }
    const songId = phase.track.hostSongId
    if (songId == null) return
    setSaving(true)
    try {
      // 歌词（空内容且原本为空时跳过）
      if (form.lyricFile !== lyricBase?.file) await saveLyricApi(songId, 'file', form.lyricFile)
      if (form.lyricApi !== lyricBase?.api) await saveLyricApi(songId, 'api', form.lyricApi)
      // 扩展元数据
      if (metaBase) {
        const num = (v: string): number | undefined => {
          const n = Number(v)
          return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined
        }
        const meta: SongMeta = {
          artists: form.artists,
          albumArtist: form.albumArtist.trim(),
          ...(num(form.year) !== undefined ? { year: num(form.year) } : {}),
          genre: form.genre,
          language: form.language,
          albumType: form.albumType,
          intro: form.intro,
          description: form.description,
          ...(num(form.discNumber) !== undefined ? { discNumber: num(form.discNumber) } : {}),
          ...(num(form.trackNumber) !== undefined ? { trackNumber: num(form.trackNumber) } : {}),
          ...(num(form.totalTracks) !== undefined ? { totalTracks: num(form.totalTracks) } : {}),
          ...(num(form.totalDiscs) !== undefined ? { totalDiscs: num(form.totalDiscs) } : {}),
        }
        await saveSongMetaApi(songId, meta)
      }
      // 宿主字段（标题/艺术家/专辑）
      if (
        form.title !== initialBase.title ||
        form.artists.join(' / ') !== initialBase.artists.join(' / ') ||
        form.album !== initialBase.album
      ) {
        await onSave(phase.track, {
          title,
          artist: form.artists.join(' / '),
          album: form.album.trim(),
        })
      }
      setForm((prev) => (prev ? { ...prev, title, album: form.album.trim() } : prev))
      setLyricBase({ api: form.lyricApi, file: form.lyricFile })
      const num = (v: string): number | undefined => {
        const n = Number(v)
        return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined
      }
      setMetaBase({
        artists: form.artists,
        albumArtist: form.albumArtist.trim(),
        ...(num(form.year) !== undefined ? { year: num(form.year) } : {}),
        genre: form.genre,
        language: form.language,
        albumType: form.albumType,
        intro: form.intro,
        description: form.description,
        ...(num(form.discNumber) !== undefined ? { discNumber: num(form.discNumber) } : {}),
        ...(num(form.trackNumber) !== undefined ? { trackNumber: num(form.trackNumber) } : {}),
        ...(num(form.totalTracks) !== undefined ? { totalTracks: num(form.totalTracks) } : {}),
        ...(num(form.totalDiscs) !== undefined ? { totalDiscs: num(form.totalDiscs) } : {}),
      })
      toast.success('已保存')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }, [form, initialBase, lyricBase, metaBase, onSave, phase.track])

  // 打开时压入一条历史记录：系统/浏览器返回键关闭抽屉而不是离开页面
  useEffect(() => {
    if (!shown) return
    closeGuardRef.current = false
    let pushed = false
    try {
      history.pushState({ trackMetadataDrawer: true }, '')
      pushed = true
    } catch {
      // 不支持 pushState 的环境仅靠按钮/手势/Esc 关闭
    }
    const onPop = () => {
      closeGuardRef.current = true
      onClose()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // 非用户触发的卸载（如页面切换）回收压入的历史，避免残留
      if (pushed && !closeGuardRef.current && history.state?.trackMetadataDrawer) {
        history.back()
      }
    }
  }, [shown, onClose])

  // Esc 关闭（桌面）；已被更高层级（如歌词编辑器）消费时不重复处理
  useEffect(() => {
    if (!shown || lyricEditor) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      requestClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [shown, lyricEditor, requestClose])

  // 移动端右滑手势关闭：横向起手后接管指针，纵向起手仍交给内容滚动
  useEffect(() => {
    if (!shown || desktop || lyricEditor) return
    const el = panelRef.current
    if (!el) return
    let startX = 0
    let startY = 0
    let lastX = 0
    let lastT = 0
    let dx = 0
    let velocity = 0
    let axis: 'h' | 'v' | null = null
    let dragged = false

    const reset = () => {
      dx = 0
      velocity = 0
      axis = null
      dragged = false
    }

    const releaseTransform = () => {
      window.setTimeout(() => {
        el.style.transition = ''
        el.style.transform = ''
      }, TRANSITION_MS + 20)
    }

    const springBack = () => {
      el.style.transition = 'transform 200ms ease-out'
      el.style.transform = 'translateX(0px)'
      releaseTransform()
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      if (!t) return
      startX = lastX = t.clientX
      startY = t.clientY
      lastT = Date.now()
      reset()
    }

    const onMove = (e: TouchEvent) => {
      const t = e.touches[0]
      if (!t) return
      const dxEff = t.clientX - startX
      if (axis === null) {
        const dyEff = t.clientY - startY
        if (Math.max(Math.abs(dxEff), Math.abs(dyEff)) < AXIS_THRESHOLD) return
        // 只有向右的横向起手才算关闭手势；纵向交给内容自然滚动
        axis = Math.abs(dxEff) > Math.abs(dyEff) && dxEff > 0 ? 'h' : 'v'
        if (axis === 'h') {
          dragged = true
          el.style.transition = 'none'
        }
      }
      if (axis !== 'h') return
      e.preventDefault()
      dx = Math.max(0, dxEff)
      el.style.transform = `translateX(${dx}px)`
      const now = Date.now()
      velocity = (t.clientX - lastX) / Math.max(1, now - lastT)
      lastX = t.clientX
      lastT = now
    }

    const onEnd = () => {
      if (!dragged) {
        reset()
        return
      }
      const width = el.offsetWidth || window.innerWidth
      if (dx > width * CLOSE_RATIO || (dx > 48 && velocity > FLICK_VELOCITY)) {
        // 有未保存修改时不滑出：回弹并弹确认框
        if (dirty) {
          springBack()
          reset()
          setConfirmClose(true)
          return
        }
        // 从当前位置顺势滑出，全程无跳变，跳过退场动画后由关闭流程卸载
        el.style.transition = 'transform 200ms ease-out'
        el.style.transform = 'translateX(105%)'
        setPhase((prev) => (prev.offscreen ? prev : { ...prev, offscreen: true }))
        requestClose()
      } else {
        springBack()
      }
      releaseTransform()
      reset()
    }

    const onCancel = () => {
      if (dragged) springBack()
      reset()
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
  }, [shown, desktop, requestClose, dirty, lyricEditor])

  if (phase.track === null) return null

  const trackData = phase.track
  const addedAt = formatDate(trackData.addedAt)
  const updatedAt = formatDate(trackData.updatedAt)
  const headerTitle = `${trackData.title} - ${trackData.artist || '未知艺术家'}`
  const coverSrc = coverSrcUrl(trackData.coverUrl)
  /** 可编辑条件：调用方支持保存 + 曲目已入库（宿主 songs.update 只对入库歌曲生效） */
  const canEdit = onSave != null && trackData.hostSongId != null && !phase.closing
  const disabled = !canEdit
  const durationSec = trackData.duration !== '--:--' ? parseDuration(trackData.duration) : null
  const audioUrl = trackData.hostSongId != null ? songDownloadUrl(trackData.hostSongId) : undefined

  const set = (patch: Partial<FormValue>) => setForm((p) => (p ? { ...p, ...patch } : p))

  const panelAnimation = phase.offscreen
    ? '' // 手势关闭已滑出屏幕，无需再播退场动画
    : phase.closing
      ? desktop
        ? 'animate-out fade-out slide-out-to-left'
        : 'animate-out slide-out-to-right'
      : desktop
        ? 'animate-in fade-in slide-in-from-left'
        : 'animate-in slide-in-from-right'

  return createPortal(
    <div className="fixed inset-0 z-50">
      {desktop && (
        <div
          aria-hidden
          onClick={requestClose}
          className={cn(
            'absolute inset-0 bg-black/45 duration-200 motion-reduce:animate-none',
            phase.closing ? 'animate-out fade-out' : 'animate-in fade-in',
          )}
        />
      )}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`歌曲详情：${trackData.title}`}
        className={cn(
          'absolute flex flex-col overflow-hidden bg-surface-lowest text-foreground duration-200 motion-reduce:animate-none',
          desktop
            ? 'inset-y-0 left-0 w-[400px] max-w-[86vw] rounded-r-2xl elevation-3'
            : 'inset-0 touch-pan-y',
          panelAnimation,
        )}
      >
        {/* 顶栏：移动端返回箭头 + 标题「歌曲 - 歌手」+ 恢复默认/保存 */}
        <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-2">
          <button
            type="button"
            onClick={requestClose}
            aria-label="返回歌曲列表"
            className="rounded-full p-1.5 text-muted-foreground hover:bg-surface-container hover:text-foreground"
          >
            {desktop ? <X className="size-5" /> : <ArrowLeft className="size-5" />}
          </button>
          <h2 className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium">{headerTitle}</h2>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={handleReset}
                disabled={saving || !dirty}
                aria-label="恢复默认"
                title="恢复默认"
                className="rounded-full p-1.5 text-muted-foreground hover:bg-surface-container hover:text-foreground disabled:opacity-40"
              >
                <RotateCcw className="size-4.5" />
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !dirty}
                className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-[13px] font-medium text-primary-foreground disabled:opacity-50"
              >
                {saving && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                保存
              </button>
            </>
          )}
        </div>

        {/* 分区表单内容区：白底输入控件直编，Y 轴可滚动 */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
          {!canEdit && (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[12px] leading-5 text-amber-700 dark:text-amber-300">
              该文件尚未加入宿主曲库，暂无法编辑；入库后可在此直接修改并保存。
            </p>
          )}

          {/* 基本信息 */}
          <section className="space-y-3">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">基本信息</h3>
            <M3TextField
              label="标题"
              value={form?.title ?? trackData.title}
              disabled={disabled}
              onChange={(v) => set({ title: v })}
              placeholder="歌曲名称"
            />
            <ArtistTagInput
              artists={form?.artists ?? []}
              input={form?.artistInput ?? ''}
              onInput={(v) => set({ artistInput: v })}
              onAdd={() =>
                setForm((p) => {
                  if (!p) return p
                  const name = p.artistInput.trim()
                  if (!name || p.artists.includes(name)) return { ...p, artistInput: '' }
                  return { ...p, artists: [...p.artists, name], artistInput: '' }
                })
              }
              onRemove={(i) =>
                setForm((p) => (p ? { ...p, artists: p.artists.filter((_, idx) => idx !== i) } : p))
              }
              disabled={disabled}
            />
            <M3TextField
              label="专辑"
              value={form?.album ?? trackData.album}
              disabled={disabled}
              onChange={(v) => set({ album: v })}
              placeholder="未知专辑"
            />
            <M3TextField
              label="专辑艺术家"
              value={form?.albumArtist ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ albumArtist: v })}
              placeholder="专辑艺术家"
            />
            <M3TextField
              label="年份"
              value={form?.year ?? ''}
              disabled={disabled || !asyncReady}
              type="number"
              onChange={(v) => set({ year: v })}
              placeholder="如 2024"
            />
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-muted-foreground">视频画面</span>
              <M3Switch checked={trackData.isVideo ?? false} disabled onChange={() => {}} />
            </div>
          </section>

          {/* 媒体信息 */}
          <section className="space-y-2">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">媒体信息</h3>
            {coverSrc ? (
              <div className="flex items-center gap-3 rounded-xl bg-surface-container p-2.5">
                <img
                  src={coverSrc}
                  alt={`${trackData.album} 专辑封面`}
                  loading="lazy"
                  className="size-16 rounded-lg object-cover elevation-1"
                />
                <div className="min-w-0 flex-1 text-[12.5px] leading-5">
                  <p className="truncate text-foreground">专辑封面</p>
                  <p className="truncate text-muted-foreground">{trackData.album}</p>
                </div>
                <a
                  href={coverSrc}
                  download
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container-high"
                >
                  <Download className="size-3.5" aria-hidden /> 下载
                </a>
              </div>
            ) : (
              <p className="px-1 text-[12.5px] text-muted-foreground">暂无封面</p>
            )}
            <div className="flex items-center gap-3 rounded-xl bg-surface-container p-2.5">
              <div className="flex size-16 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Play className="size-6" aria-hidden />
              </div>
              <div className="min-w-0 flex-1 text-[12.5px] leading-5">
                <p className="truncate text-foreground">{fileNameOf(trackData.path)}</p>
                <p className="text-muted-foreground">
                  {trackData.format} · {trackData.size}
                </p>
              </div>
              {audioUrl && (
                <a
                  href={audioUrl}
                  download
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container-high"
                >
                  <Download className="size-3.5" aria-hidden /> 下载
                </a>
              )}
            </div>
          </section>

          {/* 歌词信息（两种歌词均支持时间轴编辑器） */}
          {canEdit && (
            <section className="space-y-2.5">
              <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">
                歌词信息
              </h3>
              <div className="rounded-xl bg-surface-container p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium">歌词（songloft API）</span>
                  <button
                    type="button"
                    onClick={() => setLyricEditor('api')}
                    className="rounded-full bg-primary px-3 py-1 text-[12px] font-medium text-primary-foreground"
                  >
                    编辑
                  </button>
                </div>
                <p className="mt-1 line-clamp-2 whitespace-pre-wrap font-mono text-[11.5px] leading-4 text-muted-foreground">
                  {form?.lyricApi || '（空）'}
                </p>
              </div>
              <div className="rounded-xl bg-surface-container p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium">歌词文件（同名 .lrc）</span>
                  <button
                    type="button"
                    onClick={() => setLyricEditor('file')}
                    className="rounded-full bg-primary px-3 py-1 text-[12px] font-medium text-primary-foreground"
                  >
                    编辑
                  </button>
                </div>
                <p className="mt-1 line-clamp-2 whitespace-pre-wrap font-mono text-[11.5px] leading-4 text-muted-foreground">
                  {form?.lyricFile || '（空）'}
                </p>
              </div>
              {!asyncReady && (
                <p className="flex items-center gap-1.5 px-1 text-[12px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden /> 歌词加载中…
                </p>
              )}
            </section>
          )}

          {/* 分类信息 */}
          <section className="space-y-3">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">分类信息</h3>
            <M3Chips
              label="风格"
              options={GENRE_OPTIONS}
              value={form?.genre ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ genre: v })}
            />
            <M3Chips
              label="语言"
              options={LANGUAGE_OPTIONS}
              value={form?.language ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ language: v })}
            />
            <M3Chips
              label="专辑类型"
              options={ALBUM_TYPE_OPTIONS}
              value={form?.albumType ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ albumType: v })}
            />
          </section>

          {/* 附加信息 */}
          <section className="space-y-3">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">附加信息</h3>
            <M3Textarea
              label="简介"
              value={form?.intro ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ intro: v })}
              placeholder="歌曲简介"
              rows={3}
            />
            <M3Textarea
              label="描述"
              value={form?.description ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ description: v })}
              placeholder="歌曲描述"
              rows={4}
            />
          </section>

          {/* 技术信息 */}
          <section className="space-y-3">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">技术信息</h3>
            <div className="grid grid-cols-2 gap-3">
              <M3TextField
                label="光盘编号"
                value={form?.discNumber ?? ''}
                disabled={disabled || !asyncReady}
                type="number"
                onChange={(v) => set({ discNumber: v })}
              />
              <M3TextField
                label="音轨号"
                value={form?.trackNumber ?? ''}
                disabled={disabled || !asyncReady}
                type="number"
                onChange={(v) => set({ trackNumber: v })}
              />
              <M3TextField
                label="总音轨数"
                value={form?.totalTracks ?? ''}
                disabled={disabled || !asyncReady}
                type="number"
                onChange={(v) => set({ totalTracks: v })}
              />
              <M3TextField
                label="总光盘数"
                value={form?.totalDiscs ?? ''}
                disabled={disabled || !asyncReady}
                type="number"
                onChange={(v) => set({ totalDiscs: v })}
              />
            </div>
            <div className="divide-y divide-border/60 rounded-xl bg-surface-container px-3.5 py-1">
              <InfoRow label="文件名" value={fileNameOf(trackData.path)} mono />
              <InfoRow label="格式" value={trackData.format} />
              <InfoRow label="时长" value={trackData.duration} />
              <InfoRow label="比特率" value={trackData.bitrate} />
              <InfoRow label="位深度" value={null} />
              <InfoRow label="声道数" value={null} />
              <InfoRow label="文件大小" value={trackData.size} />
              <InfoRow label="入库时间" value={addedAt} />
              <InfoRow label="更新时间" value={updatedAt} />
              <InfoRow label="文件路径" value={trackData.path} mono />
            </div>
          </section>

          {trackData.orphan && (
            <p className="px-1 text-[12px] leading-5 text-muted-foreground">
              该文件尚未加入宿主曲库，暂无入库时间、标签等完整元数据；入库后本页将展示全部信息。
            </p>
          )}
        </div>

        {/* 歌词时间轴编辑器（浮层） */}
        {lyricEditor && (
          <LyricTimelineEditor
            title={lyricEditor === 'api' ? '歌词（API）' : '歌词文件'}
            lyric={(lyricEditor === 'api' ? form?.lyricApi : form?.lyricFile) ?? ''}
            durationSec={durationSec}
            audioUrl={audioUrl}
            onCancel={() => setLyricEditor(null)}
            onSave={(lyric) => {
              if (lyricEditor === 'api') set({ lyricApi: lyric })
              else set({ lyricFile: lyric })
              setLyricEditor(null)
            }}
          />
        )}

        {/* 未保存修改确认框：拦截蒙版/Esc/返回键/滑动手势的退出 */}
        {confirmClose && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/30 px-8">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-label="放弃未保存的修改"
              className="w-full max-w-[300px] rounded-2xl bg-surface-lowest p-5 elevation-3"
            >
              <h3 className="text-[16px] font-semibold">放弃未保存的修改？</h3>
              <p className="mt-1.5 text-[13px] leading-5 text-muted-foreground">
                当前内容已被修改但尚未保存，退出后将丢失这些更改。
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmClose(false)}
                  className="rounded-full px-4 py-1.5 text-[13px] font-medium text-primary hover:bg-primary/10"
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  onClick={forceClose}
                  className="rounded-full bg-primary px-4 py-1.5 text-[13px] font-medium text-primary-foreground"
                >
                  放弃修改
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
