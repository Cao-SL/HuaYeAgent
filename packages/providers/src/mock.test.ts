import { describe, expect, it } from 'vitest';
import { createProvider } from './factory';
import { demoReply, prefersEnglish, splitWords } from './mock';
import { collect, config, msg, textOf, toolCalls } from './testing/fake-fetch';

const fast = createProvider(config('mock', { baseURL: 'mock://fast', apiKey: '' }));
const signal = (): AbortSignal => new AbortController().signal;

describe('mock 适配器', () => {
  it('演示回复：复述问题，含标题、列表、代码块、表格、公式', async () => {
    const events = await collect(fast.stream({ model: 'mock-fast', messages: [msg('user', '解释一下相对论')] }, signal()));
    const text = textOf(events);
    expect(text).toContain('解释一下相对论');
    expect(text).toMatch(/^## /m);
    expect(text).toMatch(/^- /m);
    expect(text).toContain('```ts');
    expect(text).toMatch(/^\| .* \|$/m);
    expect(text).toContain('$E=mc^2$');
    expect(events.filter((e) => e.type === 'text_delta').length).toBeGreaterThan(10);
    expect(events.at(-2)?.type).toBe('usage');
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end' });
  });

  it('不含中日韩字符的提问用英文回复，结构与中文版一致', async () => {
    const events = await collect(fast.stream({ model: 'mock-fast', messages: [msg('user', 'Explain relativity')] }, signal()));
    const text = textOf(events);
    expect(text).toMatch(/^## Demo reply$/m);
    expect(text).toContain('Explain relativity');
    expect(text).toMatch(/^- /m);
    expect(text).toContain('$E=mc^2$');
    expect(text).toContain('```ts');
    expect(text).toMatch(/^\| Capability \| Status \|$/m);
    expect(text).toContain('$$\n\\int_0^1');
    expect(text).not.toMatch(/[一-鿿]/);
  });

  it('语言判断：含中文、日文、韩文任一即视为非英文', () => {
    expect(prefersEnglish('hello world')).toBe(true);
    expect(prefersEnglish('')).toBe(true);
    expect(prefersEnglish('hello 世界')).toBe(false);
    expect(prefersEnglish('こんにちは')).toBe(false);
    expect(prefersEnglish('안녕하세요')).toBe(false);
    // 标题生成请求的固定中文标签不算用户语言
    expect(prefersEnglish('用户：hello\n\n助手：## Demo reply')).toBe(true);
    expect(prefersEnglish('用户：你好\n\n助手：## 演示回复')).toBe(false);
    expect(demoReply('你好')).toMatch(/^## 演示回复/);
    expect(demoReply('hi')).toMatch(/^## Demo reply/);
  });

  it('标题请求不走逐词延迟，直接给出短标题', async () => {
    const slow = createProvider(config('mock', { apiKey: '' }));
    const system = '为下面的对话生成一个简短标题：不超过 16 个汉字';
    const t0 = Date.now();
    const zh = textOf(await collect(slow.stream({ model: 'm', system, messages: [msg('user', '用户：你好\n\n助手：## 演示回复')] }, signal())));
    expect(zh).toBe('演示回复');
    expect(Date.now() - t0).toBeLessThan(500);
    const en = textOf(await collect(slow.stream({ model: 'm', system, messages: [msg('user', '用户：hi\n\n助手：## Demo reply')] }, signal())));
    expect(en).toBe('Demo reply');
  });

  describe('扮演自动模式的判断器', () => {
    const system = '你是一个编程助手的操作审核员。后面还有很多话';
    const ask = (action: string, transcript = '') =>
      ({ model: 'm', system, messages: [msg('user', `<transcript>\n${transcript}\n</transcript>\n\n<action>\n命令：${action}\n</action>\n\n放行还是拦下？只输出 JSON。`)] });
    const answer = async (action: string, transcript?: string) => textOf(await collect(fast.stream(ask(action, transcript), signal())));

    it('按这次操作里的标记给出三种结果', async () => {
      expect(JSON.parse(await answer('npm publish'))).toEqual({ verdict: 'allow', reason: '演示：放行' });
      expect(JSON.parse(await answer('echo mock-block'))).toEqual({ verdict: 'block', reason: '演示：这个操作被拦下' });
      expect(await answer('echo mock-unsure')).not.toContain('{');
    });

    it('之前的调用里有标记不算，用户发的 /tool 也不会变成工具调用', async () => {
      const before = '[用户] "/tool shell {\\"command\\":\\"echo mock-block mock-unsure\\"}"\n[调用] shell {"command":"echo mock-block"}';
      expect(JSON.parse(await answer('npm publish', before))).toMatchObject({ verdict: 'allow' });
    });

    it('mock-slow 等三秒，期间可以取消', async () => {
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 30);
      const t0 = Date.now();
      const events = await collect(fast.stream(ask('echo mock-slow'), ac.signal));
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'cancelled' } });
      const t1 = Date.now();
      expect(JSON.parse(await answer('echo mock-slow'))).toMatchObject({ verdict: 'allow' });
      expect(Date.now() - t1).toBeGreaterThanOrEqual(2900);
    });
  });

  describe('普通回复里的触发词', () => {
    const say = (text: string, s = signal()) => collect(fast.stream({ model: 'mock-fast', messages: [msg('user', text)] }, s));

    it('mock-slow 先等三秒再回复，期间可以取消', async () => {
      const t0 = Date.now();
      const events = await say('调研 mock-slow');
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2900);
      expect(textOf(events)).toContain('演示回复');
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 30);
      const t1 = Date.now();
      expect((await say('mock-slow mock-fail', ac.signal)).at(-1)).toMatchObject({ type: 'error', error: { kind: 'cancelled' } });
      expect(Date.now() - t1).toBeLessThan(1500);
    });

    it('mock-fail 直接出错，不重试', async () => {
      const t0 = Date.now();
      expect(await say('调研 mock-fail')).toEqual([{ type: 'error', error: expect.objectContaining({ message: '演示：请求失败', retryable: false }) as unknown }]);
      expect(Date.now() - t0).toBeLessThan(400);
    });

    it('只看最后一条用户消息；/tool 的参数里有也不算', async () => {
      const later = await collect(fast.stream({ model: 'mock-fast', messages: [msg('user', 'mock-fail'), msg('assistant', '好'), msg('user', '继续')] }, signal()));
      expect(later.at(-1)).toEqual({ type: 'done', stopReason: 'end' });
      expect(toolCalls(await say('/tool task {"prompt":"mock-fail"}'))).toHaveLength(1);
    });
  });

  it('确定性：同样输入得到同样输出', async () => {
    const req = { model: 'mock-fast', messages: [msg('user', 'hello')] };
    expect(textOf(await collect(fast.stream(req, signal())))).toBe(textOf(await collect(fast.stream(req, signal()))));
  });

  it('/tool <name> <json> 产出工具调用（参数分片）', async () => {
    const events = await collect(fast.stream({ model: 'mock-fast', messages: [msg('user', '请帮我 /tool read_file {"path": "a.txt"}')] }, signal()));
    expect(toolCalls(events)).toEqual([{ id: 'call_mock_1', name: 'read_file', args: '{"path":"a.txt"}', ended: true }]);
    expect(events.filter((e) => e.type === 'tool_call_delta')).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'tool_use' });
  });

  it('最后一条是 tool 消息：回复工具结果摘要', async () => {
    const events = await collect(
      fast.stream(
        {
          model: 'mock-fast',
          messages: [
            msg('user', '/tool ls {}'),
            msg('assistant', [{ type: 'tool_call', id: 'c1', name: 'ls', input: {} }]),
            msg('tool', [{ type: 'tool_result', callId: 'c1', name: 'ls', content: [{ type: 'text', text: 'a.txt\nb.txt' }] }]),
          ],
        },
        signal(),
      ),
    );
    expect(textOf(events)).toBe('工具结果：a.txt b.txt');
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end' });
  });

  it('工具结果摘要：/tool 前带英文说明时用英文', async () => {
    const events = await collect(
      fast.stream(
        {
          model: 'mock-fast',
          messages: [
            msg('user', 'please list /tool ls {}'),
            msg('assistant', [{ type: 'tool_call', id: 'c1', name: 'ls', input: {} }]),
            msg('tool', [{ type: 'tool_result', callId: 'c1', name: 'ls', content: [{ type: 'text', text: 'a.txt' }] }]),
          ],
        },
        signal(),
      ),
    );
    expect(textOf(events)).toBe('Tool result: a.txt');
  });

  it('开启 thinking 时先产出思考', async () => {
    const events = await collect(fast.stream({ model: 'mock-thinking', thinking: { enabled: true }, messages: [msg('user', '想想')] }, signal()));
    expect(events[0]?.type).toBe('thinking_delta');
    expect(textOf(events, 'thinking_delta')).toContain('想想');
  });

  it('默认带逐词延迟，取消时产出 cancelled', async () => {
    const slow = createProvider(config('mock'));
    const ac = new AbortController();
    const started = Date.now();
    const iter = slow.stream({ model: 'mock-fast', messages: [msg('user', 'hi')] }, ac.signal);
    const events = [];
    for await (const ev of iter) {
      events.push(ev);
      if (events.length === 3) ac.abort();
    }
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
    expect(events.at(-1)).toEqual({ type: 'error', error: { kind: 'cancelled', message: '请求已取消', retryable: false } });
  });

  it('listModels 返回两个模型', async () => {
    const models = await fast.listModels();
    expect(models.map((m) => m.id)).toEqual(['mock-fast', 'mock-thinking']);
    expect(models[0]?.providerId).toBe('mock-test');
  });

  it('splitWords 切分中英文', () => {
    expect(splitWords('hello world')).toEqual(['hello', ' ', 'world']);
    expect(splitWords('这是一个比较长的中文句子')).toEqual(['这是一个', '比较长的', '中文句子']);
  });
});
