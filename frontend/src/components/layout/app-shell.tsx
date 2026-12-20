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

/** 折叠→展开所需的呼吸余量：补上 nav 与竖线展开后多出的两个 flex gap（16px）+ 缓冲 */
const NAV_FIT_MARGIN = 24

export function AppShell({
  page,
  onPageChange,
  mobileOpen,
  onMobileOpenChange,
  children,
}: AppShellProps) {
  const { theme, toggleTheme } = useTheme()
  const barRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLElement>(null)
  const [navFits, setNavFits] = useState(() => window.innerWidth >= 1024)
  // ref 必须与 state 初始一致，否则「初始折叠但实际放得下」的路径会卡死在折叠态
  const navFitsRef = useRef(navFits)

  // 折叠时机按 header 实际空间动态判定，不再绑定 lg: 断点：
  // 展开态内容溢出即折叠；折叠态去掉 nav/竖线后仍留有 NAV_FIT_MARGIN 余量才展开。
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const recalc = () => {
      const navWidth = measureRef.current?.offsetWidth ?? 0
      if (!navWidth) return
      if (navFitsRef.current) {
        if (bar.scrollWidth > bar.clientWidth) {
          navFitsRef.current = false
          setNavFits(false)
        }
        return
      }
      // 折叠态 scrollWidth 被钳制为 clientWidth，测不出剩余空隙；改用子元素自然宽求和
      // （弹性 flex 子项的自然需求宽计 0，测量副本与隐藏子项排除）估算真实占用。
      const GAP = 8
      const kids = (Array.from(bar.children) as HTMLElement[]).filter(
        (el) => el !== measureRef.current && el.offsetWidth > 0,
      )
      const natural =
        kids.reduce(
          (s, el) => (getComputedStyle(el).flexGrow === '0' ? s + el.offsetWidth : s),
          0,
        ) +
        Math.max(0, kids.length - 1) * GAP
      if (natural + navWidth + NAV_FIT_MARGIN <= bar.clientWidth) {
        navFitsRef.current = true
        setNavFits(true)
      }
    }
    const ro = new ResizeObserver(recalc)
    ro.observe(bar)
    for (const child of Array.from(bar.children)) ro.observe(child)
    return () => ro.disconnect()
  }, [])

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background pt-14 text-foreground">
      {/* 固定顶部导航栏（56px） */}
      <header className="fixed inset-x-0 top-0 z-40 h-14 border-b border-outline-variant/40 bg-surface-low/95 backdrop-blur-xl">
        <div ref={barRef} className="flex h-full items-center gap-2 px-3 sm:px-4">
          {/* 品牌 */}
          <div className="flex shrink-0 items-center gap-2.5">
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
            className={cn(
              'mx-1 h-6 w-px shrink-0 bg-outline-variant/60',
              navFits ? 'block' : 'hidden',
            )}
          />

          {/* 桌面端导航：宽度足够时显示，放不下整体折叠进汉堡 */}
          <nav className={cn('shrink-0 items-center gap-1', navFits ? 'flex' : 'hidden')}>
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

          {/* 导航宽度测量副本：常驻 DOM 但不布局不显示，仅供 recalc 读取 offsetWidth */}
          <nav
            ref={measureRef}
            aria-hidden
            inert
            className="pointer-events-none absolute left-0 top-0 invisible flex items-center gap-1"
          >
            {NAV_ITEMS.map((item) => (
              <span key={item.key} className="flex items-center gap-2 rounded-full px-3.5 py-2">
                <item.icon className="size-[17px] shrink-0" strokeWidth={1.8} />
                <span className="text-[13px] font-medium whitespace-nowrap">{item.label}</span>
              </span>
            ))}
          </nav>

          <div className="flex-1" />

          <QueuePanel />

          {/* 桌面端主题切换：跟随导航同开合，避免窄窗口下唯一入口落入汉堡 */}
          <div
            className={cn(
              'shrink-0 rounded-full bg-surface-container p-1',
              navFits ? 'block' : 'hidden',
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
