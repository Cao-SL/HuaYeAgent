import { describe, expect, it } from 'vitest';
import type { CanonicalMessage, ChatRequest } from '@huaye/shared';
import { toAnthropicMessages } from './anthropic';
import { toChatMessages, toResponsesInput } from './openai';
import { toGeminiContents } from './gemini';

/**
 * agent-core 的收敛提醒（M6-25）以额外文本附在工具结果里。
 * 每种协议都必须把它原样交给模型：丢了提醒就不起作用，丢了原结果更糟。
 */
const REMINDER = '<system-reminder>\n本次目标：修复解析器\n</system-reminder>';

const messages: CanonicalMessage[] = [
  { id: 'u', role: 'user', createdAt: 0, content: [{ type: 'text', text: '开始' }] },
  { id: 'a', role: 'assistant', createdAt: 0, content: [{ type: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'a.ts' } }] },
  {
    id: 't',
    role: 'tool',
    createdAt: 0,
    content: [
      {
        type: 'tool_result',
        callId: 'c1',
        name: 'read_file',
        content: [
          { type: 'text', text: 'const a = 1;' },
          { type: 'text', text: REMINDER },
        ],
      },
    ],
  },
];
const req: ChatRequest = { model: 'm', messages };

describe('工具结果里附加的提醒文本', () => {
  it('Anthropic：保留为 tool_result 内的文本块', () => {
    const out = JSON.stringify(toAnthropicMessages(messages));
    expect(out).toContain('const a = 1;');
    expect(out).toContain(JSON.stringify(REMINDER).slice(1, -1));
  });

  it('OpenAI Chat：并入 tool 消息正文', () => {
    const tool = toChatMessages(req).find((m) => m.role === 'tool');
    expect(tool?.content).toBe(`const a = 1;\n${REMINDER}`);
  });

  it('OpenAI Responses：并入 function_call_output', () => {
    const item = toResponsesInput(req).find((i) => 'type' in i && i.type === 'function_call_output');
    expect(item && 'output' in item ? item.output : undefined).toBe(`const a = 1;\n${REMINDER}`);
  });

  it('Gemini：并入 functionResponse', () => {
    const parts = toGeminiContents(req).flatMap((c) => c.parts ?? []);
    const fr = parts.find((p) => p.functionResponse)?.functionResponse;
    expect(fr?.response).toEqual({ output: `const a = 1;\n${REMINDER}` });
  });
});
