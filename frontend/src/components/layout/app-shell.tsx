import type { ReactNode } from 'react'
import { CalendarClock, Disc3, HardDrive, Library, Menu, Moon, Sun, X } from 'lucide-react'

import { useTheme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type PageKey = 'library' | 'tasks'

const NAV_ITEMS: { key: PageKey; label: string; hint: string; icon: typeof Library }[] = [
  { key: 'library', label: '曲库工作台', hint: '文件夹与曲目管理', icon: Library },
  { key: 'tasks', label: '定时任务', hint: '周期化自动处理', icon: CalendarClock },
]

type AppShellProps = {
  page: PageKey
  onPageChange: (page: PageKey) => void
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

  const sidebar = (
    <div className="flex h-full flex-col bg-surface-low">
      {/* 品牌 */}
      <div className="flex items-center gap-3 px-5 pt-5 pb-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground elevation-1">
          <Disc3 className="size-5" strokeWidth={1.9} />
        </span>
        <div className="min-w-0 leading-tight">
          <p className="truncate text-[14px] font-medium">曲库管理台</p>
          <p className="truncate text-[10.5px] tracking-wide text-muted-foreground uppercase">
            Media Library
          </p>
        </div>
        <button
          type="button"
          onClick={() => onMobileOpenChange(false)}
          className="ml-auto grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-accent lg:hidden"
          aria-label="关闭菜单"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* 导航 */}
      <nav className="flex flex-col gap-1 px-3">
        {NAV_ITEMS.map((item) => {
          const active = page === item.key
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onPageChange(item.key)
                onMobileOpenChange(false)
              }}
              className={cn(
                'group flex items-center gap-3 rounded-full px-3.5 py-2.5 text-left transition-colors',
                active
                  ? 'bg-primary-container text-on-primary-container'
                  : 'text-foreground/80 hover:bg-accent',
              )}
            >
              <item.icon
                className={cn('size-[18px] shrink-0', active ? 'text-primary' : 'text-muted-foreground')}
                strokeWidth={active ? 2.1 : 1.8}
              />
              <span className="min-w-0 flex-1">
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
            </button>
          )
        })}
      </nav>

      <div className="flex-1" />

      {/* 容量 */}
      <div className="mx-3 mb-3 rounded-2xl bg-surface-container p-3.5">
        <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
          <HardDrive className="size-3.5" strokeWidth={1.9} />
          <span>曲库容量</span>
          <span className="ml-auto tabular-nums">1.24 / 2 TB</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-outline-variant/50">
          <div className="h-full w-[62%] rounded-full bg-primary" />
        </div>
      </div>

      {/* 主题切换 */}
      <div className="mx-3 mb-4 rounded-full bg-surface-container p-1">
        <div className="grid grid-cols-2 gap-1">
          <ThemeButton active={theme === 'light'} onClick={() => theme !== 'light' && toggleTheme()} icon={Sun}>
            明亮
          </ThemeButton>
          <ThemeButton active={theme === 'dark'} onClick={() => theme !== 'dark' && toggleTheme()} icon={Moon}>
            暗黑
          </ThemeButton>
        </div>
      </div>
    </div>
  )

  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      {/* 桌面端侧边栏 */}
      <aside className="hidden w-[244px] shrink-0 border-r border-outline-variant/40 lg:block">
        {sidebar}
      </aside>

      {/* 移动端抽屉 */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-[2px] animate-in fade-in-0"
            onClick={() => onMobileOpenChange(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-[260px] animate-in slide-in-from-left-4 duration-200 elevation-3">
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* 移动端菜单栏 */}
        <div className="flex h-14 shrink-0 items-center px-3 lg:hidden">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onMobileOpenChange(true)}
            aria-label="打开菜单"
          >
            <Menu className="size-5" />
          </Button>
        </div>

        <main className="relative min-h-0 flex-1 overflow-hidden">{children}</main>
      </div>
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
        'flex items-center justify-center gap-1.5 rounded-full py-1.5 text-[11.5px] font-medium transition-colors',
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