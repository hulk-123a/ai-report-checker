#!/usr/bin/env node
/**
 * 把 docs/技术文档.md 渲染成提交用 PDF（≤30 页、带页码）。
 *
 *   node scripts/md2pdf.mjs                 # 输出 技术文档.pdf
 *   node scripts/md2pdf.mjs docs/技术文档.md 输出.pdf
 *
 * 只覆盖技术文档实际用到的语法：标题、段落、表格、围栏代码块、列表、引用、粗体、行内代码。
 * 刻意不引第三方渲染库，避免提交环境多一个依赖。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.resolve(ROOT, process.argv[2] ?? 'docs/技术文档.md');
const out = path.resolve(ROOT, process.argv[3] ?? '技术文档.pdf');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');

function render(md) {
  const lines = md.split(/\r?\n/);
  const html = [];
  let i = 0;

  const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line);
  const isDivider = (line) => /^\s*\|[\s:|-]+\|\s*$/.test(line);

  while (i < lines.length) {
    const line = lines[i];

    // 围栏代码块
    if (/^\s*```/.test(line)) {
      const buf = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      html.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // 表格
    if (isTableRow(line) && isTableRow(lines[i + 1] ?? '') && isDivider(lines[i + 1])) {
      const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const body = [];
      while (i < lines.length && isTableRow(lines[i])) {
        body.push(cells(lines[i]));
        i += 1;
      }
      html.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>` +
          body.map((row) => `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('') +
          '</tbody></table>',
      );
      continue;
    }

    // 标题
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // 分隔线
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      html.push('<hr>');
      i += 1;
      continue;
    }

    // 引用
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      html.push(`<blockquote>${buf.map((b) => `<p>${inline(b)}</p>`).join('')}</blockquote>`);
      continue;
    }

    // 列表（无序 / 有序）
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''));
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      html.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
      continue;
    }

    // 空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 段落：把连续非空行并成一段，保留软换行
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*>\s?|\s*([-*]|\d+\.)\s+|.*\|.*\|)/.test(lines[i])) {
      buf.push(lines[i]);
      i += 1;
    }
    if (buf.length) html.push(`<p>${buf.map(inline).join('<br>')}</p>`);
    else i += 1;
  }
  return html.join('\n');
}

const css = `
  @page { size: A4; margin: 22mm 20mm 20mm; }
  body { font-family: "Songti SC", "SimSun", serif; font-size: 10.5pt; line-height: 1.75; color: #111; }
  h1 { font-family: "SimHei", "Heiti SC", sans-serif; font-size: 20pt; text-align: center; margin: 0 0 6mm; }
  h2 { font-family: "SimHei", "Heiti SC", sans-serif; font-size: 14pt; margin: 8mm 0 3mm; padding-bottom: 1.5mm;
       border-bottom: 1px solid #333; page-break-after: avoid; }
  h3 { font-family: "SimHei", "Heiti SC", sans-serif; font-size: 11.5pt; margin: 5mm 0 2mm; page-break-after: avoid; }
  h4 { font-family: "SimHei", "Heiti SC", sans-serif; font-size: 10.5pt; margin: 4mm 0 1.5mm; page-break-after: avoid; }
  p { margin: 0 0 2.2mm; text-align: justify; }
  ul, ol { margin: 0 0 2.5mm; padding-left: 6mm; }
  li { margin-bottom: 1mm; }
  table { width: 100%; border-collapse: collapse; margin: 2.5mm 0 4mm; font-size: 9.5pt; page-break-inside: avoid; }
  th, td { border: 0.5pt solid #888; padding: 1.4mm 2mm; vertical-align: top; text-align: left; }
  th { background: #f0f0f0; font-family: "SimHei", "Heiti SC", sans-serif; font-weight: 600; }
  code { font-family: Consolas, "Courier New", monospace; font-size: 9pt; background: #f5f5f5; padding: 0 1mm; }
  pre { background: #f7f7f7; border: 0.5pt solid #ddd; padding: 2.5mm; overflow: visible; page-break-inside: avoid; }
  pre code { background: none; font-size: 8.4pt; line-height: 1.45; white-space: pre; }
  blockquote { margin: 2mm 0; padding: 1.5mm 3mm; border-left: 2pt solid #ccc; color: #333; background: #fafafa; }
  hr { border: none; border-top: 0.5pt solid #bbb; margin: 5mm 0; }
  strong { font-family: "SimHei", "Heiti SC", sans-serif; }
`;

const md = fs.readFileSync(src, 'utf8');
const body = render(md);
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
await page.pdf({
  path: out,
  format: 'A4',
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: '<div></div>',
  footerTemplate:
    '<div style="width:100%;font-size:8pt;color:#666;padding:0 20mm;display:flex;justify-content:space-between;">' +
    '<span>核查镜 · 技术文档</span><span class="pageNumber"></span></div>',
  margin: { top: '20mm', bottom: '18mm', left: '20mm', right: '20mm' },
});
await browser.close();

const size = fs.statSync(out).size;
console.log(`已生成 ${path.relative(ROOT, out)}　${(size / 1024).toFixed(0)} KB`);
