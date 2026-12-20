/* ============================================================
   音乐文件枚举

   目录树上的批量操作需要把目录展开为文件清单。
   ============================================================ */

import { fsReadDir } from './fs-guard'
import { joinPath } from './music-root'

export type CopyFileItem = {
  /** 相对音乐根的路径，统一 / 分隔 */
  rel: string
  name: string
}

/** 递归枚举音乐目录下的全部文件（含附属文件，由调用方按需过滤） */
export async function listMusicFilesRecursively(rootRel: string): Promise<CopyFileItem[]> {
  const out: CopyFileItem[] = []
  const MAX_DEPTH = 32

  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new Error(`目录层级超过 ${MAX_DEPTH} 层：${rel || '/'}`)
    let items: { name: string; isDir: boolean }[]
    try {
      items = await fsReadDir(`music://${rel}`)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error(`无法读取源目录 ${rel || '/'}：${detail}`)
    }
    for (const item of items) {
      if (!item.name || item.name === '.' || item.name === '..' || item.name.includes('/')) {
        throw new Error(`源目录包含非法文件名：${item.name}`)
      }
      const childRel = joinPath(rel, item.name)
      if (item.isDir) {
        await walk(childRel, depth + 1)
      } else {
        out.push({ rel: childRel, name: item.name })
      }
    }
  }

  await walk(rootRel, 0)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}
