import { toast } from '@huaye/ui';
import { t } from '../i18n/core';
import { isRemoteProjectId } from '../stores/app';
import { useChanges } from '../stores/changes';
import { api } from './api';
import { buildReviewPrompt, type ReviewTarget } from './review-message';
import { sendMessage } from './send-message';

/** 审查什么：优先本会话的改动，没有时看 Git 未提交的改动 */
async function findTarget(conversationId: string | null, projectId: string | null): Promise<ReviewTarget | null> {
  // 没有打开项目时 AI 读不到文件，也没有 report_review 工具
  if (!projectId) return null;
  const summary = conversationId ? useChanges.getState().summaries[conversationId] : undefined;
  if (summary?.files.length) return { kind: 'session', summary };
  // 远程项目暂时查不了 Git
  if (isRemoteProjectId(projectId)) return null;
  const status = await api.git.status(projectId);
  return status.isRepo && status.files.length ? { kind: 'git' } : null;
}

/** `/code-review`：让 AI 审查改动。没有可审查的内容时只提示，不发请求 */
export async function startCodeReview(conversationId: string | null, projectId: string | null): Promise<void> {
  let target: ReviewTarget | null;
  try {
    target = await findTarget(conversationId, projectId);
  } catch (e) {
    toast.error(t('review.checkFailed'), { description: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (target) await sendMessage(conversationId, buildReviewPrompt(target));
  else toast(t(isRemoteProjectId(projectId) ? 'remote.review.nothing' : 'review.nothing'));
}
