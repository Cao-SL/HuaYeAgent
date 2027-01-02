import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';

// pdf.js 的 CMap / 标准字体 / wasm 通过 import.meta.glob 按需打进懒加载 chunk（见 renderer 的 pdf-assets.ts）
const pdfjsDir = dirname(createRequire(__filename).resolve('pdfjs-dist/package.json'));

// 主进程 / preload 把全部依赖（含以 TS 源码导出的 workspace 包）打进产物：
// 避免 pnpm workspace 依赖在打包时丢失；只有 electron、Node 内置模块与原生模块 node-pty 保持外部
// （node-pty 带 .node 二进制无法打包，由 electron-builder 作为唯一的生产依赖放进安装包）
// bufferutil / utf-8-validate 是 ws 的可选加速依赖（未安装）。vite 开发模式会把找不到的可选 peer 依赖
// 换成加载即抛错的桩，导致 pnpm dev 启动失败；保持外部后 ws 运行时 try/require 失败会自动回退纯 JS 实现
const external = ['electron', 'node-pty', 'bufferutil', 'utf-8-validate', /^node:/, ...builtinModules];

// 主进程提取 PDF 文字时，没有内嵌映射的中日韩 PDF 要靠 CMap 才能把编码换成文字。pdf.js 在 Node 里按文件路径读，
// 所以原样放到 out/main/pdf-cmaps（随 out/ 进安装包），由 documents.ts 读取；开发模式也会生成，两边路径一致
const pdfCMaps: Plugin = {
  name: 'huaye:pdf-cmaps',
  generateBundle() {
    const dir = resolve(pdfjsDir, 'cmaps');
    for (const name of readdirSync(dir)) {
      this.emitFile({ type: 'asset', fileName: `pdf-cmaps/${name}`, source: readFileSync(resolve(dir, name)) });
    }
  },
};

export default defineConfig({
  main: {
    plugins: [pdfCMaps],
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
      rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts'), 'control-bar': resolve(__dirname, 'src/preload/control-bar.ts') }, external },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': resolve(__dirname, 'src/renderer/src'), '@pdfjs-data': pdfjsDir } },
    assetsInclude: ['**/*.bcmap', '**/*.pfb', '**/pdfjs-dist/wasm/*.wasm'],
    build: {
      rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html'), 'control-bar': resolve(__dirname, 'src/renderer/control-bar.html') } },
      chunkSizeWarningLimit: 4000,
    },
    worker: { format: 'es' },
  },
});
