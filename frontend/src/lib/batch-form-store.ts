import type { BatchActionKey, SettingField, SettingValue } from '@/data/mock-data'

/** 批量操作表单的本地持久化：按操作 key 记住上次提交的字段值，下次打开抽屉时回填。
 *
 * 存储形状：`{ [actionKey]: Record<字段键, 值> }`。只存用户提交过的散装值
 * （未触碰的字段不落盘），读取时按当前 schema 过滤——schema 演进后旧键自动丢弃，
 * 类型不符的值按「未配置」处理回退默认值，避免旧版本数据污染新表单。
 */
const STORAGE_KEY = 'media-library-batch-forms'

/** 值类型是否与控件匹配；持久化数据可能来自旧版本 schema，按 kind 校验防脏值 */
function matchesKind(field: SettingField, value: unknown): boolean {
  switch (field.kind) {
    case 'switch':
      return typeof value === 'boolean'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'select':
    case 'radio':
      // 选项列表可能随版本收窄：不在当前 options 里的旧值按未配置处理
      return typeof value === 'string' && field.options.includes(value)
    case 'multiselect':
      return (
        Array.isArray(value) &&
        value.every((item) => typeof item === 'string' && field.options.includes(item))
      )
    case 'rules':
      return (
        Array.isArray(value) &&
        value.every(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { from?: unknown }).from === 'string' &&
            typeof (item as { to?: unknown }).to === 'string',
        )
      )
    case 'tags':
      return Array.isArray(value) && value.every((item) => typeof item === 'string')
    default:
      return typeof value === 'string'
  }
}

/** 按当前 schema 过滤表单值：只留 schema 内的键，类型不符的丢弃（含 demo 等运行标记） */
export function sanitizeBatchFormValues(
  values: unknown,
  fields: SettingField[],
): Record<string, SettingValue> {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return {}
  const byKey = new Map(fields.map((field) => [field.key, field]))
  const result: Record<string, SettingValue> = {}
  for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
    const field = byKey.get(key)
    if (field && matchesKind(field, value)) result[key] = value as SettingValue
  }
  return result
}

function readStore(): Record<string, unknown> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * 提交前补齐 schema 默认值。
 * 未触碰字段不会出现在 values 中；危险开关缺省必须与控件一致，
 * 不能让后端把 undefined 解释成删除源文件等危险行为。
 */
export function buildBatchActionParams(
  fields: SettingField[],
  values: Record<string, SettingValue>,
): Record<string, SettingValue> {
  const defaults: Record<string, SettingValue> = {}
  for (const field of fields) {
    if ('defaultValue' in field && field.defaultValue !== undefined) {
      defaults[field.key] = field.defaultValue as SettingValue
    } else if (field.kind === 'select' || field.kind === 'radio') {
      if (field.options[0] !== undefined) defaults[field.key] = field.options[0]
    } else if (field.kind === 'number') {
      defaults[field.key] = field.min ?? 0
    } else if (field.kind === 'switch') {
      defaults[field.key] = false
    }
  }
  return { ...defaults, ...values }
}

/** 读取某操作上次提交的表单值；无记录或数据损坏时返回空对象（全部字段回退 schema 默认） */
export function loadBatchFormValues(
  actionKey: BatchActionKey,
  fields: SettingField[],
): Record<string, SettingValue> {
  return sanitizeBatchFormValues(readStore()[actionKey], fields)
}

/** 固化某操作本次提交的表单值（在抽屉确认执行时调用；非 schema 键会被过滤掉） */
export function saveBatchFormValues(
  actionKey: BatchActionKey,
  values: Record<string, SettingValue>,
  fields: SettingField[],
): void {
  try {
    const store = readStore()
    store[actionKey] = sanitizeBatchFormValues(values, fields)
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // 存储不可用（隐私模式 / 配额满）时静默放弃，不影响本次执行
  }
}
