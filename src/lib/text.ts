/**
 * 检索内核共享的文本处理：中文二元字组切分 + 停用词过滤。
 * 单独成文件是为了让 BM25（retrieve.ts）与向量路（vector.ts）共用同一套分词，
 * 又不必互相 import，避免循环依赖。
 */

import type { DocChunk } from '../types';

const STOP_WORDS = new Set(
  '的 了 和 与 或 在 是 有 对 中 为 以 及 等 并 也 上 下 这 那 其 之 可 要 应 需 一个 进行 内容 要求 相关 我们 使用'.split(
    ' ',
  ),
);

/** 中文按二元字组切分，英文/数字按词切分；无需分词库，纯前端零依赖 */
export function tokenize(text: string): string[] {
  const segments = text.toLowerCase().match(/[\u4e00-\u9fa5]+|[a-z0-9_]{2,}/g) ?? [];
  const tokens: string[] = [];
  for (const segment of segments) {
    if (/^[\u4e00-\u9fa5]+$/.test(segment)) {
      if (segment.length === 1) tokens.push(segment);
      for (let i = 0; i < segment.length - 1; i += 1) tokens.push(segment.slice(i, i + 2));
    } else {
      tokens.push(segment);
    }
  }
  return tokens.filter((token) => !STOP_WORDS.has(token));
}

/** 单条检索命中：片段 + 相关度分数 */
export interface Hit {
  chunk: DocChunk;
  score: number;
}
