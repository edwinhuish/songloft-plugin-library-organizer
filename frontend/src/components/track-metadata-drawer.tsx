import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Download,
  ImageIcon,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SquarePen,
  Upload,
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
  uploadCoverApi,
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
  // 完整 mm:ss.xx / mm:ss / 秒数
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

/** M3 outlined select（分类信息单选）：可清除，无值时显示「未设置」placeholder */
function M3Select({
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
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  // 点击外部关闭下拉
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <div
        role="button"
        tabIndex={0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setOpen((v) => !v)
          } else if (e.key === 'Escape') {
            setOpen(false)
          }
        }}
        className={cn(
          'relative cursor-pointer rounded-t-md border-b-2 border-outline-variant/70 bg-white transition-colors duration-150 focus-within:border-primary dark:bg-surface-container',
          disabled && 'cursor-default opacity-60',
        )}
      >
        <span className="block px-3.5 pt-1.5 text-[11px] font-medium leading-4 text-primary">
          {label}
        </span>
        <div className="flex items-center px-3.5 pb-1.5">
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[14px] leading-5',
              value === '' ? 'text-muted-foreground/60' : 'text-foreground',
            )}
          >
            {value === '' ? '未设置' : value}
          </span>
          {value !== '' && !disabled ? (
            <button
              type="button"
              aria-label={`清除${label}`}
              onClick={(e) => {
                e.stopPropagation()
                onChange('')
                setOpen(false)
              }}
              className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:bg-muted/60"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
          <ChevronDown className="ml-1 size-4 shrink-0 text-muted-foreground" />
        </div>
      </div>
      {open && (
        <ul
          role="listbox"
          aria-label={label}
          className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-lg bg-surface-lowest py-1 elevation-2"
        >
          <li
            role="option"
            aria-selected={value === ''}
            onClick={() => {
              onChange('')
              setOpen(false)
            }}
            className={cn(
              'cursor-pointer px-3.5 py-2 text-[13.5px] text-muted-foreground/60 hover:bg-surface-container',
              value === '' && 'bg-primary/10 text-primary',
            )}
          >
            未设置
          </li>
          {options.map((opt) => (
            <li
              key={opt}
              role="option"
              aria-selected={value === opt}
              onClick={() => {
                onChange(opt)
                setOpen(false)
              }}
              className={cn(
                'cursor-pointer px-3.5 py-2 text-[13.5px] text-foreground hover:bg-surface-container',
                value === opt && 'bg-primary/10 text-primary',
              )}
            >
              {opt}
            </li>
          ))}
        </ul>
      )}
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

type LyricLine = { time: number | null; text: string; enabled: boolean; header?: string }

/** LRC 头部标签行（ti:/ar:/al:/by:/offset: 等），在时间轴中只读展示 */
const LRC_HEADER_RE = /^\s*\[(ti|ar|al|by|offset):(.*)\]\s*$/i
function isHeaderLine(raw: string): boolean {
  return LRC_HEADER_RE.test(raw)
}

/** LRC 文本 → 行列表；头部标签行保留为只读行；无时间戳的行 enabled=false */
function parseLrc(text: string): LyricLine[] {
  return text.split(/\r?\n/).map((raw) => {
    if (isHeaderLine(raw)) return { time: null, text: raw, enabled: false, header: raw }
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

/** 行列表 → LRC 文本；头部行原样输出；未启用行只保留文本 */
function serializeLrc(lines: LyricLine[]): string {
  return lines
    .map((line) => {
      if (line.header != null) return line.header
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

/** 歌词时间轴编辑器（浮层）：逐行时间轴编辑 + 播放联动。 */
/** 行内键帽（提示文案用） */
function KbdInline({ kbd }: { kbd: string }) {
  return (
    <kbd className="rounded border border-outline-variant/70 bg-surface-container px-1.5 py-0.5 font-mono text-[11px] text-foreground">
      {kbd}
    </kbd>
  )
}

/** 键帽 + 说明（编辑器底部快捷键栏） */
function KbdHint({ kbd, text }: { kbd: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <KbdInline kbd={kbd} /> {text}
    </span>
  )
}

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
  /** 初始歌词：无时间戳时按行数在 0..duration 均分生成初始时间轴 */
  const [lines, setLines] = useState<LyricLine[]>(() => {
    const parsed = parseLrc(lyric)
    const hasAnyTime = parsed.some((l) => l.time != null)
    if (hasAnyTime || durationSec == null || parsed.length === 0) return parsed
    const n = parsed.length
    return parsed.map((line, i) => ({
      ...line,
      time: (i * durationSec) / n,
      enabled: true,
    }))
  })
  /** 当前选中的行（点击行 / 拖进度条联动更新其时间戳） */
  const [activeIdx, setActiveIdx] = useState<number | null>(null)
  /** 管理模式：多选删除 */
  const [manageMode, setManageMode] = useState(false)
  /** 视图模式：时间轴 / 文本 */
  const [viewMode, setViewMode] = useState<'timeline' | 'text'>('timeline')
  /** 文本视图草稿（保留原始输入避免光标跳动） */
  const [textDraft, setTextDraft] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  /** 保存按钮：仅时间轴发生有效修改后可用 */
  const [dirty, setDirty] = useState(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [playingSec, setPlayingSec] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  /** 修改行并标记脏（duration 均分初始值不视为修改） */
  const commitLines = useCallback((updater: (prev: LyricLine[]) => LyricLine[]) => {
    setLines((prev) => {
      const next = updater(prev)
      if (next !== prev) setDirty(true)
      return next
    })
  }, [])

  /** 单行时间/文本编辑 */
  const patchLine = useCallback(
    (idx: number, patch: Partial<LyricLine>) => {
      commitLines((prev) => prev.map((line, i) => (i === idx ? { ...line, ...patch } : line)))
    },
    [commitLines],
  )

  const removeLines = useCallback(
    (idxs: number[]) => {
      const drop = new Set(idxs)
      commitLines((prev) => prev.filter((_, i) => !drop.has(i)))
      setActiveIdx(null)
      setSelected(new Set())
    },
    [commitLines],
  )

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

  /** 点击行：选中该行并跳转播放到该行时间 */
  const selectAndSeek = (idx: number) => {
    if (manageMode) {
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(idx)) next.delete(idx)
        else next.add(idx)
        return next
      })
      return
    }
    setActiveIdx(idx)
    const line = lines[idx]
    if (line?.time != null) {
      const audio = audioRef.current
      if (audio) audio.currentTime = line.time
      setPlayingSec(line.time)
    }
    // 滚动定位到该行
    const row = listRef.current?.children[idx] as HTMLElement | undefined
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  /** 逐字符输入时间：合法（含中间态如 "3:"）时存草稿，失焦或回车时提交 */
  const [timeDrafts, setTimeDrafts] = useState<Record<number, string>>({})
  const commitTimeDraft = (idx: number) => {
    const raw = timeDrafts[idx]
    setTimeDrafts((prev) => {
      if (prev[idx] == null) return prev
      const next = { ...prev }
      delete next[idx]
      return next
    })
    if (raw == null) return
    const sec = parseDuration(raw)
    patchLine(idx, sec != null ? { time: sec, enabled: true } : { enabled: false })
  }

  /** 平均分配时间：启用行在 0..duration 均分 */
  const distributeEvenly = () => {
    const enabled = lines.filter((l) => l.enabled).length
    if (enabled === 0 || durationSec == null) {
      toast.error('没有可分配的行或时长未知')
      return
    }
    let count = 0
    commitLines((prev) =>
      prev.map((line) => {
        if (!line.enabled) return line
        const t = (count * durationSec) / Math.max(enabled, 1)
        count++
        return { ...line, time: t }
      }),
    )
  }

  // Space 播放 / Esc 退出（管理模式先退管理模式）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return
      if (e.code === 'Space') {
        e.preventDefault()
        handlePlayToggle()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        if (manageMode) {
          setManageMode(false)
          setSelected(new Set())
        } else onCancel()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [handlePlayToggle, onCancel, manageMode])

  const activeLineIdx = lines.reduce(
    (best, l, i) => (l.enabled && l.time != null && l.time <= playingSec + 0.15 ? i : best),
    -1,
  )

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-0 md:p-8">
      <div className="flex h-full w-full flex-col bg-surface-lowest md:h-full md:max-w-[960px] md:rounded-2xl md:elevation-3">
        {/* 顶栏：标题 + 右上角保存 / 关闭 */}
        <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium">歌词时间轴编辑器</h2>
          <button
            type="button"
            disabled={!dirty}
            onClick={() => {
              setLines(parseLrc(lyric))
              setActiveIdx(null)
              setTimeDrafts({})
              setDirty(false)
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-primary/60 px-4 py-1.5 text-[13px] font-medium text-primary hover:bg-primary/10 disabled:cursor-not-allowed disabled:border-outline-variant/50 disabled:text-muted-foreground disabled:hover:bg-transparent"
          >
            <RotateCcw className="size-4" aria-hidden /> 恢复修改
          </button>
          <button
            type="button"
            disabled={!dirty}
            onClick={() => onSave(serializeLrc(lines))}
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-[13px] font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:bg-muted-foreground/40"
          >
            <Check className="size-4" aria-hidden /> 保存歌词
          </button>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭歌词编辑器"
            className="rounded-full p-1.5 text-muted-foreground hover:bg-surface-container hover:text-foreground"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* 播放条：歌曲名 + 时长 + 播放/进度 ±5s */}
        <div className="border-b border-border/60 bg-surface-container/60 px-4 py-3">
          <p className="truncate text-[13.5px]">
            <span className="font-medium text-foreground">{title}</span>
            {durationSec != null && (
              <span className="ml-2 text-[12px] text-muted-foreground">
                时长: {formatSeconds(durationSec)}
              </span>
            )}
          </p>
          <div className="mt-2 flex items-center gap-3">
            <button
              type="button"
              onClick={handlePlayToggle}
              aria-label={playing ? '暂停' : '播放'}
              className="shrink-0 rounded-full bg-primary p-2.5 text-primary-foreground elevation-1"
            >
              {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={durationSec ?? 0}
              step={0.1}
              value={Math.min(playingSec, durationSec ?? playingSec)}
              disabled={audioUrl == null || durationSec == null}
              onChange={(e) => {
                const sec = Number(e.target.value)
                const audio = audioRef.current
                if (audio) audio.currentTime = sec
                setPlayingSec(sec)
                // 拖动进度条：直接更新选中行的时间戳
                if (activeIdx != null) patchLine(activeIdx, { time: sec, enabled: true })
              }}
              aria-label="播放进度"
              style={{
                // 左侧已播放区域着色，右侧轨道灰底
                background: `linear-gradient(to right, var(--color-primary, #6366f1) ${
                  durationSec ? (Math.min(playingSec, durationSec) / durationSec) * 100 : 0
                }%, var(--color-muted, #e5e7eb) ${
                  durationSec ? (Math.min(playingSec, durationSec) / durationSec) * 100 : 0
                }%)`,
              }}
              className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--color-primary,#6366f1)] [&::-webkit-slider-thumb]:shadow"
            />
            <span className="shrink-0 font-mono text-[12px] text-muted-foreground">
              {formatSeconds(playingSec)}
              {durationSec != null ? ` / ${formatSeconds(durationSec)}` : ''}
            </span>
            <button
              type="button"
              onClick={() => seekBy(-5)}
              aria-label="后退 5 秒"
              className="shrink-0 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container"
            >
              -5s
            </button>
            <button
              type="button"
              onClick={() => seekBy(5)}
              aria-label="前进 5 秒"
              className="shrink-0 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container"
            >
              +5s
            </button>
          </div>
        </div>
        {audioUrl && (
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="none"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(e) => setPlayingSec(e.currentTarget.currentTime)}
          />
        )}

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden bg-surface-container/40 p-4">
          {/* 工具行：时间轴/文本切换 + 平均分配时间 / 管理（管理模式下显示全选与删除选中） */}
          <div className="flex items-center gap-2">
            <div className="inline-flex overflow-hidden rounded-lg border border-outline-variant/70">
              {(['timeline', 'text'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  className={cn(
                    'px-3 py-1 text-[12.5px] transition-colors',
                    viewMode === mode
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-surface-lowest text-foreground hover:bg-surface-container',
                  )}
                >
                  {mode === 'timeline' ? '时间轴' : '文本'}
                </button>
              ))}
            </div>
            {manageMode && viewMode === 'timeline' && (
              <span className="text-[12px] text-muted-foreground">已选 {selected.size} 行</span>
            )}
            <span className="flex-1" />
            {viewMode === 'timeline' &&
              (manageMode ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelected(
                        selected.size === lines.length ? new Set() : new Set(lines.keys()),
                      )
                    }
                    className="rounded-lg border border-outline-variant/70 bg-surface-lowest px-3 py-1 text-[12.5px] text-foreground hover:bg-surface-container"
                  >
                    {selected.size === lines.length ? '取消全选' : '全选'}
                  </button>
                  <button
                    type="button"
                    disabled={selected.size === 0}
                    onClick={() => removeLines([...selected])}
                    className="rounded-lg bg-red-500 px-3 py-1 text-[12.5px] font-medium text-white hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    删除选中
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setManageMode(false)
                      setSelected(new Set())
                    }}
                    className="rounded-lg border border-outline-variant/70 bg-surface-lowest px-3 py-1 text-[12.5px] text-foreground hover:bg-surface-container"
                  >
                    完成
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={distributeEvenly}
                    className="rounded-lg border border-outline-variant/70 bg-surface-lowest px-3 py-1 text-[12.5px] text-foreground hover:bg-surface-container"
                  >
                    平均分配时间
                  </button>
                  <button
                    type="button"
                    onClick={() => setManageMode(true)}
                    className={cn(
                      'rounded-lg border px-3 py-1 text-[12.5px] hover:bg-surface-container',
                      manageMode
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-outline-variant/70 bg-surface-lowest text-foreground',
                    )}
                  >
                    管理
                  </button>
                </>
              ))}
          </div>

          {/* 时间轴视图：点击行跳转播放；管理模式下点击为多选 */}
          {viewMode === 'timeline' ? (
            <>
              <div ref={listRef} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                {lines.map((line, i) => (
                  <div
                    key={i}
                    role="button"
                    tabIndex={0}
                    onClick={() => selectAndSeek(i)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        selectAndSeek(i)
                      }
                    }}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-lg bg-surface-container px-2.5 py-1.5 transition-colors',
                      !manageMode && 'hover:bg-surface-container-high',
                      i === activeLineIdx && 'bg-primary/10 ring-1 ring-primary/40',
                      !manageMode && i === activeIdx && 'ring-1 ring-primary',
                      manageMode && selected.has(i) && 'bg-primary/10 ring-1 ring-primary',
                    )}
                  >
                    {manageMode ? (
                      <span
                        className={cn(
                          'flex size-5 shrink-0 items-center justify-center rounded-full border-2',
                          selected.has(i)
                            ? 'border-primary bg-primary text-white'
                            : 'border-outline-variant/70',
                        )}
                      >
                        {selected.has(i) && <Check className="size-3.5" />}
                      </span>
                    ) : (
                      <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
                        {String(i + 1).padStart(2, '0')}
                      </span>
                    )}
                    <input
                      value={timeDrafts[i] ?? displayTime(line)}
                      placeholder="--:--"
                      disabled={line.header != null}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (!manageMode) selectAndSeek(i)
                      }}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        e.stopPropagation()
                        const val = e.target.value
                        // 始终保留草稿作为显示值，避免受控切换导致光标跳到末尾；
                        // 合法值静默提交到行数据，失焦/Enter 才显示格式化结果
                        setTimeDrafts((prev) => ({ ...prev, [i]: val }))
                        const sec = parseDuration(val)
                        if (sec != null) {
                          patchLine(i, { time: sec, enabled: true })
                          if (!manageMode) setActiveIdx(i)
                        }
                      }}
                      onBlur={() => commitTimeDraft(i)}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') {
                          commitTimeDraft(i)
                          e.currentTarget.blur()
                        } else if (e.key === 'Escape') {
                          setTimeDrafts((prev) => {
                            const next = { ...prev }
                            delete next[i]
                            return next
                          })
                          e.currentTarget.blur()
                        }
                      }}
                      className="w-[64px] shrink-0 rounded bg-transparent px-1 font-mono text-[12.5px] tabular-nums text-foreground outline-none focus:bg-surface-lowest disabled:text-muted-foreground"
                    />
                    {line.header != null ? (
                      <span className="min-w-0 flex-1 truncate rounded bg-transparent px-1 font-mono text-[12.5px] text-muted-foreground">
                        {line.header}
                      </span>
                    ) : (
                      <input
                        value={line.text}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (!manageMode) selectAndSeek(i)
                        }}
                        onChange={(e) => {
                          e.stopPropagation()
                          patchLine(i, { text: e.target.value })
                        }}
                        className="min-w-0 flex-1 rounded bg-transparent px-1 text-[12.5px] text-foreground outline-none focus:bg-surface-lowest"
                      />
                    )}
                  </div>
                ))}
                {lines.length === 0 && (
                  <p className="rounded-xl border border-dashed border-outline-variant/60 px-2 py-8 text-center text-[12px] text-muted-foreground">
                    暂无歌词行
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
                <KbdHint kbd="Space" text="播放/暂停" />
                <span>点击行跳转播放；拖动进度条更新选中行时间；支持 mm:ss 或秒数</span>
              </div>
            </>
          ) : (
            /* 文本视图：LRC 全文直接编辑（含头部标签），每次改动重解析 */
            <textarea
              value={textDraft ?? serializeLrc(lines)}
              onChange={(e) => {
                setTextDraft(e.target.value)
                const next = parseLrc(e.target.value)
                setLines(next)
                setDirty(true)
              }}
              spellCheck={false}
              placeholder="[00:12.00] 歌词第一行…"
              className="min-h-0 flex-1 resize-none rounded-xl border border-outline-variant/60 bg-surface-lowest p-3 font-mono text-[12.5px] leading-5 text-foreground outline-none focus:border-primary"
            />
          )}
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
  /** 歌词基线（异步加载完成后记录）；null 表示加载失败，保存时跳过该分区 */
  const [lyricBase, setLyricBase] = useState<{ api: string } | null>(null)
  /** 扩展元数据基线；null 表示尚未加载完或加载失败，保存时跳过该分区 */
  const [metaBase, setMetaBase] = useState<SongMeta | null>(null)
  /** 有未保存修改时拦截退出，展示确认对话框 */
  const [confirmClose, setConfirmClose] = useState(false)
  /** 时间轴编辑器弹窗：true 时展示 API 歌词编辑器 */
  const [lyricEditor, setLyricEditor] = useState(false)
  /** 封面上传：拖拽高亮 / 进行中标记 / 隐藏 file input */
  const [coverDrag, setCoverDrag] = useState(false)
  const [coverUploading, setCoverUploading] = useState(false)
  /** 封面缓存破坏戳：上传成功后更新，强制 <img> 重新加载 */
  const [coverBust, setCoverBust] = useState(0)
  const coverInputRef = useRef<HTMLInputElement>(null)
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
            }
          : null,
      )
      setLyricBase(null)
      setMetaBase(null)
      setAsyncReady(false)
      setConfirmClose(false)
      setLyricEditor(false)
      setCoverBust(0)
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

  // 打开曲目后异步加载歌词 + 扩展元数据（回调内 setState，非 effect 体同步调用）
  // 失败时保持基线为 null：dirty 对比与保存都会跳过该分区，避免把存储故障
  // 误判成「无数据」而在保存时清空用户已有内容。基线重置放在 promise 内，
  // 避免在 effect 体同步 setState。
  useEffect(() => {
    if (!shown || !phase.track) return
    const songId = phase.track.hostSongId
    if (songId == null || !onSave) return
    let alive = true
    const lyric = fetchLyricApi(songId, 'api')
      .then((api) => ({ ok: true as const, api }))
      .catch(() => ({ ok: false as const, api: { lyric: '' } }))
    const meta = fetchSongMetaApi(songId)
      .then((m) => ({ ok: true as const, m }))
      .catch(() => ({ ok: false as const, m: null as SongMeta | null }))
    Promise.all([lyric, meta])
      .then(([api, m]) => {
        if (!alive) return
        // 换曲目后旧基线先行清空（延迟到微任务里，避免 effect 体同步 setState）
        setAsyncReady(false)
        setLyricBase(null)
        setMetaBase(null)
        if (api.ok) setLyricBase({ api: api.api.lyric })
        if (m.ok && m.m) {
          setMetaBase(m.m)
          setForm((prev) =>
            prev && prev.title === phase.track!.title
              ? {
                  ...prev,
                  albumArtist: m.m!.albumArtist ?? '',
                  year: m.m!.year ? String(m.m!.year) : '',
                  genre: m.m!.genre ?? '',
                  language: m.m!.language ?? '',
                  albumType: m.m!.albumType ?? '',
                  intro: m.m!.intro ?? '',
                  description: m.m!.description ?? '',
                  discNumber: m.m!.discNumber ? String(m.m!.discNumber) : '',
                  trackNumber: m.m!.trackNumber ? String(m.m!.trackNumber) : '',
                  totalTracks: m.m!.totalTracks ? String(m.m!.totalTracks) : '',
                  totalDiscs: m.m!.totalDiscs ? String(m.m!.totalDiscs) : '',
                }
              : prev,
          )
        }
        if (api.ok) {
          setForm((prev) =>
            prev && prev.title === phase.track!.title ? { ...prev, lyricApi: api.api.lyric } : prev,
          )
        }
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
    return form.lyricApi !== lyricBase.api
  }, [form, initialBase, lyricBase, metaBase])

  /** dirty 的实时镜像：popstate 监听只注册一次，经 ref 读取最新值 */
  const dirtyRef = useRef(false)
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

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
          }
        : prev,
    )
  }, [initialBase, lyricBase, metaBase])

  /** 封面上传/更换：校验类型与大小，dataURL 提交后刷新显示（带时间戳破缓存） */
  const handleCoverFile = useCallback(
    async (file: File | undefined | null) => {
      const songId = phase.track?.hostSongId
      if (!file || songId == null) return
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
        toast.error('仅支持 png/jpeg/webp/gif 图片')
        return
      }
      if (file.size > 8 * 1024 * 1024) {
        toast.error('封面图片不能超过 8MB')
        return
      }
      setCoverUploading(true)
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(file)
        })
        await uploadCoverApi(songId, dataUrl)
        setCoverBust(Date.now())
        toast.success('封面已更新')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '封面上传失败')
      } finally {
        setCoverUploading(false)
      }
    },
    [phase.track],
  )

  /** 保存：基本信息走 onSave；扩展元数据走 meta 接口；歌词走歌词接口 */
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
      // 歌词：基线加载失败（lyricBase 为 null）时跳过，避免把「未知原文」当成空串清空
      if (lyricBase && form.lyricApi !== lyricBase.api) {
        await saveLyricApi(songId, 'api', form.lyricApi)
      }
      // 扩展元数据：加载失败（metaBase 为 null）时跳过，避免整体覆盖清空已有数据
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
      setLyricBase({ api: form.lyricApi })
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
      // 浏览器/系统返回键与按钮关闭同一策略：有未保存修改时先确认。
      // 此处只弹出确认层，抽屉保持打开；用户确认放弃后 forceClose 再回退历史。
      if (dirtyRef.current) {
        setConfirmClose(true)
        return
      }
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
    // dirty 经 ref 读取，避免闭包过期导致返回键绕过未保存确认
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
  // 封面地址已带 ?access_token=（宿主端点鉴权），破坏戳必须用 & 追加
  const coverSrc = trackData.coverUrl
    ? `${coverSrcUrl(trackData.coverUrl)}${coverBust ? `&t=${coverBust}` : ''}`
    : null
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

          {/* 媒体信息（置于最上）：封面大图 + 虚线边框提示可拖拽上传 */}
          <section className="space-y-2">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">媒体信息</h3>
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setCoverDrag(true)
              }}
              onDragLeave={() => setCoverDrag(false)}
              onDrop={(e) => {
                e.preventDefault()
                setCoverDrag(false)
                void handleCoverFile(e.dataTransfer.files?.[0])
              }}
              onClick={() => canEdit && coverInputRef.current?.click()}
              className={cn(
                'flex items-center gap-3 rounded-xl border-2 border-dashed bg-surface-container p-2.5 transition-colors',
                coverDrag ? 'border-primary bg-primary/5' : 'border-outline-variant/60',
                !canEdit && 'cursor-default',
              )}
            >
              {coverSrc ? (
                <img
                  src={coverSrc}
                  alt={`${trackData.album} 专辑封面`}
                  // 单张封面无需懒加载：lazy 会让 Chrome 把屏外图片换成占位符并延迟
                  // load 事件，上传后的封面刷新（coverBust）因此不生效
                  decoding="async"
                  className="size-20 shrink-0 rounded-lg object-cover elevation-1"
                />
              ) : (
                <div className="flex size-20 shrink-0 flex-col items-center justify-center gap-1 rounded-lg bg-primary/10 text-primary">
                  <ImageIcon className="size-7" aria-hidden />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] text-foreground">专辑封面</p>
                <p className="truncate text-[12px] text-muted-foreground">
                  {coverUploading ? '上传中…' : '拖拽图片到此，或点击更换'}
                </p>
                <div className="mt-1.5 flex gap-2">
                  {coverSrc && (
                    <a
                      href={coverSrc}
                      download
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container-high"
                    >
                      <Download className="size-3.5" aria-hidden /> 下载
                    </a>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        coverInputRef.current?.click()
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container-high"
                    >
                      <Upload className="size-3.5" aria-hidden /> 更换
                    </button>
                  )}
                </div>
              </div>
              <input
                ref={coverInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  void handleCoverFile(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </div>
          </section>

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
          </section>

          {/* 歌词信息：单节；节标题右侧为「打开编辑器」按钮（加载中显示 loading） */}
          {canEdit && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-[12px] font-semibold tracking-wide text-primary">歌词信息</h3>
                {asyncReady ? (
                  <button
                    type="button"
                    onClick={() => setLyricEditor(true)}
                    className="inline-flex items-center gap-1 rounded-full border border-outline-variant/70 px-2.5 py-1 text-[12px] text-muted-foreground hover:bg-surface-container-high"
                  >
                    <SquarePen className="size-3.5" aria-hidden /> 打开编辑器
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden /> 加载中…
                  </span>
                )}
              </div>
              <label className="block">
                <div className="rounded-t-md border-b-2 border-outline-variant/70 bg-white transition-colors duration-150 focus-within:border-primary dark:bg-surface-container">
                  <textarea
                    value={form?.lyricApi ?? ''}
                    disabled={!asyncReady}
                    onChange={(e) => set({ lyricApi: e.target.value })}
                    placeholder="[00:12.00] 歌词第一行…"
                    spellCheck={false}
                    className="h-40 w-full resize-y bg-transparent px-3.5 py-2 font-mono text-[12.5px] leading-5 text-foreground outline-none placeholder:text-muted-foreground/60 disabled:text-muted-foreground"
                  />
                </div>
              </label>
            </section>
          )}

          {/* 分类信息 */}
          <section className="space-y-3">
            <h3 className="px-1 text-[12px] font-semibold tracking-wide text-primary">分类信息</h3>
            <M3Select
              label="风格"
              options={GENRE_OPTIONS}
              value={form?.genre ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ genre: v })}
            />
            <M3Select
              label="语言"
              options={LANGUAGE_OPTIONS}
              value={form?.language ?? ''}
              disabled={disabled || !asyncReady}
              onChange={(v) => set({ language: v })}
            />
            <M3Select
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
            title="歌词"
            lyric={form?.lyricApi ?? ''}
            durationSec={durationSec}
            audioUrl={audioUrl}
            onCancel={() => setLyricEditor(false)}
            onSave={(lyric) => {
              set({ lyricApi: lyric })
              setLyricEditor(false)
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
