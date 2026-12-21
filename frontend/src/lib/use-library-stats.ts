import { useEffect, useState } from 'react'
import { fetchDiskStats, fetchLibraryStats } from '@/lib/api'
import type { LibraryDiskStats, LibraryStatsSummary } from '@/lib/api'

/**
 * 曲库统计快照（设置页曲库统计分区：统计卡与曲库汇总胶囊行）。
 *
 * 后端把统计拆成两档：轻量统计（宿主歌曲表聚合，响应恒快）与磁盘概况
 * （整库遍历才能得出文件夹数与未入库文件数）。两档各自做**模块级缓存**：
 * 同一生命周期内只请求一次，操作完成（整理/转换/清理等移动或删除文件）后
 * 操作完成后调用 invalidateLibraryStats 失效缓存，已挂载的统计卡立即重新拉取。
 *
 * 磁盘概况延后发起：遍历可能吃满 VM 一段时间，让设置页首屏配置请求先走完，
 * 避免抢同一 VM（后端遍历虽已让出，仍按请求 FIFO 排队）。后端返回 pending
 * （后台整库扫描进行中）时按 DISK_POLL_INTERVAL_MS 轮询直到数字落地。
 */
type StatsState = { stats: LibraryStatsSummary | null; loaded: boolean; refreshing: boolean }
type DiskState = { disk: LibraryDiskStats | null }

/** pending 轮询间隔与上限：整库扫描在 NAS 上可达数分钟，轮询到上限后停住
 *  展示占位，避免无限请求；用户再次进入页面时会重新开始轮询 */
const DISK_POLL_INTERVAL_MS = 3000
const DISK_POLL_MAX = 20

let cached: Promise<LibraryStatsSummary> | null = null
let cachedDisk: Promise<LibraryDiskStats> | null = null
/** 下一次 loadDiskStats 是否强制服务端重扫（设置页「重新扫描」按钮置位） */
let forceDiskRefresh = false
/** 已挂载的统计卡：缓存失效后立即重新拉取，不必等待页面重挂载 */
const listeners = new Set<() => void>()

function loadLibraryStats(): Promise<LibraryStatsSummary> {
  if (!cached) {
    cached = fetchLibraryStats().catch((err: unknown) => {
      cached = null
      throw err
    })
  }
  return cached
}

function loadDiskStats(): Promise<LibraryDiskStats> {
  if (!cachedDisk) {
    const refresh = forceDiskRefresh
    forceDiskRefresh = false
    cachedDisk = fetchDiskStats({ refresh }).then(
      (disk) => {
        // pending 表示后台扫描尚未完成：占位结果不进缓存，让下一轮轮询重新请求
        if (disk.pending) cachedDisk = null
        return disk
      },
      (err: unknown) => {
        cachedDisk = null
        throw err
      },
    )
  }
  return cachedDisk
}

/** 操作可能移动、删除或新增文件后清除两档统计缓存；
 *  refreshDisk=true 时同时要求服务端跳过缓存强制重扫（设置页重新扫描按钮） */
export function invalidateLibraryStats(options: { refreshDisk?: boolean } = {}): void {
  cached = null
  cachedDisk = null
  forceDiskRefresh = options.refreshDisk === true
  for (const reload of listeners) reload()
}

export function useLibraryStats(): StatsState & DiskState {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<StatsState>(() => ({
    stats: null,
    loaded: false,
    refreshing: false,
  }))
  const [diskState, setDiskState] = useState<DiskState>(() => ({ disk: null }))

  useEffect(() => {
    let alive = true
    // 两档都完成后才结束「重新扫描」的进行态（磁盘扫描可能持续轮询）
    let statsDone = false
    let diskDone = false
    const settleRefresh = () => {
      if (alive && statsDone && diskDone) {
        setState((prev) => (prev.refreshing ? { ...prev, refreshing: false } : prev))
      }
    }
    loadLibraryStats()
      .then((stats) => {
        if (!alive) return
        statsDone = true
        setState((prev) => ({ ...prev, stats, loaded: true }))
        settleRefresh()
      })
      .catch(() => {
        // 失败只影响统计卡，不阻塞设置页其它区块
        if (!alive) return
        statsDone = true
        setState((prev) => ({ ...prev, loaded: true }))
        settleRefresh()
      })
    // 磁盘概况延后发起：首次挂载让首屏配置请求先走完；操作后的失效刷新立即拉取。
    // pending（后台扫描进行中）时按 3s 轮询，直到数字落地或达到轮询上限。
    let pollTimer: number | null = null
    let attempts = 0
    const requestDisk = (delay: number) => {
      pollTimer = window.setTimeout(() => {
        if (!alive) return
        attempts += 1
        loadDiskStats()
          .then((disk) => {
            if (!alive) return
            setDiskState({ disk })
            if (disk.pending && attempts < DISK_POLL_MAX) {
              requestDisk(DISK_POLL_INTERVAL_MS)
              return
            }
            diskDone = true
            settleRefresh()
          })
          .catch(() => {
            // 失败只影响「文件夹 · 待整理」行，占位文案保持显示
            diskDone = true
            settleRefresh()
          })
      }, delay)
    }
    requestDisk(revision === 0 && !cachedDisk ? 1200 : 0)
    return () => {
      alive = false
      if (pollTimer !== null) window.clearTimeout(pollTimer)
    }
  }, [revision])

  useEffect(() => {
    const reload = () => {
      setState((prev) => ({ ...prev, refreshing: true }))
      setRevision((value) => value + 1)
    }
    listeners.add(reload)
    return () => {
      listeners.delete(reload)
    }
  }, [])

  return { ...state, ...diskState }
}
