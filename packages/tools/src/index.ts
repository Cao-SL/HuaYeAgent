import { ToolRegistry } from '@huaye/agent-core';
import type { ToolServices } from './services';
import { editFileTool, globTool, grepTool, listDirTool, readFileTool, writeFileTool } from './fs-tools';
import { shellTool, webFetchTool, webSearchTool } from './exec-tools';
import { generateImageTool, generateVideoTool } from './media-tools';
import { createDeckTool, updateSlideTool } from './deck-tools';
import { applyPatchTool } from './apply-patch';
import { readDocumentTool, writeDocumentTool } from './document-tools';

export type { ToolServices } from './services';
export * from './fs-tools';
export * from './office';
export * from './document-tools';
export * from './exec-tools';
export * from './media-tools';
export * from './deck-tools';
export * from './apply-patch';

export interface BuiltinToolOptions {
  /** 有项目时才提供文件与命令工具 */
  files: boolean;
  shell: boolean;
  web: boolean;
  search: boolean;
  image: boolean;
  video: boolean;
  deck: boolean;
}

export function createBuiltinTools(opts: BuiltinToolOptions): ToolRegistry<ToolServices> {
  const r = new ToolRegistry<ToolServices>();
  if (opts.files) {
    r.register(readFileTool).register(writeFileTool).register(editFileTool).register(listDirTool).register(globTool).register(grepTool);
    // apply_patch 只对 codex 风格 profile 暴露（见 HarnessProfile.enabledTools）
    r.register(applyPatchTool);
    r.register(readDocumentTool).register(writeDocumentTool);
  }
  if (opts.shell) r.register(shellTool);
  if (opts.web) r.register(webFetchTool);
  if (opts.search) r.register(webSearchTool);
  if (opts.image) r.register(generateImageTool);
  if (opts.video) r.register(generateVideoTool);
  if (opts.deck) r.register(createDeckTool).register(updateSlideTool);
  return r;
}
