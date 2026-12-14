#!/usr/bin/env node
/**
 * 检索召回对比评测：逐层拆开「多路召回 / 向量余弦 / 查询扩展」各自的贡献。
 *
 * 语料：examples/示例报告B（完整版，4667 字符 → 9 个片段），比内置示例更长、更接近真实实训报告。
 * 要求集：按 `示例任务书-Web前端开发课程实训.md` 的七类要求拆成 10 条可核查项，
 *         专用于评测，不修改产品内置示例数据。
 * 标注：按报告实际内容人工标注「相关片段」，采用信息检索标准口径
 *       Recall@k = |top-k ∩ 相关片段| / |相关片段|，不因某条要求相关片段多而人为调整。
 *
 *   node scripts/retrieval-eval.mjs
 */
import { build } from 'esbuild';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'retrieval-eval.mjs');

fs.mkdirSync(path.dirname(CACHE), { recursive: true });
await build({
  stdin: {
    contents: `
      export { chunkText } from './src/lib/chunk';
      export { retrieve, retrieveHybrid } from './src/lib/retrieve';
      export { retrieveVector } from './src/lib/vector';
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

const { chunkText, retrieve, retrieveHybrid, retrieveVector } = await import(pathToFileURL(CACHE).href);

const REPORT_FILE = 'examples/示例报告B-实验室设备预约管理系统（完整版）.md';
const reportText = fs.readFileSync(path.join(ROOT, REPORT_FILE), 'utf8');
const reportChunks = chunkText(reportText, 'r');

/**
 * 评测专用要求集：来自任务书七类要求（章节结构 / 技术 / 成果物 / 篇幅 / 附图）。
 * gold 为按报告实际内容标注的相关片段；expansions 模拟模型在 Function Calling 中给出的改写查询。
 */
const CASES = [
  {
    id: 'E1',
    title: '报告含五个规定章节',
    requirement: '实践报告须包含需求分析、系统设计、功能实现、测试、总结五个章节，标题不得缺项',
    keywords: ['章节', '需求分析', '系统设计', '功能实现', '测试', '总结'],
    expansions: ['一级标题是否齐全', '六个部分标题'],
    gold: ['r-2', 'r-4', 'r-6', 'r-7', 'r-8'],
  },
  {
    id: 'E2',
    title: '使用 Vue 3 或 React 实现',
    requirement: '使用 Vue 3 或 React 作为前端框架',
    keywords: ['Vue', 'React', '前端框架', '技术栈'],
    expansions: ['前端框架选型', '用了哪个框架'],
    gold: ['r-4'],
  },
  {
    id: 'E3',
    title: '不少于 3 个功能页面',
    requirement: '实现不少于 3 个功能页面',
    keywords: ['功能页面', '页面数量', '页面划分'],
    expansions: ['做了几个页面', '页面清单'],
    gold: ['r-4', 'r-6'],
  },
  {
    id: 'E4',
    title: '组件化拆分',
    requirement: '对项目做组件化拆分，按职责划分目录',
    keywords: ['组件化', '组件拆分', '目录结构'],
    expansions: ['组件目录分层', 'pages components 分层', '按职责拆组件'],
    gold: ['r-4'],
  },
  {
    id: 'E5',
    title: '路由管理',
    requirement: '实现路由管理，页面之间可跳转',
    keywords: ['路由', 'Router', '路由表', '跳转'],
    expansions: ['路由守卫', '路由懒加载'],
    gold: ['r-4', 'r-5'],
  },
  {
    id: 'E6',
    title: '可运行的源码仓库链接',
    requirement: '提交可运行的源码仓库链接',
    keywords: ['源码', '仓库', 'Gitee', 'GitHub', '链接'],
    expansions: ['代码托管地址', '仓库地址'],
    gold: ['r-6'],
  },
  {
    id: 'E7',
    title: '根目录 README 说明',
    requirement: '仓库根目录须提供 README.md，说明安装运行方式与目录结构',
    keywords: ['README', '安装', '运行方式', '目录结构'],
    expansions: ['根目录说明文件', '启动步骤'],
    gold: ['r-6'],
  },
  {
    id: 'E8',
    title: '正文不少于 3000 字',
    requirement: '实践报告正文不少于 3000 字',
    keywords: ['字数', '正文', '篇幅'],
    expansions: ['全文约多少字', '字数统计'],
    gold: ['r-6'],
  },
  {
    id: 'E9',
    title: '不少于 3 张运行截图',
    requirement: '需附不少于 3 张系统运行截图',
    keywords: ['截图', '运行截图', '附图'],
    expansions: ['图 1 图 2 图 3', '界面图片'],
    gold: ['r-9'],
  },
  {
    id: 'E10',
    title: '每张截图有文字说明',
    requirement: '在正文中对每张截图进行说明',
    keywords: ['截图说明', '图注', '说明文字'],
    expansions: ['图 1 的说明', '每张图讲什么'],
    gold: ['r-9'],
  },
];

function routesOf(c, expansions = []) {
  return [c.title, c.requirement, ...c.keywords, ...expansions].filter(
    (r) => typeof r === 'string' && r.trim(),
  );
}

function evaluate(label, runner) {
  let goldHit = 0;
  let goldTotal = 0;
  let queryHit = 0;
  const firstRanks = [];
  const detail = [];

  for (const c of CASES) {
    goldTotal += c.gold.length;
    const hits = runner(c).map((h) => h.chunk.id);
    const found = c.gold.filter((id) => hits.includes(id));
    goldHit += found.length;
    if (found.length > 0) queryHit += 1;

    const bestRank = Math.min(
      ...c.gold.map((id) => {
        const idx = hits.indexOf(id);
        return idx === -1 ? Infinity : idx + 1;
      }),
    );
    if (Number.isFinite(bestRank)) firstRanks.push(bestRank);
    detail.push(`${c.id} ${found.length}/${c.gold.length}  [${hits.join(' ')}]`);
  }

  const recall = goldTotal ? (goldHit / goldTotal) * 100 : 0;
  const mrr = firstRanks.length ? firstRanks.reduce((s, r) => s + 1 / r, 0) / firstRanks.length : 0;
  return { label, recall, queryHit, queryTotal: CASES.length, mrr, detail };
}

const rows = [
  evaluate('① 单路 BM25（最初实现）', (c) =>
    retrieve(`${c.title} ${c.requirement} ${c.keywords.join(' ')}`, reportChunks, 4),
  ),
  evaluate('② 多路 BM25 + RRF（无向量、无扩展）', (c) =>
    retrieveHybrid(routesOf(c), reportChunks, 4, { vector: false }),
  ),
  evaluate('③ 多路 BM25 + 向量余弦 + RRF（无扩展）', (c) =>
    retrieveHybrid(routesOf(c), reportChunks, 4),
  ),
  evaluate('④ 多路 + 向量 + RRF + 查询扩展（当前方案）', (c) =>
    retrieveHybrid(routesOf(c, c.expansions), reportChunks, 4),
  ),
  evaluate('参考：仅向量余弦（无 BM25）', (c) => retrieveVector(routesOf(c).join(' '), reportChunks, 4)),
];

console.log(`语料：${REPORT_FILE.split('/').pop()}　${reportText.length} 字符 / ${reportChunks.length} 个片段`);
console.log(`要求集：${CASES.length} 条可核查项 / ${CASES.reduce((s, c) => s + c.gold.length, 0)} 个相关片段标注\n`);

const pad = (s, n) => {
  let width = 0;
  for (const ch of s) width += /[\u4e00-\u9fa5\u3000-\u303f]/.test(ch) ? 2 : 1;
  return s + ' '.repeat(Math.max(1, n - width));
};

console.log(pad('方案', 42) + pad('Recall@4', 14) + pad('命中条数', 12) + 'MRR');
console.log('-'.repeat(80));
for (const row of rows) {
  console.log(
    pad(row.label, 42) +
      pad(`${row.recall.toFixed(1)}%`, 14) +
      pad(`${row.queryHit}/${row.queryTotal}`, 12) +
      row.mrr.toFixed(3),
  );
}

console.log('\n逐条对照（① / ② / ③ / ④）');
CASES.forEach((c, i) => {
  console.log(`  ${c.id} ${c.title}`);
  rows.slice(0, 4).forEach((row) => console.log(`      ${row.detail[i]}`));
});

const base = rows[0];
const final = rows[3];
const delta = (a, b) => {
  const d = b.recall - a.recall;
  return `${d >= 0 ? '+' : ''}${d.toFixed(1)}pt`;
};
console.log(
  `\n结论：Recall@4 ${base.recall.toFixed(1)}% → ${rows[1].recall.toFixed(1)}%（${delta(base, rows[1])}）` +
    ` → ${rows[2].recall.toFixed(1)}%（${delta(rows[1], rows[2])}）` +
    ` → ${final.recall.toFixed(1)}%（${delta(rows[2], final)}）；` +
    `MRR ${base.mrr.toFixed(3)} → ${final.mrr.toFixed(3)}`,
);
console.log(
  '说明：本标注集为 10 条要求 / 9 个片段的小规模机制验证，不构成统计显著性结论；' +
    '「仅向量」一行体现其单独使用时术语精确性弱于 BM25，价值在于补 BM25 抓不到的改写表述。',
);
