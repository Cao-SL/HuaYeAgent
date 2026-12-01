import { resolve } from 'node:path';
import { builtinModules } from 'node:module';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 主进程 / preload 把全部依赖（含以 TS 源码导出的 workspace 包）打进产物：
// 安装包不带 node_modules，避免 pnpm workspace 依赖在打包时丢失；只有 electron 与 Node 内置模块保持外部
const external = ['electron', /^node:/, ...builtinModules];

export default defineConfig({
  main: {
    resolve: {
      // turndown 的 ESM 构建里直接写了 require('@mixmark-io/domino')，rollup 不会处理 ESM 中的 require；改用 CJS 构建才能把 domino 打进产物
      alias: { turndown: resolve(__dirname, '../../node_modules/turndown/lib/turndown.cjs.js') },
    },
    build: {
      rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') }, external },
    },
  },
  preload: {
    build: {
      rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') }, external },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': resolve(__dirname, 'src/renderer/src') } },
    build: {
      rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } },
      chunkSizeWarningLimit: 4000,
    },
    worker: { format: 'es' },
  },
});
