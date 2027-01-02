import Anthropic from '@anthropic-ai/sdk';
import type {
  ContentBlockParam,
  ImageBlockParam,
  MessageCreateParamsStreaming,
  MessageParam,
  RawMessageStreamEvent,
  TextBlockParam,
  ThinkingConfigAdaptive,
  Tool,
  ToolResultBlockParam,
} from '@anthropic-ai/sdk/resources/messages/messages';
import type { BetaThinkingBlockBinding } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type {
  CanonicalMessage,
  ChatRequest,
  ContentBlock,
  ImageBlock,
  ModelInfo,
  ProviderConfig,
  StopReason,
  StreamEvent,
  Usage,
} from '@huaye/shared';
import { mergeModelInfo, resolveModelSpec } from './registry';
import { BaseProvider, type ProviderOptions } from './types';
import {
  fileToText,
  isPdf,
  isTextMime,
  normalizeModelId,
  parseDataUrl,
  placeholderText,
  resolveMedia,
  signaturesUsable,
  thinkingBudget,
  toolInputObject,
  unsupportedFileNote,
} from './util';

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
/** 不传 maxTokens 时的默认值：流式请求不怕超时，但也不必默认吃满 128K。 */
const DEFAULT_MAX_TOKENS = 32_000;
const EPHEMERAL = { type: 'ephemeral' } as const;
/** 允许在请求里写 thinking.block_binding 的 beta 名。 */
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';

export interface AnthropicRequestOptions {
  /**
   * 让接口自己丢掉失效的思考块，而不是整个请求报 400。
   * 新版 Claude 的思考块和产生它时的系统提示词、工具、之前的消息绑定；本应用每轮重拼系统提示词
   * （项目说明、权限模式都在里面），工具也会随延迟加载变化，旧思考块随时可能对不上。
   */
  dropStaleThinking?: boolean;
  /** 一个思考块也不回传：接口已经拒绝过它们之后重发时用。 */
  omitThinking?: boolean;
}

type ImageMime = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
const IMAGE_MIMES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

function imageBlock(b: Pick<ImageBlock, 'source' | 'mimeType'>, what: string): ImageBlockParam {
  const src = resolveMedia(b.source, what);
  if (src.kind === 'url') {
    const inline = parseDataUrl(src.url);
    if (!inline) return { type: 'image', source: { type: 'url', url: src.url } };
    return { type: 'image', source: { type: 'base64', media_type: asImageMime(inline.mimeType), data: inline.data } };
  }
  return { type: 'image', source: { type: 'base64', media_type: asImageMime(b.mimeType), data: src.data } };
}

function asImageMime(m: string): ImageMime {
  const lower = m.toLowerCase() === 'image/jpg' ? 'image/jpeg' : m.toLowerCase();
  // 其他格式发过去也会 400；按 png 声明至少让常见的误标 mime 能过
  return (IMAGE_MIMES.includes(lower) ? lower : 'image/png') as ImageMime;
}

function convertBlock(b: ContentBlock, msg: CanonicalMessage, out: ContentBlockParam[], omitThinking = false): void {
  switch (b.type) {
    case 'text':
      // API 拒绝空文本块
      if (b.text) out.push({ type: 'text', text: b.text });
      break;
    case 'image':
      if (msg.role === 'assistant') out.push({ type: 'text', text: '[图片]' });
      else out.push(imageBlock(b, '图片'));
      break;
    case 'file':
      if (isTextMime(b.mimeType, b.name)) out.push({ type: 'text', text: fileToText(b) });
      // 2026-10-21 版 API 禁止 assistant 消息里出现 document 块
      else if (isPdf(b.mimeType) && msg.role !== 'assistant') {
        const src = resolveMedia(b.source, `文件 ${b.name}`);
        const inline = src.kind === 'url' ? parseDataUrl(src.url) : null;
        out.push({
          type: 'document',
          title: b.name,
          source:
            src.kind === 'base64'
              ? { type: 'base64', media_type: 'application/pdf', data: src.data }
              : inline
                ? { type: 'base64', media_type: 'application/pdf', data: inline.data }
                : { type: 'url', url: src.url },
        });
      } else out.push({ type: 'text', text: unsupportedFileNote(b) });
      break;
    case 'thinking':
      // 签名必须原样回传；没有签名（来自别家模型）的思考块会被 API 拒绝，只能丢弃
      if (omitThinking || msg.role !== 'assistant' || !signaturesUsable(msg, 'anthropic')) break;
      if (b.redacted) out.push({ type: 'redacted_thinking', data: b.redacted });
      else if (b.signature) out.push({ type: 'thinking', thinking: b.text, signature: b.signature });
      break;
    case 'tool_call':
      out.push({ type: 'tool_use', id: b.id, name: b.name, input: toolInputObject(b.input) });
      break;
    case 'tool_result': {
      const content: Array<TextBlockParam | ImageBlockParam> = [];
      for (const c of b.content) {
        if (c.type === 'text') {
          if (c.text) content.push({ type: 'text', text: c.text });
        } else content.push(imageBlock(c, '工具结果图片'));
      }
      const block: ToolResultBlockParam = { type: 'tool_result', tool_use_id: b.callId };
      if (content.length) block.content = content;
      if (b.isError) block.is_error = true;
      out.push(block);
      break;
    }
    case 'media_output':
    case 'deck':
      out.push({ type: 'text', text: placeholderText(b) });
      break;
  }
}

/**
 * CanonicalMessage[] → Anthropic messages：
 * - tool 角色 → user 消息中的 tool_result 块；
 * - 连续同角色合并（API 要求严格交替），合并后的 user 消息里 tool_result 必须排在最前；
 * - 最后一条消息的最后一个可缓存块打 cache_control，利用前缀缓存。
 */
export function toAnthropicMessages(messages: CanonicalMessage[], omitThinking = false): MessageParam[] {
  const out: Array<{ role: 'user' | 'assistant'; content: ContentBlockParam[] }> = [];
  for (const msg of messages) {
    const blocks: ContentBlockParam[] = [];
    for (const b of msg.content) convertBlock(b, msg, blocks, omitThinking);
    if (!blocks.length) continue;
    const role = msg.role === 'assistant' ? 'assistant' : 'user';
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  }
  // API 要求首条是 user；历史以助手开场白开头时补一个占位
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: [{ type: 'text', text: '(开始对话)' }] });
  for (const m of out) {
    if (m.role !== 'user') continue;
    const results = m.content.filter((b) => b.type === 'tool_result');
    if (results.length && results.length !== m.content.length) {
      m.content = [...results, ...m.content.filter((b) => b.type !== 'tool_result')];
    }
  }
  const lastMsg = out[out.length - 1];
  if (lastMsg) {
    for (let i = lastMsg.content.length - 1; i >= 0; i--) {
      const b = lastMsg.content[i];
      if (!b) continue;
      if (b.type === 'text' || b.type === 'image' || b.type === 'document' || b.type === 'tool_use' || b.type === 'tool_result') {
        b.cache_control = EPHEMERAL;
        break;
      }
    }
  }
  return out;
}

export function toAnthropicRequest(req: ChatRequest, opts: AnthropicRequestOptions = {}): MessageCreateParamsStreaming {
  const spec = resolveModelSpec('anthropic', req.model);
  const body: MessageCreateParamsStreaming = {
    model: req.model,
    messages: toAnthropicMessages(req.messages, opts.omitThinking),
    max_tokens: req.maxTokens ?? Math.min(spec.maxOutputTokens, DEFAULT_MAX_TOKENS),
    stream: true,
  };
  if (req.system) body.system = [{ type: 'text', text: req.system, cache_control: EPHEMERAL }];
  if (req.tools?.length) {
    body.tools = req.tools.map(
      (t): Tool => ({ name: t.name, description: t.description, input_schema: { type: 'object', ...t.inputSchema } as Tool['input_schema'] }),
    );
  }
  // 不再用内置表二次否决：调用方已按生效能力（含用户手动覆盖）决定是否开启
  if (req.thinking?.enabled) {
    if (spec.thinkingStyle === 'budget') {
      let budget = Math.max(1024, thinkingBudget(req.thinking));
      // API 要求 max_tokens > budget_tokens
      if (body.max_tokens <= budget) body.max_tokens = Math.min(budget + 4096, spec.maxOutputTokens);
      if (body.max_tokens <= budget) budget = Math.max(1024, body.max_tokens - 1024);
      body.thinking = { type: 'enabled', budget_tokens: budget };
    } else {
      // 4.6+ 模型对 budget_tokens 已弃用/直接 400；新模型默认 display=omitted 会让思考文本为空
      const adaptive: ThinkingConfigAdaptive & { block_binding?: BetaThinkingBlockBinding } = { type: 'adaptive', display: 'summarized' };
      // 第三方 Anthropic 兼容网关（国产模型等）不一定认识 output_config，发了可能直接 400，只对 Claude 发
      if (normalizeModelId(req.model).startsWith('claude')) {
        body.output_config = { effort: req.thinking.effort ?? 'medium' };
        if (opts.dropStaleThinking) adaptive.block_binding = { prefix_mismatch_behavior: 'drop_block' };
      }
      body.thinking = adaptive;
    }
  }
  // 不传 temperature：SDK 发送的 2026-10-21 版 API 在所有模型上都拒绝采样参数，开启思考时更是不允许
  return body;
}

function mapStop(reason: string | null | undefined): StopReason {
  switch (reason) {
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens';
    case 'stop_sequence':
      return 'stop';
    case 'refusal':
      return 'refusal';
    default:
      return 'end';
  }
}

export async function* parseAnthropicStream(events: AsyncIterable<RawMessageStreamEvent>): AsyncGenerator<StreamEvent> {
  const blocks = new Map<number, { kind: 'text' | 'thinking' | 'tool'; id?: string; argsEmitted?: boolean }>();
  let stop: StopReason = 'end';
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let sawUsage = false;
  const applyUsage = (u: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  }): void => {
    sawUsage = true;
    // message_delta 的 usage 是累计值，非空就覆盖
    if (u.input_tokens != null) usage.inputTokens = u.input_tokens;
    if (u.output_tokens != null) usage.outputTokens = u.output_tokens;
    if (u.cache_read_input_tokens != null) usage.cacheReadTokens = u.cache_read_input_tokens;
    if (u.cache_creation_input_tokens != null) usage.cacheWriteTokens = u.cache_creation_input_tokens;
  };

  for await (const ev of events) {
    switch (ev.type) {
      case 'message_start':
        applyUsage(ev.message.usage);
        break;
      case 'content_block_start': {
        const b = ev.content_block;
        if (b.type === 'text') {
          blocks.set(ev.index, { kind: 'text' });
          if (b.text) yield { type: 'text_delta', text: b.text };
        } else if (b.type === 'thinking') {
          blocks.set(ev.index, { kind: 'thinking' });
          if (b.thinking) yield { type: 'thinking_delta', text: b.thinking };
          if (b.signature) yield { type: 'thinking_signature', signature: b.signature };
        } else if (b.type === 'redacted_thinking') {
          yield { type: 'redacted_thinking', data: b.data };
        } else if (b.type === 'tool_use') {
          blocks.set(ev.index, { kind: 'tool', id: b.id, argsEmitted: false });
          yield { type: 'tool_call_start', id: b.id, name: b.name };
        }
        break;
      }
      case 'content_block_delta': {
        const d = ev.delta;
        const blk = blocks.get(ev.index);
        if (d.type === 'text_delta') {
          if (d.text) yield { type: 'text_delta', text: d.text };
        } else if (d.type === 'thinking_delta') {
          if (d.thinking) yield { type: 'thinking_delta', text: d.thinking };
        } else if (d.type === 'signature_delta') {
          yield { type: 'thinking_signature', signature: d.signature };
        } else if (d.type === 'input_json_delta' && blk?.kind === 'tool' && blk.id) {
          if (d.partial_json) {
            blk.argsEmitted = true;
            yield { type: 'tool_call_delta', id: blk.id, argsJson: d.partial_json };
          }
        }
        break;
      }
      case 'content_block_stop': {
        const blk = blocks.get(ev.index);
        if (blk?.kind === 'tool' && blk.id) {
          if (!blk.argsEmitted) yield { type: 'tool_call_delta', id: blk.id, argsJson: '{}' };
          yield { type: 'tool_call_end', id: blk.id };
        }
        blocks.delete(ev.index);
        break;
      }
      case 'message_delta':
        stop = mapStop(ev.delta.stop_reason);
        applyUsage(ev.usage);
        break;
      case 'message_stop':
        break;
    }
  }
  if (sawUsage) yield { type: 'usage', usage };
  yield { type: 'done', stopReason: stop };
}

function isOfficialEndpoint(baseURL: string | undefined): boolean {
  if (!baseURL) return true;
  try {
    return new URL(baseURL).hostname === 'api.anthropic.com';
  } catch {
    return false;
  }
}

/** 接口拒收回传的思考块（和当前对话对不上，或签名无效）时的 400。这个错误没有单独的类型码，只能认文案。 */
function isRejectedThinking(e: unknown): boolean {
  return e instanceof Anthropic.BadRequestError && /Invalid\W+(?:signature|data)\W+in\W+(?:redacted_)?thinking\W+block/i.test(e.message);
}

const hasThinking = (messages: CanonicalMessage[]): boolean =>
  messages.some((m) => m.role === 'assistant' && m.content.some((b) => b.type === 'thinking'));

export class AnthropicProvider extends BaseProvider {
  private readonly client: Anthropic;
  /** 只对官方端点开：中转不一定转发 beta 头，收到不认识的 block_binding 会直接 400 */
  private readonly official: boolean;

  constructor(config: ProviderConfig, options: ProviderOptions = {}) {
    super(config, options);
    this.client = new Anthropic({
      // 空 key 时 SDK 会沿凭据链读取本机 `ant auth login` 的配置——那不是用户在本应用里配置的身份，宁可让请求以 401 失败
      apiKey: config.apiKey || 'missing-api-key',
      // 显式给出 baseURL：否则 SDK 会读 ANTHROPIC_BASE_URL 环境变量，用户配置可能被悄悄覆盖
      baseURL: config.baseURL || DEFAULT_BASE_URL,
      defaultHeaders: {
        // 新版 SDK 只发 Authorization: Bearer；不少第三方中转只认 x-api-key，自定义 baseURL 时补上
        ...(config.baseURL ? { 'x-api-key': config.apiKey } : {}),
        ...config.extraHeaders,
      },
      fetch: options.fetch,
      maxRetries: 0,
      dangerouslyAllowBrowser: true,
    });
    this.official = isOfficialEndpoint(config.baseURL);
  }

  /** 请求带了 block_binding 才补 beta 头；用户自己配的 anthropic-beta 要保留，所以是追加而不是覆盖 */
  private bindingHeaders(body: MessageCreateParamsStreaming): Record<string, string> | undefined {
    if (!body.thinking || !('block_binding' in body.thinking)) return undefined;
    const own = Object.entries(this.config.extraHeaders ?? {}).find(([k]) => k.toLowerCase() === 'anthropic-beta')?.[1];
    return { 'anthropic-beta': own ? `${own},${BINDING_BETA}` : BINDING_BETA };
  }

  private open(req: ChatRequest, signal: AbortSignal, omitThinking: boolean) {
    const body = toAnthropicRequest(req, { dropStaleThinking: this.official, omitThinking });
    return this.client.messages.create(body, { signal, headers: this.bindingHeaders(body) });
  }

  protected async *streamOnce(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    let stream: Awaited<ReturnType<AnthropicProvider['open']>>;
    try {
      stream = await this.open(req, signal, false);
    } catch (e) {
      // 中转端点走不了 drop_block，签名损坏时 drop_block 也不管用：去掉思考块重发一次，
      // 这一步少了之前的推理，但对话能继续。请求里本来就没有思考块时重发结果一样，不试
      if (!isRejectedThinking(e) || !hasThinking(req.messages)) throw e;
      stream = await this.open(req, signal, true);
    }
    yield* parseAnthropicStream(stream);
  }

  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.guardList(async () => {
      const out: ModelInfo[] = [];
      for await (const m of this.client.models.list({ limit: 100 }, { signal })) {
        out.push(
          mergeModelInfo('anthropic', this.config.id, {
            id: m.id,
            displayName: m.display_name,
            contextWindow: m.max_input_tokens ?? undefined,
            maxOutputTokens: m.max_tokens ?? undefined,
          }),
        );
      }
      return out;
    });
  }
}
