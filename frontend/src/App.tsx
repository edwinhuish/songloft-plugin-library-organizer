import { useEffect, useState, useSyncExternalStore } from 'react'
import { Toaster } from 'sonner'
import { AppShell } from '@/components/layout/app-shell'
import { ThemeProvider, useTheme } from '@/components/theme-provider'
import { TooltipProvider } from '@/components/ui/tooltip'
import { parseHash, toHash } from '@/lib/router'
import type { RouteKey } from '@/lib/router'
import { LibraryWorkbenchPage } from '@/pages/library-workbench'
import { ScheduledTasksPage } from '@/pages/scheduled-tasks'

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
        {page === 'library' ? <LibraryWorkbenchPage /> : <ScheduledTasksPage />}
      </AppShell>

      <Toaster
        position="top-center"
        theme={theme}
        toastOptions={{
          classNames: {
            toast:
              'rounded-2xl border border-outline-variant/60 bg-surface-lowest text-foreground elevation-2',
            description: 'text-muted-foreground',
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
