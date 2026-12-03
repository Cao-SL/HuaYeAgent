import { newId, type CanonicalMessage, type ContentBlock, type ModelProvider } from '@huaye/shared';

/**
 * 粗略 token 估算：CJK 字符约 1 token/字，其他约 4 字符/token。
 * 只用于决定何时压缩，不需要精确。
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0xac00 && c <= 0xd7af)) cjk++;
  }
  return cjk + Math.ceil((text.length - cjk) / 4);
}

function blockTokens(b: ContentBlock): number {
  switch (b.type) {
    case 'text':
    case 'thinking':
      return estimateTokens(b.text);
    case 'image':
      return 1000;
    case 'file':
      return 2000;
    case 'tool_call':
      return estimateTokens(JSON.stringify(b.input ?? {})) + 20;
    case 'tool_result':
      return b.content.reduce((n, c) => n + blockTokens(c), 10);
    default:
      return 10;
  }
}

export function estimateMessagesTokens(messages: CanonicalMessage[]): number {
  return messages.reduce((n, m) => n + 4 + m.content.reduce((k, b) => k + blockTokens(b), 0), 0);
}

/**
 * 找一个安全的切分点：保留的部分必须以 user 消息开头，避免拆散 tool_call / tool_result 配对。
 * 返回保留部分的起始下标；找不到返回 -1。
 */
export function findCutIndex(messages: CanonicalMessage[], keepRecent: number): number {
  const start = Math.max(1, messages.length - keepRecent);
  for (let i = start; i >= 1; i--) {
    const m = messages[i]!;
    if (m.role === 'user' && !m.content.some((b) => b.type === 'tool_result')) return i;
  }
  return -1;
}

export interface CompactionState {
  summary: string;
  /** 摘要覆盖到（含）的最后一条消息 ID */
  uptoMessageId: string;
}

function renderForSummary(messages: CanonicalMessage[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    for (const b of m.content) {
      if (b.type === 'text') lines.push(`[${m.role}] ${b.text}`);
      else if (b.type === 'tool_call') lines.push(`[调用工具 ${b.name}] ${JSON.stringify(b.input).slice(0, 500)}`);
      else if (b.type === 'tool_result') {
        const t = b.content.map((c) => (c.type === 'text' ? c.text : '[图片]')).join('\n');
        lines.push(`[工具结果${b.isError ? '(错误)' : ''}] ${t.slice(0, 800)}`);
      }
    }
  }
  return lines.join('\n');
}

const SUMMARY_PROMPT = `请把以下对话历史压缩为一份供你自己继续工作的摘要（中文，Markdown）。必须保留：
1. 用户的目标与所有明确要求、偏好、约束；
2. 已完成的工作、做过的关键决定及原因；
3. 涉及的文件路径、命令、重要的代码片段或数据；
4. 尚未完成的事项与下一步。
不要编造，不要寒暄，直接输出摘要。`;

/**
 * 当历史超过预算时，把较早的部分摘要成一段文本。
 * 结果是供本次请求使用的消息列表；摘要状态由调用方缓存以便复用。
 */
export async function compactIfNeeded(params: {
  messages: CanonicalMessage[];
  provider: ModelProvider;
  model: string;
  contextWindow: number;
  previous?: CompactionState | null;
  /** 触发阈值，默认 0.75；给了 triggerTokens 时不使用 */
  threshold?: number;
  /** 历史估算超过这个 token 数才压缩。由调用方按全局 / 会话设置算好（resolveCompactionTrigger） */
  triggerTokens?: number;
  keepRecent?: number;
  signal: AbortSignal;
}): Promise<{ messages: CanonicalMessage[]; state: CompactionState | null; compacted: boolean }> {
  const { provider, model, contextWindow, signal } = params;
  let messages = params.messages;
  let state = params.previous ?? null;

  // 先应用已有摘要
  if (state) {
    const idx = messages.findIndex((m) => m.id === state!.uptoMessageId);
    if (idx >= 0) messages = [summaryMessage(state.summary), ...messages.slice(idx + 1)];
    else state = null;
  }

  const budget = params.triggerTokens ?? contextWindow * (params.threshold ?? 0.75);
  if (estimateMessagesTokens(messages) <= budget) return { messages, state, compacted: false };

  const cut = findCutIndex(messages, params.keepRecent ?? 6);
  if (cut <= 0) return { messages, state, compacted: false };

  const older = messages.slice(0, cut);
  const lastOlder = older[older.length - 1]!;
  let summary = '';
  const req = {
    model,
    system: SUMMARY_PROMPT,
    messages: [
      {
        id: newId('msg'),
        role: 'user' as const,
        createdAt: Date.now(),
        content: [{ type: 'text' as const, text: renderForSummary(older).slice(-contextWindow * 2) }],
      },
    ],
    maxTokens: 4000,
  };
  for await (const ev of provider.stream(req, signal)) {
    if (ev.type === 'text_delta') summary += ev.text;
    if (ev.type === 'error') return { messages, state, compacted: false };
  }
  if (!summary.trim()) return { messages, state, compacted: false };

  const realLast = lastOlder.id.startsWith('summary_') ? state?.uptoMessageId ?? lastOlder.id : lastOlder.id;
  const newState: CompactionState = { summary, uptoMessageId: realLast };
  return { messages: [summaryMessage(summary), ...messages.slice(cut)], state: newState, compacted: true };
}

function summaryMessage(summary: string): CanonicalMessage {
  return {
    id: `summary_${newId()}`,
    role: 'user',
    createdAt: Date.now(),
    content: [{ type: 'text', text: `<conversation_summary>\n以下是此前对话的摘要：\n${summary}\n</conversation_summary>` }],
  };
}
