/* ============================================================
   简繁转换：opencc-js 封装（纯 JS 字典，esbuild 可打包进 QuickJS）
   目标写法映射：简体 → cn，繁体 → tw（含台湾用语词汇转换）
   ============================================================ */

import { Converter } from 'opencc-js'
import type { ConverterFunction } from 'opencc-js'

type Direction = 'cn2t' | 't2cn'

const converters = new Map<Direction, ConverterFunction>()

/** 惰性创建转换器（首个转换请求时构建字典 Trie，之后复用） */
function getConverter(direction: Direction): ConverterFunction {
  const cached = converters.get(direction)
  if (cached) return cached
  // from: 'cn'（大陆简体），to: 'tw'（台湾正体，含词汇转换如 内存→記憶體）
  const converter: ConverterFunction =
    direction === 'cn2t' ? Converter({ from: 'cn', to: 'tw' }) : Converter({ from: 't', to: 'cn' })
  converters.set(direction, converter)
  return converter
}

/** 按设置值转换文本；未知方向抛错（调用方记录日志） */
export function convertZhText(text: string, target: '简体' | '繁体'): string {
  const direction: Direction = target === '繁体' ? 'cn2t' : 't2cn'
  return getConverter(direction)(text)
}
