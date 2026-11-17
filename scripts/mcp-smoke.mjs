#!/usr/bin/env node
/**
 * MCP Server 冒烟测试：走真实 stdio + JSON-RPC 2.0 握手，验证
 * initialize → tools/list → tools/call 三段标准流程。
 * 用法：npm run test:mcp
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, '../mcp-server/index.mjs');
if (!existsSync(serverPath)) {
  console.error('✗ 未找到 mcp-server/index.mjs');
  process.exit(1);
}

const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'inherit'] });
let buffer = '';
const responses = [];
const waiters = [];

child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      responses.push(JSON.parse(line));
      waiters.shift()?.();
    } catch {
      // 忽略非 JSON 调试输出
    }
  }
});

function waitFor(id, timeoutMs = 8000) {
  return new Promise((resolvePromise, reject) => {
    const check = () => {
      const hit = responses.find((item) => item.id === id);
      if (hit) return resolvePromise(hit);
      const timer = setTimeout(() => reject(new Error(`等待响应 ${id} 超时`)), timeoutMs);
      waiters.push(() => {
        clearTimeout(timer);
        const found = responses.find((item) => item.id === id);
        if (found) resolvePromise(found);
      });
    };
    check();
  });
}

function send(payload) {
  child.stdin.write(`${JSON.stringify(payload)}\n`);
}

const failures = [];
function expect(name, condition, detail = '') {
  if (condition) {
    console.log(`  ✓ ${name}${detail ? `（${detail}）` : ''}`);
  } else {
    failures.push(name);
    console.error(`  ✗ ${name}${detail ? `（${detail}）` : ''}`);
  }
}

try {
  console.log('MCP 冒烟测试');

  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '1.0.0' } },
  });
  const init = await waitFor(1);
  expect('initialize 返回 serverInfo', Boolean(init.result?.serverInfo?.name), init.result?.serverInfo?.name);
  expect('声明 tools 能力', Boolean(init.result?.capabilities?.tools));

  send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const list = await waitFor(2);
  const tools = list.result?.tools ?? [];
  expect('tools/list 返回工具', tools.length >= 2, tools.map((tool) => tool.name).join(', '));
  expect(
    '工具含 inputSchema',
    tools.every((tool) => tool.inputSchema?.type === 'object'),
  );

  send({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'retrieve_evidence',
      arguments: { query: '技术栈 React TypeScript 前端框架', top_k: 2 },
    },
  });
  const call = await waitFor(3);
  const content = call.result?.content?.[0]?.text ?? '';
  expect('tools/call 返回文本结果', content.length > 0, `${content.length} 字`);
  expect('检索结果可解析', content.includes('chunk') || content.includes('r-'), content.slice(0, 40));
} catch (error) {
  failures.push(error.message);
  console.error(`  ✗ ${error.message}`);
} finally {
  child.kill();
}

if (failures.length) {
  console.error(`\nMCP 冒烟测试失败：${failures.length} 项`);
  process.exit(1);
}
console.log('\nMCP 冒烟测试全部通过');
