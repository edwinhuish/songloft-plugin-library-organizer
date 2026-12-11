import { useId } from 'react'
import { CalendarClock, CalendarDays, Repeat, Timer, Zap } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { IntervalUnit, ScheduleSpec } from '@/data/mock-data'
import {
  INTERVAL_UNITS,
  WEEKDAY_LABELS,
  computeNextRuns,
  formatRunTime,
  scheduleToCron,
  validateSchedule,
} from '@/lib/schedule'
import { cn } from '@/lib/utils'

const KINDS: { kind: ScheduleSpec['kind']; label: string; icon: typeof Timer }[] = [
  { kind: 'interval', label: '间隔执行', icon: Timer },
  { kind: 'daily', label: '每日', icon: CalendarClock },
  { kind: 'weekly', label: '每周', icon: CalendarDays },
  { kind: 'monthly', label: '每月', icon: CalendarDays },
  { kind: 'once', label: '单次', icon: Zap },
]

const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1)

/** 每类周期的默认值：切换类型时尽量沿用已有的时间点，避免用户重填 */
function switchKind(current: ScheduleSpec, kind: ScheduleSpec['kind']): ScheduleSpec {
  const time = 'time' in current ? current.time : '02:00'
  switch (kind) {
    case 'interval':
      return { kind, every: 1, unit: 'hour' }
    case 'daily':
      return { kind, time }
    case 'weekly':
      return { kind, weekdays: [1], time }
    case 'monthly':
      return { kind, days: [1], time }
    case 'once':
      return { kind, datetime: '' }
  }
}

type ScheduleEditorProps = {
  value: ScheduleSpec
  onChange: (value: ScheduleSpec) => void
  /** 预览基准时间，默认当前时刻 */
  now?: Date
}

/** 执行周期编辑器：分段切换周期类型 + 专属控件 + 实时校验与下次执行预览 */
export function ScheduleEditor({ value, onChange, now = new Date() }: ScheduleEditorProps) {
  const intervalInputId = useId()
  const error = validateSchedule(value, now)
  const runs = error ? [] : computeNextRuns(value, 3, now)
  const cron = scheduleToCron(value)

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-outline-variant/60 bg-surface-lowest p-3">
      {/* 周期类型切换：下划线标签页，不铺底色轨道 */}
      <div
        role="tablist"
        aria-label="执行周期类型"
        className="-mt-1 flex flex-wrap gap-0.5 border-b border-outline-variant/40"
      >
        {KINDS.map(({ kind, label, icon: Icon }) => {
          const active = value.kind === kind
          return (
            <button
              key={kind}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => !active && onChange(switchKind(value, kind))}
              className={cn(
                '-mb-px flex flex-1 items-center justify-center gap-1.5 border-b-2 px-2 py-2 text-[12px] font-medium whitespace-nowrap transition-colors',
                active
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-3.5 shrink-0" strokeWidth={1.9} />
              {label}
            </button>
          )
        })}
      </div>

      {/* 各类型专属控件 */}
      {value.kind === 'interval' && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={intervalInputId} className="text-[12px]">
              间隔
            </Label>
            <Input
              id={intervalInputId}
              type="number"
              min={1}
              max={INTERVAL_UNITS.find((unit) => unit.value === value.unit)?.max}
              value={value.every}
              onChange={(event) => {
                const next = Number(event.target.value)
                onChange({ ...value, every: Number.isFinite(next) ? Math.trunc(next) : 0 })
              }}
              className="h-9 w-[92px] rounded-lg text-[12.5px] tabular-nums"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label className="text-[12px]">单位</Label>
            <Select
              value={value.unit}
              onValueChange={(unit) => onChange({ ...value, unit: unit as IntervalUnit, every: 1 })}
            >
              <SelectTrigger className="h-9 w-[104px] text-[12.5px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERVAL_UNITS.map((unit) => (
                  <SelectItem key={unit.value} value={unit.value}>
                    每 {unit.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="pb-2 text-[11px] text-muted-foreground">
            {value.unit === 'minute'
              ? '按整点分钟对齐，例如每 15 分钟在 :00、:15、:30、:45 触发'
              : value.unit === 'hour'
                ? '按整点对齐，例如每 6 小时在 00:00、06:00、12:00、18:00 触发'
                : '按自然日对齐，每天 00:00 触发'}
          </p>
        </div>
      )}

      {value.kind === 'daily' && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${intervalInputId}-time`} className="text-[12px]">
              每天执行时间
            </Label>
            <Input
              id={`${intervalInputId}-time`}
              type="time"
              value={value.time}
              onChange={(event) => onChange({ ...value, time: event.target.value })}
              className="h-9 w-[132px] rounded-lg text-[12.5px] tabular-nums"
            />
          </div>
          <p className="pb-2 text-[11px] text-muted-foreground">每天固定在该时间触发一次</p>
        </div>
      )}

      {value.kind === 'weekly' && (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1.5">
            <Label className="text-[12px]">星期（可多选）</Label>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_LABELS.map((label, day) => {
                const active = value.weekdays.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      onChange({
                        ...value,
                        weekdays: active
                          ? value.weekdays.filter((item) => item !== day)
                          : [...value.weekdays, day].sort((a, b) => a - b),
                      })
                    }
                    className={cn(
                      'min-w-[52px] rounded-full border px-2.5 py-1 text-[12px] transition-colors',
                      active
                        ? 'border-primary/40 bg-primary/12 text-primary'
                        : 'border-outline-variant/70 text-foreground hover:bg-accent',
                    )}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${intervalInputId}-week-time`} className="text-[12px]">
              执行时间
            </Label>
            <Input
              id={`${intervalInputId}-week-time`}
              type="time"
              value={value.time}
              onChange={(event) => onChange({ ...value, time: event.target.value })}
              className="h-9 w-[132px] rounded-lg text-[12.5px] tabular-nums"
            />
          </div>
        </div>
      )}

      {value.kind === 'monthly' && (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1.5">
            <Label className="text-[12px]">日期（可多选，1–31 号）</Label>
            <div className="grid grid-cols-7 gap-1">
              {MONTH_DAYS.map((day) => {
                const active = value.days.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      onChange({
                        ...value,
                        days: active
                          ? value.days.filter((item) => item !== day)
                          : [...value.days, day].sort((a, b) => a - b),
                      })
                    }
                    className={cn(
                      'h-7 rounded-lg border text-[11.5px] tabular-nums transition-colors',
                      active
                        ? 'border-primary/40 bg-primary/12 text-primary'
                        : 'border-outline-variant/60 text-foreground hover:bg-accent',
                    )}
                  >
                    {day}
                  </button>
                )
              })}
            </div>
            <p className="text-[11px] text-muted-foreground">
              当月不存在的日期（如 2 月 30 日）自动跳过
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${intervalInputId}-month-time`} className="text-[12px]">
              执行时间
            </Label>
            <Input
              id={`${intervalInputId}-month-time`}
              type="time"
              value={value.time}
              onChange={(event) => onChange({ ...value, time: event.target.value })}
              className="h-9 w-[132px] rounded-lg text-[12.5px] tabular-nums"
            />
          </div>
        </div>
      )}

      {value.kind === 'once' && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${intervalInputId}-once`} className="text-[12px]">
            执行时间（精确到秒）
          </Label>
          <Input
            id={`${intervalInputId}-once`}
            type="datetime-local"
            step={1}
            value={value.datetime}
            onChange={(event) => onChange({ ...value, datetime: event.target.value })}
            className="h-9 w-full max-w-[240px] rounded-lg text-[12.5px] tabular-nums"
          />
          <p className="text-[11px] text-muted-foreground">
            仅在该时间点触发一次，执行后任务自动暂停
          </p>
        </div>
      )}

      {/* 校验与预览 */}
      <div className="border-t border-outline-variant/40 pt-2.5">
        {error ? (
          <p className="text-[11.5px] text-destructive" role="alert">
            {error}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground">
                <Repeat className="size-3.5 shrink-0" strokeWidth={1.9} />
                接下来 3 次执行
              </span>
              {cron && (
                <span className="font-mono text-[10.5px] text-muted-foreground/80">{cron}</span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {runs.map((run, index) => (
                <span
                  key={`${run.getTime()}-${index}`}
                  className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 text-[11.5px] tabular-nums"
                >
                  <span className="text-muted-foreground">{index + 1}</span>
                  {formatRunTime(run, now)}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
