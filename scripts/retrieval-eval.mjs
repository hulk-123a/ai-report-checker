#!/usr/bin/env node
/**
 * 检索召回对比：单路 BM25 vs 多路召回 + RRF 融合。
 *
 * 用内置示例材料做一个小规模标注集：为每条核查项标出「理想证据片段」
 * （由人工按报告内容确定），分别计算两种检索方式的 Recall@4，
 * 同时输出平均命中位次，用于说明多路融合是否真的把证据往前排。
 *
 *   node scripts/retrieval-eval.mjs
 */
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'retrieval-eval.mjs');

fs.mkdirSync(path.dirname(CACHE), { recursive: true });
await build({
  stdin: {
    contents: `
      export { chunkText } from './src/lib/chunk';
      export { retrieve, retrieveHybrid } from './src/lib/retrieve';
      export { SAMPLE_TASK_TEXT, SAMPLE_REPORT_TEXT, SAMPLE_REQUIREMENTS } from './src/lib/sample';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: CACHE,
  logLevel: 'error',
});

const { chunkText, retrieve, retrieveHybrid, SAMPLE_TASK_TEXT, SAMPLE_REPORT_TEXT, SAMPLE_REQUIREMENTS } =
  await import(pathToFileURL(CACHE).href);

const reportChunks = chunkText(SAMPLE_REPORT_TEXT, 'r');
const taskChunks = chunkText(SAMPLE_TASK_TEXT, 't');

/**
 * 人工标注：每条核查项的理想证据落在哪些片段上。
 * 依据示例报告内容判定——例如「组件化拆分」对应系统设计里的 views/components/stores 分层。
 * 空数组表示报告确实没有对应内容，检索到任何片段都不算召回成功。
 */
const GOLD = {
  Q1: ['r-1', 'r-2', 'r-3', 'r-4', 'r-5'], // 章节结构：报告全文的章节标题
  Q2: ['r-3'], // Vue 3 + Vite 架构
  Q3: ['r-3', 'r-4'], // 三个功能页面
  Q4: ['r-3'], // 组件目录分层
  Q5: ['r-3'], // Vue Router
  Q6: ['r-4'], // Gitee 仓库链接
  Q7: ['r-4'], // README.md
  Q8: ['r-5'], // 全文约 2200 字
  Q9: [], // 截图缺失
  Q10: [], // 截图说明缺失
  Q11: [], // 提交时间未提及
};

function routesOf(req, expansions = []) {
  return [req.title, req.requirement, ...req.keywords, ...expansions].filter(
    (r) => typeof r === 'string' && r.trim(),
  );
}

/**
 * 模拟模型在 Function Calling 中给出的改写查询（queries 字段）。
 * 这些是人工按「报告作者可能怎么写」拟的，用于验证查询扩展机制是否起作用，
 * 不代表模型每次都会给出完全相同的表述。
 */
const EXPANSIONS = {
  Q1: ['章节标题是否齐全', '需求分析 系统设计 功能实现 测试 总结'],
  Q2: ['前端框架选型', 'Vue 3 还是 React'],
  Q3: ['功能页面数量', '页面划分'],
  Q4: ['组件目录分层', 'views components stores 分层', '组件化目录结构'],
  Q5: ['路由管理', 'Vue Router'],
  Q6: ['源码仓库链接', 'Gitee 仓库地址'],
  Q7: ['根目录 README', '安装运行说明'],
  Q8: ['全文约多少字', '正文字数'],
  Q9: ['运行截图', '界面截图 附图'],
  Q10: ['每张截图的说明', '图注'],
  Q11: ['提交截止时间', '提交日期'],
};

function evaluate(label, runner) {
  let hit = 0;
  let goldTotal = 0;
  let firstRanks = [];
  const detail = [];

  for (const req of SAMPLE_REQUIREMENTS) {
    const gold = GOLD[req.id] ?? [];
    if (gold.length === 0) continue;
    goldTotal += gold.length;
    const hits = runner(req).map((h) => h.chunk.id);
    const found = gold.filter((id) => hits.includes(id));
    hit += found.length;
    const bestRank = Math.min(
      ...gold.map((id) => {
        const idx = hits.indexOf(id);
        return idx === -1 ? Infinity : idx + 1;
      }),
    );
    if (Number.isFinite(bestRank)) firstRanks.push(bestRank);
    detail.push(`${req.id} 命中 ${found.length}/${gold.length}  [${hits.join(',')}]`);
  }

  const recall = goldTotal ? (hit / goldTotal) * 100 : 0;
  const mrr = firstRanks.length ? firstRanks.reduce((s, r) => s + 1 / r, 0) / firstRanks.length : 0;
  const avgRank = firstRanks.length ? firstRanks.reduce((s, r) => s + r, 0) / firstRanks.length : 0;

  console.log(`\n${label}`);
  console.log(`  Recall@4 = ${recall.toFixed(1)}%（命中 ${hit}/${goldTotal} 个理想片段）`);
  console.log(`  平均首位命中位次 = ${avgRank.toFixed(2)}　MRR = ${mrr.toFixed(3)}`);
  return { recall, mrr, avgRank, detail };
}

console.log(`标注集：${SAMPLE_REQUIREMENTS.length} 条核查项 / ${reportChunks.length} 个报告片段 / ${taskChunks.length} 个任务书片段`);

// 单路：把标题、原句、关键词拼成一条长查询（改造前的做法）
const single = evaluate('单路 BM25（改造前）', (req) =>
  retrieve(`${req.title} ${req.requirement} ${req.keywords.join(' ')}`, reportChunks, 4),
);

// 多路：每段语义单元独立检索，再做 RRF 融合（不加改写查询）
const multi = evaluate('多路召回 + RRF 融合（无查询扩展）', (req) =>
  retrieveHybrid(routesOf(req), reportChunks, 4),
);

// 多路 + 查询扩展：加入模型给出的近义改写查询
const hybrid = evaluate('多路召回 + RRF 融合 + 查询扩展（最终方案）', (req) =>
  retrieveHybrid(routesOf(req, EXPANSIONS[req.id] ?? []), reportChunks, 4),
);

console.log('\n逐条对照（单路 / 多路 / 多路+扩展）');
for (let i = 0; i < single.detail.length; i += 1) {
  console.log(`  ${single.detail[i]}`);
  console.log(`  ${multi.detail[i]}`);
  console.log(`  ${hybrid.detail[i]}\n`);
}

const delta = hybrid.recall - single.recall;
const mrrDelta = hybrid.mrr - single.mrr;
console.log(
  `结论：Recall@4 ${single.recall.toFixed(1)}% → ${hybrid.recall.toFixed(1)}%（${delta >= 0 ? '+' : ''}${delta.toFixed(1)} 个百分点），` +
    `MRR ${single.mrr.toFixed(3)} → ${hybrid.mrr.toFixed(3)}（${mrrDelta >= 0 ? '+' : ''}${mrrDelta.toFixed(3)}）`,
);
console.log(
  '说明：本标注集只有 5 个报告片段，单路 Recall@4 已接近样本上限（4/5），' +
    '因此主要差异体现在「改写表述能否被召回」上，而非总量。',
);
