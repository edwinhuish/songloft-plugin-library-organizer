/* ============================================================
   写操作互斥锁：定时任务执行器与批量操作共用。
   两者都会移动/改写文件和歌曲元数据，并发执行可能互相覆盖。
   ============================================================ */

let occupiedBy: 'task' | 'action' | null = null

export function acquireRunLock(owner: 'task' | 'action'): boolean {
  if (occupiedBy !== null) return false
  occupiedBy = owner
  return true
}

export function releaseRunLock(owner: 'task' | 'action'): void {
  if (occupiedBy === owner) occupiedBy = null
}

/**
 * 以指定持有者执行临界区，结束时必定释放。
 * 若锁已被其他持有者占用（例如重入或并发调用），直接拒绝并返回 null，
 * 由调用方决定如何报告，避免静默绕过互斥。
 */
export async function withRunLock<T>(
  owner: 'task' | 'action',
  fn: () => Promise<T>,
): Promise<T | null> {
  if (!acquireRunLock(owner)) return null
  try {
    return await fn()
  } finally {
    releaseRunLock(owner)
  }
}

export function isRunLocked(): boolean {
  return occupiedBy !== null
}

export function getRunOwner(): 'task' | 'action' | null {
  return occupiedBy
}
