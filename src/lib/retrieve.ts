import type { DocChunk } from '../types';
import { tokenize, type Hit } from './text';
import { retrieveVector } from './vector';

// 分词与命中类型下沉到 text.ts，此处转出保持既有引用路径可用
export { tokenize };
export type { Hit };

/**
 * 轻量检索增强：BM25 + 章节标题加权。
 * 精简版刻意不引入向量数据库 / embedding 接口，只需一个 Chat 接口即可跑通，
 * 同时保证「每条结论都能追溯到具体原文片段」这一核心要求。
 */
export function retrieve(query: string, chunks: DocChunk[], topK = 4): Hit[] {
  const queryTerms = [...new Set(tokenize(query))];
  if (queryTerms.length === 0 || chunks.length === 0) return [];

  const docs = chunks.map((chunk) => tokenize(`${chunk.heading} ${chunk.text}`));
  const docCount = docs.length;
  const avgLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docCount || 1;

  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const term of new Set(doc)) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const k1 = 1.5;
  const b = 0.75;
  const hits: Hit[] = chunks.map((chunk, index) => {
    const doc = docs[index];
    const tf = new Map<string, number>();
    for (const term of doc) tf.set(term, (tf.get(term) ?? 0) + 1);

    let score = 0;
    for (const term of queryTerms) {
      const freq = tf.get(term) ?? 0;
      if (freq === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (docCount - docFreq + 0.5) / (docFreq + 0.5));
      const norm = freq + k1 * (1 - b + (b * doc.length) / avgLength);
      score += idf * ((freq * (k1 + 1)) / norm);
    }
    const flatHeading = chunk.heading.toLowerCase();
    if (queryTerms.some((term) => flatHeading.includes(term))) score *= 1.35;
    return { chunk, score };
  });

  return hits
    .filter((hit) => hit.score > 0)
    .sort((a, b2) => b2.score - a.score)
    .slice(0, topK);
}

/** 混合检索的命中：在普通命中上补出融合分与召回路数，便于界面展示检索过程 */
export interface HybridHit extends Hit {
  /** Reciprocal Rank Fusion 融合得分 */
  fused: number;
  /** 该片段在单路 BM25 下的最佳得分 */
  best: number;
  /** 命中该片段的查询路数（含向量路） */
  routes: number;
  /** 该片段的向量余弦分（×10 缩放），0 表示未被向量路召回 */
  vector: number;
}

const RRF_K = 60;

/**
 * 向量路的 RRF 权重：低于 BM25 各路。
 * 实测依据（scripts/retrieval-eval.mjs）：纯向量路单独用只有 60% 的 query 召回，
 * 明显弱于 BM25 的 80%，若与 BM25 等权融合，它的噪声会把正确片段挤出 top-4
 * （实测「章节结构」一条由命中变漏召）。降权后它只在 BM25 漏掉的改写表述上补位。
 */
const VECTOR_WEIGHT = 0.45;

export interface HybridOptions {
  /** 是否启用向量召回（默认开启；关闭后等价于纯 BM25 多路，用于对比实验） */
  vector?: boolean;
  /** 自定义向量路权重，默认 VECTOR_WEIGHT */
  vectorWeight?: number;
}

/**
 * 混合检索：把一个核查项拆成多路查询（意图句 / 要求标题 / 任务书原句 / 各关键词 / 模型改写），
 * 每路各跑一遍 BM25，再加一路**向量余弦召回**，统一用 RRF（Reciprocal Rank Fusion）融合排名。
 *
 * 为什么这样叠：
 * - 单条长查询会把 BM25 的 idf 稀释掉，短关键词的精确命中反而被淹没 → 拆路；
 * - BM25 只认字面重合，报告换个说法就召不回来，而余弦比的是向量方向、对长度不敏感，
 *   正好用整段查询去判断「讲的是不是同一件事」→ 加向量路；
 * - RRF 只看名次不看分值，天然规避 BM25 分与余弦分量纲不同、无法直接相加的问题。
 * 全部在浏览器本地完成，不引入向量库与外部 embedding 接口，检索过程依旧逐条可解释。
 */
export function retrieveHybrid(
  queries: string[],
  chunks: DocChunk[],
  topK = 4,
  options: HybridOptions = {},
): HybridHit[] {
  const routes = [...new Set(queries.map((query) => query.trim()).filter((query) => query.length > 0))];
  if (routes.length === 0 || chunks.length === 0) return [];

  const fusedMap = new Map<
    string,
    { chunk: DocChunk; fused: number; best: number; routes: number; vector: number }
  >();
  const accumulate = (hits: Hit[], isVector: boolean, weight = 1) => {
    hits.forEach((hit, rank) => {
      const entry = fusedMap.get(hit.chunk.id) ?? {
        chunk: hit.chunk,
        fused: 0,
        best: 0,
        routes: 0,
        vector: 0,
      };
      entry.fused += weight / (RRF_K + rank + 1);
      entry.routes += 1;
      if (isVector) entry.vector = Math.max(entry.vector, hit.score);
      else entry.best = Math.max(entry.best, hit.score);
      fusedMap.set(hit.chunk.id, entry);
    });
  };

  const candidateDepth = Math.max(topK * 3, 8);
  for (const query of routes) {
    // 每路多取一些候选，融合后才有排序空间
    accumulate(retrieve(query, chunks, candidateDepth), false);
  }

  // 向量路用整段查询：语义比较看重完整意图，切碎反而丢失上下文；权重下调，只在 BM25 漏召时补位
  if (options.vector !== false) {
    accumulate(
      retrieveVector(routes.join(' '), chunks, candidateDepth),
      true,
      options.vectorWeight ?? VECTOR_WEIGHT,
    );
  }

  return [...fusedMap.values()]
    .sort((a, b2) => b2.fused - a.fused || b2.best - a.best)
    .slice(0, topK)
    .map((entry) => ({
      chunk: entry.chunk,
      // 展示口径统一到「最佳单路 BM25 分」，融合分另存，避免界面出现看不懂的小数
      score: Number(entry.best.toFixed(2)),
      fused: Number(entry.fused.toFixed(4)),
      best: Number(entry.best.toFixed(2)),
      routes: entry.routes,
      vector: Number(entry.vector.toFixed(2)),
    }));
}

