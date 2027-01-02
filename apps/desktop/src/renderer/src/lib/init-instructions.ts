import { toast } from '@huaye/ui';
import { t } from '../i18n/core';
import { isRemoteProjectId } from '../stores/app';
import { api } from './api';
import { buildInitPrompt, findMemoryFiles } from './project-instructions';
import { sendMessage } from './send-message';

/** 项目里现有的说明文件，按 AI 读取的先后排 */
export async function loadMemoryFiles(projectId: string): Promise<string[]> {
  const root = await api.files.list(projectId, '');
  const dir = root.find((n) => n.type === 'dir' && n.name.toLowerCase() === '.huaye');
  const nested = dir ? await api.files.list(projectId, dir.path) : [];
  return findMemoryFiles([...root, ...nested].filter((n) => n.type === 'file').map((n) => n.path));
}

/** `/init`：让 AI 调查项目并写出（或改进）项目说明。没有打开项目时只提示，不发请求 */
export async function startInitInstructions(conversationId: string | null, projectId: string | null): Promise<void> {
  // 没有项目时 AI 读不到文件，说明文件也没有地方放
  if (!projectId) return void toast(t('init.needProject'));
  let files: string[] | null;
  try {
    // 远程的文件暂时列不出来，由 AI 自己先看有没有
    files = isRemoteProjectId(projectId) ? null : await loadMemoryFiles(projectId);
  } catch (e) {
    toast.error(t('details.memory.loadFailed'), { description: e instanceof Error ? e.message : String(e) });
    return;
  }
  await sendMessage(conversationId, buildInitPrompt(files));
}
