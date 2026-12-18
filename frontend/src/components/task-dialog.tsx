import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  Check,
  ChevronDown,
  FlaskConical,
  GripVertical,
  OctagonAlert,
  RotateCcw,
} from 'lucide-react'
import { DirectoryInput } from '@/components/directory-input'
import { ScheduleEditor } from '@/components/schedule-editor'
import { SettingsFields } from '@/components/settings-fields'
import { SubtaskStageTag } from '@/components/subtask-stage-tag'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  SUBTASK_CATALOG,
  SUBTASK_SETTINGS,
  SUBTASK_STAGE,
  executionOrder,
  normalizeSubtaskOrder,
  normalizeSubtasks,
  reorderSubtaskOrder,
  subtaskLabel,
} from '@/data/mock-data'
import type {
  SettingField,
  ReplaceRule,
  ScheduleSpec,
  ScheduleTask,
  SettingValue,
  SubtaskFlags,
  SubtaskRunFlags,
  SubtaskSettings,
  SubtaskType,
} from '@/data/mock-data'
import {
  normalizeOrganizeTemplateKeys,
  synthesizeOrganizeTemplate,
  validateOrganizeTemplate,
} from '@/lib/organize-template'
import { validateSchedule } from '@/lib/schedule'
import { SUBTASK_ICONS } from '@/lib/subtask-icons'
import { cn, isValidRegExp } from '@/lib/utils'

type TaskDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  task: ScheduleTask | null
  /** 保存请求进行中：禁用按钮并提示，防止重复提交 */
  submitting?: boolean
  /** 新建任务时子任务默认开启演练模式（来自设置 demoByDefault；只作用于新建） */
  defaultDemo?: boolean
  /** 声纹阈值字段的默认值（来自设置页设置值，scheduled-tasks 从 bootstrap 传入） */
  voiceprintThreshold?: number
  onSubmit: (value: Omit<ScheduleTask, 'id' | 'lastRun'>) => void
}

/** 新建任务时的默认周期 */
const DEFAULT_SCHEDULE: ScheduleSpec = { kind: 'daily', time: '02:00' }

/** 表单草稿，由弹窗打开状态派生；渲染期调整避免 effect 级联渲染 */
type Draft = {
  name: string
  directory: string
  schedule: ScheduleSpec
  /** 全部子任务的连续位次（含未启用项） */
  subtaskOrder: SubtaskType[]
  /** 已启用的子任务集合；执行顺序由 subtaskOrder 过滤得出 */
  subtasks: SubtaskType[]
  subtaskSettings: SubtaskSettings
  /** 各子任务的运行开关 */
  subtaskFlags: SubtaskFlags
  error: string | null
}

function draftFor(task: ScheduleTask | null, open: boolean): Draft {
  if (!open)
    return {
      name: '',
      directory: '',
      schedule: DEFAULT_SCHEDULE,
      subtaskOrder: normalizeSubtaskOrder([]),
      subtasks: [],
      subtaskSettings: {},
      subtaskFlags: {},
      error: null,
    }
  const subtasks = task ? normalizeSubtasks(task.subtasks) : []
  // 旧版 organize 三字段（根目录/目录层级/文件名）在打开弹窗时迁移为单一整理路径模板，
  // 保证展示与提交都用新字段；后端 normalizeTask 对旧数据有同样兜底。
  // 历史中文占位符键在展示前归一为英文键，保存后固化
  const subtaskSettings = task?.subtaskSettings ? { ...task.subtaskSettings } : {}
  const organize = subtaskSettings.organize
  if (organize) {
    const pathTemplate = organize.pathTemplate
    if (typeof pathTemplate === 'string') {
      const normalized = normalizeOrganizeTemplateKeys(pathTemplate)
      if (normalized !== pathTemplate)
        subtaskSettings.organize = { ...organize, pathTemplate: normalized }
    } else {
      subtaskSettings.organize = {
        ...organize,
        pathTemplate: synthesizeOrganizeTemplate(organize as Record<string, unknown>),
      }
    }
  }
  return {
    name: task?.name ?? '',
    directory: task?.directory ?? '',
    schedule: task?.schedule ?? DEFAULT_SCHEDULE,
    subtaskOrder: normalizeSubtaskOrder(task?.subtaskOrder ?? subtasks),
    subtasks,
    subtaskSettings,
    subtaskFlags: task?.subtaskFlags ?? {},
    error: null,
  }
}

/** 提交前校验子任务设置：数值须在 schema 范围内；正则替换的查找内容必须可编译 */
function validateSubtaskSettings(
  subtasks: SubtaskType[],
  settings: SubtaskSettings,
): string | null {
  for (const type of subtasks) {
    const label = subtaskLabel(type)
    const fields = SUBTASK_SETTINGS[type] ?? []
    const values = settings[type] ?? {}
    for (const field of fields) {
      if (field.kind === 'number') {
        const raw = values[field.key]
        if (typeof raw !== 'number') continue
        if (field.min !== undefined && raw < field.min)
          return `${label}：「${field.label}」不能小于 ${field.min}${field.suffix ?? ''}`
        if (field.max !== undefined && raw > field.max)
          return `${label}：「${field.label}」不能大于 ${field.max}${field.suffix ?? ''}`
      }
      if (field.kind === 'template') {
        // 整理路径：只在有输入时校验；空值交由 TemplateInput 内嵌提示与保存前统一兜底
        const raw = values[field.key]
        if (typeof raw !== 'string' || raw.trim() === '') continue
        const error = validateOrganizeTemplate(raw)
        if (error) return `${label}：「${field.label}」${error}`
      }
      if (field.kind === 'rules') {
        // 替换方式：设置值优先，回落到 schema 默认，与表单渲染和执行端一致
        const modeField = fields.find((item) => item.key === field.modeKey)
        const fallbackMode =
          modeField && (modeField.kind === 'select' || modeField.kind === 'radio')
            ? modeField.defaultValue
            : undefined
        const mode =
          typeof values[field.modeKey] === 'string' ? values[field.modeKey] : fallbackMode
        if (mode !== '正则替换') continue
        const raw = values[field.key]
        if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'object' || item === null))
          continue
        for (const [index, rule] of (raw as ReplaceRule[]).entries()) {
          if (rule.from !== '' && !isValidRegExp(rule.from))
            return `${label}：第 ${index + 1} 条替换规则的正则表达式无法解析`
        }
      }
    }
  }
  return null
}

/** 拖拽会话：位移与避让都在 ref 里同步计算，pointermove 不触发 React 重渲染 */
type DragSession = {
  type: SubtaskType
  /** 起始位次 */
  from: number
  /** 当前会被插入到的位次 */
  to: number
  pointerId: number
  startY: number
  /** 最近一次 pointermove 的纵向位移，松手时用来算补偿量 */
  offset: number
  /** 行距（行高 + 间距），在 pointerdown 时测得 */
  step: number
}

/** 缓出曲线：高度与位移都从快到慢收束，避免生硬 */
const EASE_OUT = 'cubic-bezier(0.32, 0.72, 0, 1)'
/** 卡片之间的间距，与列表 `gap-1.5` 一致 */
const ROW_GAP = 6
/** 松手后归位、以及其余卡片避让的过渡时长 */
const SETTLE_DURATION = 180

export function TaskDialog({
  open,
  onOpenChange,
  task,
  submitting,
  defaultDemo,
  voiceprintThreshold,
  onSubmit,
}: TaskDialogProps) {
  /** 展开面板字段 schema：声纹阈值的默认值跟随设置页设置值，其余字段用静态默认 */
  const resolveSubtaskFields = (type: SubtaskType): SettingField[] =>
    type === 'voiceprint' && voiceprintThreshold !== undefined
      ? SUBTASK_SETTINGS[type].map((field) =>
          field.kind === 'number' && field.key === 'threshold'
            ? { ...field, defaultValue: voiceprintThreshold }
            : field,
        )
      : SUBTASK_SETTINGS[type]
  const [draft, setDraft] = useState<Draft>(draftFor(task, open))
  const [renderedOpen, setRenderedOpen] = useState(open)
  const [renderedTask, setRenderedTask] = useState(task)
  /** 当前展开的子任务；同一时刻只展开一个 */
  const [expandedType, setExpandedType] = useState<SubtaskType | null>(null)
  /** 被拖卡片的纵向位移；follow 跟手、settle 打入补偿量、release 滑回 0 */
  const [dragOffset, setDragOffset] = useState(0)
  const [dragPhase, setDragPhase] = useState<'follow' | 'settle' | 'release' | null>(null)
  const [dragType, setDragType] = useState<SubtaskType | null>(null)
  /** 源卡片会被插入到的位次（驱动其余卡片的避让位移） */
  const [dragTo, setDragTo] = useState<number | null>(null)
  /** 折叠态下相邻两行的中心距（行高 + 间距），落位补偿与避让都以它为单位 */
  const [dragStep, setDragStep] = useState(0)

  /** 一次拖拽会话的可变状态放 ref，pointermove 里同步读写，避免读到旧 state */
  const session = useRef<DragSession | null>(null)
  /** 每一行对应的 DOM，用于读取行高（避让位移以实际行高为准） */
  const rowRefs = useRef<Map<SubtaskType, HTMLDivElement>>(new Map())
  /** 落位动画的计时器与「放开过渡」的下一帧句柄 */
  const settleTimer = useRef<number | null>(null)
  const settleFrame = useRef<number | null>(null)

  // 打开状态或目标任务变化时，在渲染期重置草稿（官方推荐的 state 调整模式）
  // 只在「打开」时重置：关闭过程中若清空草稿，展开面板会跟着收起，弹窗在消失前先变矮一次。
  if (renderedOpen !== open || renderedTask !== task) {
    setRenderedOpen(open)
    setRenderedTask(task)
    if (open) {
      setDraft(draftFor(task, true))
      setExpandedType(null)
      setDragPhase(null)
      setDragType(null)
      setDragTo(null)
    }
  }

  // 弹窗关闭或换任务时丢弃未完成的拖拽会话，并清掉挂起的动画帧（ref 只能在 effect 里写）
  useEffect(() => {
    session.current = null
    if (settleFrame.current !== null) {
      cancelAnimationFrame(settleFrame.current)
      settleFrame.current = null
    }
  }, [open, task])

  // 卸载时兜底清掉未跑完的落位计时器与动画帧
  useLayoutEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current)
      if (settleFrame.current !== null) cancelAnimationFrame(settleFrame.current)
    },
    [],
  )

  const {
    name,
    directory,
    schedule,
    subtaskOrder,
    subtasks,
    subtaskSettings,
    subtaskFlags,
    error,
  } = draft
  const setName = (value: string) => setDraft((prev) => ({ ...prev, name: value }))
  const setDirectory = (value: string) => setDraft((prev) => ({ ...prev, directory: value }))
  const setSchedule = (value: ScheduleSpec) =>
    setDraft((prev) => ({ ...prev, schedule: value, error: null }))
  const setError = (value: string | null) => setDraft((prev) => ({ ...prev, error: value }))

  /** 启停子任务只增删启用集合，位次保持不变（不留空位、不重排） */
  const toggleSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      if (prev.subtasks.includes(type)) {
        const nextSettings = { ...prev.subtaskSettings }
        delete nextSettings[type]
        const nextFlags = { ...prev.subtaskFlags }
        delete nextFlags[type]
        return {
          ...prev,
          subtasks: prev.subtasks.filter((item) => item !== type),
          subtaskSettings: nextSettings,
          subtaskFlags: nextFlags,
        }
      }
      return {
        ...prev,
        subtasks: [...prev.subtasks, type],
        // 新建任务且设置开启「默认演练」时，启用的子任务自动带上演练开关
        subtaskFlags:
          !task && defaultDemo
            ? { ...prev.subtaskFlags, [type]: { demo: true } }
            : prev.subtaskFlags,
        error: null,
      }
    })
    if (expandedType === type) setExpandedType(null)
  }

  /** 切换卡片的折叠/展开；再次点击同一张卡即收起 */
  const toggleExpanded = (type: SubtaskType) => {
    setExpandedType((prev) => (prev === type ? null : type))
  }

  /** 指针拖拽开始：立即收起全部展开面板，锁定指针并记录行距 */
  const handleDragStart = (event: ReactPointerEvent<HTMLButtonElement>, type: SubtaskType) => {
    const from = subtaskOrder.indexOf(type)
    const row = rowRefs.current.get(type)
    if (from < 0 || !row) return
    // 阻止浏览器把这次按下当成文本选择 / 原生图片拖拽
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    // 取最小行高：折叠后的每一行等高，此时仍展开的那张会偏高
    const collapsedHeight = Math.min(
      ...[...rowRefs.current.values()].map((node) => node.getBoundingClientRect().height),
    )
    const step = collapsedHeight + ROW_GAP
    session.current = {
      type,
      from,
      to: from,
      pointerId: event.pointerId,
      startY: event.clientY,
      offset: 0,
      step,
    }
    setDragStep(step)
    setExpandedType(null)
    setDragType(type)
    setDragPhase('follow')
    setDragOffset(0)
    setDragTo(from)
  }

  /** 指针移动：源卡片跟手，其余卡片按「会被挤到哪一位」实时避让 */
  const handleDragMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = session.current
    if (!current || current.pointerId !== event.pointerId) return
    const offset = event.clientY - current.startY
    current.offset = offset
    // 越过半行即换位；位次收敛在列表范围内，避免拖出边界
    const to = Math.min(
      Math.max(current.from + Math.round(offset / current.step), 0),
      subtaskOrder.length - 1,
    )
    if (current.to !== to) {
      current.to = to
      setDragTo(to)
    }
    setDragOffset(offset)
  }

  /**
   * 指针抬起：先把新顺序与「补偿位移」放在同一帧生效（两者互相抵消、无过渡，看不出跳动），
   * 下一帧再放开 transform 过渡让它滑回槽位。其余卡片的 DOM 位置与避让位置本就重合，
   * 因此同一帧清掉避让位移即可，不会出现反向滑动。
   */
  const finishDrag = () => {
    const current = session.current
    if (!current) return
    session.current = null
    setDragTo(null)
    setDragPhase('settle')
    // 提交后源卡片的新自然位置已前移 delta，补偿掉它才能停在原视觉位置
    const delta = (current.to - current.from) * current.step
    setDragOffset(current.offset - delta)
    if (current.to !== current.from) {
      setDraft((prev) => ({
        ...prev,
        subtaskOrder: reorderSubtaskOrder(prev.subtaskOrder, current.from, current.to),
      }))
    }
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current)
    if (settleFrame.current !== null) cancelAnimationFrame(settleFrame.current)
    // 两帧：第一帧让「补偿位移」落地，第二帧才开启过渡，避免过渡从拖拽时的位移插值
    settleFrame.current = requestAnimationFrame(() => {
      settleFrame.current = requestAnimationFrame(() => {
        settleFrame.current = null
        setDragPhase('release')
        setDragOffset(0)
        settleTimer.current = window.setTimeout(() => {
          settleTimer.current = null
          setDragPhase(null)
          setDragType(null)
        }, SETTLE_DURATION)
      })
    })
  }

  /** 拖拽中：按源项的新位次给每张卡算避让位移（transform，只走合成层） */
  const avoidOffset = (index: number) => {
    if (dragPhase !== 'follow' || dragTo === null || dragType === null) return 0
    const from = subtaskOrder.indexOf(dragType)
    if (from < 0 || index === from) return 0
    if (from < dragTo && index > from && index <= dragTo) return -dragStep
    if (from > dragTo && index >= dragTo && index < from) return dragStep
    return 0
  }

  const setSettingValue = (type: SubtaskType, key: string, value: SettingValue) => {
    setDraft((prev) => ({
      ...prev,
      subtaskSettings: {
        ...prev.subtaskSettings,
        [type]: { ...(prev.subtaskSettings[type] ?? {}), [key]: value },
      },
    }))
  }

  /** 恢复默认值：清空该子任务的配置项与运行开关，回到 schema 预设 */
  const resetSubtask = (type: SubtaskType) => {
    setDraft((prev) => {
      const nextSettings = { ...prev.subtaskSettings }
      delete nextSettings[type]
      const nextFlags = { ...prev.subtaskFlags }
      delete nextFlags[type]
      return { ...prev, subtaskSettings: nextSettings, subtaskFlags: nextFlags }
    })
  }

  /** 出错停止 / 演练模式：独立开关，与设置值分开存放 */
  const setSubtaskFlag = (type: SubtaskType, key: keyof SubtaskRunFlags, value: boolean) => {
    setDraft((prev) => ({
      ...prev,
      subtaskFlags: {
        ...prev.subtaskFlags,
        [type]: {
          stopOnError: false,
          // 新建任务遵循「新建任务默认开启演练模式」设置；编辑已有任务保持全 false 基线
          demo: !task && defaultDemo ? true : false,
          ...prev.subtaskFlags[type],
          [key]: value,
        },
      },
    }))
  }

  const handleSubmit = () => {
    if (!name.trim()) {
      setError('请填写任务名称')
      return
    }
    if (!directory.trim()) {
      setError('请填写执行目录')
      return
    }
    const scheduleError = validateSchedule(schedule)
    if (scheduleError) {
      setError(`执行周期：${scheduleError}`)
      return
    }
    if (subtasks.length === 0) {
      setError('至少添加一个子任务')
      return
    }
    const settingsError = validateSubtaskSettings(subtasks, subtaskSettings)
    if (settingsError) {
      setError(settingsError)
      return
    }
    onSubmit({
      name: name.trim(),
      directory: directory.trim(),
      schedule,
      enabled: task?.enabled ?? true,
      subtasks: executionOrder(subtaskOrder, subtasks),
      subtaskOrder,
      subtaskSettings,
      subtaskFlags,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent pageScroll className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{task ? '编辑刮削任务' : '新建刮削任务'}</DialogTitle>
          <DialogDescription>
            任务按设定周期扫描执行目录，并按子任务的执行顺序依次运行
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-name">任务名称</Label>
            <Input
              id="task-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：下载目录自动入库"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="task-directory">执行目录</Label>
            <DirectoryInput
              id="task-directory"
              value={directory}
              onChange={setDirectory}
              placeholder="输入或选择执行的目录"
            />
            <p className="text-[11px] text-muted-foreground">
              相对曲库根选择执行目录；刮削、声纹、整理、转换与修复仅处理此目录及其子目录，「同步曲库」仍维护整个音乐库。
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>执行周期</Label>
            <ScheduleEditor value={schedule} onChange={setSchedule} />
          </div>

          {/* 子任务：全部子任务按位次排列，可折叠展开、可拖拽排序 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <Label>子任务</Label>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                已启用 {subtasks.length} / {SUBTASK_CATALOG.length}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              {subtaskOrder.map((type, orderIndex) => {
                const enabled = subtasks.includes(type)
                const Icon = SUBTASK_ICONS[type]
                const settings = subtaskSettings[type]
                const flags = subtaskFlags[type]
                const label = subtaskLabel(type)
                const expanded = expandedType === type
                const isDragged = dragType === type
                // 被拖的卡跟手（无位移过渡），其余卡片平滑避让（有过渡）
                const shiftY = isDragged ? dragOffset : avoidOffset(orderIndex)
                // 提交新顺序的那一帧不能有 transform 过渡：DOM 位置已换，过渡会从旧位移插值导致回弹
                const snap = dragPhase === 'settle' || (isDragged && dragPhase === 'follow')
                return (
                  <div
                    key={type}
                    ref={(node) => {
                      if (node) rowRefs.current.set(type, node)
                      else rowRefs.current.delete(type)
                    }}
                    style={{
                      transform: `translate3d(0, ${shiftY}px, 0) scale(${isDragged ? 1.02 : 1})`,
                      transition: snap
                        ? 'box-shadow 160ms ease-out, border-color 160ms ease-out'
                        : `transform ${SETTLE_DURATION}ms ${EASE_OUT}, box-shadow 160ms ease-out, border-color 160ms ease-out`,
                      zIndex: isDragged ? 20 : undefined,
                      willChange: dragPhase === null ? undefined : 'transform',
                    }}
                    className={cn(
                      'relative flex flex-col rounded-xl border bg-surface-lowest',
                      enabled
                        ? 'border-outline-variant'
                        : 'border-dashed border-outline-variant/60',
                      isDragged && 'border-primary/60 elevation-3',
                    )}
                  >
                    <div className="flex items-center gap-2 px-3 py-2">
                      <button
                        type="button"
                        aria-label={`拖拽调整「${label}」顺序`}
                        title="拖拽调整顺序"
                        onClick={(event) => event.stopPropagation()}
                        onPointerDown={(event) => handleDragStart(event, type)}
                        onPointerMove={handleDragMove}
                        onPointerUp={finishDrag}
                        onPointerCancel={finishDrag}
                        className={cn(
                          '-ml-1 grid size-4 shrink-0 cursor-grab touch-none place-items-center rounded-sm text-muted-foreground/50 transition-colors hover:text-foreground focus-visible:text-foreground active:cursor-grabbing',
                          isDragged && 'cursor-grabbing text-primary',
                        )}
                      >
                        <GripVertical className="size-3.5" />
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={label}
                        onClick={() => toggleSubtask(type)}
                        className={cn(
                          'grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors',
                          enabled
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-outline-variant text-transparent hover:border-primary/50',
                        )}
                      >
                        <Check className="size-3" strokeWidth={3} />
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleExpanded(type)}
                        aria-expanded={expanded}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left select-none"
                      >
                        <span
                          className={cn(
                            'grid size-5 shrink-0 place-items-center rounded-full text-[10.5px] font-medium tabular-nums',
                            enabled
                              ? 'bg-surface-container text-muted-foreground'
                              : 'bg-transparent text-muted-foreground/50',
                          )}
                          aria-label={`排序第 ${orderIndex + 1} 位`}
                        >
                          {orderIndex + 1}
                        </span>

                        <Icon
                          className={cn(
                            'size-4 shrink-0',
                            enabled ? 'text-primary' : 'text-muted-foreground',
                          )}
                          strokeWidth={1.8}
                        />

                        {/* 名称与环节标签紧邻，剩余空间留白在右侧 */}
                        <span
                          className={cn(
                            'min-w-0 shrink truncate text-[12.5px]',
                            enabled ? 'text-foreground' : 'text-muted-foreground',
                          )}
                        >
                          {label}
                        </span>

                        <SubtaskStageTag stage={SUBTASK_STAGE[type]} />
                      </button>

                      {enabled && settings && (
                        <span
                          className="size-1.5 shrink-0 rounded-full bg-primary"
                          aria-label="已自定义"
                        />
                      )}

                      <button
                        type="button"
                        aria-label={`${expanded ? '收起' : '展开'}「${label}」`}
                        onClick={() => toggleExpanded(type)}
                        className={cn(
                          '-mr-1 grid size-6 shrink-0 place-items-center rounded-full transition-colors hover:bg-accent',
                          expanded
                            ? 'text-foreground'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <ChevronDown
                          className={cn(
                            'size-4 transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)]',
                            !expanded && '-rotate-90',
                          )}
                        />
                      </button>
                    </div>

                    {/* 展开面板：grid-template-rows 0fr↔1fr 由浏览器插值，只动高度、不触发重排抖动 */}
                    <div
                      className="grid grid-cols-[minmax(0,1fr)] overflow-hidden transition-[grid-template-rows] duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)]"
                      style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
                      inert={!expanded}
                    >
                      <div className="min-h-0">
                        <div className="flex flex-col gap-3 border-t border-outline-variant/40 px-3 pt-1 pb-3">
                          <SettingsFields
                            fields={resolveSubtaskFields(type)}
                            value={settings ?? {}}
                            onChange={(key, value) => setSettingValue(type, key, value)}
                          />

                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-outline-variant/40 pt-2.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-[11.5px] text-muted-foreground"
                              disabled={!settings && !flags}
                              onClick={() => resetSubtask(type)}
                            >
                              <RotateCcw className="size-3.5" />
                              恢复默认值
                            </Button>

                            <div className="flex items-center gap-1 rounded-full bg-surface-low p-1">
                              {(
                                [
                                  {
                                    key: 'stopOnError',
                                    text: '出错停止',
                                    Icon: OctagonAlert,
                                    // 危险语义：开启即实心红，关闭后回落为中性文字
                                    on: 'bg-destructive text-destructive-foreground elevation-1',
                                  },
                                  {
                                    key: 'demo',
                                    text: '演练模式',
                                    Icon: FlaskConical,
                                    // 主色语义：开启即实心主色，与红形成区分
                                    on: 'bg-primary text-primary-foreground elevation-1',
                                  },
                                ] as const
                              ).map(({ key, text, Icon, on }) => {
                                const active = flags?.[key] ?? false
                                return (
                                  <button
                                    key={key}
                                    type="button"
                                    role="switch"
                                    aria-checked={active}
                                    aria-label={`${label}${text}`}
                                    onClick={() => setSubtaskFlag(type, key, !active)}
                                    className={cn(
                                      'flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] outline-none',
                                      'transition-[background-color,color,box-shadow,transform] duration-200',
                                      'focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]',
                                      active
                                        ? cn('font-medium', on)
                                        : 'text-muted-foreground hover:bg-surface-container hover:text-foreground',
                                    )}
                                  >
                                    <Icon className="size-3.5 shrink-0" strokeWidth={2.25} />
                                    {text}
                                    {/* 开启时补一个对勾，色觉障碍下同样能区分状态；常驻占位避免切换时宽度跳动 */}
                                    <Check
                                      className={cn(
                                        'size-3 shrink-0 transition-opacity duration-200',
                                        active ? 'opacity-100' : 'opacity-0',
                                      )}
                                      strokeWidth={3}
                                    />
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            <p className="px-1 text-[11px] text-muted-foreground">
              拖动手柄可调整执行先后；点亮即启用，展开箭头可配置该子任务的参数。
            </p>
          </div>

          {error && <p className="text-[12px] text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? '保存中…' : task ? '保存修改' : '创建任务'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
