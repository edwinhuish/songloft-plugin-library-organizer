import { Copy, FolderCog, FileWarning, Languages, Scissors, Sparkles } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { SubtaskType } from '@/data/mock-data'

export const SUBTASK_ICONS: Record<SubtaskType, LucideIcon> = {
  copy: Copy,
  'split-cue': Scissors,
  scrape: Sparkles,
  garbled: FileWarning,
  'zh-convert': Languages,
  organize: FolderCog,
}
