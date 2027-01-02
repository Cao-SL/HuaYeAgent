import type { HookNote, ToolResultBlock } from '@huaye/shared';
import type { ToolStatus } from '../../lib/tool-summary';
import type { CallReview, CallReviews } from '../../stores/call-reviews';
import type { LiveRun } from '../../stores/chat';
import type { CallHooks } from '../../stores/hook-notes';

export interface ToolContextInfo {
  results: Map<string, ToolResultBlock>;
  durations: Record<string, number>;
  /** 已经执行完并且失败的调用：结果要等同一批都做完才写进消息，在那之前靠它区分成败 */
  failed?: Record<string, true>;
  /** 自动模式的审核状态 */
  reviews?: CallReviews;
  /** 工具调用前后钩子的结果 */
  hooks?: CallHooks;
  /** 只给还有调用没做完的消息，其余消息不必跟着流式输出重渲染 */
  run?: LiveRun;
}

export function toolStatus(callId: string, { results, durations, failed, reviews, hooks, run }: ToolContextInfo): ToolStatus {
  const r = results.get(callId);
  if (r) return r.isError ? 'error' : 'done';
  if (!run) return 'error';
  // 拦下就是定局，不必等失败结果到了才停下转圈
  if (reviews?.[callId]?.phase === 'block') return 'error';
  // 钩子拦下的同样是定局。只认这次运行的：调用编号和以前某次重复时，那次被拦下不能算在这次头上
  const hooked = hooks?.[callId];
  if (hooked && hooked.runId === run.runId && hooked.notes.some((n) => n.outcome === 'blocked')) return 'error';
  if (run.approvals.some((a) => a.callId === callId)) return 'waiting';
  // 审核中的调用还没开始执行。放在看耗时之前：调用编号和以前某次重复时，那次的耗时不能让这一步显示成做完了
  if (reviews?.[callId]?.phase === 'reviewing') return 'running';
  if (run.running[callId]) return 'running';
  // 已执行完、在等同一批的其他调用（比如另一个还在等批准）：算做完，否则会一直显示成「正在做这一步」
  if (callId in durations) return failed?.[callId] ? 'error' : 'done';
  // 参数刚生成完还没开始执行
  if (run.live?.toolCalls.some((c) => c.id === callId)) return 'pending';
  // CLI 引擎不发「开始执行」的事件，消息已落库而没有结果就是正在执行
  return 'running';
}

/** 这次调用要显示的审核状态。事件可能丢（窗口刷新、插话打断），和调用本身的状态对不上时以调用为准 */
export function shownReview(callId: string, status: ToolStatus, reviews: CallReviews | undefined): CallReview | undefined {
  const review = reviews?.[callId];
  switch (review?.phase) {
    case 'reviewing':
      return status === 'running' || status === 'pending' ? review : undefined;
    case 'block':
      return status === 'error' ? review : undefined;
    default:
      return review;
  }
}

const NO_NOTES: readonly HookNote[] = [];

/** 这次调用要显示的钩子结果，和调用本身的状态对不上的不显示：拦下的一定是失败，有反馈的一定是成功 */
export function shownHooks(callId: string, status: ToolStatus, hooks: CallHooks | undefined): readonly HookNote[] {
  const notes = hooks?.[callId]?.notes;
  if (!notes) return NO_NOTES;
  return notes.filter((n) => (n.outcome === 'blocked' ? status === 'error' : n.outcome === 'feedback' ? status !== 'error' : true));
}

const PREVIEW_LINES = 8;
const PREVIEW_CHARS = 400;

/** 提示气泡里放得下的一段；完整输出在展开后看 */
export function hookPreview(detail: string): string {
  const text = detail.trim();
  const short = text.split('\n').slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS);
  return short.length < text.length ? `${short.trimEnd()}…` : text;
}

/** 工具行下面那一行：输出里第一行有内容的，没有输出就用命令代替 */
export function hookHeadline({ detail, command }: HookNote): string {
  const first = (text: string): string | undefined => text.split('\n').find((l) => l.trim())?.trim();
  return first(detail) ?? first(command) ?? '';
}
