import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { FolderOpen, FolderTree } from 'lucide-react'
import { createPortal } from 'react-dom'
import { Input } from '@/components/ui/input'
import { isKnownDirectory, suggestDirectories } from '@/lib/library'
import { ensureFolderChildren, useFolderRelPaths } from '@/lib/use-folder-paths'
import { cn } from '@/lib/utils'

/** 下拉最大高度（px），空间不足时按可用空间收缩 */
const MENU_MAX_HEIGHT = 264
/** 下拉最小可用高度（px），低于此值则考虑向上展开 */
const MENU_MIN_HEIGHT = 132
/** 与视口边缘保留的间距（px） */
const VIEWPORT_MARGIN = 16
/** 下拉与输入框之间的间距（px） */
const MENU_OFFSET = 4

type DirectoryInputProps = {
  value: string
  onChange: (value: string) => void
  id?: string
  placeholder?: string
  className?: string
}

/** 下拉的视口定位信息；向下展开用 top，向上展开用 bottom */
type MenuBox = {
  placement: 'below' | 'above'
  top: number
  bottom: number
  left: number
  width: number
  maxHeight: number
}

/**
 * 目录输入框：输入或聚焦时按路径补全展开候选目录，
 * 下拉默认向下展开，视口下方空间不足时自动向上翻转。
 *
 * 候选为相对曲库根的目录路径（含空串=音乐库根目录），由前端补充根目录选项。
 *
 * 下拉通过 portal 渲染到 body 并采用 fixed 定位，
 * 这样放在任意 `overflow-*` 容器（如子任务设置弹窗的滚动区）里都不会被裁切。
 */
export function DirectoryInput({
  value,
  onChange,
  id,
  placeholder,
  className,
}: DirectoryInputProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [menu, setMenu] = useState<MenuBox | null>(null)

  const paths = useFolderRelPaths()
  // suggestDirectories 已不含空串（根目录候选由固定项承担）
  const suggestions = useMemo(() => suggestDirectories(paths, value), [paths, value])
  const knownDirectory = useMemo(() => isKnownDirectory(paths, value), [paths, value])
  // 选中叶子目录时虽无候选，仍保持下拉展开并给出空态提示
  const expanded = open && (suggestions.length > 0 || knownDirectory)

  /** 根据输入框与视口的相对位置决定展开方向、高度上限与坐标 */
  const updatePlacement = useCallback(() => {
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (!rect) return
    const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_MARGIN
    const spaceAbove = rect.top - VIEWPORT_MARGIN
    const placement = spaceBelow < MENU_MIN_HEIGHT && spaceAbove > spaceBelow ? 'above' : 'below'
    const space = placement === 'below' ? spaceBelow : spaceAbove
    setMenu({
      placement,
      top: rect.bottom + MENU_OFFSET,
      bottom: window.innerHeight - rect.top + MENU_OFFSET,
      left: rect.left,
      width: rect.width,
      maxHeight: Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, space)),
    })
  }, [])

  const openMenu = useCallback(() => {
    updatePlacement()
    setOpen(true)
  }, [updatePlacement])

  /** 选中后回填整段路径并保持下拉展开，直接进入该目录继续挑选子目录 */
  const select = (path: string) => {
    onChange(path)
    updatePlacement()
  }

  // 树接口是懒加载的（只含一层子目录）：输入落在某层时按需补齐该目录的子目录，
  // 否则选中第一层后无法继续下钻第二层。useEffect 依赖 value 自动跟随输入。
  useEffect(() => {
    const dir = value.trim().replace(/\/+$/, '')
    if (!dir) return
    void ensureFolderChildren(dir)
  }, [value])

  // 点击外部/焦点移出收起；展开期间跟随滚动与窗口尺寸变化重新定位
  useEffect(() => {
    if (!expanded) return
    const isInside = (target: EventTarget | null) =>
      Boolean(
        wrapperRef.current?.contains(target as Node) || menuRef.current?.contains(target as Node),
      )
    const handlePointerDown = (event: PointerEvent) => {
      if (!isInside(event.target)) setOpen(false)
    }
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInside(event.target)) setOpen(false)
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
    // 捕获阶段监听滚动：任何祖先容器滚动（含整页弹窗）都重新贴住输入框
    window.addEventListener('scroll', updatePlacement, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('focusin', handleFocusIn)
      window.removeEventListener('keydown', handleKeydown, true)
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', updatePlacement, true)
    }
  }, [expanded, updatePlacement])

  /**
   * 让下拉自身可以滚动：Radix 的 RemoveScroll（Dialog 的滚动锁）在 document 冒泡阶段监听
   * wheel / touchmove，凡是不在滚动白名单（lockRef 与 shards）内的目标一律 preventDefault。
   * 下拉通过 portal 渲染在 Dialog 之外，正好落在被拦截的范围里，滚轮因此完全失效。
   * 这里在节点自身阻断冒泡，document 上的拦截器收不到事件，浏览器就恢复原生滚动。
   */
  useEffect(() => {
    const element = menuRef.current
    if (!expanded || !element) return
    const isolate = (event: Event) => event.stopPropagation()
    element.addEventListener('wheel', isolate, { passive: false })
    element.addEventListener('touchmove', isolate, { passive: false })
    return () => {
      element.removeEventListener('wheel', isolate)
      element.removeEventListener('touchmove', isolate)
    }
  }, [expanded])

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative">
        <FolderOpen className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id={id}
          value={value}
          placeholder={placeholder ?? '留空表示音乐库根目录'}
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

      {expanded &&
        menu &&
        createPortal(
          <div
            ref={menuRef}
            // pointer-events-auto：Radix 模态会给 body 加 pointer-events:none，portal 到 body 后必须显式放开
            className="pointer-events-auto fixed z-[60] overflow-y-auto overscroll-contain rounded-xl border border-outline-variant/60 bg-surface-lowest p-1 elevation-3 animate-in fade-in-0 zoom-in-95"
            style={{
              top: menu.placement === 'below' ? menu.top : undefined,
              bottom: menu.placement === 'above' ? menu.bottom : undefined,
              left: menu.left,
              width: menu.width,
              maxHeight: menu.maxHeight,
            }}
            // 避免点击选项时输入框先失焦
            onMouseDown={(event) => event.preventDefault()}
          >
            <ul id={listId} role="listbox" aria-label="候选目录">
              {/* 根目录仅在输入为空时提供：非空时用户已经选定某层，回到根目录须清空输入才能表达 */}
              {value.trim() === '' && (
                <li>
                  <button
                    type="button"
                    role="option"
                    aria-selected
                    onClick={() => {
                      onChange('')
                      setOpen(false)
                    }}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none select-none',
                      'hover:bg-accent focus-visible:bg-accent',
                    )}
                  >
                    <FolderTree className="size-3.5 shrink-0 text-primary" strokeWidth={1.8} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                      音乐库根目录
                    </span>
                  </button>
                </li>
              )}
              {suggestions.length === 0 ? (
                value.trim() === '' ? null : (
                  <li className="px-2.5 py-2 text-[11.5px] text-muted-foreground">
                    该目录下没有子目录
                  </li>
                )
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
          </div>,
          document.body,
        )}
    </div>
  )
}
