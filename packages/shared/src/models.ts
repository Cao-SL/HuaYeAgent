import type { CanonicalMessage, StopReason, Usage } from './messages';
import type { ModelLimitSource } from './model-limits';

export type Protocol = 'openai' | 'anthropic' | 'gemini' | 'mock';

export interface ProviderConfig {
  id: string;
  name: string;
  protocol: Protocol;
  /** 不填则用官方地址。用于兼容第三方中转与 OpenAI 兼容服务。 */
  baseURL?: string;
  apiKey: string;
  /** OpenAI 协议下使用的接口，默认 chat（兼容性最好）。 */
  openaiApi?: 'chat' | 'responses';
  extraHeaders?: Record<string, string>;
  enabled: boolean;
}

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  thinking: boolean;
  /** 模型能直接输出图片（如 gemini-2.5-flash-image）。 */
  imageOutput?: boolean;
}

/**
 * 用户对自动识别结果的手动修正。只开放识图与思考：
 * 误开 tools / 图片输出会让请求直接失败，而识图、思考开错了最多被服务商忽略或报一次错，代价可控。
 */
export type ModelCapabilityOverrides = Partial<Pick<ModelCapabilities, 'vision' | 'thinking'>>;

/** 思考强度。各协议的换算在 providers 适配器内完成。 */
export type ThinkingEffort = 'low' | 'medium' | 'high';
export const THINKING_EFFORTS: readonly ThinkingEffort[] = ['low', 'medium', 'high'];

export interface ModelInfo {
  /** 发给 API 的模型名 */
  id: string;
  providerId: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  /** contextWindow / maxOutputTokens 自动值的来源；旧数据可能没有 */
  limitsSource?: ModelLimitSource;
  capabilities: ModelCapabilities;
  /** 用于费用估算，可选 */
  pricing?: ModelPricing;
}

/** 公开价，美元 / 百万 token。缓存读写没有单独标价时不写，估算时按服务商的通行比例折算 */
export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** 发给模型的工具声明，inputSchema 为 JSON Schema（draft 2020-12 子集）。 */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  system?: string;
  /** 媒体来源只允许 base64 / url，asset 需提前解析。 */
  messages: CanonicalMessage[];
  tools?: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
  /** budgetTokens 显式给出时优先；否则按 effort 换算（缺省为 medium）。 */
  thinking?: { enabled: boolean; budgetTokens?: number; effort?: ThinkingEffort };
}

export type ProviderErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'context_length'
  | 'invalid_request'
  | 'server'
  | 'network'
  | 'cancelled'
  | 'unknown';

export interface ProviderError {
  kind: ProviderErrorKind;
  message: string;
  status?: number;
  retryable: boolean;
}

export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'thinking_signature'; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | { type: 'tool_call_start'; id: string; name: string; signature?: string }
  | { type: 'tool_call_delta'; id: string; argsJson: string }
  | { type: 'tool_call_end'; id: string }
  | { type: 'image_output'; mimeType: string; data: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason: StopReason }
  | { type: 'error'; error: ProviderError };

export interface ModelProvider {
  readonly config: ProviderConfig;
  /** 拉取服务端模型列表；不支持时返回空数组。 */
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  /** 流式对话。必须以 done 或 error 事件结束，不抛异常（取消时产出 error{kind:'cancelled'}）。 */
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}
