import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newId, type CanonicalMessage, type ChatRequest, type GuardedFs, type ModelProvider, type StreamEvent, type TurnContext } from '@huaye/shared';
import { defineTool, textResult, ToolRegistry, type Tool } from './tool';
import {
  ANTHROPIC_STYLE,
  CODEX_STYLE,
  exposeTools,
  externalInput,
  internalInput,
  internalName,
  selectProfile,
  toExternalHistory,
} from './profile';
import { diffContext, renderReminders } from './reminders';
import { createToolSearchTool, loadedDeferredTools } from './tool-search';
import { runAgent } from './loop';
import { FileReadState } from './read-state';

const mk = (name: string, extra: Partial<Tool<unknown, unknown>> = {}) =>
  ({
    ...defineTool({
      name,
      title: name,
      description: `${name} 工具。更多说明`,
      inputSchema: z.object({ path: z.string(), case_insensitive: z.boolean().optional() }),
      kind: 'read',
      readOnly: true,
      describe: () => ({ tool: name, kind: 'read', summary: name }),
      execute: async () => textResult(`${name} ok`),
    }),
    ...extra,
  }) as Tool<unknown, unknown>;

const ctx = (date: string, mode: TurnContext['mode'], more: Partial<TurnContext> = {}): TurnContext => ({ date, mode, ...more });
const userMsg = (text: string, context?: TurnContext): CanonicalMessage => ({
  id: newId('msg'),
  role: 'user',
  content: [{ type: 'text', text }],
  createdAt: 1,
  ...(context ? { meta: { context } } : {}),
});

describe('HarnessProfile', () => {
  it('按模型选择 profile', () => {
    expect(selectProfile('gpt-5', 'openai').id).toBe('codex-style');
    expect(selectProfile('openai/o3', 'openai').id).toBe('codex-style');
    expect(selectProfile('gpt-5', 'anthropic').id).toBe('anthropic-style');
    expect(selectProfile('auto/deepseek-v4.1-flash', 'openai').id).toBe('anthropic-style');
  });

  it('参数改名双向可逆', () => {
    const ext = externalInput(ANTHROPIC_STYLE, 'read_file', { path: 'a', offset: 2 });
    expect(ext).toEqual({ file_path: 'a', offset: 2 });
    expect(internalInput(ANTHROPIC_STYLE, 'read_file', ext)).toEqual({ path: 'a', offset: 2 });
    expect(internalName(ANTHROPIC_STYLE, 'Read')).toBe('read_file');
    expect(internalName(ANTHROPIC_STYLE, 'unknown')).toBe('unknown');
  });

  it('exposeTools 过滤 deferred、按对外名排序并改名 schema', () => {
    const tools = [mk('read_file'), mk('grep'), mk('generate_image', { loading: 'deferred' }), mk('apply_patch')];
    const specs = exposeTools(tools, ANTHROPIC_STYLE);
    expect(specs.map((s) => s.name)).toEqual(['Grep', 'Read']);
    expect(Object.keys(specs[1]!.inputSchema.properties as object)).toContain('file_path');
    expect(Object.keys(specs[0]!.inputSchema.properties as object)).toContain('-i');
    expect(exposeTools(tools, ANTHROPIC_STYLE, new Set(['generate_image'])).map((s) => s.name)).toContain('generate_image');
    // codex profile 有 apply_patch 时隐藏 edit/write
    const codex = exposeTools([mk('edit_file'), mk('write_file'), mk('apply_patch'), mk('todo_write')], CODEX_STYLE);
    expect(codex.map((s) => s.name)).toEqual(['apply_patch', 'update_plan']);
  });

  it('tools 列表逐字节稳定', () => {
    const a = JSON.stringify(exposeTools([mk('grep'), mk('read_file')], ANTHROPIC_STYLE));
    const b = JSON.stringify(exposeTools([mk('read_file'), mk('grep')], ANTHROPIC_STYLE));
    expect(a).toBe(b);
  });

  it('toExternalHistory 翻译工具调用与结果', () => {
    const msgs: CanonicalMessage[] = [
      { id: 'a', role: 'assistant', createdAt: 1, content: [{ type: 'tool_call', id: 't', name: 'read_file', input: { path: 'x' } }] },
      { id: 'b', role: 'tool', createdAt: 1, content: [{ type: 'tool_result', callId: 't', name: 'read_file', content: [] }] },
    ];
    const out = toExternalHistory(msgs, ANTHROPIC_STYLE);
    expect(out[0]!.content[0]).toMatchObject({ name: 'Read', input: { file_path: 'x' } });
    expect(out[1]!.content[0]).toMatchObject({ name: 'Read' });
    expect(msgs[0]!.content[0]).toMatchObject({ name: 'read_file' });
  });
});

describe('reminders', () => {
  it('第一条给完整状态，之后只给变化', () => {
    expect(diffContext(ctx('d1', 'ask', { git: 'main' }), undefined).join()).toContain('git');
    expect(diffContext(ctx('d1', 'ask'), ctx('d1', 'ask'))).toEqual([]);
    const changed = diffContext(ctx('d2', 'plan'), ctx('d1', 'ask')).join('\n');
    expect(changed).toContain('d2');
    expect(changed).toContain('权限模式已切换');
  });

  it('renderReminders 是纯函数，结果确定', () => {
    const hist = [userMsg('a', ctx('d1', 'ask')), userMsg('b', ctx('d1', 'ask')), userMsg('c', ctx('d1', 'full'))];
    const r1 = renderReminders(hist, ANTHROPIC_STYLE);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(renderReminders(hist, ANTHROPIC_STYLE)));
    expect(r1[0]!.content).toHaveLength(2);
    expect(r1[1]!.content).toHaveLength(1);
    expect(JSON.stringify(r1[2]!.content[1])).toContain('完全模式');
    // 原历史不被修改
    expect(hist[0]!.content).toHaveLength(1);
  });

  it('可加载工具列表使用对外工具名', () => {
    const lines = diffContext(ctx('d', 'ask', { deferredTools: [['generate_image', '生成图片']] }), undefined, ANTHROPIC_STYLE);
    expect(lines.join()).toContain('ToolSearch');
  });

  it('会话目标：首条给出、变化时更新、清除时说明，不变时不重复', () => {
    const g1 = ctx('d', 'ask', { goal: '写完 README' });
    expect(diffContext(g1, undefined).join()).toContain('写完 README');
    expect(diffContext(g1, g1)).toEqual([]);
    expect(diffContext(ctx('d', 'ask', { goal: '加测试' }), g1).join()).toContain('加测试');
    expect(diffContext(ctx('d', 'ask'), g1).join()).toContain('已清除会话目标');
    expect(diffContext(ctx('d', 'ask'), ctx('d', 'ask')).join()).not.toContain('目标');
  });

  it('记忆：首次给出全部、变化时重给、没有了说一声，不变时不重复', () => {
    const none = ctx('d', 'ask');
    const m1 = ctx('d', 'ask', { memory: '- [a] 甲' });
    const m2 = ctx('d', 'ask', { memory: '- [b] 乙' });
    expect(diffContext(none, undefined).join()).not.toContain('记忆');
    for (const prev of [undefined, none]) {
      const first = diffContext(m1, prev).join();
      expect(first).toContain('- [a] 甲');
      expect(first).toContain('先核对');
      expect(first).toContain('以用户当前的话为准');
      expect(first).not.toContain('不再有效');
    }
    expect(diffContext(m1, m1)).toEqual([]);
    expect(diffContext(m2, m1).join()).toMatch(/之前给出的不再有效[\s\S]*- \[b\] 乙/);
    expect(diffContext(none, m1)).toEqual([expect.stringContaining('不要再依据')]);
  });

  it('较早的消息被裁掉后，留下的第一条重新给出记忆', () => {
    const c = ctx('d', 'ask', { memory: '- [a] 甲' });
    const hist = [userMsg('a', c), userMsg('b', c)];
    expect(renderReminders(hist)[1]!.content).toHaveLength(1);
    expect(JSON.stringify(renderReminders(hist.slice(1))[0]!.content[1])).toContain('- [a] 甲');
  });
});

describe('tool_search', () => {
  const reg = new ToolRegistry()
    .register(mk('generate_image', { loading: 'deferred', guide: '画图指南' }))
    .register(mk('create_deck', { loading: 'deferred', description: '制作 PPT 演示文稿' }));
  const search = createToolSearchTool(reg, () => ANTHROPIC_STYLE);
  const run = async (query: string) => {
    const out = await search.execute({ query }, {} as never);
    return out.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  };

  it('select 精确加载并附带指南', async () => {
    const text = await run('select:generate_image');
    expect(text).toContain('画图指南');
    expect(text).toContain('<loaded-tools>generate_image</loaded-tools>');
  });

  it('关键词搜索', async () => {
    expect(await run('ppt')).toContain('<loaded-tools>create_deck</loaded-tools>');
    expect(await run('不存在')).toContain('没有找到');
  });

  it('从历史推导已加载集合', () => {
    const hist: CanonicalMessage[] = [
      { id: 'a', role: 'tool', createdAt: 1, content: [{ type: 'tool_result', callId: 'x', name: 'tool_search', content: [{ type: 'text', text: 'ok <loaded-tools>create_deck,generate_image</loaded-tools>' }] }] },
    ];
    expect([...loadedDeferredTools(hist)].sort()).toEqual(['create_deck', 'generate_image']);
  });
});

describe('loop + profile', () => {
  it('按对外名调用，历史存内部名；加载后下一次请求带上 deferred 工具', async () => {
    const reg = new ToolRegistry<unknown>().register(mk('read_file')).register(mk('generate_image', { loading: 'deferred' }));
    reg.register(createToolSearchTool(reg, () => ANTHROPIC_STYLE) as Tool<unknown, unknown>);
    const requests: ChatRequest[] = [];
    const script: StreamEvent[][] = [
      [{ type: 'tool_call_start', id: 'a', name: 'Read' }, { type: 'tool_call_delta', id: 'a', argsJson: '{"file_path":"x"}' }, { type: 'done', stopReason: 'tool_use' }],
      [{ type: 'tool_call_start', id: 'b', name: 'ToolSearch' }, { type: 'tool_call_delta', id: 'b', argsJson: '{"query":"select:generate_image"}' }, { type: 'done', stopReason: 'tool_use' }],
      [{ type: 'text_delta', text: 'done' }, { type: 'done', stopReason: 'end' }],
    ];
    const provider: ModelProvider = {
      config: { id: 'f', name: 'f', protocol: 'mock', apiKey: '', enabled: true },
      listModels: async () => [],
      async *stream(req) {
        requests.push(structuredClone(req));
        for (const e of script[requests.length - 1]!) yield e;
      },
    };
    const r = await runAgent(
      {
        provider,
        tools: reg,
        permissions: { check: () => ({ verdict: 'allow', reason: '' }) },
        permissionContext: () => ({ mode: 'auto', projectRoot: null, rules: [] }),
        requestApproval: async (q) => ({ requestId: q.id, choice: 'allow_once' }),
        toolContext: (call, signal, progress) => ({
          cwd: '/', projectRoot: null, conversationId: 'c', runId: 'r', callId: call.id,
          fs: {} as GuardedFs, exec: null, signal, progress, readState: new FileReadState(), services: {},
        }),
        describeContext: () => ({ cwd: '/', projectRoot: null, resolvePath: (p) => p }),
        emit: () => undefined,
      },
      {
        conversationId: 'c',
        model: 'm',
        profile: ANTHROPIC_STYLE,
        history: [userMsg('hi', ctx('2026-12-01', 'auto'))],
        signal: new AbortController().signal,
      },
    );
    expect(r.reason).toBe('done');
    expect(r.messages[0]!.content[0]).toMatchObject({ type: 'tool_call', name: 'read_file', input: { path: 'x' } });
    expect(r.messages[1]!.content[0]).toMatchObject({ type: 'tool_result' });
    expect((r.messages[1]!.content[0] as { isError?: boolean }).isError).toBeUndefined();
    expect(requests[0]!.tools!.map((t) => t.name)).toEqual(['Read', 'ToolSearch']);
    expect(requests[2]!.tools!.map((t) => t.name)).toEqual(['Read', 'ToolSearch', 'generate_image']);
    // 发出去的历史用对外名，且第一条用户消息带 reminder
    expect(requests[1]!.messages[1]!.content[0]).toMatchObject({ name: 'Read', input: { file_path: 'x' } });
    expect(JSON.stringify(requests[0]!.messages[0])).toContain('2026-12-01');
  });
});
