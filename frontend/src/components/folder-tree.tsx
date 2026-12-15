import { useMemo, useState } from 'react'
import {
  AudioLines,
  ChevronRight,
  CopyCheck,
  FileOutput,
  FileWarning,
  Fingerprint,
  Folder,
  FolderMinus,
  FolderOpen,
  Languages,
  ListTree,
  Loader2,
  MoreVertical,
  Replace,
  Scissors,
  Sparkles,
  SquarePen,
} from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { FolderNode } from '@/data/library'
import type { BatchActionKey } from '@/data/mock-data'
import { folderRelPath, selectionStateForRel } from '@/lib/folder-selection'
import type { FolderSelection, FolderSelectionState } from '@/lib/folder-selection'
import { cn } from '@/lib/utils'

/** 文件级批量操作的图标与标签，目录菜单的「音乐文件处理」子菜单复用（index 是目录级操作，不在此列） */
const FILE_ACTION_KEYS: BatchActionKey[] = [
  'garbled',
  'split',
  'zh',
  'voiceprint',
  'scrape',
  'organize',
  'duplicate',
  'convert',
  'replace',
  'loudness',
]

const FILE_ACTION_ICONS: Partial<Record<BatchActionKey, typeof Folder>> = {
  garbled: FileWarning,
  split: Scissors,
  zh: Languages,
  voiceprint: Fingerprint,
  scrape: Sparkles,
  organize: SquarePen,
  duplicate: CopyCheck,
  convert: FileOutput,
  replace: Replace,
  loudness: AudioLines,
}

const FILE_ACTION_LABELS: Partial<Record<BatchActionKey, string>> = {
  garbled: '乱码修复',
  split: '切割CUE音轨',
  zh: '简繁转换',
  voiceprint: '声纹识别',
  scrape: '联网检索',
  organize: '整理文件',
  duplicate: '重复文件检查',
  convert: '格式转换',
  replace: '替换文本',
  loudness: '音量均衡',
}

type FolderTreeProps = {
  root: FolderNode
  selection: FolderSelection
  onToggle: (id: string) => void
  onSelectAll: () => void
  onClear: () => void
  /** 当前包含规则数量；父目录已覆盖子目录时不重复统计 */
  effectiveCount: number
  /** 展开目录时按需拉取子目录（目录树逐层懒加载） */
  onExpand: (node: FolderNode) => void
  /** 正在加载子目录的节点 id */
  loadingIds: string[]
  /** 目录级操作入口：clean=清理空文件夹，index=同步曲库，其余为对该目录内音乐执行；rel 为相对曲库根的目录路径 */
  onFolderAction: (action: BatchActionKey | 'clean', rel: string, folderName: string) => void
}

export function FolderTree({
  root,
  selection,
  onToggle,
  onSelectAll,
  onClear,
  effectiveCount,
  onExpand,
  loadingIds,
  onFolderAction,
}: FolderTreeProps) {
  // 默认展开根节点与它的一级子目录：用户一眼能看到主要分类，深层目录按需展开
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set([root.id, ...(root.children ?? []).map((child) => child.id)]),
  )

  const loading = useMemo(() => new Set(loadingIds), [loadingIds])
  const ruleCount = selection.included.length + selection.excluded.length

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
        <div>
          <h2 className="text-[13px] font-medium tracking-wide text-muted-foreground uppercase">
            文件夹
          </h2>
          <p className="mt-1 text-[11px] text-muted-foreground/80">包含子目录，子级设置优先</p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onSelectAll}
            className="rounded-full px-2.5 py-1 text-[12px] font-medium text-primary transition-colors hover:bg-primary/10"
          >
            全选
          </button>
          <button
            type="button"
            onClick={onClear}
            disabled={ruleCount === 0}
            className="rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
          >
            清空
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {/* 不渲染「音乐」聚合根：根的一级子目录（downloads/favorite/music）直接作为顶层 */}
        {(root.children ?? []).map((child) => (
          <TreeNode
            key={child.id}
            root={root}
            node={child}
            depth={0}
            selection={selection}
            expanded={expanded}
            onToggle={onToggle}
            onToggleExpand={toggleExpand}
            onExpand={onExpand}
            loading={loading}
            onFolderAction={onFolderAction}
          />
        ))}
      </div>

      <div className="border-t border-outline-variant/50 px-4 py-3">
        <p className="text-[11px] text-muted-foreground">
          已选 <span className="font-medium text-foreground">{effectiveCount}</span> 个目录范围
          {selection.excluded.length > 0 && ` · 排除 ${selection.excluded.length} 项`}
        </p>
      </div>
    </div>
  )
}

function TreeNode({
  root,
  node,
  depth,
  selection,
  expanded,
  onToggle,
  onToggleExpand,
  onExpand,
  loading,
  onFolderAction,
}: {
  root: FolderNode
  node: FolderNode
  depth: number
  selection: FolderSelection
  expanded: Set<string>
  onToggle: (id: string) => void
  onToggleExpand: (id: string) => void
  onExpand: (node: FolderNode) => void
  loading: Set<string>
  onFolderAction: (action: BatchActionKey | 'clean', rel: string, folderName: string) => void
}) {
  const hasChildren = Boolean(node.children && node.children.length > 0)
  // 无预读：展开过一次且确认没有子目录的节点移除展开箭头
  const canExpand = hasChildren || !node.expandedOnce
  const isOpen = expanded.has(node.id)
  const isLoading = loading.has(node.id)
  const rel = folderRelPath(root, node)
  const selectionState = rel ? selectionStateForRel(selection, rel) : 'none'
  const isSelected = selectionState === 'selected'
  const isExcluded = selectionState === 'excluded'

  // 展开过（含确认无子目录）即视为已加载，不再重复请求；标记由 onExpand 写入
  const handleExpand = () => {
    if (!canExpand) return
    if (!isOpen) onExpand(node)
    onToggleExpand(node.id)
  }

  return (
    <div>
      <div
        className={cn(
          'group flex h-9 items-center gap-1 pr-2 transition-colors',
          isSelected
            ? 'bg-primary-container/70'
            : isExcluded
              ? 'bg-error/[0.04]'
              : 'hover:bg-accent/70',
        )}
        style={{ paddingLeft: depth * 14 + 2 }}
      >
        <button
          type="button"
          onClick={handleExpand}
          disabled={!canExpand}
          aria-label={isOpen ? '收起' : '展开'}
          aria-hidden={!canExpand}
          tabIndex={canExpand ? undefined : -1}
          className={cn(
            'grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors',
            canExpand ? 'hover:bg-foreground/8' : 'invisible',
          )}
        >
          {isLoading ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ChevronRight
              className={cn('size-4 transition-transform duration-200', isOpen && 'rotate-90')}
            />
          )}
        </button>

        <Checkbox
          checked={checkboxState(selectionState)}
          onCheckedChange={() => onToggle(node.id)}
          aria-label={`选择文件夹 ${node.name}`}
        />

        <button
          type="button"
          onClick={() => onToggle(node.id)}
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left"
        >
          {isOpen && hasChildren ? (
            <FolderOpen
              className={cn(
                'size-4 shrink-0',
                isSelected
                  ? 'text-primary'
                  : isExcluded
                    ? 'text-error/70'
                    : 'text-muted-foreground',
              )}
              strokeWidth={1.8}
            />
          ) : (
            <Folder
              className={cn(
                'size-4 shrink-0',
                isSelected
                  ? 'text-primary'
                  : isExcluded
                    ? 'text-error/70'
                    : 'text-muted-foreground',
              )}
              strokeWidth={1.8}
            />
          )}
          <span
            className={cn(
              'truncate text-[13px]',
              isSelected
                ? 'font-medium text-on-primary-container'
                : isExcluded
                  ? 'text-muted-foreground line-through decoration-error/40'
                  : 'text-foreground',
            )}
          >
            {node.name}
          </span>
          {isExcluded && (
            <span className="shrink-0 rounded-full bg-error/10 px-1.5 py-0.5 text-[10px] text-error">
              排除
            </span>
          )}
        </button>

        {/* 目录级操作：面向文件夹而非勾选的音乐，悬浮行时显示，与文件级批量操作区分 */}
        {rel && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`${node.name} 的目录操作`}
                className="invisible grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 hover:bg-foreground/8 hover:text-foreground focus-visible:visible focus-visible:opacity-100 data-[state=open]:visible data-[state=open]:opacity-100"
              >
                <MoreVertical className="size-3.5" strokeWidth={1.8} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem
                onSelect={() => onFolderAction('clean', rel, node.name)}
                className="gap-2.5 py-2"
              >
                <FolderMinus className="size-4 text-muted-foreground" strokeWidth={1.8} />
                <span className="leading-tight">
                  <span className="block text-[12.5px] font-medium">清理空文件夹</span>
                  <span className="block text-[10.5px] text-muted-foreground">
                    删除该目录范围内的空目录
                  </span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => onFolderAction('index', rel, node.name)}
                className="gap-2.5 py-2"
              >
                <ListTree className="size-4 text-muted-foreground" strokeWidth={1.8} />
                <span className="leading-tight">
                  <span className="block text-[12.5px] font-medium">同步曲库</span>
                  <span className="block text-[10.5px] text-muted-foreground">
                    扫描该目录，将未入库文件加入曲库
                  </span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {FILE_ACTION_KEYS.map((key) => {
                const Icon = FILE_ACTION_ICONS[key] ?? Folder
                return (
                  <DropdownMenuItem
                    key={key}
                    onSelect={() => onFolderAction(key, rel, node.name)}
                    className="gap-2.5 py-1.5"
                  >
                    <Icon className="size-4 text-muted-foreground" strokeWidth={1.8} />
                    <span className="text-[12.5px]">{FILE_ACTION_LABELS[key]}</span>
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {isOpen && (
        <div>
          {(node.children ?? []).map((child) => (
            <TreeNode
              key={child.id}
              root={root}
              node={child}
              depth={depth + 1}
              selection={selection}
              expanded={expanded}
              onToggle={onToggle}
              onToggleExpand={onToggleExpand}
              onExpand={onExpand}
              loading={loading}
              onFolderAction={onFolderAction}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function checkboxState(state: FolderSelectionState): boolean | 'indeterminate' {
  if (state === 'selected') return true
  if (state === 'indeterminate') return 'indeterminate'
  return false
}
