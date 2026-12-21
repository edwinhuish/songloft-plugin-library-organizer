import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  CalendarClock,
  Check,
  Disc3,
  Library,
  Menu,
  Moon,
  ScrollText,
  Settings,
  Sun,
} from 'lucide-react'
import { QueuePanel } from '@/components/queue-panel'
import { useTheme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { RouteKey } from '@/lib/router'
import { cn } from '@/lib/utils'

const NAV_ITEMS: { key: RouteKey; label: string; hint: string; icon: typeof Library }[] = [
  { key: 'library', label: '曲库工作台', hint: '文件夹与曲目管理', icon: Library },
  { key: 'tasks', label: '刮削任务', hint: '按周期自动执行子任务', icon: CalendarClock },
  { key: 'logs', label: '日志', hint: '操作记录与定时任务日志', icon: ScrollText },
  { key: 'settings', label: '设置', hint: '检索源、声纹识别与版本信息', icon: Settings },
]

type AppShellProps = {
  page: RouteKey
  onPageChange: (page: RouteKey) => void
  mobileOpen: boolean
  onMobileOpenChange: (open: boolean) => void
  children: ReactNode
}

/** bar 内相邻 flex 子项的 gap（对应 gap-2） */
const BAR_GAP = 8

/** 展开态下的固定子项：品牌 + 竖线 + 导航 + 队列 + 主题切换（共 5 项，间隔 5 个 gap） */
const EXPANDED_FIXED_ITEMS = 5

function outerWidth(el: HTMLElement): number {
  const style = getComputedStyle(el)
  const marginLeft = Number.parseFloat(style.marginLeft) || 0
  const marginRight = Number.parseFloat(style.marginRight) || 0
  return el.getBoundingClientRect().width + marginLeft + marginRight
}

export function AppShell({
  page,
  onPageChange,
  mobileOpen,
  onMobileOpenChange,
  children,
}: AppShellProps) {
  const { theme, toggleTheme } = useTheme()
  const barRef = useRef<HTMLDivElement>(null)
  const brandRef = useRef<HTMLDivElement>(null)
  const dividerRef = useRef<HTMLSpanElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const queueRef = useRef<HTMLDivElement>(null)
  const themeRef = useRef<HTMLDivElement>(null)
  const [navFits, setNavFits] = useState(() => window.innerWidth >= 1024)
  // ref 必须与 state 初始一致，否则「初始折叠但实际放得下」的路径会卡死在折叠态
  const navFitsRef = useRef(navFits)

  // 折叠时机按 header 实际空间动态判定，不再绑定 lg: 断点。
  // 展开态与折叠态共用同一套「展开所需总宽」计算，避免两套判据在临界宽度来回翻面导致闪烁。
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const recalc = () => {
      const brand = brandRef.current
      const divider = dividerRef.current
      const nav = navRef.current
      const queue = queueRef.current
      const themeControl = themeRef.current
      if (!brand || !divider || !nav || !queue || !themeControl) return

      // 折叠态下竖线 / 导航 / 主题控件仍以 absolute + invisible 留在 DOM 中，宽度可测，
      // 因此两种状态都能按同一份「展开所需宽度」判定，不再用 scrollWidth 溢出另算一套。
      const required =
        outerWidth(brand) +
        outerWidth(divider) +
        outerWidth(nav) +
        outerWidth(queue) +
        outerWidth(themeControl) +
        EXPANDED_FIXED_ITEMS * BAR_GAP
      const barStyle = getComputedStyle(bar)
      const padding =
        (Number.parseFloat(barStyle.paddingLeft) || 0) +
        (Number.parseFloat(barStyle.paddingRight) || 0)
      const fits = required + padding <= bar.clientWidth
      if (fits !== navFitsRef.current) {
        navFitsRef.current = fits
        setNavFits(fits)
      }
    }
    const ro = new ResizeObserver(recalc)
    ro.observe(bar)
    for (const el of [
      brandRef.current,
      dividerRef.current,
      navRef.current,
      queueRef.current,
      themeRef.current,
    ]) {
      if (el) ro.observe(el)
    }
    recalc()
    return () => ro.disconnect()
  }, [])

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background pt-14 text-foreground">
      {/* 固定顶部导航栏（56px） */}
      <header className="fixed inset-x-0 top-0 z-40 h-14 border-b border-outline-variant/40 bg-surface-low/95 backdrop-blur-xl">
        <div ref={barRef} className="flex h-full items-center gap-2 px-3 sm:px-4">
          {/* 品牌 */}
          <div ref={brandRef} className="flex shrink-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground elevation-1">
              <Disc3 className="size-[18px]" strokeWidth={1.9} />
            </span>
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[13.5px] font-medium">曲库管理</p>
              <p className="truncate text-[10px] tracking-wide text-muted-foreground uppercase">
                Music Library
              </p>
            </div>
          </div>

          <span
            ref={dividerRef}
            className={cn(
              'mx-1 h-6 w-px shrink-0 bg-outline-variant/60',
              navFits ? 'block' : 'pointer-events-none invisible absolute left-0 top-0 block',
            )}
          />

          {/* 桌面端导航：宽度足够时显示，放不下整体折叠进汉堡 */}
          <nav
            ref={navRef}
            aria-hidden={!navFits}
            inert={!navFits}
            className={cn(
              'flex w-max shrink-0 items-center gap-1',
              !navFits && 'pointer-events-none invisible absolute left-0 top-0',
            )}
          >
            {NAV_ITEMS.map((item) => {
              const active = page === item.key
              return (
                <Tooltip key={item.key}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onPageChange(item.key)}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex items-center gap-2 rounded-full px-3.5 py-2 transition-colors',
                        active
                          ? 'bg-primary-container text-on-primary-container'
                          : 'text-foreground/80 hover:bg-accent',
                      )}
                    >
                      <item.icon
                        className={cn(
                          'size-[17px] shrink-0',
                          active ? 'text-primary' : 'text-muted-foreground',
                        )}
                        strokeWidth={active ? 2.1 : 1.8}
                      />
                      <span className="text-[13px] font-medium whitespace-nowrap">
                        {item.label}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{item.hint}</TooltipContent>
                </Tooltip>
              )
            })}
          </nav>

          <div className="flex-1" />

          <div ref={queueRef} className="flex shrink-0">
            <QueuePanel />
          </div>

          {/* 桌面端主题切换：跟随导航同开合，避免窄窗口下唯一入口落入汉堡 */}
          <div
            ref={themeRef}
            aria-hidden={!navFits}
            inert={!navFits}
            className={cn(
              'block w-max shrink-0 rounded-full bg-surface-container p-1',
              !navFits && 'pointer-events-none invisible absolute left-0 top-0',
            )}
          >
            <div className="grid grid-cols-2 gap-1">
              <ThemeButton
                active={theme === 'light'}
                onClick={() => theme !== 'light' && toggleTheme()}
                icon={Sun}
              >
                明亮
              </ThemeButton>
              <ThemeButton
                active={theme === 'dark'}
                onClick={() => theme !== 'dark' && toggleTheme()}
                icon={Moon}
              >
                暗黑
              </ThemeButton>
            </div>
          </div>

          {/* 移动端汉堡菜单 */}
          <DropdownMenu open={mobileOpen} onOpenChange={onMobileOpenChange}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={cn('shrink-0', navFits ? 'hidden' : '')}
                aria-label="打开菜单"
              >
                <Menu className="size-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="bottom" className="w-64">
              {NAV_ITEMS.map((item) => {
                const active = page === item.key
                return (
                  <DropdownMenuItem
                    key={item.key}
                    onSelect={() => onPageChange(item.key)}
                    className={cn(
                      'gap-3 py-2.5',
                      active &&
                        'bg-primary-container text-on-primary-container focus:bg-primary-container',
                    )}
                  >
                    <item.icon
                      className={cn(
                        'size-[18px] shrink-0',
                        active ? 'text-primary' : 'text-muted-foreground',
                      )}
                      strokeWidth={active ? 2.1 : 1.8}
                    />
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-[13px] font-medium">{item.label}</span>
                      <span
                        className={cn(
                          'block truncate text-[10.5px]',
                          active ? 'text-on-primary-container/70' : 'text-muted-foreground',
                        )}
                      >
                        {item.hint}
                      </span>
                    </span>
                    {active && <Check className="size-4 shrink-0 text-primary" strokeWidth={2.4} />}
                  </DropdownMenuItem>
                )
              })}

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onSelect={() => theme !== 'light' && toggleTheme()}
                className="gap-3"
              >
                <Sun className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} />
                <span className="flex-1 text-[13px]">明亮</span>
                {theme === 'light' && (
                  <Check className="size-4 shrink-0 text-primary" strokeWidth={2.4} />
                )}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => theme !== 'dark' && toggleTheme()}
                className="gap-3"
              >
                <Moon className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} />
                <span className="flex-1 text-[13px]">暗黑</span>
                {theme === 'dark' && (
                  <Check className="size-4 shrink-0 text-primary" strokeWidth={2.4} />
                )}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <main className="relative min-h-0 flex-1 overflow-hidden">{children}</main>
    </div>
  )
}

function ThemeButton({
  active,
  onClick,
  icon: Icon,
  children,
}: {
  active: boolean
  onClick: () => void
  icon: typeof Sun
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-medium transition-colors',
        active
          ? 'bg-surface-lowest text-foreground elevation-1'
          : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <Icon className="size-3.5" strokeWidth={2} />
      {children}
    </button>
  )
}
