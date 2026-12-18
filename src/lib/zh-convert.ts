/* ============================================================
   简繁转换：opencc-js core + 精确词典子路径（按需引入）
   只打包 s2tw / t2s 两条链所需的 8 部词典，不引入
   HK / JP / TWPhrasesRev 等无关词典（full 版约多 80KB）。
   词典配置与官方 preset/cn2t.js 的 s2tw、preset/t2cn.js 的 t2s
   逐字段一致，回归用例见 scripts/test-zh-convert.cjs。
   ============================================================ */

import { ConverterBuilder } from 'opencc-js/core'
import type { ConverterFunction, DictGroup, DictLike } from 'opencc-js/core'
import dictCjkCompatibilityIdeographs from 'opencc-js/dict/CJK_Compatibility_Ideographs'
import dictStCharacters from 'opencc-js/dict/STCharacters'
import dictStPhrases from 'opencc-js/dict/STPhrases'
import dictStPhrasesGenerated from 'opencc-js/dict/STPhrases_GeneratedFromRegionalPhrases'
import dictTsCharacters from 'opencc-js/dict/TSCharacters'
import dictTsPhrases from 'opencc-js/dict/TSPhrases'
import dictTwVariants from 'opencc-js/dict/TWVariants'
import dictTwVariantsPhrases from 'opencc-js/dict/TWVariantsPhrases'

type Direction = 'cn2t' | 't2cn'

/** 官方 LocalePreset 类型缺 normalizationChain 字段（实现里有）；局部类型补齐后传参 */
type OpenCCConfig = {
  segmentation: DictLike | DictGroup
  conversionChain: readonly DictGroup[]
  normalizationChain: readonly DictGroup[]
}

type OpenCCPreset = {
  from: Record<string, readonly DictGroup[]>
  to: Record<string, readonly DictGroup[]>
  configs: Record<string, OpenCCConfig>
}

/**
 * - normalizationChain：转换前先把兼容表意文字（U+F900 区）归一到标准码位；
 * - s2tw：词组优先分词转换（头发→頭髮 是词组级特征输出，字符级词典只会得到 頭發），
 *   再套台湾正体异体字（TWVariantsPhrases / TWVariants）；
 * - t2s：官方未配置分词，空 Trie 分词结果与整串直转等价，仅为满足类型；
 * - from/to 仅用于选项校验（配置命中时不参与转换），保持空组即可。
 */
const openccPreset: OpenCCPreset = {
  from: { cn: [] },
  to: { tw: [], cn: [] },
  configs: {
    s2tw: {
      normalizationChain: [[dictCjkCompatibilityIdeographs]],
      segmentation: [dictStPhrases, dictStPhrasesGenerated],
      conversionChain: [
        [dictStPhrases, dictStPhrasesGenerated, dictStCharacters],
        [dictTwVariantsPhrases, dictTwVariants],
      ],
    },
    t2s: {
      normalizationChain: [[dictCjkCompatibilityIdeographs]],
      segmentation: [],
      conversionChain: [[dictTsPhrases, dictTsCharacters]],
    },
  },
}

const buildConverter = ConverterBuilder(openccPreset)

const converters = new Map<Direction, ConverterFunction>()

/** 惰性创建转换器（首个转换请求时构建字典 Trie，之后复用） */
function getConverter(direction: Direction): ConverterFunction {
  const cached = converters.get(direction)
  if (cached) return cached
  // cn2t：大陆简体 → 台湾正体（含词组级转换）；t2cn：繁体 → 大陆简体
  const converter: ConverterFunction =
    direction === 'cn2t'
      ? buildConverter({ from: 'cn', to: 'tw' })
      : buildConverter({ from: 't', to: 'cn' })
  converters.set(direction, converter)
  return converter
}

/** 按设置值转换文本（target 由类型约束为「简体」|「繁体」） */
export function convertZhText(text: string, target: '简体' | '繁体'): string {
  const direction: Direction = target === '繁体' ? 'cn2t' : 't2cn'
  return getConverter(direction)(text)
}

/**
 * 预构建两个方向的转换器（onInit 时调用）：字典 Trie 构建是 CPU 密集的
 * 同步操作（实测首转秒级），放到初始化阶段做掉，避免首个 zh-convert
 * 子任务/请求被构建卡住整个 VM 事件循环。
 */
export function prebuildConverters(): void {
  getConverter('cn2t')
  getConverter('t2cn')
}
