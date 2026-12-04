import OpenAI from 'openai';
import type {
  ChatCompletionChunk,
  ChatCompletionContentPart,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';
import type {
  ResponseCreateParamsStreaming,
  ResponseInputContent,
  ResponseInputItem,
  ResponseStreamEvent,
  FunctionTool,
} from 'openai/resources/responses/responses';
import type {
  CanonicalMessage,
  ChatRequest,
  ContentBlock,
  ModelInfo,
  ProviderConfig,
  StopReason,
  StreamEvent,
  ThinkingEffort,
  Usage,
} from '@huaye/shared';
import { ProviderException, providerError } from './errors';
import { mergeModelInfo, resolveModelSpec } from './registry';
import { BaseProvider, type ProviderOptions } from './types';
import {
  dataUrl,
  fileToText,
  generateId,
  isPdf,
  isTextMime,
  normalizeModelId,
  parseDataUrl,
  placeholderText,
  resolveMedia,
  toolResultText,
  unsupportedFileNote,
} from './util';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/** 模型列表里大量非对话模型（嵌入、语音、图像），对聊天选择器来说是噪音。 */
const NON_CHAT_RE =
  /embedding|tts|whisper|dall-e|moderation|davinci|babbage|audio|realtime|transcribe|gpt-image|image-|sora|search-preview|computer-use|codex-mini-latest$/i;

export function isOpenAIReasoningModel(model: string): boolean {
  const id = normalizeModelId(model);
  if (/-chat/.test(id)) return false;
  return resolveModelSpec('openai', model).reasoning === true || /^(o\d|gpt-5)/.test(id);
}

/** 预算 → reasoning_effort。OpenAI 不接受 token 预算，只能分档近似。 */
export function effortFromBudget(budget?: number): ThinkingEffort {
  if (budget === undefined) return 'medium';
  if (budget <= 2048) return 'low';
  if (budget <= 12_000) return 'medium';
  return 'high';
}

/** 显式档位优先；只给预算的旧调用按预算近似。 */
export function reasoningEffort(thinking: { budgetTokens?: number; effort?: ThinkingEffort }): ThinkingEffort {
  return thinking.effort ?? effortFromBudget(thinking.budgetTokens);
}

// ───────────────────────── Chat Completions 请求转换 ─────────────────────────

function userParts(blocks: ContentBlock[]): ChatCompletionContentPart[] {
  const parts: ChatCompletionContentPart[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'text':
        if (b.text) parts.push({ type: 'text', text: b.text });
        break;
      case 'image': {
        const src = resolveMedia(b.source, '图片');
        parts.push({ type: 'image_url', image_url: { url: src.kind === 'url' ? src.url : dataUrl(b.mimeType, src.data) } });
        break;
      }
      case 'file':
        if (isTextMime(b.mimeType, b.name)) {
          parts.push({ type: 'text', text: fileToText(b) });
        } else if (isPdf(b.mimeType)) {
          const src = resolveMedia(b.source, `文件 ${b.name}`);
          const inline = src.kind === 'base64' ? src.data : parseDataUrl(src.url)?.data;
          // Chat Completions 的 file 输入不支持远程 URL
          if (inline === undefined) parts.push({ type: 'text', text: `[PDF 附件 ${b.name}：${src.kind === 'url' ? src.url : ''}]` });
          else parts.push({ type: 'file', file: { filename: b.name, file_data: dataUrl(b.mimeType, inline) } });
        } else {
          parts.push({ type: 'text', text: unsupportedFileNote(b) });
        }
        break;
      case 'media_output':
      case 'deck':
        parts.push({ type: 'text', text: placeholderText(b) });
        break;
      default:
        break;
    }
  }
  return parts;
}

/** 全是文本时退化为字符串：不少 OpenAI 兼容服务不支持数组形式的 content。 */
function collapse(parts: ChatCompletionContentPart[]): string | ChatCompletionContentPart[] {
  if (parts.every((p) => p.type === 'text')) return parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
  return parts;
}

function toolMessages(msg: CanonicalMessage, out: ChatCompletionMessageParam[]): void {
  const images: ChatCompletionContentPart[] = [];
  for (const b of msg.content) {
    if (b.type !== 'tool_result') continue;
    out.push({ role: 'tool', tool_call_id: b.callId, content: toolResultText(b) });
    for (const c of b.content) {
      if (c.type !== 'image') continue;
      const src = resolveMedia(c.source, '工具结果图片');
      images.push({ type: 'image_url', image_url: { url: src.kind === 'url' ? src.url : dataUrl(c.mimeType, src.data) } });
    }
  }
  // tool 消息只能是文本；图片以紧随其后的 user 消息补充
  if (images.length) out.push({ role: 'user', content: [{ type: 'text', text: '（以下是上面工具调用返回的图片）' }, ...images] });
}

export function toChatMessages(req: ChatRequest): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [];
  if (req.system) out.push({ role: 'system', content: req.system });
  for (const msg of req.messages) {
    if (msg.role === 'tool' || (msg.role === 'user' && msg.content.some((b) => b.type === 'tool_result'))) {
      toolMessages(msg, out);
      if (msg.role === 'tool') continue;
    }
    if (msg.role === 'user') {
      const parts = userParts(msg.content.filter((b) => b.type !== 'tool_result'));
      if (parts.length) out.push({ role: 'user', content: collapse(parts) });
      continue;
    }
    // assistant：思考内容各家不通用，不回传
    const text: string[] = [];
    const toolCalls: ChatCompletionMessageToolCall[] = [];
    for (const b of msg.content) {
      if (b.type === 'text') text.push(b.text);
      else if (b.type === 'tool_call') {
        toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
      } else if (b.type === 'media_output' || b.type === 'deck') text.push(placeholderText(b));
    }
    const content = text.join('');
    if (!content && !toolCalls.length) continue;
    out.push({
      role: 'assistant',
      content: content || null,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
    });
  }
  return out;
}

export function toChatRequest(req: ChatRequest): ChatCompletionCreateParamsStreaming {
  const reasoning = isOpenAIReasoningModel(req.model);
  const body: ChatCompletionCreateParamsStreaming = {
    model: req.model,
    messages: toChatMessages(req),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (req.tools?.length) {
    body.tools = req.tools.map(
      (t): ChatCompletionTool => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }),
    );
  }
  if (reasoning) {
    // 推理模型拒绝 max_tokens 与非默认 temperature
    if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens;
    if (req.thinking?.enabled) body.reasoning_effort = reasoningEffort(req.thinking);
  } else {
    // 第三方兼容服务普遍只认 max_tokens
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
    if (req.temperature !== undefined) body.temperature = req.temperature;
  }
  return body;
}

// ───────────────────────── Chat Completions 流解析 ─────────────────────────

interface PendingCall {
  id?: string;
  name: string;
  started: boolean;
  bufferedArgs: string;
  argsEmitted: boolean;
}

/** 按 index 聚合工具调用增量。部分兼容服务先给参数后给 id/name，或在同一 index 上复用多个调用，这里都做了容错。 */
class ToolCallAssembler {
  private calls = new Map<number, PendingCall>();
  private order: PendingCall[] = [];
  anyCall = false;

  *push(delta: { index?: number; id?: string | null; function?: { name?: string | null; arguments?: string | null } | null }): Generator<StreamEvent> {
    const index = delta.index ?? 0;
    let call = this.calls.get(index);
    if (call && delta.id && call.started && call.id !== delta.id) {
      yield* this.finish(call);
      call = undefined;
    }
    if (!call) {
      call = { name: '', started: false, bufferedArgs: '', argsEmitted: false };
      this.calls.set(index, call);
      this.order.push(call);
    }
    if (delta.id && !call.started) call.id = delta.id;
    if (delta.function?.name && !call.started) call.name += delta.function.name;
    const args = delta.function?.arguments ?? '';
    if (!call.started && call.name) {
      call.id ??= generateId('call');
      call.started = true;
      this.anyCall = true;
      yield { type: 'tool_call_start', id: call.id, name: call.name };
      if (call.bufferedArgs) {
        yield { type: 'tool_call_delta', id: call.id, argsJson: call.bufferedArgs };
        call.argsEmitted = true;
        call.bufferedArgs = '';
      }
    }
    if (args) {
      if (call.started && call.id) {
        yield { type: 'tool_call_delta', id: call.id, argsJson: args };
        call.argsEmitted = true;
      } else call.bufferedArgs += args;
    }
  }

  private *finish(call: PendingCall): Generator<StreamEvent> {
    if (!call.started || !call.id) return;
    // 没有参数增量的调用补一个 {}，让消费方总能 JSON.parse
    if (!call.argsEmitted) yield { type: 'tool_call_delta', id: call.id, argsJson: '{}' };
    yield { type: 'tool_call_end', id: call.id };
    call.started = false;
    call.id = undefined;
  }

  *finishAll(): Generator<StreamEvent> {
    for (const c of this.order) yield* this.finish(c);
    this.calls.clear();
    this.order = [];
  }
}

function chatStopReason(reason: string | null | undefined, hadToolCalls: boolean): StopReason {
  switch (reason) {
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'refusal';
    default:
      // 个别兼容服务调用工具后仍返回 stop
      return hadToolCalls ? 'tool_use' : 'end';
  }
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * 统一 usage 口径：inputTokens 不含缓存命中部分（与 Anthropic 一致），
 * 这样 input + cacheRead + cacheWrite 才等于总输入，费用估算不会重复计算。
 */
export function chatUsage(raw: unknown): Usage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const u = raw as Record<string, unknown>;
  const prompt = num(u.prompt_tokens) ?? 0;
  const details = typeof u.prompt_tokens_details === 'object' && u.prompt_tokens_details !== null ? (u.prompt_tokens_details as Record<string, unknown>) : {};
  // DeepSeek 用 prompt_cache_hit_tokens
  const cached = num(details.cached_tokens) ?? num(u.prompt_cache_hit_tokens) ?? 0;
  const usage: Usage = { inputTokens: Math.max(0, prompt - cached), outputTokens: num(u.completion_tokens) ?? 0 };
  if (cached) usage.cacheReadTokens = cached;
  return usage;
}

export async function* parseChatStream(chunks: AsyncIterable<ChatCompletionChunk>): AsyncGenerator<StreamEvent> {
  const tools = new ToolCallAssembler();
  let finish: string | null | undefined;
  let usage: Usage | undefined;
  for await (const chunk of chunks) {
    if (chunk.usage) usage = chatUsage(chunk.usage) ?? usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = (choice.delta ?? {}) as unknown as Record<string, unknown>;
    // DeepSeek / 多数国产兼容服务把思考放在 reasoning_content；OpenRouter 用 reasoning
    const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : '';
    if (reasoning) yield { type: 'thinking_delta', text: reasoning };
    if (typeof delta.content === 'string' && delta.content) yield { type: 'text_delta', text: delta.content };
    for (const tc of choice.delta?.tool_calls ?? []) yield* tools.push(tc);
    if (choice.finish_reason) {
      finish = choice.finish_reason;
      yield* tools.finishAll();
    }
  }
  yield* tools.finishAll();
  if (usage) yield { type: 'usage', usage };
  // 没有 finish_reason 说明流被提前关闭（网关断开但没报错）：不能当作正常结束，否则半句话会被当成完成
  yield { type: 'done', stopReason: finish ? chatStopReason(finish, tools.anyCall) : tools.anyCall ? 'tool_use' : 'incomplete' };
}

// ───────────────────────── Responses API ─────────────────────────

function responsesUserContent(blocks: ContentBlock[]): ResponseInputContent[] {
  const parts: ResponseInputContent[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'text':
        if (b.text) parts.push({ type: 'input_text', text: b.text });
        break;
      case 'image': {
        const src = resolveMedia(b.source, '图片');
        parts.push({ type: 'input_image', detail: 'auto', image_url: src.kind === 'url' ? src.url : dataUrl(b.mimeType, src.data) });
        break;
      }
      case 'file':
        if (isTextMime(b.mimeType, b.name)) parts.push({ type: 'input_text', text: fileToText(b) });
        else if (isPdf(b.mimeType)) {
          const src = resolveMedia(b.source, `文件 ${b.name}`);
          parts.push(
            src.kind === 'url'
              ? { type: 'input_file', file_url: src.url, filename: b.name }
              : { type: 'input_file', file_data: dataUrl(b.mimeType, src.data), filename: b.name },
          );
        } else parts.push({ type: 'input_text', text: unsupportedFileNote(b) });
        break;
      case 'media_output':
      case 'deck':
        parts.push({ type: 'input_text', text: placeholderText(b) });
        break;
      default:
        break;
    }
  }
  return parts;
}

export function toResponsesInput(req: ChatRequest): ResponseInputItem[] {
  const out: ResponseInputItem[] = [];
  for (const msg of req.messages) {
    const images: ResponseInputContent[] = [];
    for (const b of msg.content) {
      if (b.type !== 'tool_result') continue;
      out.push({ type: 'function_call_output', call_id: b.callId, output: toolResultText(b) });
      for (const c of b.content) {
        if (c.type !== 'image') continue;
        const src = resolveMedia(c.source, '工具结果图片');
        images.push({ type: 'input_image', detail: 'auto', image_url: src.kind === 'url' ? src.url : dataUrl(c.mimeType, src.data) });
      }
    }
    if (images.length) out.push({ role: 'user', content: [{ type: 'input_text', text: '（以下是上面工具调用返回的图片）' }, ...images] });
    if (msg.role === 'tool') continue;
    if (msg.role === 'user') {
      const content = responsesUserContent(msg.content.filter((b) => b.type !== 'tool_result'));
      if (content.length) out.push({ role: 'user', content });
      continue;
    }
    let text = '';
    const flush = (): void => {
      if (text) out.push({ role: 'assistant', content: text });
      text = '';
    };
    for (const b of msg.content) {
      if (b.type === 'text') text += b.text;
      else if (b.type === 'media_output' || b.type === 'deck') text += placeholderText(b);
      else if (b.type === 'tool_call') {
        flush();
        out.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) });
      }
    }
    flush();
  }
  return out;
}

export function toResponsesRequest(req: ChatRequest): ResponseCreateParamsStreaming {
  const reasoning = isOpenAIReasoningModel(req.model);
  const body: ResponseCreateParamsStreaming = {
    model: req.model,
    input: toResponsesInput(req),
    stream: true,
    // 不在服务端保存对话：隐私考虑，且我们每次都发完整历史
    store: false,
  };
  if (req.system) body.instructions = req.system;
  if (req.tools?.length) {
    body.tools = req.tools.map(
      (t): FunctionTool => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema, strict: false }),
    );
  }
  if (req.maxTokens !== undefined) body.max_output_tokens = req.maxTokens;
  if (reasoning) {
    if (req.thinking?.enabled) body.reasoning = { effort: reasoningEffort(req.thinking), summary: 'auto' };
  } else if (req.temperature !== undefined) {
    body.temperature = req.temperature;
  }
  return body;
}

export async function* parseResponsesStream(events: AsyncIterable<ResponseStreamEvent>): AsyncGenerator<StreamEvent> {
  // item_id → call_id：参数增量只带 item_id
  const calls = new Map<string, { callId: string; argsEmitted: boolean; ended: boolean }>();
  let anyCall = false;
  let stop: StopReason | undefined;
  let usage: Usage | undefined;

  for await (const ev of events) {
    switch (ev.type) {
      case 'response.output_text.delta':
        if (ev.delta) yield { type: 'text_delta', text: ev.delta };
        break;
      case 'response.reasoning_summary_text.delta':
        if (ev.delta) yield { type: 'thinking_delta', text: ev.delta };
        break;
      case 'response.output_item.added':
        if (ev.item.type === 'function_call') {
          const callId = ev.item.call_id || generateId('call');
          calls.set(ev.item.id ?? callId, { callId, argsEmitted: false, ended: false });
          anyCall = true;
          yield { type: 'tool_call_start', id: callId, name: ev.item.name };
        }
        break;
      case 'response.function_call_arguments.delta': {
        const c = calls.get(ev.item_id);
        if (c && ev.delta) {
          c.argsEmitted = true;
          yield { type: 'tool_call_delta', id: c.callId, argsJson: ev.delta };
        }
        break;
      }
      case 'response.output_item.done':
        if (ev.item.type === 'function_call') {
          const c = calls.get(ev.item.id ?? ev.item.call_id);
          if (c && !c.ended) {
            if (!c.argsEmitted) yield { type: 'tool_call_delta', id: c.callId, argsJson: ev.item.arguments || '{}' };
            c.ended = true;
            yield { type: 'tool_call_end', id: c.callId };
          }
        }
        break;
      case 'response.completed':
      case 'response.incomplete': {
        const u = ev.response.usage;
        if (u) {
          const cached = u.input_tokens_details?.cached_tokens ?? 0;
          usage = { inputTokens: Math.max(0, u.input_tokens - cached), outputTokens: u.output_tokens };
          if (cached) usage.cacheReadTokens = cached;
        }
        if (ev.type === 'response.incomplete') {
          const reason = ev.response.incomplete_details?.reason;
          stop = reason === 'content_filter' ? 'refusal' : 'max_tokens';
        } else stop = anyCall ? 'tool_use' : 'end';
        break;
      }
      case 'response.failed': {
        const err = ev.response.error;
        throw new ProviderException(providerError('server', err?.message ?? 'Responses API 请求失败'));
      }
      case 'error':
        throw new ProviderException(
          ev.code === 'context_length_exceeded'
            ? providerError('context_length', ev.message)
            : providerError(ev.code === 'rate_limit_exceeded' ? 'rate_limit' : 'server', ev.message),
        );
      default:
        break;
    }
  }
  for (const c of calls.values()) {
    if (!c.ended) {
      if (!c.argsEmitted) yield { type: 'tool_call_delta', id: c.callId, argsJson: '{}' };
      yield { type: 'tool_call_end', id: c.callId };
    }
  }
  if (usage) yield { type: 'usage', usage };
  // 没收到 response.completed / incomplete：流被提前关闭
  yield { type: 'done', stopReason: stop ?? (anyCall ? 'tool_use' : 'incomplete') };
}

// ───────────────────────── Provider ─────────────────────────

export class OpenAIProvider extends BaseProvider {
  private readonly client: OpenAI;

  constructor(config: ProviderConfig, options: ProviderOptions = {}) {
    super(config, options);
    this.client = new OpenAI({
      // 本地模型服务常常不需要 key，但 SDK 要求非空
      apiKey: config.apiKey || 'EMPTY',
      baseURL: config.baseURL || DEFAULT_BASE_URL,
      defaultHeaders: config.extraHeaders,
      fetch: options.fetch,
      // 重试由 withRetry 统一控制（需要"已产出内容不重试"的语义）
      maxRetries: 0,
      // 运行在 Electron 主进程；这里只是避免 SDK 在类浏览器环境误判拒绝
      dangerouslyAllowBrowser: true,
    });
  }

  protected async *streamOnce(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    if (this.config.openaiApi === 'responses') {
      const stream = await this.client.responses.create(toResponsesRequest(req), { signal });
      yield* parseResponsesStream(stream);
      return;
    }
    const stream = await this.client.chat.completions.create(toChatRequest(req), { signal });
    yield* parseChatStream(stream);
  }

  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.guardList(async () => {
      const out: ModelInfo[] = [];
      for await (const m of this.client.models.list({ signal })) {
        if (NON_CHAT_RE.test(m.id)) continue;
        out.push(mergeModelInfo('openai', this.config.id, { id: m.id }));
      }
      return out.sort((a, b) => a.id.localeCompare(b.id));
    });
  }
}
