import type { ReactNode } from 'react'
import {
  CalendarClock,
  Check,
  Disc3,
  HardDrive,
  Library,
  Menu,
  Moon,
  ScrollText,
  Settings,
  Sun,
} from 'lucide-react'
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

export function AppShell({
  page,
  onPageChange,
  mobileOpen,
  onMobileOpenChange,
  children,
}: AppShellProps) {
  const { theme, toggleTheme } = useTheme()

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background pt-14 text-foreground">
      {/* 固定顶部导航栏（56px） */}
      <header className="fixed inset-x-0 top-0 z-40 h-14 border-b border-outline-variant/40 bg-surface-low/95 backdrop-blur-xl">
        <div className="flex h-full items-center gap-2 px-3 sm:px-4">
          {/* 品牌 */}
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground elevation-1">
              <Disc3 className="size-[18px]" strokeWidth={1.9} />
            </span>
            <div className="hidden min-w-0 leading-tight sm:block">
              <p className="truncate text-[13.5px] font-medium">曲库管理台</p>
              <p className="truncate text-[10px] tracking-wide text-muted-foreground uppercase">
                Media Library
              </p>
            </div>
          </div>

          <span className="mx-1 hidden h-6 w-px shrink-0 bg-outline-variant/60 lg:block" />

          {/* 桌面端导航 */}
          <nav className="hidden items-center gap-1 lg:flex">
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

          {/* 曲库容量 */}
          <div className="hidden shrink-0 items-center gap-2 rounded-full bg-surface-container px-3 py-1.5 md:flex">
            <HardDrive className="size-3.5 text-muted-foreground" strokeWidth={1.9} />
            <span className="text-[11.5px] text-muted-foreground">曲库容量</span>
            <span className="text-[11.5px] tabular-nums">1.24 / 2 TB</span>
            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-outline-variant/50">
              <div className="h-full w-[62%] rounded-full bg-primary" />
            </div>
          </div>

          {/* 桌面端主题切换 */}
          <div className="hidden shrink-0 rounded-full bg-surface-container p-1 lg:block">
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
                className="shrink-0 lg:hidden"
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

              <div className="flex items-center gap-2 px-3 py-2 text-[11.5px] text-muted-foreground">
                <HardDrive className="size-3.5 shrink-0" strokeWidth={1.9} />
                <span>曲库容量</span>
                <span className="ml-auto tabular-nums">1.24 / 2 TB</span>
              </div>
              <div className="px-3 pb-2">
                <div className="h-1.5 overflow-hidden rounded-full bg-outline-variant/50">
                  <div className="h-full w-[62%] rounded-full bg-primary" />
                </div>
              </div>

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
