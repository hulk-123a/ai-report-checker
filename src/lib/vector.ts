import type { DocChunk } from '../types';
import { tokenize, type Hit } from './text';

/**
 * 第三路召回：词项向量空间模型（TF-IDF 加权 + 余弦相似度）。
 *
 * 为什么需要它：BM25 是概率模型，打分基于词频饱和与文档长度归一，
 * 对「查询很长、关键词被稀释」以及「同义改写」不敏感；
 * 余弦相似度在归一化后的向量空间里比的是方向，对长度不敏感，
 * 天然适合用整段查询（意图句 + 改写句）去和片段比「讲的是不是同一件事」。
 *
 * 这是真正的向量检索，只是向量由词项哈希投影得到（hashing trick），
 * 不依赖神经网络与外部 embedding 接口——因此可以零下载、零成本、离线运行，
 * 且每一维的贡献都能回溯到具体词项，满足「结论可追溯」的要求。
 * 若后续接入神经网络 embedding，只需替换 embedQuery 与 buildCorpus 的向量化实现，
 * RRF 融合与调用方无需改动。
 */

/** 向量维度：512 维在中文教学校验语料上足够稀疏可分，且计算量可忽略 */
const DIM = 512;

/**
 * 领域同义归一：把任务书与报告中常见的「同一概念、不同说法」映射到同一词根。
 * 只收录在本项目语料中真实出现、且替换后不产生歧义的映射，避免过度归一引入噪声。
 */
const SYNONYM: Record<string, string> = {
  组件化: '组件',
  组件目录: '组件',
  模块化: '模块',
  分层: '结构',
  目录结构: '结构',
  响应式: '适配',
  移动端适配: '适配',
  自适应: '适配',
  单元测试: '测试',
  测试用例: '测试',
  部署上线: '部署',
  上线: '部署',
  源码仓库: '仓库',
  代码仓库: '仓库',
  版本管理: '仓库',
  文档说明: '文档',
  说明书: '文档',
  性能优化: '性能',
  加载速度: '性能',
  首屏: '性能',
  数据存储: '存储',
  持久化: '存储',
  用户界面: '界面',
  交互设计: '交互',
  全局状态: '状态',
  状态管理: '状态',
  路由跳转: '路由',
};

/** 无信息量的构词后缀：去掉后能让「组件化 / 组件性」落到同一词根 */
const SUFFIXES = ['化', '性', '型', '率', '度', '法'];

/** 去掉祈使/过程性前缀，避免「实现组件」与「组件」被当成两个词 */
const PREFIXES = ['进行', '实现', '完成', '采用', '使用', '提供', '具备', '支持'];

/** 词形归一：同义词映射 → 去前缀 → 去后缀，结果长度至少保留 2 字，避免把短词砍没 */
export function normalizeTerm(term: string): string {
  let out = term;
  const mapped = SYNONYM[out];
  if (mapped) return mapped;

  for (const prefix of PREFIXES) {
    if (out.length > prefix.length + 1 && out.startsWith(prefix)) {
      const rest = out.slice(prefix.length);
      if (SYNONYM[rest]) return SYNONYM[rest];
      out = rest;
      break;
    }
  }
  for (const suffix of SUFFIXES) {
    if (out.length > suffix.length + 1 && out.endsWith(suffix)) {
      const rest = out.slice(0, -suffix.length);
      if (SYNONYM[rest]) return SYNONYM[rest];
      out = rest;
      break;
    }
  }
  return out;
}

/** FNV-1a 32 位哈希，用于把词项投影到固定维度 */
function hash32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

interface Corpus {
  /** 每个片段的 L2 归一向量 */
  vectors: Float32Array[];
  /** 词项 → IDF，用于给查询侧加权 */
  idf: Map<string, number>;
}

/** 片段向量缓存：同一批片段被多条要求反复检索时，只算一次 */
const corpusCache = new WeakMap<DocChunk[], Corpus>();

function buildCorpus(chunks: DocChunk[]): Corpus {
  const cached = corpusCache.get(chunks);
  if (cached) return cached;

  const docsTerms = chunks.map((chunk) =>
    tokenize(`${chunk.heading} ${chunk.text}`).map(normalizeTerm).filter((term) => term.length > 1),
  );

  // 文档频次 → IDF（带平滑，避免未登录词权重爆炸）
  const docFreq = new Map<string, number>();
  for (const terms of docsTerms) {
    for (const term of new Set(terms)) docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
  }
  const total = Math.max(docsTerms.length, 1);
  const idf = new Map<string, number>();
  for (const [term, df] of docFreq) idf.set(term, Math.log((total + 1) / (df + 0.5)));

  const vectors = docsTerms.map((terms) => {
    const vector = new Float32Array(DIM);
    for (const term of terms) {
      const weight = idf.get(term) ?? 1;
      const slot = hash32(term);
      // hashing trick：用第二位哈希决定符号，抵消维度冲突带来的系统性偏置
      const sign = (slot & 0x80000000) === 0 ? 1 : -1;
      vector[slot % DIM] += sign * weight;
    }
    return l2norm(vector);
  });

  const corpus: Corpus = { vectors, idf };
  corpusCache.set(chunks, corpus);
  return corpus;
}

function l2norm(vector: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vector.length; i += 1) sum += vector[i] * vector[i];
  const norm = Math.sqrt(sum);
  if (norm === 0) return vector;
  for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
  return vector;
}

function embedQuery(query: string, idf: Map<string, number>): Float32Array {
  const vector = new Float32Array(DIM);
  const terms = tokenize(query).map(normalizeTerm).filter((term) => term.length > 1);
  for (const term of terms) {
    // 未见过的词给默认权重 1，保证查询侧新词也能参与方向比较
    const weight = idf.get(term) ?? 1;
    const slot = hash32(term);
    const sign = (slot & 0x80000000) === 0 ? 1 : -1;
    vector[slot % DIM] += sign * weight;
  }
  return l2norm(vector);
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < DIM; i += 1) dot += a[i] * b[i];
  return dot;
}

/**
 * 向量召回：用整段查询（而非切成多路）与每个片段比余弦相似度。
 * 返回分数缩放到与 BM25 同量级，便于界面统一展示「相关度」。
 */
export function retrieveVector(query: string, chunks: DocChunk[], topK = 4): Hit[] {
  if (!query.trim() || chunks.length === 0) return [];
  const corpus = buildCorpus(chunks);
  const queryVector = embedQuery(query, corpus.idf);

  return chunks
    .map((chunk, index) => ({
      chunk,
      // 余弦 ∈ [-1,1]，乘 10 后与 BM25 常见区间（0~15）接近，仅用于展示
      score: Number((cosine(queryVector, corpus.vectors[index]) * 10).toFixed(2)),
    }))
    .filter((hit) => hit.score > 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
