import { useState } from 'react'
import { Toaster } from 'sonner'
import { AppShell } from '@/components/layout/app-shell'
import type { PageKey } from '@/components/layout/app-shell'
import { ThemeProvider, useTheme } from '@/components/theme-provider'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LibraryWorkbenchPage } from '@/pages/library-workbench'
import { ScheduledTasksPage } from '@/pages/scheduled-tasks'

function AppContent() {
  const [page, setPage] = useState<PageKey>('library')
  const [mobileOpen, setMobileOpen] = useState(false)
  const { theme } = useTheme()

  return (
    <TooltipProvider>
      <AppShell
        page={page}
        onPageChange={setPage}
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
