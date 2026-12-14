/** 格式徽章配色（key 为大写格式名），曲目表格与曲目详情抽屉共用 */
export const FORMAT_STYLE: Record<string, string> = {
  FLAC: 'border-primary/35 bg-primary/15 text-primary',
  WAV: 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  APE: 'border-violet-500/30 bg-violet-500/12 text-violet-700 dark:text-violet-300',
  MP3: 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  M4A: 'border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  CUE: 'border-orange-500/30 bg-orange-500/12 text-orange-700 dark:text-orange-300',
}

export const DEFAULT_FORMAT_STYLE =
  'border-outline-variant/60 bg-surface-container text-muted-foreground'
