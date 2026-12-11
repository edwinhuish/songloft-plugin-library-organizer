import { Fragment, useId } from 'react'
import { Repeat } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { MultiSelect } from '@/components/ui/multi-select'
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
  WEEKDAY_SHORT,
  computeNextRuns,
  formatRunTime,
  scheduleToCron,
  validateSchedule,
} from '@/lib/schedule'
import { cn } from '@/lib/utils'

const KINDS: { kind: ScheduleSpec['kind']; label: string }[] = [
  { kind: 'interval', label: '间隔' },
  { kind: 'daily', label: '每天' },
  { kind: 'weekly', label: '每周' },
  { kind: 'monthly', label: '每月' },
  { kind: 'once', label: '仅一次' },
]

const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1)
const MONTH_DAY_OPTIONS = MONTH_DAYS.map(String)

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

/**
 * 执行周期编辑器：一行「类型 + 参数」，下方一行执行预览。
 * 类型下拉决定右侧出现哪些参数控件，避免标签页与日期网格占据过多高度。
 */
export function ScheduleEditor({ value, onChange, now = new Date() }: ScheduleEditorProps) {
  const baseId = useId()
  const error = validateSchedule(value, now)
  const runs = error ? [] : computeNextRuns(value, 3, now)
  const cron = scheduleToCron(value)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={value.kind}
          onValueChange={(kind) =>
            kind !== value.kind && onChange(switchKind(value, kind as ScheduleSpec['kind']))
          }
        >
          <SelectTrigger
            aria-label="执行周期类型"
            className="h-9 w-[86px] shrink-0 rounded-lg text-[12.5px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KINDS.map((item) => (
              <SelectItem key={item.kind} value={item.kind}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {value.kind === 'interval' && (
          <>
            <span className="text-[12px] text-muted-foreground">每</span>
            <Input
              aria-label="间隔数量"
              type="number"
              min={1}
              max={INTERVAL_UNITS.find((unit) => unit.value === value.unit)?.max}
              value={value.every}
              onChange={(event) => {
                const next = Number(event.target.value)
                onChange({ ...value, every: Number.isFinite(next) ? Math.trunc(next) : 0 })
              }}
              className="h-9 w-[72px] rounded-lg text-[12.5px] tabular-nums"
            />
            <Select
              value={value.unit}
              onValueChange={(unit) => onChange({ ...value, unit: unit as IntervalUnit, every: 1 })}
            >
              <SelectTrigger
                aria-label="间隔单位"
                className="h-9 w-[84px] rounded-lg text-[12.5px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERVAL_UNITS.map((unit) => (
                  <SelectItem key={unit.value} value={unit.value}>
                    {unit.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        )}

        {value.kind === 'daily' && (
          <Input
            aria-label="每天执行时间"
            type="time"
            value={value.time}
            onChange={(event) => onChange({ ...value, time: event.target.value })}
            className="h-9 w-[126px] rounded-lg text-[12.5px] tabular-nums"
          />
        )}

        {value.kind === 'weekly' && (
          <>
            <div className="flex items-center gap-1" role="group" aria-label="星期">
              {WEEKDAY_SHORT.map((label, day) => {
                const active = value.weekdays.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={active}
                    aria-label={`周${label}`}
                    onClick={() =>
                      onChange({
                        ...value,
                        weekdays: active
                          ? value.weekdays.filter((item) => item !== day)
                          : [...value.weekdays, day].sort((a, b) => a - b),
                      })
                    }
                    className={cn(
                      'size-7 rounded-full border text-[11.5px] transition-colors',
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
            <Input
              aria-label="每周执行时间"
              type="time"
              value={value.time}
              onChange={(event) => onChange({ ...value, time: event.target.value })}
              className="h-9 w-[126px] rounded-lg text-[12.5px] tabular-nums"
            />
          </>
        )}

        {value.kind === 'monthly' && (
          <>
            <div className="w-[168px] shrink-0">
              <MultiSelect
                options={MONTH_DAY_OPTIONS}
                value={value.days.map(String)}
                onChange={(next) => onChange({ ...value, days: next.map(Number) })}
                placeholder="选择日期"
                aria-label="每月执行日期"
                className="h-9 min-h-9"
              />
            </div>
            <Input
              aria-label="每月执行时间"
              type="time"
              value={value.time}
              onChange={(event) => onChange({ ...value, time: event.target.value })}
              className="h-9 w-[126px] rounded-lg text-[12.5px] tabular-nums"
            />
          </>
        )}

        {value.kind === 'once' && (
          <Input
            id={baseId}
            aria-label="单次执行时间"
            type="datetime-local"
            step={1}
            value={value.datetime}
            onChange={(event) => onChange({ ...value, datetime: event.target.value })}
            className="h-9 w-[210px] rounded-lg text-[12.5px] tabular-nums"
          />
        )}
      </div>

      {error ? (
        <p className="text-[11.5px] text-destructive" role="alert">
          {error}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px]">
          <Repeat className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.9} />
          <span className="text-muted-foreground">接下来</span>
          {runs.map((run, index) => (
            <Fragment key={`${run.getTime()}-${index}`}>
              {index > 0 && <span className="text-muted-foreground/50">·</span>}
              <span className="text-foreground/80 tabular-nums">{formatRunTime(run, now)}</span>
            </Fragment>
          ))}
          {cron && (
            <span className="ml-auto font-mono text-[10.5px] text-muted-foreground/70">{cron}</span>
          )}
        </div>
      )}
    </div>
  )
}
