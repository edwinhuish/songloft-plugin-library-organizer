import {
  AudioLines,
  Fingerprint,
  FolderCog,
  FileWarning,
  Languages,
  ListTree,
  Scissors,
  Sparkles,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { SubtaskType } from '@/data/mock-data'

export const SUBTASK_ICONS: Record<SubtaskType, LucideIcon> = {
  'split-cue': Scissors,
  voiceprint: Fingerprint,
  scrape: Sparkles,
  garbled: FileWarning,
  'zh-convert': Languages,
  organize: FolderCog,
  index: ListTree,
  loudness: AudioLines,
}
