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

export function isRunLocked(): boolean {
  return occupiedBy !== null
}

export function getRunOwner(): 'task' | 'action' | null {
  return occupiedBy
}
