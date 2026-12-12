import { useEffect, useState } from 'react'
import { fetchLibraryTree } from '@/lib/api'
import { listFolderPaths } from '@/lib/library'

/**
 * 曲库全部目录路径（深度优先）。
 *
 * 目录补全在多处弹窗里都会用到，这里做**模块级缓存**：整页生命周期内只请求一次
 * `/api/library/tree`，后续挂载直接复用结果；失败时清空缓存，下次挂载可重试。
 */
let cached: Promise<string[]> | null = null
/** 已挂载的目录输入框：缓存失效后立即重新拉取，不必等待弹窗重新挂载 */
const listeners = new Set<() => void>()

function loadFolderPaths(): Promise<string[]> {
  if (!cached) {
    cached = fetchLibraryTree()
      .then((res) => listFolderPaths(res.tree))
      .catch((err: unknown) => {
        cached = null
        throw err
      })
  }
  return cached
}

/** 目录结构可能变化（整理/转换/清理）后清除模块级缓存 */
export function invalidateFolderPaths(): void {
  cached = null
  for (const reload of listeners) reload()
}

export function useFolderPaths(): string[] {
  const [paths, setPaths] = useState<string[]>(() => [])
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let alive = true
    loadFolderPaths()
      .then((next) => {
        if (alive) setPaths(next)
      })
      // 补全候选拿不到时退化为「无候选」，不影响用户手输路径
      .catch(() => {
        if (alive) setPaths([])
      })
    return () => {
      alive = false
    }
  }, [revision])

  useEffect(() => {
    const reload = () => setRevision((value) => value + 1)
    listeners.add(reload)
    return () => {
      listeners.delete(reload)
    }
  }, [])

  return paths
}
