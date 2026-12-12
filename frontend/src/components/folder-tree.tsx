import { useMemo, useState } from 'react'
import { ChevronRight, Folder, FolderOpen } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import type { FolderNode, Track } from '@/data/library'
import { collectFolderIds, countTracks } from '@/lib/library'
import { cn } from '@/lib/utils'

type FolderTreeProps = {
  root: FolderNode
  /** 全部曲目，用于统计每个文件夹下的曲目数 */
  tracks: Track[]
  selectedIds: string[]
  onToggle: (id: string) => void
  onSelectAll: () => void
  onClear: () => void
  /** 折叠掉子目录后的顶层选中数量 */
  effectiveCount: number
}

export function FolderTree({
  root,
  tracks,
  selectedIds,
  onToggle,
  onSelectAll,
  onClear,
  effectiveCount,
}: FolderTreeProps) {
  // 默认展开根节点与它的一级子目录：用户一眼能看到主要分类，深层目录按需展开
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set([root.id, ...(root.children ?? []).map((child) => child.id)]),
  )

  const selected = useMemo(() => new Set(selectedIds), [selectedIds])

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
          <p className="mt-1 text-[11px] text-muted-foreground/80">支持多选，含全部子文件夹</p>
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
            disabled={selectedIds.length === 0}
            className="rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
          >
            清空
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <TreeNode
          node={root}
          depth={0}
          tracks={tracks}
          selected={selected}
          expanded={expanded}
          onToggle={onToggle}
          onToggleExpand={toggleExpand}
        />
      </div>

      <div className="border-t border-outline-variant/50 px-4 py-3">
        <p className="text-[11px] text-muted-foreground">
          已选 <span className="font-medium text-foreground">{effectiveCount}</span> 个文件夹
          {selectedIds.length > effectiveCount && ' · 已含全部子文件夹'}
        </p>
      </div>
    </div>
  )
}

function TreeNode({
  node,
  depth,
  tracks,
  selected,
  expanded,
  onToggle,
  onToggleExpand,
}: {
  node: FolderNode
  depth: number
  tracks: Track[]
  selected: Set<string>
  expanded: Set<string>
  onToggle: (id: string) => void
  onToggleExpand: (id: string) => void
}) {
  const hasChildren = Boolean(node.children && node.children.length > 0)
  const isOpen = expanded.has(node.id)
  const isSelected = selected.has(node.id)
  const count = countTracks(node, tracks)
  const childIds = collectFolderIds(node)

  // 子文件夹全选时父级显示为已选（半选态交由 Checkbox 的 indeterminate 表达）
  const selectedChildCount = childIds.filter((id) => selected.has(id)).length
  const allSelected = selectedChildCount === childIds.length
  const someSelected = selectedChildCount > 0 && !allSelected

  return (
    <div>
      <div
        className={cn(
          'group flex h-9 items-center gap-1 pr-2 transition-colors',
          isSelected ? 'bg-primary-container/70' : 'hover:bg-accent/70',
        )}
        style={{ paddingLeft: depth * 14 + 2 }}
      >
        <button
          type="button"
          onClick={() => hasChildren && onToggleExpand(node.id)}
          aria-label={isOpen ? '收起' : '展开'}
          className={cn(
            'grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8',
            !hasChildren && 'invisible',
          )}
        >
          <ChevronRight
            className={cn('size-4 transition-transform duration-200', isOpen && 'rotate-90')}
          />
        </button>

        <Checkbox
          checked={allSelected ? true : someSelected ? 'indeterminate' : false}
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
                isSelected ? 'text-primary' : 'text-muted-foreground',
              )}
              strokeWidth={1.8}
            />
          ) : (
            <Folder
              className={cn(
                'size-4 shrink-0',
                isSelected ? 'text-primary' : 'text-muted-foreground',
              )}
              strokeWidth={1.8}
            />
          )}
          <span
            className={cn(
              'truncate text-[13px]',
              isSelected ? 'font-medium text-on-primary-container' : 'text-foreground',
              node.id === 'root' && 'font-medium',
            )}
          >
            {node.name}
          </span>
          <span
            className={cn(
              'ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] tabular-nums',
              isSelected
                ? 'bg-primary/15 text-on-primary-container'
                : 'text-muted-foreground/80 group-hover:text-muted-foreground',
            )}
          >
            {count}
          </span>
        </button>
      </div>

      {hasChildren && isOpen && (
        <div>
          {node.children!.map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              tracks={tracks}
              selected={selected}
              expanded={expanded}
              onToggle={onToggle}
              onToggleExpand={onToggleExpand}
            />
          ))}
        </div>
      )}
    </div>
  )
}
