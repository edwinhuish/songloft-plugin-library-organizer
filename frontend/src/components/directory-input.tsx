import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { folderTree } from '@/data/mock-data'
import { listFolderPaths, isKnownDirectory, suggestDirectories } from '@/lib/library'
import { cn } from '@/lib/utils'

/** 下拉最大高度（px），空间不足时按可用空间收缩 */
const MENU_MAX_HEIGHT = 264
/** 下拉最小可用高度（px），低于此值则考虑向上展开 */
const MENU_MIN_HEIGHT = 132
/** 与视口边缘保留的间距（px） */
const VIEWPORT_MARGIN = 16

type DirectoryInputProps = {
  value: string
  onChange: (value: string) => void
  id?: string
  placeholder?: string
  className?: string
}

/**
 * 目录输入框：输入或聚焦时按路径补全展开候选目录，
 * 下拉默认向下展开，视口下方空间不足时自动向上翻转。
 */
export function DirectoryInput({
  value,
  onChange,
  id,
  placeholder,
  className,
}: DirectoryInputProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<'below' | 'above'>('below')
  const [menuMaxHeight, setMenuMaxHeight] = useState(MENU_MAX_HEIGHT)

  const paths = useMemo(() => listFolderPaths(folderTree), [])
  const suggestions = useMemo(() => suggestDirectories(paths, value), [paths, value])
  const knownDirectory = useMemo(() => isKnownDirectory(paths, value), [paths, value])
  // 选中叶子目录时虽无候选，仍保持下拉展开并给出空态提示
  const expanded = open && (suggestions.length > 0 || knownDirectory)

  /** 根据输入框与视口的相对位置决定展开方向与可用高度 */
  const updatePlacement = useCallback(() => {
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (!rect) return
    const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_MARGIN
    const spaceAbove = rect.top - VIEWPORT_MARGIN
    const next = spaceBelow < MENU_MIN_HEIGHT && spaceAbove > spaceBelow ? 'above' : 'below'
    const space = next === 'below' ? spaceBelow : spaceAbove
    setPlacement(next)
    setMenuMaxHeight(Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, space)))
  }, [])

  const openMenu = useCallback(() => {
    updatePlacement()
    setOpen(true)
  }, [updatePlacement])

  /** 选中后回填整段路径但保持下拉展开，直接进入该目录继续挑选子目录 */
  const select = (path: string) => {
    onChange(path)
    updatePlacement()
  }

  // 点击外部或焦点移出时收起；展开期间跟随滚动与窗口尺寸变化重新计算方向
  useEffect(() => {
    if (!expanded) return
    const isInside = (target: EventTarget | null) =>
      Boolean(wrapperRef.current?.contains(target as Node))
    const handlePointerDown = (event: PointerEvent) => {
      if (!isInside(event.target)) setOpen(false)
    }
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInside(event.target)) setOpen(false)
    }
    // 下拉自身的滚动不影响定位，跳过
    const handleScroll = (event: Event) => {
      if (!isInside(event.target)) updatePlacement()
    }
    /**
     * Escape 只收起下拉：Radix 的 DismissableLayer 在 document 捕获阶段监听 Escape，
     * React 合成事件（根容器冒泡）拦不住它，因此必须用 window 捕获阶段抢在前面，
     * 否则一次 Escape 会连外层弹窗一起关掉。
     */
    const handleKeydown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('focusin', handleFocusIn)
    window.addEventListener('keydown', handleKeydown, true)
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('focusin', handleFocusIn)
      window.removeEventListener('keydown', handleKeydown, true)
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [expanded, updatePlacement])

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative">
        <FolderOpen className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id={id}
          value={value}
          placeholder={placeholder}
          onChange={(event) => {
            onChange(event.target.value)
            openMenu()
          }}
          onFocus={openMenu}
          onClick={openMenu}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          className={cn('pl-9 font-mono text-[12.5px]', className)}
        />
      </div>

      {expanded && (
        <div
          className={cn(
            'absolute z-50 w-full overflow-y-auto overscroll-contain rounded-xl border border-outline-variant/60 bg-surface-lowest p-1 elevation-3 animate-in fade-in-0 zoom-in-95',
            placement === 'below' ? 'top-full mt-1' : 'bottom-full mb-1',
          )}
          style={{ maxHeight: menuMaxHeight }}
          // 避免点击选项时输入框先失焦
          onMouseDown={(event) => event.preventDefault()}
        >
          <ul id={listId} role="listbox" aria-label="候选目录">
            {suggestions.length === 0 ? (
              <li className="px-2.5 py-2 text-[11.5px] text-muted-foreground">
                该目录下没有子目录
              </li>
            ) : (
              suggestions.map((path) => (
                <li key={path}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={path === value}
                    onClick={() => select(path)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none select-none',
                      'hover:bg-accent focus-visible:bg-accent',
                    )}
                  >
                    <FolderOpen className="size-3.5 shrink-0 text-primary" strokeWidth={1.8} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{path}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  )
}
