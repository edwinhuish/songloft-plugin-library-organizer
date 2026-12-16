/* 工作台目录包含/排除范围。路径均相对音乐根，规则取最长匹配，同级时排除优先。 */

import { formatFromFilename } from './types'

export type FolderScope = {
  included: string[]
  excluded: string[]
}

function normalizeScopeRel(rel: string): string | null {
  const raw = rel.trim().replace(/\\/g, '/')
  if (!raw) return null
  // 原始绝对路径必须先由调用方用音乐根校验并转换；这里不允许把 /etc 去掉首斜杠后误当曲库相对路径。
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return null
  const withoutScheme = raw.startsWith('music://') ? raw.slice('music://'.length) : raw
  const normalized = withoutScheme.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
  if (!normalized || normalized.split('/').some((segment) => segment === '..')) return null
  return normalized
}

/** 目录枚举结果转为批量操作路径；copy 保留附属文件，其它操作只处理音频/CUE。 */
export function folderItemsToActionPaths(
  action: string,
  items: { rel: string; name: string }[],
): string[] {
  return items
    .filter((item) => action === 'copy' || Boolean(formatFromFilename(item.name)))
    .map((item) => `music://${item.rel}`)
}

export function normalizeFolderScope(
  included: readonly string[],
  excluded: readonly string[] = [],
): FolderScope {
  const clean = (values: readonly string[]) =>
    Array.from(
      new Set(
        values
          .filter((value): value is string => typeof value === 'string')
          .map(normalizeScopeRel)
          .filter((value): value is string => value !== null),
      ),
    )
  return { included: clean(included), excluded: clean(excluded) }
}

type Rule = { kind: 'include' | 'exclude'; path: string }

function allRules(scope: FolderScope): Rule[] {
  return [
    ...scope.included.map((path) => ({ kind: 'include' as const, path })),
    ...scope.excluded.map((path) => ({ kind: 'exclude' as const, path })),
  ]
}

function isWithin(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`)
}

function deepestRule(scope: FolderScope, rel: string): Rule | null {
  let best: Rule | null = null
  for (const rule of allRules(scope)) {
    if (!isWithin(rel, rule.path)) continue
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.kind === 'exclude')
    ) {
      best = rule
    }
  }
  return best
}

export function folderScopeAllows(scope: FolderScope, rel: string): boolean {
  const normalized = normalizeScopeRel(rel)
  if (!normalized) return false
  return deepestRule(scope, normalized)?.kind === 'include'
}

/** 排除目录内若有更具体的包含例外，仍需进入该目录寻找例外分支。 */
export function folderScopeShouldTraverse(scope: FolderScope, rel: string): boolean {
  const normalized = normalizeScopeRel(rel)
  if (!normalized) return false
  if (folderScopeAllows(scope, normalized)) return true
  return scope.included.some(
    (included) => included !== normalized && isWithin(included, normalized),
  )
}

/** 父包含根已经覆盖子时，只保留父根；扫描时仍传入完整 scope 处理排除例外。 */
export function topLevelIncludedRels(included: readonly string[]): string[] {
  return included.filter((rel) => !included.some((other) => other !== rel && isWithin(rel, other)))
}
