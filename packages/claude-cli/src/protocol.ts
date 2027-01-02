import { z } from 'zod';

/**
 * CLI 的 stream-json 输出，只声明用得到的字段。其余字段和未知事件随版本增减，忽略即可，
 * 不能因为多了一种事件就让整轮失败。
 */
const UsageSchema = z.looseObject({
  input_tokens: z.number().nullish(),
  output_tokens: z.number().nullish(),
  cache_read_input_tokens: z.number().nullish(),
  cache_creation_input_tokens: z.number().nullish(),
});
export type WireUsage = z.infer<typeof UsageSchema>;

/** result 里按模型列的用量：字段名是驼峰，和消息里的 usage 不是一套 */
const ModelUsageSchema = z.record(
  z.string(),
  z.looseObject({
    inputTokens: z.number().nullish(),
    outputTokens: z.number().nullish(),
    cacheReadInputTokens: z.number().nullish(),
    cacheCreationInputTokens: z.number().nullish(),
  }),
);
export type WireModelUsage = z.infer<typeof ModelUsageSchema>;

const Base = { session_id: z.string().optional(), parent_tool_use_id: z.string().nullish() };

const AssistantSchema = z.looseObject({
  type: z.literal('assistant'),
  ...Base,
  message: z.looseObject({
    id: z.string(),
    model: z.string().optional(),
    content: z.array(z.looseObject({ type: z.string() })),
    usage: UsageSchema.nullish(),
  }),
});

const UserSchema = z.looseObject({
  type: z.literal('user'),
  ...Base,
  message: z.looseObject({ content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]) }),
});

const StreamSchema = z.looseObject({
  type: z.literal('stream_event'),
  ...Base,
  event: z.looseObject({
    type: z.string(),
    message: z.looseObject({ id: z.string(), usage: UsageSchema.nullish() }).optional(),
    content_block: z.looseObject({ type: z.string() }).optional(),
    delta: z
      .looseObject({
        type: z.string().optional(),
        text: z.string().optional(),
        thinking: z.string().optional(),
        stop_reason: z.string().nullish(),
      })
      .optional(),
    usage: UsageSchema.nullish(),
  }),
});

const SystemSchema = z.looseObject({
  type: z.literal('system'),
  ...Base,
  subtype: z.string(),
  error_status: z.number().nullish(),
  tool_use_id: z.string().nullish(),
  description: z.string().nullish(),
  /** background_tasks_changed：仍在运行的后台任务 */
  tasks: z.array(z.looseObject({ task_type: z.string().nullish() })).nullish(),
});

const ResultSchema = z.looseObject({
  type: z.literal('result'),
  ...Base,
  subtype: z.string(),
  is_error: z.boolean().optional(),
  result: z.string().nullish(),
  errors: z.array(z.string()).nullish(),
  /**
   * 上一个 result 之后，这个进程一共发出去的请求的用量，按模型分：主对话、子代理、CLI 自己的附带请求都在内。
   * 不用 modelUsage：那是整个会话的累计，续接时会把之前进程的也带上（用 2.1.x 实测过）。
   * 格式不认识时当作没有，不能因此丢掉整个 result。
   */
  model_usage_since_last_result: ModelUsageSchema.nullish().catch(null),
});
export type WireResult = z.infer<typeof ResultSchema>;

const ControlResponseSchema = z.looseObject({
  type: z.literal('control_response'),
  ...Base,
  response: z.looseObject({ subtype: z.string(), request_id: z.string().optional() }),
});

const EventSchema = z.discriminatedUnion('type', [AssistantSchema, UserSchema, StreamSchema, SystemSchema, ResultSchema, ControlResponseSchema]);
export type CliEvent = z.infer<typeof EventSchema>;

export function parseCliLine(line: string): CliEvent | null {
  if (!line.trimStart().startsWith('{')) return null;
  try {
    const r = EventSchema.safeParse(JSON.parse(line));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** 写给 CLI 标准输入的内容块，形状与 Messages API 相同 */
export type WireInputBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; title: string; source: { type: 'base64'; media_type: 'application/pdf'; data: string } };

export function userLine(content: WireInputBlock[]): string {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' })}\n`;
}

export function interruptLine(requestId: string): string {
  return `${JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'interrupt' } })}\n`;
}

export const TextBlockSchema = z.looseObject({ type: z.literal('text'), text: z.string() });
export const ThinkingBlockSchema = z.looseObject({ type: z.literal('thinking'), thinking: z.string(), signature: z.string().nullish() });
export const RedactedBlockSchema = z.looseObject({ type: z.literal('redacted_thinking'), data: z.string() });
export const ToolUseBlockSchema = z.looseObject({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.unknown() });
export const ToolResultSchema = z.looseObject({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  is_error: z.boolean().nullish(),
  content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]).nullish(),
});
export const ImageBlockSchema = z.looseObject({
  type: z.literal('image'),
  source: z.looseObject({ type: z.literal('base64'), media_type: z.string(), data: z.string() }),
});
