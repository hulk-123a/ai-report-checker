/**
 * 核心链路自检（无需模型接口、无需浏览器）：
 * 切片 → 检索增强 → 证据链校验 → JSON 容错解析
 * 运行：npm run test:core
 */
import { parseJsonArray, validateResults } from '../src/lib/agent';
import { buildRectifyMarkdown } from '../src/lib/export';
import { chunkText } from '../src/lib/chunk';
import { retrieve, retrieveHybrid } from '../src/lib/retrieve';
import {
  SAMPLE_RAW_RESULTS,
  SAMPLE_REPORT_TEXT,
  SAMPLE_REQUIREMENTS,
  SAMPLE_TASK_TEXT,
} from '../src/lib/sample';
import { formatTime, isImageCountLimitError, mergeFrameTexts, planFrameTimes } from '../src/lib/video';
import { normalizeTerm, retrieveVector } from '../src/lib/vector';
import type { ParsedDoc } from '../src/types';

let passed = 0;
function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAIL: ${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
}

const task: ParsedDoc = {
  name: '示例任务书',
  text: SAMPLE_TASK_TEXT,
  chunks: chunkText(SAMPLE_TASK_TEXT, 't'),
};
const report: ParsedDoc = {
  name: '示例报告',
  text: SAMPLE_REPORT_TEXT,
  chunks: chunkText(SAMPLE_REPORT_TEXT, 'r'),
};

console.log('\n[1] 章节感知切片');
assert(task.chunks.length >= 5, `任务书切出 ${task.chunks.length} 个片段`);
assert(report.chunks.length >= 4, `报告切出 ${report.chunks.length} 个片段`);
assert(report.chunks.every((chunk) => chunk.text.length > 0 && chunk.id.startsWith('r-')), '片段 id 与内容完整');

console.log('\n[2] 检索增强命中');
for (const requirement of SAMPLE_REQUIREMENTS) {
  const hits = retrieve(`${requirement.title} ${requirement.requirement} ${requirement.keywords.join(' ')}`, report.chunks, 4);
  assert(hits.length > 0, `${requirement.id} ${requirement.title} 命中 ${hits.length} 个证据片段`);
}

console.log('\n[3] 结果硬校验与防幻觉');
const results = validateResults(SAMPLE_RAW_RESULTS, SAMPLE_REQUIREMENTS, report);
const expected: Record<string, string> = {
  Q1: 'partial', Q2: 'covered', Q3: 'covered', Q4: 'conflict', Q5: 'missing',
};
assert(results.length === SAMPLE_REQUIREMENTS.length, `生成 ${results.length} 条结论，无遗漏`);
for (const result of results) {
  assert(result.status === expected[result.id], `${result.id} 判定为 ${result.status}`);
  for (const evidence of result.evidence) {
    const flatQuote = evidence.quote.replace(/\s+/g, '').slice(0, 12);
    assert(report.text.replace(/\s+/g, '').includes(flatQuote), `${result.id} 引用可在报告原文中追溯`);
    assert(report.chunks.some((chunk) => chunk.id === evidence.chunkId), `${result.id} 片段 ${evidence.chunkId} 定位有效`);
  }
}
assert(results.find((item) => item.id === 'Q5')?.evidence.length === 0, '无证据项被正确判定为缺失且不带引用');
const tampered = validateResults(
  [
    {
      id: 'Q1',
      status: 'covered',
      confidence: 0.95,
      reason: '报告里写了全部章节',
      evidence: [{ chunkId: 'r-1', quote: '报告包含需求分析、系统设计、功能实现、测试与总结五个章节' }],
      suggestion: '无需修改',
    },
  ],
  [SAMPLE_REQUIREMENTS[0]],
  report,
);
assert(tampered[0].evidence.length === 0, '模型编造的引用被逐字核验丢弃');
assert(tampered[0].status === 'partial', 'covered 却无有效证据 → 自动降级为 partial');
assert(tampered[0].needsReview && tampered[0].reason.includes('未通过逐字核验'), '理由中如实说明有引用被核验丢弃');

console.log('\n[4] 模型输出容错解析');
assert(parseJsonArray('[{"id":"Q1"}]').length === 1, '纯 JSON 数组');
assert(parseJsonArray('```json\n[{"id":"Q1"},{"id":"Q2"}]\n```').length === 2, '带 Markdown 代码块');
assert(parseJsonArray('模型输出如下：[{"id":"Q1"}] 以上').length === 1, '带前后缀文本');
assert(parseJsonArray('{"items":[{"id":"Q1"}]}').length === 1, '对象包裹数组');

console.log('\n[5] 视频抽帧时间轴');
const times = planFrameTimes(120, 6);
assert(times.length === 6, '120 秒视频抽 6 帧');
assert(times[0] === 10 && times[5] === 110, '取每段中间时刻，避开片头片尾');
assert(times.every((time, index) => index === 0 || time > times[index - 1]), '时间点严格递增');
assert(planFrameTimes(10, 99).length === 12, '抽帧数上限 12，避免请求体过大');
assert(planFrameTimes(0, 6).length === 0 && planFrameTimes(Number.NaN, 6).length === 0, '异常时长返回空数组');
assert(formatTime(65) === '01:05', '时间点格式化为 mm:ss');
assert(
  isImageCountLimitError('模型接口返回 HTTP 400：{"error":{"code":"1210","message":"输入图片数量超过限制"}}'),
  '识别多图上限报错 → 触发逐帧降级',
);
assert(!isImageCountLimitError('模型接口返回 HTTP 401：invalid api key'), '普通鉴权报错不误判为多图上限');
const merged = mergeFrameTexts(
  [{ time: 5 }, { time: 15 }, { time: 25 }],
  ['五、总结\n本次实训完成了三个功能页面', '五、总结 本次实训完成了三个功能页面', '六、参考文档\nVue 3 官方文档'],
);
assert((merged.match(/【时间点/g) ?? []).length === 2, '逐帧合并：相邻重复画面只保留一次');
assert(merged.includes('00:25') && !merged.includes('00:15'), '逐帧合并保留时间点并跳过重复帧');


console.log('\n[6] 向量召回（第三路）');
assert(normalizeTerm('组件化') === '组件', '同义词映射：组件化 → 组件');
assert(normalizeTerm('单元测试') === '测试', '同义词映射：单元测试 → 测试');
assert(normalizeTerm('实现组件') === '组件', '去前缀：实现组件 → 组件');
assert(normalizeTerm('响应式') === '适配', '同义词映射：响应式 → 适配');
const vecHits = retrieveVector('组件目录按页面与业务分层', report.chunks, 4);
assert(vecHits.length > 0, `向量路召回 ${vecHits.length} 个片段`);
assert(
  vecHits.every((hit, i) => i === 0 || hit.score <= vecHits[i - 1].score),
  '向量命中按余弦分降序',
);
assert(vecHits.every((hit) => report.chunks.some((chunk) => chunk.id === hit.chunk.id)), '向量命中均来自真实片段');
const hybridOn = retrieveHybrid(['组件目录分层', 'views components stores'], report.chunks, 4);
const hybridOff = retrieveHybrid(['组件目录分层', 'views components stores'], report.chunks, 4, { vector: false });
assert(hybridOn.length > 0 && hybridOff.length > 0, '向量开 / 关两种模式均能召回');
assert(hybridOn.every((hit) => typeof hit.vector === 'number'), '开启时返回向量分字段');
assert(hybridOff.every((hit) => hit.vector === 0), '关闭时向量分恒为 0');

console.log('\n[7] 整改清单导出');
const demoResults = validateResults(SAMPLE_RAW_RESULTS, SAMPLE_REQUIREMENTS, report);
const pendingIds = demoResults.filter((r) => r.status !== 'covered').map((r) => r.id);
assert(pendingIds.length > 0, `示例材料有 ${pendingIds.length} 条待整改`);
const rectifyAll = buildRectifyMarkdown(task, report, SAMPLE_REQUIREMENTS, demoResults, pendingIds);
assert(rectifyAll.includes('# 整改清单'), '清单含标题');
assert(rectifyAll.includes(`待整改：${pendingIds.length} 条`), '清单统计与实际待整改数一致');
const conflictIdx = rectifyAll.indexOf('## 存在矛盾');
const missingIdx = rectifyAll.indexOf('## 缺失');
const partialIdx = rectifyAll.indexOf('## 部分满足');
assert(
  (conflictIdx === -1 || conflictIdx < missingIdx) && (missingIdx === -1 || missingIdx < partialIdx),
  '分组顺序为 矛盾 → 缺失 → 部分满足',
);
assert(!rectifyAll.includes('已覆盖（'), '已覆盖项不进入整改清单');
const rectifyOne = buildRectifyMarkdown(task, report, SAMPLE_REQUIREMENTS, demoResults, [pendingIds[0]]);
assert(rectifyOne.includes('待整改：1 条'), '只勾选一条时清单仅含该条');
const rectifyEmpty = buildRectifyMarkdown(task, report, SAMPLE_REQUIREMENTS, demoResults, []);
assert(rectifyEmpty.includes('本次没有需要整改的条目'), '未勾选时给出明确空态文案');

console.log(`\n全部通过：${passed} 项断言\n`);
