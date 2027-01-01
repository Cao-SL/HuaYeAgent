// pdfjs-dist 只给 pdf.mjs 写了类型；主进程用压缩过的构建（体积小一半），内容相同，这里把类型接上
declare module 'pdfjs-dist/legacy/build/pdf.min.mjs' {
  export * from 'pdfjs-dist/legacy/build/pdf.mjs';
}
// 只为它的副作用而导入：执行时会把自己挂到 globalThis.pdfjsWorker
declare module 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';
