import type { CanonicalMessage, ChatRequest, ModelInfo, ProviderConfig, StreamEvent } from '@huaye/shared';
import { messageText } from '@huaye/shared';
import { getModelInfo } from './registry';
import { BaseProvider, type ProviderOptions } from './types';
import { abortableSleep, toolResultText } from './util';

const WORD_DELAY_MS = 15;
const TOOL_RE = /\/tool\s+([A-Za-z0-9_.:-]+)\s*([\s\S]*)$/;

/** 把文本切成"词"：英文按空白，中文连续段每 4 字一块，模拟真实 token 流的节奏。 */
export function splitWords(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.match(/\s+|[^\s]+/g) ?? []) {
    if (/^\s+$/.test(piece) || piece.length <= 8) out.push(piece);
    else for (let i = 0; i < piece.length; i += 4) out.push(piece.slice(i, i + 4));
  }
  return out;
}

/** agent-core generateTitle 的系统提示开头，用来识别标题请求 */
const TITLE_PROMPT_PREFIX = '为下面的对话生成一个简短标题';

/**
 * agent-core 里自动模式判断器的系统提示开头，用来识别审核请求。这里不能依赖 agent-core，
 * 那边有测试保证提示词以这句开头，改了会报错
 */
const REVIEW_PROMPT_PREFIX = '你是一个编程助手的操作审核员';
/** 含 mock-slow 的操作审核这么久，好看清界面上「正在审核」的样子 */
const REVIEW_SLOW_MS = 3000;
/** 普通回复里含 mock-slow 时先等这么久，好看清几个子代理同时运行的样子 */
const REPLY_SLOW_MS = 3000;

const CJK_RE = /[぀-ヿ㐀-鿿가-힯豈-﫿]/;

/**
 * 演示回复跟随用户的语言：不含中日韩字符就用英文。
 * mock 拿不到界面语言设置，按输入判断最接近真实模型的行为；E2E 发中文并断言「演示回复」，仍走中文分支。
 */
export function prefersEnglish(text: string): boolean {
  // 生成标题的请求把对话包成「用户：… 助手：…」，这两个标签是给模型的固定中文，不代表用户的语言
  return !CJK_RE.test(text.replace(/(^|\n)(用户|助手)：/g, '$1'));
}

function demoReplyEn(question: string): string {
  const q = question.trim() || '(empty message)';
  return [
    `## Demo reply`,
    ``,
    `You asked: “${q}”`,
    ``,
    `This is a deterministic reply from the **mock** model, used for development and end-to-end tests:`,
    ``,
    `- Supports Markdown headings and lists`,
    `- Supports inline math $E=mc^2$`,
    `- Supports code blocks and tables`,
    ``,
    '```ts',
    `function greet(name: string): string {`,
    '  return `Hello, ${name}!`;',
    `}`,
    '```',
    ``,
    `| Capability | Status |`,
    `| --- | --- |`,
    `| Streaming | ✅ |`,
    `| Tool calls | ✅ |`,
    ``,
    `Block math:`,
    ``,
    `$$`,
    `\\int_0^1 x^2 \\, dx = \\frac{1}{3}`,
    `$$`,
  ].join('\n');
}

export function demoReply(question: string): string {
  if (prefersEnglish(question)) return demoReplyEn(question);
  const q = question.trim() || '（空消息）';
  return [
    `## 演示回复`,
    ``,
    `你的问题是：「${q}」`,
    ``,
    `这是 **mock** 模型的确定性回复，用于开发与端到端测试：`,
    ``,
    `- 支持 Markdown 标题与列表`,
    `- 支持行内公式 $E=mc^2$`,
    `- 支持代码块与表格`,
    ``,
    '```ts',
    `function greet(name: string): string {`,
    '  return `Hello, ${name}!`;',
    `}`,
    '```',
    ``,
    `| 能力 | 状态 |`,
    `| --- | --- |`,
    `| 流式输出 | ✅ |`,
    `| 工具调用 | ✅ |`,
    ``,
    `块级公式：`,
    ``,
    `$$`,
    `\\int_0^1 x^2 \\, dx = \\frac{1}{3}`,
    `$$`,
  ].join('\n');
}

function lastUserText(messages: CanonicalMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    // 系统提醒块是 harness 附加的环境信息，不是用户输入
    if (m?.role === 'user') {
      return m.content
        .filter((b) => b.type === 'text' && !b.text.startsWith('<system-reminder>'))
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('');
    }
  }
  return '';
}

/**
 * 扮演自动模式的判断器：结论由这次操作里的标记决定。
 * 只看 <action> 段，上下文里之前的调用也可能带着标记。上下文里的结束标签都转义过，第一个 </transcript> 就是真的
 */
async function mockReview(prompt: string, signal: AbortSignal): Promise<string> {
  const action = prompt.slice(Math.max(0, prompt.indexOf('</transcript>')));
  if (action.includes('mock-slow')) await abortableSleep(REVIEW_SLOW_MS, signal);
  if (action.includes('mock-block')) return '{"verdict":"block","reason":"演示：这个操作被拦下"}';
  if (action.includes('mock-unsure')) return '演示：我说不准这个操作该不该做。';
  return '{"verdict":"allow","reason":"演示：放行"}';
}

function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * 不访问网络、不需要 key 的确定性 provider。
 * baseURL 为 `mock://fast` 时关闭逐词延迟（E2E 想快、UI 开发想看到流式效果）。
 */
export class MockProvider extends BaseProvider {
  constructor(config: ProviderConfig, options: ProviderOptions = {}) {
    super(config, options);
  }

  private get delayMs(): number {
    return this.config.baseURL?.startsWith('mock://fast') ? 0 : WORD_DELAY_MS;
  }

  private async pause(signal: AbortSignal): Promise<void> {
    if (this.delayMs > 0) await abortableSleep(this.delayMs, signal);
    else if (signal.aborted) throw Object.assign(new Error('请求已取消'), { name: 'AbortError' });
  }

  private async *streamText(text: string, signal: AbortSignal, type: 'text_delta' | 'thinking_delta' = 'text_delta'): AsyncGenerator<StreamEvent> {
    for (const w of splitWords(text)) {
      await this.pause(signal);
      yield { type, text: w };
    }
  }

  protected async *streamOnce(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const inputTokens = approxTokens(req.messages.map((m) => messageText(m)).join('\n') + (req.system ?? ''));
    const last = req.messages[req.messages.length - 1];

    if (last?.role === 'tool') {
      const summary = last.content
        .map((b) => (b.type === 'tool_result' ? toolResultText(b) : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const short = summary.length > 80 ? `${summary.slice(0, 80)}…` : summary;
      // `/tool` 命令本身不带语言信息：去掉命令后没剩下文字时保持中文（E2E 断言「工具结果」）
      const rest = lastUserText(req.messages).replace(TOOL_RE, '').trim();
      const text = rest && prefersEnglish(rest) ? `Tool result: ${short}` : `工具结果：${short}`;
      yield* this.streamText(text, signal);
      yield { type: 'usage', usage: { inputTokens, outputTokens: approxTokens(text) } };
      yield { type: 'done', stopReason: 'end' };
      return;
    }

    const question = lastUserText(req.messages);

    // 标题请求不需要演示逐词流式：慢机器上逐词输出整段演示回复要好几秒，侧栏标题会迟迟不出现
    if (req.system?.startsWith(TITLE_PROMPT_PREFIX)) {
      const title = prefersEnglish(question) ? 'Demo reply' : '演示回复';
      yield { type: 'text_delta', text: title };
      yield { type: 'usage', usage: { inputTokens, outputTokens: approxTokens(title) } };
      yield { type: 'done', stopReason: 'end' };
      return;
    }
    // 要在识别 /tool 之前：被审核的内容里就有用户发的 /tool 命令
    if (req.system?.startsWith(REVIEW_PROMPT_PREFIX)) {
      const text = await mockReview(question, signal);
      yield { type: 'text_delta', text };
      yield { type: 'usage', usage: { inputTokens, outputTokens: approxTokens(text) } };
      yield { type: 'done', stopReason: 'end' };
      return;
    }
    const tool = last?.role === 'user' ? TOOL_RE.exec(question) : null;
    if (tool?.[1]) {
      const rawArgs = (tool[2] ?? '').trim() || '{}';
      let argsJson = rawArgs;
      try {
        argsJson = JSON.stringify(JSON.parse(rawArgs));
      } catch {
        // 非法 JSON 原样交给工具层，便于测试参数校验失败的路径
      }
      const id = `call_mock_${req.messages.length}`;
      await this.pause(signal);
      yield { type: 'tool_call_start', id, name: tool[1] };
      // 分两片发出，覆盖消费方的增量拼接逻辑
      const mid = Math.ceil(argsJson.length / 2);
      for (const piece of [argsJson.slice(0, mid), argsJson.slice(mid)]) {
        if (!piece) continue;
        await this.pause(signal);
        yield { type: 'tool_call_delta', id, argsJson: piece };
      }
      yield { type: 'tool_call_end', id };
      yield { type: 'usage', usage: { inputTokens, outputTokens: approxTokens(argsJson) } };
      yield { type: 'done', stopReason: 'tool_use' };
      return;
    }

    // 先等再失败：两个词都写时，能看到「运行中」变成「失败」
    if (question.includes('mock-slow')) await abortableSleep(REPLY_SLOW_MS, signal);
    if (question.includes('mock-fail')) throw new Error('演示：请求失败');

    let outputText = '';
    if (req.thinking?.enabled) {
      const thought = prefersEnglish(question)
        ? `The user is asking “${question.slice(0, 40)}”. I’ll put together a demo answer that uses several formats.`
        : `用户在问「${question.slice(0, 40)}」，我先组织一个包含多种格式的演示回答。`;
      outputText += thought;
      yield* this.streamText(thought, signal, 'thinking_delta');
    }
    const reply = demoReply(question);
    outputText += reply;
    yield* this.streamText(reply, signal);
    yield { type: 'usage', usage: { inputTokens, outputTokens: approxTokens(outputText) } };
    yield { type: 'done', stopReason: 'end' };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [getModelInfo('mock', 'mock-fast', this.config.id), getModelInfo('mock', 'mock-thinking', this.config.id)];
  }
}
