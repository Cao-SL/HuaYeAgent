import { GoogleGenAI } from '@google/genai';
import type {
  Content,
  FunctionDeclaration,
  GenerateContentConfig,
  GenerateContentParameters,
  GenerateContentResponse,
  HttpOptions,
  Part,
  Schema,
} from '@google/genai';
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
import { cleanSchemaForGemini } from './gemini-schema';
import { mergeModelInfo, resolveModelSpec } from './registry';
import { BaseProvider, type ProviderOptions } from './types';
import {
  fileToText,
  generateId,
  isPdf,
  isTextMime,
  normalizeModelId,
  parseDataUrl,
  placeholderText,
  resolveMedia,
  signaturesUsable,
  toolInputObject,
  toolResultText,
  unsupportedFileNote,
  type ResolvedMedia,
} from './util';

/**
 * Gemini 3 要求历史中的 functionCall 带 thoughtSignature，否则 400。
 * 来自别家模型或旧数据的调用没有签名，官方文档给出的跳过校验占位值就是这个字符串。
 */
const SKIP_SIGNATURE = 'skip_thought_signature_validator';

function mediaPart(src: ResolvedMedia, mimeType: string): Part {
  if (src.kind === 'base64') return { inlineData: { mimeType, data: src.data } };
  const inline = parseDataUrl(src.url);
  if (inline) return { inlineData: { mimeType: inline.mimeType || mimeType, data: inline.data } };
  return { fileData: { fileUri: src.url, mimeType } };
}

function convertMessage(msg: CanonicalMessage, model: string): Part[] {
  const parts: Part[] = [];
  const isModel = msg.role === 'assistant';
  const usable = isModel && signaturesUsable(msg, 'gemini');
  let pendingSig: string | undefined;
  const takeSig = (own?: string): Record<string, string> => {
    const sig = (usable ? own : undefined) ?? pendingSig;
    pendingSig = undefined;
    return sig ? { thoughtSignature: sig } : {};
  };
  const trailing: Part[] = [];

  for (const b of msg.content as ContentBlock[]) {
    switch (b.type) {
      case 'text':
        if (b.text) parts.push({ text: b.text, ...(isModel ? takeSig() : {}) });
        break;
      case 'image':
        parts.push(mediaPart(resolveMedia(b.source, '图片'), b.mimeType));
        break;
      case 'file':
        if (isTextMime(b.mimeType, b.name)) parts.push({ text: fileToText(b) });
        else if (isPdf(b.mimeType)) parts.push(mediaPart(resolveMedia(b.source, `文件 ${b.name}`), b.mimeType));
        else parts.push({ text: unsupportedFileNote(b) });
        break;
      case 'thinking':
        // 思考摘要文本不回传；签名挂到其后的第一个 part 上（与 Gemini 返回时的位置一致）
        if (usable && b.signature) pendingSig = b.signature;
        break;
      case 'tool_call':
        parts.push({ functionCall: { name: b.name, args: toolInputObject(b.input) }, ...takeSig(b.signature) });
        break;
      case 'tool_result': {
        const text = toolResultText(b);
        parts.push({ functionResponse: { name: b.name, response: b.isError ? { error: text } : { output: text } } });
        // functionResponse 只能装 JSON；图片作为同一轮的额外 part 附上
        for (const c of b.content) if (c.type === 'image') trailing.push(mediaPart(resolveMedia(c.source, '工具结果图片'), c.mimeType));
        break;
      }
      case 'media_output':
      case 'deck':
        parts.push({ text: placeholderText(b) });
        break;
    }
  }
  if (pendingSig) parts.push({ text: '', thoughtSignature: pendingSig });
  if (isModel && /^gemini-3/.test(normalizeModelId(model))) {
    const firstCall = parts.find((p) => p.functionCall);
    if (firstCall && !firstCall.thoughtSignature) firstCall.thoughtSignature = SKIP_SIGNATURE;
  }
  return [...parts, ...trailing];
}

export function toGeminiContents(req: ChatRequest): Content[] {
  const out: Content[] = [];
  for (const msg of req.messages) {
    const parts = convertMessage(msg, req.model);
    if (!parts.length) continue;
    const role = msg.role === 'assistant' ? 'model' : 'user';
    const last = out[out.length - 1];
    // 连续同角色合并：functionResponse 必须紧跟在对应的 model 轮之后
    if (last && last.role === role) (last.parts ??= []).push(...parts);
    else out.push({ role, parts });
  }
  return out;
}

/** 中档用 -1（动态预算，由模型自行决定），与改版前的默认行为一致。 */
const GEMINI_EFFORT_BUDGET: Record<ThinkingEffort, number> = { low: 2048, medium: -1, high: 24_576 };

export function toGeminiRequest(req: ChatRequest, signal?: AbortSignal): GenerateContentParameters {
  const spec = resolveModelSpec('gemini', req.model);
  const config: GenerateContentConfig = {};
  if (signal) config.abortSignal = signal;
  if (req.system) config.systemInstruction = req.system;
  if (req.tools?.length) {
    config.tools = [
      {
        functionDeclarations: req.tools.map((t): FunctionDeclaration => {
          const parameters = cleanSchemaForGemini(t.inputSchema);
          return { name: t.name, description: t.description, ...(parameters ? { parameters: parameters as Schema } : {}) };
        }),
      },
    ];
  }
  if (req.maxTokens !== undefined) config.maxOutputTokens = req.maxTokens;
  if (req.temperature !== undefined) config.temperature = req.temperature;
  // 不再用内置表二次否决：调用方已按生效能力（含用户手动覆盖）决定是否开启
  if (req.thinking?.enabled) {
    config.thinkingConfig = { includeThoughts: true, thinkingBudget: req.thinking.budgetTokens ?? GEMINI_EFFORT_BUDGET[req.thinking.effort ?? 'medium'] };
  }
  if (spec.capabilities.imageOutput) config.responseModalities = ['TEXT', 'IMAGE'];
  return { model: req.model, contents: toGeminiContents(req), config };
}

function mapFinish(reason: string | undefined, anyCall: boolean): StopReason {
  switch (reason) {
    case undefined:
    case 'STOP':
    case 'FINISH_REASON_UNSPECIFIED':
      return anyCall ? 'tool_use' : 'end';
    case 'MAX_TOKENS':
      return 'max_tokens';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'IMAGE_SAFETY':
    case 'IMAGE_PROHIBITED_CONTENT':
    case 'IMAGE_RECITATION':
      return 'refusal';
    case 'MALFORMED_FUNCTION_CALL':
    case 'UNEXPECTED_TOOL_CALL':
      return 'error';
    default:
      return anyCall ? 'tool_use' : 'end';
  }
}

export async function* parseGeminiStream(chunks: AsyncIterable<GenerateContentResponse>): AsyncGenerator<StreamEvent> {
  let anyCall = false;
  let finish: string | undefined;
  let blocked = false;
  let usage: Usage | undefined;

  for await (const chunk of chunks) {
    const um = chunk.usageMetadata;
    if (um) {
      const cached = um.cachedContentTokenCount ?? 0;
      usage = {
        // 口径同其他适配器：inputTokens 不含缓存命中
        inputTokens: Math.max(0, (um.promptTokenCount ?? 0) - cached),
        outputTokens: (um.candidatesTokenCount ?? 0) + (um.thoughtsTokenCount ?? 0),
      };
      if (cached) usage.cacheReadTokens = cached;
    }
    if (chunk.promptFeedback?.blockReason) blocked = true;
    const cand = chunk.candidates?.[0];
    for (const part of cand?.content?.parts ?? []) {
      if (part.thought) {
        if (part.text) yield { type: 'thinking_delta', text: part.text };
        if (part.thoughtSignature) yield { type: 'thinking_signature', signature: part.thoughtSignature };
        // 思考过程中的草图（gemini-3-pro-image）不作为最终输出
        continue;
      }
      if (part.functionCall) {
        // Gemini（开发者 API）的 functionCall 通常没有 id，需要自己生成才能和 tool_result 对上
        const id = part.functionCall.id || generateId('call');
        anyCall = true;
        yield { type: 'tool_call_start', id, name: part.functionCall.name ?? '', ...(part.thoughtSignature ? { signature: part.thoughtSignature } : {}) };
        yield { type: 'tool_call_delta', id, argsJson: JSON.stringify(part.functionCall.args ?? {}) };
        yield { type: 'tool_call_end', id };
        continue;
      }
      if (part.thoughtSignature) yield { type: 'thinking_signature', signature: part.thoughtSignature };
      if (part.text) yield { type: 'text_delta', text: part.text };
      if (part.inlineData?.data) yield { type: 'image_output', mimeType: part.inlineData.mimeType ?? 'image/png', data: part.inlineData.data };
    }
    if (cand?.finishReason) finish = String(cand.finishReason);
  }
  if (usage) yield { type: 'usage', usage };
  yield { type: 'done', stopReason: blocked ? 'refusal' : mapFinish(finish, anyCall) };
}

export class GeminiProvider extends BaseProvider {
  private readonly client: GoogleGenAI;

  constructor(config: ProviderConfig, options: ProviderOptions = {}) {
    super(config, options);
    const httpOptions: HttpOptions = {};
    if (config.baseURL) httpOptions.baseUrl = config.baseURL;
    if (config.extraHeaders) httpOptions.headers = config.extraHeaders;
    if (options.fetch) httpOptions.fetch = options.fetch;
    // 不传 retryOptions：SDK 默认不重试，重试由 withRetry 统一负责
    this.client = new GoogleGenAI({ apiKey: config.apiKey, httpOptions });
  }

  protected async *streamOnce(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const stream = await this.client.models.generateContentStream(toGeminiRequest(req, signal));
    yield* parseGeminiStream(stream);
  }

  listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return this.guardList(async () => {
      const out: ModelInfo[] = [];
      const pager = await this.client.models.list({ config: { pageSize: 100, ...(signal ? { abortSignal: signal } : {}) } });
      for await (const m of pager) {
        if (!m.name) continue;
        if (m.supportedActions && !m.supportedActions.includes('generateContent')) continue;
        const id = m.name.replace(/^models\//, '');
        out.push(
          mergeModelInfo('gemini', this.config.id, {
            id,
            displayName: m.displayName,
            contextWindow: m.inputTokenLimit,
            maxOutputTokens: m.outputTokenLimit,
            capabilities: typeof m.thinking === 'boolean' ? { thinking: m.thinking } : undefined,
          }),
        );
      }
      return out;
    });
  }
}
