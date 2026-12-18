import type { FolderNode } from '@/data/library'

/**
 * 懒加载目录树的选择规则。
 *
 * 默认不选；included/excluded 都是相对音乐根的前缀。匹配时取最长的规则，
 * 因此「包含 Album」+「排除 Album/Disc 2」与「排除 Album」+「包含 Album/Disc 2」
 * 都能准确表达，重新包含子目录不会影响兄弟分支。
 */
export type FolderSelection = {
  included: string[]
  excluded: string[]
}

export const EMPTY_FOLDER_SELECTION: FolderSelection = { included: [], excluded: [] }

export function normalizeRelPath(rel: string): string {
  return rel
    .replace(/\\/g, '/')
    .replace(/^music:\/\//, '')
    .replace(/^\/+|\/+$/g, '')
}

export function isWithinRel(path: string, parent: string): boolean {
  const child = normalizeRelPath(path)
  const root = normalizeRelPath(parent)
  if (!root) return child !== ''
  return child === root || child.startsWith(`${root}/`)
}

function unique(relPaths: string[]): string[] {
  return Array.from(new Set(relPaths.map(normalizeRelPath).filter(Boolean)))
}

/** 找到节点相对音乐根的路径；root 返回 ''。 */
export function folderRelPath(root: FolderNode, target: FolderNode): string {
  const targetPath = target.path.replace(/\\/g, '/').replace(/\/+$/, '')
  const rootPath = root.path.replace(/\\/g, '/').replace(/\/+$/, '')
  if (targetPath === rootPath) return ''
  if (targetPath.startsWith(`${rootPath}/`))
    return normalizeRelPath(targetPath.slice(rootPath.length))
  return normalizeRelPath(target.path)
}

type SelectionRule = { kind: 'include' | 'exclude'; path: string }

function rules(selection: FolderSelection): SelectionRule[] {
  return [
    ...selection.included.map((item) => ({
      kind: 'include' as const,
      path: normalizeRelPath(item),
    })),
    ...selection.excluded.map((item) => ({
      kind: 'exclude' as const,
      path: normalizeRelPath(item),
    })),
  ].filter((rule) => Boolean(rule.path))
}

function deepestRule(selection: FolderSelection, rel: string): SelectionRule | null {
  const path = normalizeRelPath(rel)
  const candidates = rules(selection).filter((rule) => isWithinRel(path, rule.path))
  candidates.sort((a, b) => b.path.length - a.path.length || (a.kind === 'exclude' ? -1 : 1))
  return candidates[0] ?? null
}

function deepestAncestorRule(selection: FolderSelection, path: string): SelectionRule | null {
  const candidates = rules(selection).filter(
    (rule) => rule.path !== path && isWithinRel(path, rule.path),
  )
  candidates.sort((a, b) => b.path.length - a.path.length || (a.kind === 'exclude' ? -1 : 1))
  return candidates[0] ?? null
}

export function selectionAllowsRel(selection: FolderSelection, rel: string): boolean {
  return deepestRule(selection, rel)?.kind === 'include'
}

/** 切换某个目录；root 的相对路径为空，调用方应直接忽略。 */
export function toggleFolderSelection(previous: FolderSelection, rel: string): FolderSelection {
  const path = normalizeRelPath(rel)
  if (!path) return previous
  const included = unique(previous.included)
  const excluded = unique(previous.excluded)
  const effective = deepestRule(previous, path)?.kind ?? 'exclude'
  const ancestor = deepestAncestorRule(previous, path)

  if (effective === 'include') {
    // 用当前目录的新状态替换整棵旧子树，避免留下相互冗余的子级规则。
    const nextIncluded = included.filter((item) => !isWithinRel(item, path))
    if (ancestor?.kind === 'include') {
      // 父级仍包含：只需增加一条更具体的排除规则。
      return {
        included: nextIncluded,
        excluded: unique([...excluded.filter((item) => !isWithinRel(item, path)), path]),
      }
    }
    // 父级本来就排除/未选：移除当前包含后回到父级状态，不再添加排除。
    return {
      included: nextIncluded,
      excluded: excluded.filter((item) => !isWithinRel(item, path)),
    }
  }

  const nextExcluded = excluded.filter((item) => !isWithinRel(item, path))
  if (ancestor?.kind === 'include') {
    // 父级包含已覆盖当前目录，移除子级排除即可，无需重复添加 include。
    return {
      included: included.filter((item) => !isWithinRel(item, path)),
      excluded: nextExcluded,
    }
  }

  // 父级排除或默认未选：显式包含当前子树。若父级是排除，此 include 是例外。
  return {
    included: unique([...included.filter((item) => !isWithinRel(item, path)), path]),
    excluded: nextExcluded,
  }
}

/**
 * 规则状态。'excluded' 只描述规则本身（排除规则仍会提交给后端）；
 * 树节点展示一律走 displayStateForNode——排除与未勾选在 UI 上同样显示为未勾选。
 */
export type FolderSelectionState = 'selected' | 'excluded' | 'indeterminate' | 'none'

export function selectionStateForRel(
  selection: FolderSelection,
  rel: string,
): FolderSelectionState {
  const path = normalizeRelPath(rel)
  if (!path) return selection.included.length > 0 ? 'indeterminate' : 'none'
  const effective = deepestRule(selection, path)?.kind ?? 'exclude'
  const descendantRules = [...selection.included, ...selection.excluded].some(
    (rule) => rule !== path && isWithinRel(rule, path),
  )
  if (descendantRules) return 'indeterminate'
  if (effective === 'include') return 'selected'
  return deepestRule(selection, path) ? 'excluded' : 'none'
}

/**
 * 树节点勾选框的展示状态：排除一律按未勾选渲染（不显示删除线与「排除」标识）。
 * 父目录在自身包含、而其已加载子目录全部未勾选时也显示为未勾选，
 * 与「取消全部子目录 = 父目录不选」的直觉一致。
 */
export function displayStateForNode(
  selection: FolderSelection,
  rel: string,
  childrenRels: string[],
): FolderSelectionState {
  const path = normalizeRelPath(rel)
  if (!path) return 'none'
  const state = selectionStateForRel(selection, path)
  if (state !== 'indeterminate') return state
  // indeterminate 只可能来自子级规则；若已加载的子目录没有一个是「选中」，
  // 父目录应显示为未勾选而不是半选。
  const anyChildSelected = childrenRels.some(
    (childRel) => selectionStateForRel(selection, childRel) === 'selected',
  )
  return anyChildSelected ? 'indeterminate' : 'excluded'
}

/** 请求使用的目录列表：父包含根已覆盖子时只提交父根，排除例外仍完整保留。 */
export function selectionToRequestPaths(selection: FolderSelection): {
  includedDirs: string[]
  excludedDirs: string[]
} {
  const included = unique(selection.included)
  return {
    includedDirs: included.filter(
      (rel) => !included.some((other) => other !== rel && isWithinRel(rel, other)),
    ),
    excludedDirs: unique(selection.excluded),
  }
}
