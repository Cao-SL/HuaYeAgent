import type {
  CanonicalMessage,
  DisplayBlock,
  FileBlock,
  MediaSource,
  Protocol,
  ThinkingEffort,
  ToolResultBlock,
} from '@huaye/shared';
import { newId } from '@huaye/shared';
import { ProviderException, providerError } from './errors';

export type ResolvedMedia = { kind: 'base64'; data: string } | { kind: 'url'; url: string };

/**
 * provider 层不访问资产库：asset 必须由 agent-core 提前解析。
 * 这里抛出明确的 invalid_request，避免把 assetId 当成数据发给模型导致难懂的 400。
 */
export function resolveMedia(source: MediaSource, what: string): ResolvedMedia {
  if (source.kind === 'asset') {
    throw new ProviderException(
      providerError(
        'invalid_request',
        `${what} 的媒体来源是 asset（${source.assetId}），provider 只接受 base64/url，调用方需先解析`,
        { retryable: false },
      ),
    );
  }
  return source;
}

export function dataUrl(mimeType: string, data: string): string {
  return `data:${mimeType};base64,${data}`;
}

/** 解析 data URL；第三方偶尔把 data URL 塞进 url 来源，需要还原成 base64 才能走各家的 base64 通道。 */
export function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const m = /^data:([^;,]+)?(?:;[^;,]*)*;base64,(.*)$/s.exec(url);
  if (!m) return null;
  return { mimeType: m[1] ?? 'application/octet-stream', data: m[2] ?? '' };
}

const TEXT_MIME_RE =
  /^(text\/|application\/(json|ld\+json|xml|javascript|typescript|x-javascript|x-typescript|yaml|x-yaml|toml|x-toml|x-sh|x-shellscript|sql|x-sql|csv|markdown|x-markdown|graphql|x-httpd-php|x-python|x-ruby|x-perl)\b)|\+(json|xml)$/i;
const TEXT_EXT_RE =
  /\.(txt|md|markdown|json|jsonl|ya?ml|toml|ini|cfg|conf|csv|tsv|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|ps1|bat|sql|log|env|gitignore|vue|svelte)$/i;

export function isTextMime(mimeType: string, name?: string): boolean {
  if (TEXT_MIME_RE.test(mimeType)) return true;
  // 浏览器经常给源码文件 application/octet-stream，按扩展名兜底
  return (mimeType === 'application/octet-stream' || mimeType === '') && !!name && TEXT_EXT_RE.test(name);
}

export function isPdf(mimeType: string): boolean {
  return mimeType.toLowerCase() === 'application/pdf';
}

export function decodeBase64Utf8(data: string): string {
  const bin = atob(data.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/** 文本类附件统一转成带文件名的文本，三家协议都能稳定理解。 */
export function fileToText(block: FileBlock): string {
  const src = resolveMedia(block.source, `文件 ${block.name}`);
  if (src.kind === 'url') {
    const inline = parseDataUrl(src.url);
    if (!inline) return `[附件 ${block.name}（${block.mimeType}）：${src.url}]`;
    return wrapFileText(block, decodeBase64Utf8(inline.data));
  }
  return wrapFileText(block, decodeBase64Utf8(src.data));
}

function wrapFileText(block: FileBlock, text: string): string {
  return `<file name="${block.name}" type="${block.mimeType}">\n${text}\n</file>`;
}

export function unsupportedFileNote(block: FileBlock): string {
  return `[附件 ${block.name}（${block.mimeType}）的类型当前模型接口不支持，已省略]`;
}

/** 生成内容 / 幻灯片在历史中只保留文字占位，让模型知道之前产出了什么。 */
export function placeholderText(block: DisplayBlock): string {
  if (block.type === 'deck') return `[已生成演示文稿：${block.title}]`;
  if (block.type === 'review') return `[已给出代码审查结果：${block.findings.length} 个问题]`;
  if (block.type === 'task_suggestion') return `[已建议任务：${block.title}]`;
  // 回答的内容已经在工具结果的文字里，这里只留个记号
  if (block.type === 'question_result') return '[用户已回答提问]';
  // 同上：用户同意了哪些程序已经写在工具结果的文字里
  if (block.type === 'computer_access_result') return '[用户已决定电脑操作的授权]';
  if (block.type === 'memory_note') return `[记忆：${block.title}]`;
  if (block.type === 'chart') return `[已显示图表${block.spec.title ? `：${block.spec.title}` : ''}]`;
  if (block.type === 'chapter') return `[章节：${block.title}]`;
  if (block.type === 'widget') return `[已显示可视化内容：${block.title}]`;
  // 各子代理的结论已经在工具结果的文字里
  if (block.type === 'orchestration') return `[已完成编排：${block.state.title}]`;
  const what = block.kind === 'image' ? '图片' : '视频';
  return block.prompt ? `[已生成${what}：${block.prompt}]` : `[已生成${what}]`;
}

export function toolResultText(block: ToolResultBlock): string {
  const text = block.content
    .filter((c) => c.type === 'text')
    .map((c) => (c.type === 'text' ? c.text : ''))
    .join('\n');
  const body = text || (block.content.some((c) => c.type === 'image') ? '(见图片)' : '(空)');
  return block.isError ? `[工具执行出错]\n${body}` : body;
}

/** Anthropic 的 tool_use.input 与 Gemini 的 functionCall.args 都必须是对象。 */
export function toolInputObject(input: unknown): Record<string, unknown> {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) return input as Record<string, unknown>;
  if (input === undefined || input === null) return {};
  return { value: input };
}

export function generateId(prefix: string): string {
  return newId(prefix);
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(): Error {
  const e = new Error('请求已取消');
  e.name = 'AbortError';
  return e;
}

/** 根据模型名猜协议，用于判断历史里的签名是否来自同一家（跨家回传签名会被拒）。 */
export function inferProtocolFromModel(model: string): Protocol | null {
  const m = model.toLowerCase();
  if (m.includes('claude')) return 'anthropic';
  if (m.includes('gemini') || m.includes('gemma')) return 'gemini';
  if (/(^|\/)(gpt-|o\d|chatgpt)/.test(m)) return 'openai';
  if (m.startsWith('mock')) return 'mock';
  return null;
}

/**
 * 签名（Anthropic thinking signature / Gemini thoughtSignature）只能回传给产生它的那一家。
 * 用户在对话中途切换模型很常见，所以按消息 meta.model 判断；无法判断时默认可用。
 */
export function signaturesUsable(msg: CanonicalMessage, protocol: Protocol): boolean {
  const model = msg.meta?.model;
  if (!model) return true;
  const p = inferProtocolFromModel(model);
  return p === null || p === protocol;
}

/** 去掉中转常见的前缀（`openai/gpt-5`、`models/gemini-2.5-pro`、`us.anthropic.claude-…`）和 `[1m]` 之类的后缀。 */
export function normalizeModelId(id: string): string {
  let m = id.trim().toLowerCase();
  const slash = m.lastIndexOf('/');
  if (slash >= 0) m = m.slice(slash + 1);
  m = m.replace(/^(?:[a-z]{2}\.)?anthropic\./, '');
  m = m.replace(/\[[^\]]*\]$/, '');
  return m;
}

/** 档位 → token 预算（Anthropic 4.5 及更早用）。中档 8192 与改版前的默认值一致，老用户感受不变。 */
const EFFORT_BUDGET: Record<ThinkingEffort, number> = { low: 2048, medium: 8192, high: 24_576 };

/** 显式 budgetTokens 优先，兼容只传预算的旧调用。 */
export function thinkingBudget(thinking: { budgetTokens?: number; effort?: ThinkingEffort }): number {
  return thinking.budgetTokens ?? EFFORT_BUDGET[thinking.effort ?? 'medium'];
}
