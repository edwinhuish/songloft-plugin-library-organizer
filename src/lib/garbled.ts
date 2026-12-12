/* ============================================================
   乱码修复：双重编码还原（UTF-8 文本被按 Latin-1/CP1252 误读后再编码）。
   手写 UTF-8 解码器——QuickJS 沙箱无 TextEncoder/TextDecoder。
   GBK/Big5 需要完整码表（数百 KB）且宿主读盘时字节已不可逆，
   这类文件无法在插件内无损修复，运行时日志说明降级。
   ============================================================ */

/**
 * UTF-8 字节 → 字符串（QuickJS 无 TextDecoder）。
 * 与严格的双重编码检测不同，这里容忍非法字节并用 U+FFFD 替换，
 * 用于 HTTP 请求体等「必须尽量解析」的场景。
 */
export function utf8BytesToString(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    if (b < 0x80) {
      out += String.fromCharCode(b)
      i += 1
    } else if (b >= 0xc2 && b <= 0xdf && i + 1 < bytes.length && (bytes[i + 1] & 0xc0) === 0x80) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f))
      i += 2
    } else if (
      b >= 0xe0 &&
      b <= 0xef &&
      i + 2 < bytes.length &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80
    ) {
      const cp = ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
      out += String.fromCharCode(cp)
      i += 3
    } else if (
      b >= 0xf0 &&
      b <= 0xf4 &&
      i + 3 < bytes.length &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      (bytes[i + 3] & 0xc0) === 0x80
    ) {
      const cp =
        ((b & 0x07) << 18) |
        ((bytes[i + 1] & 0x3f) << 12) |
        ((bytes[i + 2] & 0x3f) << 6) |
        (bytes[i + 3] & 0x3f)
      out += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff))
      i += 4
    } else {
      out += '\uFFFD'
      i += 1
    }
  }
  return out
}

/** 将 Latin-1 字节序列按 UTF-8 解码；遇到非法序列返回 null */
function decodeUtf8FromLatin1(bytes: number[]): string | null {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    if (b < 0x80) {
      out += String.fromCharCode(b)
      i += 1
    } else if (b >= 0xc2 && b <= 0xdf && i + 1 < bytes.length && (bytes[i + 1] & 0xc0) === 0x80) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f))
      i += 2
    } else if (
      b >= 0xe0 &&
      b <= 0xef &&
      i + 2 < bytes.length &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80
    ) {
      out += String.fromCharCode(
        ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f),
      )
      i += 3
    } else if (
      b >= 0xf0 &&
      b <= 0xf4 &&
      i + 3 < bytes.length &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      (bytes[i + 3] & 0xc0) === 0x80
    ) {
      // 四字节序列 → 代理对（String.fromCharCode 不直接支持 > 0xFFFF）
      const cp =
        ((b & 0x07) << 18) |
        ((bytes[i + 1] & 0x3f) << 12) |
        ((bytes[i + 2] & 0x3f) << 6) |
        (bytes[i + 3] & 0x3f)
      out += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff))
      i += 4
    } else {
      return null // 非法 UTF-8 序列：不是双重编码文本
    }
  }
  return out
}

/**
 * 尝试把疑似乱码文本还原为原文本；不可还原时返回 null。
 * 判定条件（三者都满足才算双重编码）：
 * 1. 含 Latin-1 高位区字符（Ã/Â/æ/ç/å 等典型误读产物）；
 * 2. 全部字符码点 ≤ 0xFF（循环内检查，混入正常中文直接放弃）；
 * 3. 字节序列是合法 UTF-8 且解码结果含非 ASCII 字符。
 * 含真实 Latin 扩展字符的文本（如 café）字节序列不是合法 UTF-8，不会误伤。
 */
export function repairGarbledText(text: string): string | null {
  if (!/[\u00c0-\u00ff]/.test(text)) return null
  const bytes: number[] = []
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp > 0xff) return null
    bytes.push(cp)
  }
  const decoded = decodeUtf8FromLatin1(bytes)
  if (decoded === null || decoded === text) return null
  if (!/[^\0-\u007f]/.test(decoded)) return null
  return decoded
}
