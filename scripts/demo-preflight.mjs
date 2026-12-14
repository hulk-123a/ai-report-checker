#!/usr/bin/env node
/**
 * 演示录制前的环境预检：录制前 10 秒跑一遍，避免录到一半才发现环境问题。
 *
 *   node scripts/demo-preflight.mjs            仅检查
 *   node scripts/demo-preflight.mjs --probe    额外对模型接口发一次极小请求（确认可连通）
 *
 * 检查项：Node 版本 / 密钥配置 / 视觉模态状态 / 演示素材 / 本地服务 / 构建产物 / 模型连通与首字延迟
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = path.resolve(ROOT, '..', '演示素材');
const probe = process.argv.includes('--probe');

const rows = [];
const add = (level, name, detail) => rows.push({ level, name, detail });

function env() {
  const file = path.join(ROOT, '.env.local');
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/* 1. Node 版本 */
const major = Number(process.versions.node.split('.')[0]);
add(major >= 18 ? 'ok' : 'fail', 'Node.js 版本', `v${process.versions.node}${major >= 18 ? '' : '（需要 ≥18）'}`);

/* 2. 密钥配置 */
const conf = env();
const missing = ['LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL'].filter((k) => !conf[k]);
add(missing.length === 0 ? 'ok' : 'fail', '模型配置', missing.length === 0
  ? `${conf.LLM_MODEL} @ ${conf.LLM_BASE_URL}`
  : `缺少 ${missing.join('、')}，请检查 .env.local`);

/* 3. 视觉模态 */
const vision = String(conf.LLM_VISION || 'false').toLowerCase() === 'true';
add(vision ? 'ok' : 'warn', '视觉模态', vision
  ? `已启用${conf.LLM_VISION_MODEL ? `（${conf.LLM_VISION_MODEL}）` : ''}，可演示截图 OCR 与视频抽帧`
  : '未启用：录制时不要点击「图片识别 / 视频抽帧」，否则会弹出未配置提示');

/* 4. 演示素材 */
const need = [
  '01-实训任务书（Web前端开发）.docx',
  '02-实践报告-校园二手书交易平台（待改进版）.docx',
  '01-实训任务书（Web前端开发）.pdf',
  '02-实践报告-校园二手书交易平台（待改进版）.pdf',
];
const got = need.filter((f) => fs.existsSync(path.join(DEMO, f)));
add(got.length >= 2 ? 'ok' : 'fail', '演示素材', got.length >= 2
  ? `${DEMO}（DOCX ${got.filter((f) => f.endsWith('docx')).length} 个 / PDF ${got.filter((f) => f.endsWith('pdf')).length} 个）`
  : `未找到素材，请确认 ${DEMO}`);

/* 5. 本地服务 */
const BASE = 'http://localhost:5173/';
let serverUp = false;
try {
  const res = await fetch(BASE, { signal: AbortSignal.timeout(2500) });
  serverUp = res.ok;
} catch {
  serverUp = false;
}
add(serverUp ? 'ok' : 'warn', '本地服务', serverUp
  ? `${BASE} 已在运行`
  : `未启动：请先执行 npm run dev，或双击项目根目录的「一键启动.bat」`);

/* 6. 构建产物 */
const dist = path.join(ROOT, 'dist', 'index.html');
if (fs.existsSync(dist)) {
  const age = (Date.now() - fs.statSync(dist).mtimeMs) / 3600000;
  add(age < 24 ? 'ok' : 'warn', '构建产物', `dist 生成于 ${age.toFixed(1)} 小时前${age >= 24 ? '（源码已更新，建议 npm run build）' : ''}`);
} else {
  add('warn', '构建产物', '未找到 dist，如现场用 npm run dev 可忽略');
}

/* 7. 模型连通与首字延迟 */
if (probe && serverUp) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${BASE}api/llm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '只回复两个字：就绪' }],
        maxTokens: 16,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const ms = Date.now() - t0;
    const raw = await res.text();
    // 代理原样转发上游响应（可能是 JSON 或 SSE），这里只摘出可读文本用于展示
    let shown = raw.replace(/\s+/g, ' ').slice(0, 60);
    try {
      const json = JSON.parse(raw);
      shown = json?.choices?.[0]?.message?.content?.trim() || shown;
    } catch {
      const delta = [...raw.matchAll(/"content":"([^"]*)"/g)].map((m) => m[1]).join('');
      if (delta) shown = delta.slice(0, 60);
    }
    add(res.ok ? 'ok' : 'fail', '模型连通', res.ok
      ? `首包 ${ms}ms，返回「${shown}」`
      : `HTTP ${res.status}：${shown.slice(0, 120)}`);
  } catch (err) {
    add('fail', '模型连通', `请求失败：${String(err.message || err).slice(0, 120)}`);
  }
} else if (probe) {
  add('warn', '模型连通', '服务未启动，跳过探活');
}

/* 输出 */
const icon = { ok: '✅', warn: '⚠️ ', fail: '❌' };
console.log('\n核查镜 · 演示录制预检\n' + '─'.repeat(64));
for (const r of rows) console.log(`${icon[r.level]} ${r.name.padEnd(12, ' ')} ${r.detail}`);
const bad = rows.filter((r) => r.level === 'fail').length;
const warn = rows.filter((r) => r.level === 'warn').length;
console.log('─'.repeat(64));
console.log(bad === 0
  ? `可以开始录制${warn ? `（${warn} 项提醒，记在注意事项里即可）` : ''}`
  : `有 ${bad} 项必须先处理，处理完再录\n`);
process.exit(bad === 0 ? 0 : 1);
