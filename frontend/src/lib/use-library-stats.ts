import { useEffect, useState } from 'react'
import { fetchLibraryStats } from '@/lib/api'

/**
 * 曲库统计快照（设置页统计卡）。
 *
 * 统计需要全库扫描，做**模块级缓存**：同一生命周期内只请求一次，操作完成
 * （整理/转换/清理等移动或删除文件）后由工作台调用 invalidateLibraryStats
 * 失效缓存，已挂载的统计卡立即重新拉取。
 */
type LibraryStats = Awaited<ReturnType<typeof fetchLibraryStats>>

let cached: Promise<LibraryStats> | null = null
/** 已挂载的统计卡：缓存失效后立即重新拉取，不必等待页面重挂载 */
const listeners = new Set<() => void>()

function loadLibraryStats(): Promise<LibraryStats> {
  if (!cached) {
    cached = fetchLibraryStats().catch((err: unknown) => {
      cached = null
      throw err
    })
  }
  return cached
}

/** 操作可能移动、删除或新增文件后清除统计缓存 */
export function invalidateLibraryStats(): void {
  cached = null
  for (const reload of listeners) reload()
}

export function useLibraryStats(): { stats: LibraryStats | null; loaded: boolean } {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ stats: LibraryStats | null; loaded: boolean }>(() => ({
    stats: null,
    loaded: false,
  }))

  useEffect(() => {
    let alive = true
    // 首次挂载延后发起：统计要全库扫描，让设置页首屏配置请求先走完，避免抢同一 VM
    const timer = window.setTimeout(
      () => {
        loadLibraryStats()
          .then((stats) => {
            if (alive) setState({ stats, loaded: true })
          })
          .catch(() => {
            // 失败只影响统计卡，不阻塞设置页其它区块
            if (alive) setState((prev) => ({ ...prev, loaded: true }))
          })
      },
      revision === 0 && !cached ? 1200 : 0,
    )
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [revision])

  useEffect(() => {
    const reload = () => setRevision((value) => value + 1)
    listeners.add(reload)
    return () => {
      listeners.delete(reload)
    }
  }, [])

  return state
}
