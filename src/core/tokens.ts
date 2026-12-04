import type { InputToken, TokenizeResult } from './types';

export type { InputToken, TokenizeResult } from './types';

/**
 * 按 Unicode 标量（code point，排除代理项码点 U+D800–U+DFFF）分词。
 * 保留每个标量在原 JS 字符串（UTF-16）中的半开偏移，
 * 使上层高亮可以严格按码点边界着色，绝不拆开表情等增补平面字符。
 * 孤立高/低代理项直接报错并给出 UTF-16 偏移。
 */
export function tokenizeScalars(input: string): TokenizeResult {
  const tokens: InputToken[] = [];
  let i = 0;
  let index = 0;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : NaN;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const codePoint = (code - 0xd800) * 0x400 + next - 0xdc00 + 0x10000;
        tokens.push({
          index,
          scalar: input.slice(i, i + 2),
          codePoint,
          utf16Start: i,
          utf16End: i + 2,
        });
        i += 2;
        index += 1;
      } else {
        return {
          ok: false,
          error: {
            message: `UTF-16 偏移 ${i} 处出现孤立高代理项 U+${code
              .toString(16)
              .toUpperCase()
              .padStart(4, '0')}，不是合法 Unicode 标量，无法分词`,
            utf16Offset: i,
          },
        };
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return {
        ok: false,
        error: {
          message: `UTF-16 偏移 ${i} 处出现孤立低代理项 U+${code
            .toString(16)
            .toUpperCase()
            .padStart(4, '0')}，不是合法 Unicode 标量，无法分词`,
          utf16Offset: i,
        },
      };
    } else {
      tokens.push({
        index,
        scalar: input[i] as string,
        codePoint: code,
        utf16Start: i,
        utf16End: i + 1,
      });
      i += 1;
      index += 1;
    }
  }
  return { ok: true, tokens };
}

/** 判断字符串是否由合法标量组成（用于终结符字面量校验） */
export function assertScalarSequence(literal: string): string | null {
  const r = tokenizeScalars(literal);
  if (!r.ok) return r.error.message;
  return null;
}
