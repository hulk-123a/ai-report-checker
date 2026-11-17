import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createLlmHandler } from './server/llmProxy.mjs';

/**
 * 开发/预览环境把 /api/llm 挂到同一个 Vite 进程上。
 * 这样全项目只需 `npm run dev` 一条命令，密钥只存在于服务端内存中，
 * 不会打进前端产物（对应赛项「API 密钥不得出现在公开仓库」要求）。
 */
const llmProxyPlugin = {
  name: 'llm-proxy',
  configureServer(server) {
    server.middlewares.use('/api/llm', createLlmHandler());
  },
  configurePreviewServer(server) {
    server.middlewares.use('/api/llm', createLlmHandler());
  },
};

export default defineConfig({
  plugins: [react(), llmProxyPlugin],
  server: { port: 5173 },
  preview: { port: 4173 },
  build: {
    target: 'es2022',
    // 首屏只需 React + 应用代码；解析器与示例数据独立分包，按需加载
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('pdfjs-dist')) return 'pdf';
          if (id.includes('mammoth')) return 'mammoth';
          if (id.includes('react') || id.includes('scheduler')) return 'react-vendor';
          return 'vendor';
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
});
