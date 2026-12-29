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
});

const ResultSchema = z.looseObject({
  type: z.literal('result'),
  ...Base,
  subtype: z.string(),
  is_error: z.boolean().optional(),
  result: z.string().nullish(),
  errors: z.array(z.string()).nullish(),
});
export type WireResult = z.infer<typeof ResultSchema>;

const EventSchema = z.discriminatedUnion('type', [AssistantSchema, UserSchema, StreamSchema, SystemSchema, ResultSchema]);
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
