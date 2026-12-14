import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { RefreshCw } from 'lucide-react'
import { Toaster } from 'sonner'
import { AppShell } from '@/components/layout/app-shell'
import { ThemeProvider, useTheme } from '@/components/theme-provider'
import { TooltipProvider } from '@/components/ui/tooltip'
import { parseHash, toHash } from '@/lib/router'
import type { RouteKey } from '@/lib/router'
import { LibraryWorkbenchPage } from '@/pages/library-workbench'

// 次要页面按路由分包（首屏只加载曲库页），切到对应路由时再拉取 chunk。
// 产物 base 为 './'，chunk 以相对入口脚本自身的 URL 解析，落在同一
// static/assets/ 目录，命中宿主免认证静态路由。
const ActivityLogPage = lazy(() =>
  import('@/pages/activity-log').then((m) => ({ default: m.ActivityLogPage })),
)
const ScheduledTasksPage = lazy(() =>
  import('@/pages/scheduled-tasks').then((m) => ({ default: m.ScheduledTasksPage })),
)
const SettingsPage = lazy(() =>
  import('@/pages/settings').then((m) => ({ default: m.SettingsPage })),
)

/** 懒加载 chunk 就绪前的占位（与页面内加载态同一视觉语言） */
function PageFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <RefreshCw className="size-6 animate-spin text-muted-foreground" strokeWidth={1.6} />
    </div>
  )
}

/** 订阅 hash 变化；浏览器前进 / 后退与手动改地址都会触发 */
function subscribeHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

function getHashSnapshot() {
  return window.location.hash
}

function AppContent() {
  const hash = useSyncExternalStore(subscribeHash, getHashSnapshot)
  const page = parseHash(hash)
  const [mobileOpen, setMobileOpen] = useState(false)
  const { theme } = useTheme()

  // 地址栏归一化：空 hash、未知路径、末尾斜杠都重写为当前路由的规范形式
  // 用 replaceState 而非赋值 hash，避免污染前进 / 后退历史
  // 依赖里保留 hash：同页内的 `#/unknown-path` 与 `#/library` 解析结果相同，
  // 只依赖 page 会漏掉这类不改变路由键的变体
  useEffect(() => {
    const canonical = toHash(page)
    if (hash !== canonical) {
      window.history.replaceState(null, '', canonical)
    }
  }, [hash, page])

  const handlePageChange = (next: RouteKey) => {
    if (next !== page) window.location.hash = toHash(next)
  }

  return (
    <TooltipProvider>
      <AppShell
        page={page}
        onPageChange={handlePageChange}
        mobileOpen={mobileOpen}
        onMobileOpenChange={setMobileOpen}
      >
        <Suspense fallback={<PageFallback />}>
          {page === 'library' && <LibraryWorkbenchPage />}
          {page === 'tasks' && <ScheduledTasksPage />}
          {page === 'logs' && <ActivityLogPage />}
          {page === 'settings' && <SettingsPage />}
        </Suspense>
      </AppShell>

      <Toaster
        position="top-center"
        theme={theme}
        closeButton
        toastOptions={{
          closeButtonAriaLabel: '关闭',
          classNames: {
            toast:
              'group rounded-2xl border border-outline-variant/60 bg-surface-lowest text-foreground elevation-2',
            description: 'text-muted-foreground',
            // 关闭按钮只在悬停整条 toast（或按钮自身获得焦点）时浮现；
            // 配色与边框沿用 sonner 主题变量，这里只管显隐与过渡。
            // 用 hover:hover 媒体查询兜底触屏设备：那里没有悬停态，按钮保持常显可点。
            // sonner 默认把按钮排在左侧，且 transform translate(-35%,-35%) 骑左上角；
            // 这里覆盖定位，改为 translate(35%,-35%) 骑右上角边缘（与官方 RTL 布局一致）。
            closeButton:
              '!left-auto !right-0 [transform:translate(35%,-35%)]! transition-opacity duration-150 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100',
          },
        }}
      />
    </TooltipProvider>
  )
}

export default function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  )
}
