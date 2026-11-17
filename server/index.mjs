import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { createLlmHandler, loadEnv } from './llmProxy.mjs';

/**
 * 生产单进程服务：静态站点 + /api/llm 代理。
 * 部署到任意能跑 Node 18+ 的主机即可，无需 Nginx / 额外后端框架。
 * 用法：npm run build && npm run serve
 */
const env = loadEnv();
const PORT = Number(env.PORT || 4173);
const ROOT = resolve(process.cwd(), 'dist');
const llmHandler = createLlmHandler();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);

/** 只允许同源资源：脚本、样式、字体、图片（data/blob 供 PDF 与截图预览） */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // 语音识别需要麦克风；其余能力一律关闭
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CSP);
}

/** 预压缩缓存：同一文件只压缩一次，键为 路径 + mtime */
const compressCache = new Map();

function encode(buf, ext, mtimeMs, acceptEncoding) {
  if (!COMPRESSIBLE.has(ext) || buf.length < 1024) return { body: buf, encoding: null };
  const key = `${ext}:${mtimeMs}:${buf.length}`;
  const encodings = String(acceptEncoding || '').toLowerCase();
  const useBrotli = encodings.includes('br');
  const cacheKey = `${key}:${useBrotli ? 'br' : 'gzip'}`;
  const cached = compressCache.get(cacheKey);
  if (cached) return cached;

  const result = useBrotli
    ? { body: brotliCompressSync(buf), encoding: 'br' }
    : { body: gzipSync(buf, { level: 9 }), encoding: 'gzip' };
  // 缓存上限保护，避免长时间运行内存膨胀
  if (compressCache.size > 64) compressCache.clear();
  compressCache.set(cacheKey, result);
  return result;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');

  if (url.pathname === '/api/llm') return llmHandler(req, res);
  if (url.pathname === '/api/health') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify({ ok: true, service: 'ai-report-checker' }));
  }

  setSecurityHeaders(res);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    return res.end('Method Not Allowed');
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.statusCode = 400;
    return res.end('Bad Request');
  }

  let filePath = normalize(join(ROOT, pathname));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }

  let isSpaFallback = false;
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = join(filePath, 'index.html');
  } catch {
    // SPA 兜底：未知路径交给 index.html
    filePath = join(ROOT, 'index.html');
    isSpaFallback = true;
  }

  try {
    const info = await stat(filePath);
    const ext = extname(filePath);
    const raw = await readFile(filePath);
    const { body, encoding } = encode(raw, ext, info.mtimeMs, req.headers['accept-encoding']);

    res.statusCode = isSpaFallback ? 200 : 200;
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    res.setHeader(
      'Cache-Control',
      ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    );
    res.setHeader('ETag', `W/"${raw.length}-${Math.round(info.mtimeMs)}"`);
    if (encoding) {
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Vary', 'Accept-Encoding');
    }
    return res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('未找到 dist 目录，请先执行 npm run build');
  }
});

server.listen(PORT, () => {
  console.log(`核查镜已启动：http://localhost:${PORT}`);
  console.log('健康检查：/api/health　模型代理：/api/llm　压缩：br / gzip');
});
