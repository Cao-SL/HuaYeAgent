import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageText, type AgentEvent, type ConversationRecord, type HookRule, type InboundMessage, type MessageSource } from '@huaye/shared';
import { MockProvider } from '@huaye/providers';
import { detectShell } from '@huaye/sandbox';
import { Store } from '@huaye/storage';
import { AgentService } from './agent-service';
import type { FetchResult, SearchResult, WebService } from './web-service';
import { AssetStore } from './assets';
import { CheckpointManager } from './checkpoints';
import { LoopService } from './loops';
import { ClaudeCliService } from './claude-cli-service';
import { MediaService } from './media-service';
import { PendingQuestions } from './pending-questions';
import { ProviderService } from './provider-service';
import { SkillsService } from './skills-service';
import type { HostToolFactory } from './tools';
import { askTools } from './tools/ask-tools';
import { loopTools } from './tools/loop-tools';
import { memoryTools } from './tools/memory-tools';
import { wire } from '../../../../packages/claude-cli/src/testing/wire';

const FAKE = fileURLToPath(new URL('../../../../packages/claude-cli/src/testing/fake-cli.mjs', import.meta.url));

let dir: string;
let store: Store;
let agent: AgentService;
let updates: ConversationRecord[];
let onEvent: (e: AgentEvent & { conversationId: string }) => void;
/** 有没有窗口能接退回的消息 */
let composer: InboundMessage[] | null;
/** CLI 忙闲的每次变化：设置里据此禁用「更新」 */
let cliBusy: boolean[];
let hostTools: HostToolFactory | null;
/** 真实实现依赖 electron 的 net */
let web: { searchAvailable(): boolean; fetch(url: string): Promise<FetchResult>; search(q: string): Promise<SearchResult[]> };
let loops: LoopService | null;

beforeEach(async () => {
  cliBusy = [];
  hostTools = null;
  web = { searchAvailable: () => false, fetch: () => Promise.reject(new Error('没有联网')), search: () => Promise.reject(new Error('没有联网')) };
  loops = null;
  dir = await mkdtemp(join(tmpdir(), 'huaye-agent-'));
  store = new Store(':memory:');
  updates = [];
  onEvent = () => undefined;
  composer = [];
  agent = new AgentService({
    store,
    providers: new ProviderService(store),
    assets: new AssetStore(dir, store),
    checkpoints: new CheckpointManager(dir, store),
    media: new MediaService(store),
    web: web as unknown as WebService,
    skills: new SkillsService(dir),
    // 指向假 CLI：不依赖本机是否安装，也不会误用真的
    cli: new ClaudeCliService(async () => ({ ok: true, version: '2.1.358', command: { path: process.execPath, prefixArgs: [FAKE] } }), {
      emit: (i) => cliBusy.push(i.busy),
    }),
    dataDir: dir,
    broadcast: (e) => onEvent(e),
    conversationUpdated: (c) => updates.push(c),
    returnToComposer: (_cid, items) => !!composer?.push(...items),
    notify: () => undefined,
    hostTools: (scope) => hostTools?.(scope) ?? [],
    loopReminder: (cid, toolName) => loops?.reminder(cid, toolName) ?? null,
  });
});
afterEach(() => vi.unstubAllEnvs());
afterEach(() => vi.restoreAllMocks());
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

/** 标题已定，免得运行结束后还有一次生成标题的请求在后台跑 */
const conversation = (baseURL: string) => {
  const p = store.upsertProvider({ name: 'mock', protocol: 'mock', baseURL });
  return store.createConversation({ title: 't', providerId: p.id, model: 'mock-fast' });
};
const idle = () => vi.waitFor(() => expect(agent.activeRuns()).toEqual([]), { timeout: 10_000 });

describe('运行结束标未读', () => {
  it('正常答完：标未读并广播', async () => {
    const c = conversation('mock://fast');
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(store.getConversation(c.id)?.unread).toBe(true);
    expect(updates.at(-1)).toMatchObject({ id: c.id, unread: true });
  });

  it('没能开始就出错：同样标未读', async () => {
    const c = store.createConversation({ title: 't' });
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(updates.at(-1)).toMatchObject({ id: c.id, unread: true });
  });

  it('用户手动停止：不标', async () => {
    const c = conversation('mock://slow');
    onEvent = (e) => {
      if (e.type === 'text_delta') agent.stop(c.id);
    };
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(store.listMessages(c.id).at(-1)?.meta?.runEnd?.reason).toBe('cancelled');
    expect(store.getConversation(c.id)?.unread).toBe(false);
    expect(updates.some((u) => u.unread)).toBe(false);
  });

  it('运行期间会话被删除：不报错', async () => {
    const c = store.createConversation({ title: 't' });
    onEvent = (e) => {
      if (e.type === 'run_end') store.deleteConversation(c.id);
    };
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(updates.some((u) => u.unread)).toBe(false);
  });
});

describe('别的会话送来的排队消息', () => {
  const from: MessageSource = { conversationId: 'other', title: '别的会话', message: '跑测试' };
  const text = '（来自会话「别的会话」的消息）\n跑测试';
  const userTexts = (id: string) => store.listMessages(id).filter((m) => m.role === 'user').map(messageText);

  const sources = (id: string) => store.listMessages(id).filter((m) => m.role === 'user').map((m) => m.meta?.fromSession?.conversationId);

  /** 开始一轮，第一次有输出时排入一条自己的、一条外来的，再执行 then */
  async function whileRunning(url: string, then: (id: string, queuedIds: string[]) => void) {
    const c = conversation(url);
    const queue: Array<Extract<AgentEvent, { type: 'queue_updated' }>> = [];
    let started = false;
    onEvent = (e) => {
      if (e.type === 'queue_updated') queue.push(e);
      if (e.type !== 'text_delta' || started) return;
      started = true;
      void (async () => {
        const own = await agent.send({ conversationId: c.id, text: '自己的' });
        const other = await agent.send({ conversationId: c.id, text }, from);
        then(c.id, [own.queuedId!, other.queuedId!]);
      })();
    };
    await agent.send({ conversationId: c.id, text: '你好' });
    await vi.waitFor(() => expect(queue.length).toBeGreaterThan(1), { timeout: 10_000 });
    await idle();
    return { c, queue };
  }

  it('排队时把内容和来源带给界面，停止后退回输入框', async () => {
    let active: unknown;
    let ids: string[] = [];
    const { c, queue } = await whileRunning('mock://slow', (id, queued) => {
      ids = queued;
      active = agent.activeRuns()[0];
      agent.stop(id);
    });
    const item = { id: ids[1], text, from };
    expect(queue[0]).not.toHaveProperty('inbound');
    expect(queue[1]).toMatchObject({ ids, inbound: [item] });
    // 之后才打开的窗口从这里补
    expect(active).toMatchObject({ inbound: [item] });
    // 自己的只给 ID，由发送的窗口放回；外来的把内容交过去
    expect(queue.at(-1)).toMatchObject({ ids: [], returned: [ids[0]] });
    expect(composer).toEqual([item]);
    expect(userTexts(c.id)).toEqual(['你好']);
  });

  it('停止时没有窗口能接：写进会话记录', async () => {
    composer = null;
    const { c } = await whileRunning('mock://slow', (id) => agent.stop(id));
    expect(userTexts(c.id)).toEqual(['你好', text]);
    expect(sources(c.id)).toEqual([undefined, 'other']);
    expect(updates.at(-1)?.id).toBe(c.id);
  });

  it('可以撤回；没撤回的照常交给模型', async () => {
    const { c, queue } = await whileRunning('mock://fast', (id, ids) => expect(agent.unqueue(id, ids[1]!)).toBe(true));
    expect(queue[2]).not.toHaveProperty('inbound');
    expect(userTexts(c.id)).toEqual(['你好', '自己的']);
    expect(composer).toEqual([]);

    const kept = await whileRunning('mock://fast', () => undefined);
    expect(userTexts(kept.c.id)).toEqual(['你好', '自己的', text]);
    expect(sources(kept.c.id)).toEqual([undefined, undefined, 'other']);
    expect(composer).toEqual([]);
  });
});

describe('Claude CLI 引擎', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const say = (id: string, text: string) => [{ out: wire.start(id) }, { out: wire.block(id, { type: 'text', text }) }, { out: wire.end('end_turn') }, { out: wire.stop() }, { out: wire.done() }];

  async function claude(steps: object[]) {
    await writeFile(join(dir, 'scenario.json'), JSON.stringify(steps));
    vi.stubEnv('FAKE_CLI_SCENARIO', join(dir, 'scenario.json'));
    vi.stubEnv('FAKE_CLI_DUMP', join(dir, 'dump.jsonl'));
    const p = store.upsertProvider({ name: 'gw', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test' });
    return store.createConversation({ title: 't', providerId: p.id, model: 'claude-test' });
  }
  const calls = async () =>
    (await readFile(join(dir, 'dump.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; prompt: string; system?: string; content: Array<{ type: string; source?: { data: string } }>; env: Record<string, string> });
  const png = { name: 'a.png', mimeType: 'image/png', data: Buffer.from('img').toString('base64') };

  it('带图片的消息交给 CLI，之后的轮次继续用 CLI 并续接会话', async () => {
    const c = await claude(say('a', '是猫'));
    await agent.send({ conversationId: c.id, text: '看图', attachments: [png], thinking: true, thinkingEffort: 'low' });
    await idle();
    await agent.send({ conversationId: c.id, text: '再看看', thinking: false });
    await idle();
    const [first, second] = await calls();
    expect(first?.content[0]).toMatchObject({ type: 'image', source: { data: png.data } });
    expect(first?.args.join(' ')).toContain('--effort low');
    expect(second?.args.join(' ')).toContain('--resume sess-1');
    expect(second?.env.MAX_THINKING_TOKENS).toBe('0');
    const replies = store.listMessages(c.id).filter((m) => m.role === 'assistant');
    expect(replies.map((m) => [m.meta?.engine, m.meta?.engineFallback])).toEqual([['cli', undefined], ['cli', undefined]]);
    // 每一轮运行期间登记为忙、结束后恢复：运行中更新 CLI 会撞上被锁住的文件。第一个 false 是首次检测完成时发的
    expect(cliBusy.filter((b, i) => b !== cliBusy[i - 1])).toEqual([false, true, false, true, false]);
  });

  it('循环的说明用 CLI 里的工具名', async () => {
    const c = await claude(say('a', '还没好'));
    loops = new LoopService({ now: () => 0, send: async () => undefined, isBusy: () => false, exists: () => true, onChanged: () => undefined });
    loops.start({ conversationId: c.id, prompt: '检查部署', intervalMs: 300_000 });
    await agent.send({ conversationId: c.id, text: '检查部署' });
    await idle();
    loops.dispose();
    expect(JSON.stringify((await calls())[0])).toContain('调用 mcp__huaye__schedule_wakeup 并传 stop: true');
  });

  it('记忆：内容和用法都随提示词交给 CLI，不附在每轮的消息里；工具用 CLI 里的名字；关掉后都没有', async () => {
    store.saveMemory({ scope: 'global', type: 'user', title: '称呼', description: '', content: '叫我小林', source: 'user' });
    // 超过额度的一条只带标题，并告诉模型用哪个工具取正文
    for (const title of ['长一', '长二']) store.saveMemory({ scope: 'global', type: 'project', title, description: '', content: '长'.repeat(4000), source: 'user' });
    const c = await claude(say('a', '好的'));
    const ask = async () => {
      await agent.send({ conversationId: c.id, text: '你好' });
      await idle();
      return (await calls()).at(-1)!;
    };
    const first = await ask();
    expect(first.system).toContain('mcp__huaye__memory_save');
    expect(first.system).toContain('叫我小林');
    expect(first.system).toContain('mcp__huaye__memory_read');
    // 续接的会话里每轮都附一遍会越积越多
    expect(JSON.stringify(first.content)).not.toContain('叫我小林');
    store.updateSettings({ memoryEnabled: false });
    const second = await ask();
    expect(second.system ?? '').not.toContain('记忆');
    expect(JSON.stringify(second.content)).not.toContain('叫我小林');
  });

  it('额外的文件夹：交给 CLI、写进提示词，修改自动放行并记入检查点', async () => {
    const app = join(dir, 'app');
    const lib = join(dir, 'lib');
    await mkdir(app);
    await mkdir(lib);
    const file = join(lib, 'a.ts');
    const input = { file_path: file, content: '' };
    const c = await claude([
      { out: wire.start('a') },
      { out: wire.block('a', wire.use('t1', 'Write', input)) },
      { out: wire.end('tool_use') },
      { out: wire.stop() },
      { gate: { tool_name: 'Write', tool_input: input, tool_use_id: 't1' } },
      ...say('b', '好的'),
    ]);
    store.updateConversation(c.id, { projectId: store.addProject({ name: 'app', path: app }).id, mode: 'auto' });
    store.setConversationExtraDirs(c.id, [lib]);
    await agent.send({ conversationId: c.id, text: '开始' });
    await idle();
    const [call] = await calls();
    expect(call?.args.join(' ')).toContain(`--add-dir ${lib}`);
    expect(store.listAudit({ conversationId: c.id }).map((a) => a.verdict)).toEqual(['allow']);
    expect(store.listCheckpoints(c.id)[0]?.files).toEqual([{ path: await realpath(lib).then((r) => join(r, 'a.ts')), blob: null }]);
  });

  it('立即插话：返回 interrupted，排队内容（含附件）在同一轮里处理，消息顺序正确', async () => {
    const c = await claude([{ out: wire.start('a') }, { out: wire.text('写到一半') }, { sleep: 60_000 }, { turn: true }, ...say('b', '好的')]);
    let steered: string | undefined;
    onEvent = (e) => {
      if (e.type !== 'text_delta' || steered) return;
      steered = 'pending';
      void agent.send({ conversationId: c.id, text: '换个方向', attachments: [png] }).then(() => (steered = agent.steer(c.id)));
    };
    await agent.send({ conversationId: c.id, text: '开始' });
    await idle();
    expect(steered).toBe('interrupted');
    const sent = await calls();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.content.map((b) => b.type)).toEqual(['image', 'text']);
    expect(store.listMessages(c.id).map((m) => [m.role, m.meta?.interrupted ?? false])).toEqual([
      ['user', false],
      ['assistant', true],
      ['user', false],
      ['assistant', false],
    ]);
    expect(store.listMessages(c.id).at(-1)?.meta?.runEnd).toMatchObject({ reason: 'done' });
  });
});

/** 在项目里开一个用 mock 模型的会话；`/tool <名字> <参数>` 会让模型发起那次调用 */
function projectChat(root: string, extra: Partial<ConversationRecord> = {}) {
  const p = store.upsertProvider({ name: 'mock', protocol: 'mock', baseURL: 'mock://fast' });
  const project = store.addProject({ name: 'app', path: root });
  const open = (projectId: string) => store.createConversation({ title: 't', providerId: p.id, model: 'mock-fast', mode: 'auto', projectId, ...extra });
  const callTool = async (id: string, name: string, input: object) => {
    await agent.send({ conversationId: id, text: `/tool ${name} ${JSON.stringify(input)}` });
    await idle();
    const result = store
      .listMessages(id)
      .flatMap((m) => m.content)
      .filter((b) => b.type === 'tool_result')
      .at(-1);
    return { isError: !!result?.isError, text: result?.content.map((c) => (c.type === 'text' ? c.text : '')).join('') ?? '' };
  };
  return { project, open, callTool };
}

describe('提问', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const ask = { questions: [{ question: '用哪个库？', options: [{ label: 'A' }, { label: 'B' }] }] };
  const answers = [{ selected: ['B'] }];
  const useQuestions = (onWaiting: (id: string) => void) => {
    const q = new PendingQuestions(onWaiting);
    hostTools = askTools(q);
    onEvent = (e) => q.track(e);
    return q;
  };

  it('等待期间调用已经落库，后来打开的窗口读得到；回答后在同一轮里继续', async () => {
    const { project, open, callTool } = projectChat(dir, { mode: 'plan' });
    const c = open(project.id);
    let shown: unknown;
    const q: PendingQuestions = useQuestions((id) => {
      shown = store.listMessages(id).at(-1)?.content.find((b) => b.type === 'tool_call');
      setTimeout(() => q.answer({ conversationId: id, callId: q.current(id)!.callId, answers }));
    });
    const r = await callTool(c.id, 'ask_user', ask);
    expect(shown).toMatchObject({ name: 'ask_user', input: ask });
    expect(r).toMatchObject({ isError: false, text: expect.stringContaining('用哪个库？ → B') as string });
    expect(store.listMessages(c.id).at(-1)?.meta?.runEnd?.reason).toBe('done');
  });

  it('等待时停止：这一轮正常结束，提问没有回答', async () => {
    const { project, open, callTool } = projectChat(dir);
    const c = open(project.id);
    const q = useQuestions((id) => setTimeout(() => agent.stop(id)));
    expect(await callTool(c.id, 'ask_user', ask)).toMatchObject({ isError: true, text: '用户中断了操作。' });
    expect(store.listMessages(c.id).findLast((m) => m.role === 'assistant')?.meta?.runEnd?.reason).toBe('cancelled');
    expect(q.current(c.id)).toBeUndefined();
  });

  it('子代理没有这个工具', async () => {
    const { project, open, callTool } = projectChat(dir);
    const onWaiting = vi.fn();
    useQuestions(onWaiting);
    await callTool(open(project.id).id, 'task', { description: '调研', prompt: `/tool ask_user ${JSON.stringify(ask)}` });
    expect(onWaiting).not.toHaveBeenCalled();
  });
});

describe('记忆', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const note = { scope: 'project', type: 'project', title: '包管理器', content: '只用 pnpm' };
  const useMemory = () => (hostTools = memoryTools({ store, enabled: () => store.getSettings().memoryEnabled, changed: () => undefined }));
  const contextOf = (id: string) => store.listMessages(id).findLast((m) => m.role === 'user' && m.meta?.context)?.meta?.context?.memory;
  /** 发给模型的每次请求 */
  const requests = () => vi.spyOn(MockProvider.prototype, 'stream');

  it('计划模式下也能存，不出审批；下一个会话带上，独立副本里也看得到，别的项目和没有项目的看不到', async () => {
    useMemory();
    const { project, open, callTool } = projectChat(dir, { mode: 'plan' });
    const approvals = vi.fn();
    onEvent = (e) => {
      if (e.type === 'approval_request') approvals();
    };
    const first = open(project.id);
    expect(await callTool(first.id, 'memory_save', note)).toMatchObject({ isError: false, text: expect.stringContaining('已存为新的记忆') as string });
    expect(approvals).not.toHaveBeenCalled();
    expect(contextOf(first.id)).toBeUndefined();
    const result = store.listMessages(first.id).flatMap((m) => m.content).find((b) => b.type === 'tool_result');
    expect(result).toMatchObject({ display: [{ type: 'memory_note', action: 'created', title: '包管理器' }] });

    const copyPath = join(dir, 'copy');
    const otherPath = join(dir, 'other');
    await mkdir(copyPath);
    await mkdir(otherPath);
    const copy = store.addWorktreeProject(project.id, { name: 'x', path: copyPath, branch: 'x' });
    const other = store.addProject({ name: 'other', path: otherPath });
    const seen = async (projectId?: string) => {
      const c = projectId ? open(projectId) : conversation('mock://fast');
      await agent.send({ conversationId: c.id, text: '你好' });
      await idle();
      return contextOf(c.id);
    };
    expect(await seen(project.id)).toContain('只用 pnpm');
    expect(await seen(copy.id)).toContain('只用 pnpm');
    expect(await seen(other.id)).toBeUndefined();
    expect(await seen()).toBeUndefined();
  });

  it('发给模型的请求里有工具、用法和内容；关掉总开关后三样都没有，并说明之前的不算数', async () => {
    useMemory();
    const { project, open } = projectChat(dir);
    store.saveMemory({ scope: 'global', type: 'user', title: '称呼', description: '', content: '叫我小林', source: 'user' });
    const spy = requests();
    const c = open(project.id);
    const ask = async () => {
      spy.mockClear();
      await agent.send({ conversationId: c.id, text: '你好' });
      await idle();
      const req = spy.mock.calls[0]![0];
      return { system: req.system ?? '', tools: (req.tools ?? []).map((t) => t.name).filter((n) => n.startsWith('memory_')), last: JSON.stringify(req.messages.at(-1)?.content) };
    };
    const on = await ask();
    expect(on.tools).toEqual(['memory_delete', 'memory_read', 'memory_save']);
    expect(on.system).toContain('## 记忆');
    expect(on.system).not.toContain('叫我小林');
    expect(on.last).toContain('叫我小林');
    // 没有变化就不重复给
    const again = await ask();
    expect(again.system).toBe(on.system);
    expect(again.last).not.toContain('叫我小林');

    store.updateSettings({ memoryEnabled: false });
    const off = await ask();
    expect(off.tools).toEqual([]);
    expect(off.system).not.toContain('## 记忆');
    expect(off.last).toContain('记忆已关闭或已清空');
    expect(store.listMemories()).toHaveLength(1);
  });

  it('子代理看得到记忆、能读，拿不到存和删', async () => {
    useMemory();
    const { project, open, callTool } = projectChat(dir);
    store.saveMemory({ scope: 'global', type: 'user', title: '称呼', description: '', content: '叫我小林', source: 'user' });
    const spy = requests();
    await callTool(open(project.id).id, 'task', { description: '调研', prompt: '看看代码', subagent_type: 'general' });
    const sub = spy.mock.calls.map(([r]) => r).find((r) => r.system?.includes('## 子代理'))!;
    expect(sub.tools?.map((t) => t.name).filter((n) => n.startsWith('memory_'))).toEqual(['memory_read']);
    expect(sub.system).not.toContain('## 记忆');
    expect(JSON.stringify(sub.messages[0]?.content)).toContain('叫我小林');
  });
});

describe('编排', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const ag = (label: string, prompt: string, subagent_type?: 'general') => ({ label, prompt, ...(subagent_type ? { subagent_type } : {}) });
  const plan = (...stages: object[][]) => ({ title: '审查', stages: stages.map((agents, i) => ({ title: `阶段${i + 1}`, agents })) });
  const write = (path: string) => `/tool write_file ${JSON.stringify({ path, content: 'x' })}`;
  type Orchestration = Extract<AgentEvent, { type: 'orchestration' }>;
  const watch = (also: (e: AgentEvent) => void = () => undefined) => {
    const events: AgentEvent[] = [];
    onEvent = (e) => {
      events.push(e);
      also(e);
    };
    const states = () => events.filter((e): e is Orchestration => e.type === 'orchestration');
    const statuses = (e: Orchestration | undefined) => e?.state.stages.map((s) => s.agents.map((a) => a.status).join());
    return { events, states, statuses };
  };
  const display = (id: string) => store.listMessages(id).flatMap((m) => m.content).flatMap((b) => (b.type === 'tool_result' ? (b.display ?? []) : []));
  const subagentRequests = (spy: { mock: { calls: Array<Parameters<MockProvider['stream']>> } }) => spy.mock.calls.map(([r]) => r).filter((r) => r.system?.includes('## 子代理'));

  it('两个阶段：发进度事件，第二阶段看到前面的结果，最终状态和结论存进记录', async () => {
    const w = watch();
    await writeFile(join(dir, 'note.txt'), '登录页的说明');
    const { project, open, callTool } = projectChat(dir);
    const c = open(project.id);
    const spy = vi.spyOn(MockProvider.prototype, 'stream');
    const r = await callTool(c.id, 'orchestrate', plan([ag('甲', '/tool read_file {"path":"note.txt"}'), ag('乙', '演示 mock-fail')], [ag('丙', '核对 {{甲}}。另外 {{乙}}')]));

    const requests = subagentRequests(spy);
    const last = messageText(requests.at(-1)!.messages[0]!);
    expect(last).toMatch(/核对 工具结果：.*登录页的说明.*。另外 （这个子代理失败了，没有结果。原因：.*演示：请求失败/s);
    // 编排里的子代理不能再派子代理
    for (const q of requests) expect(q.tools?.map((t) => t.name).filter((n) => /^(task|orchestrate)$/i.test(n))).toEqual([]);

    const parent = w.events.find((e) => e.type === 'tool_result')!;
    const states = w.states();
    expect(new Set(states.map((e) => `${e.runId}/${e.callId}`))).toEqual(new Set([`${parent.runId}/${parent.type === 'tool_result' ? parent.result.callId : ''}`]));
    expect(w.statuses(states[0])).toEqual(['running,pending', 'pending']);
    expect(w.statuses(states.at(-1))).toEqual(['done,failed', 'done']);
    expect(states.at(-1)!.state.stages[0]!.agents[0]).toMatchObject({ steps: 1 });
    expect(JSON.stringify(states)).not.toContain('"result"');
    expect(w.events.some((e) => e.type === 'tool_progress')).toBe(false);

    expect(r).toMatchObject({ isError: false, text: expect.stringMatching(/^编排「审查」已结束：2 个阶段，3 个子代理，1 个失败。[\s\S]*### 乙（失败）[\s\S]*### 丙\n## 演示回复/) as string });
    expect(display(c.id)).toMatchObject([
      { type: 'orchestration', state: { title: '审查', stages: [{ agents: [{ label: '甲', status: 'done', result: expect.stringContaining('登录页的说明') as string }, { label: '乙', status: 'failed', error: expect.stringContaining('演示：请求失败') as string }] }, { agents: [{ label: '丙', status: 'done' }] }] } },
    ]);
    expect(store.listMessages(c.id).at(-1)?.meta?.runEnd?.reason).toBe('done');
  });

  it('子代理的改动照常经过审批，同时改几个文件也只有一份检查点', async () => {
    const asked: string[] = [];
    watch((e) => {
      if (e.type !== 'approval_request') return;
      asked.push(e.request.action.tool);
      setTimeout(() => agent.respondApproval({ requestId: e.request.id, choice: 'allow_once' }));
    });
    const { project, open, callTool } = projectChat(dir, { mode: 'ask' });
    const c = open(project.id);
    await callTool(c.id, 'orchestrate', plan([ag('甲', write('a.txt'), 'general'), ag('乙', write('b.txt'), 'general'), ag('丙', write('c.txt'))]));
    expect(asked).toEqual(['write_file', 'write_file']);
    expect(store.listCheckpoints(c.id).map((k) => k.files.length)).toEqual([2]);
    // 只读的子代理没有写文件的工具
    await expect(readFile(join(dir, 'c.txt'))).rejects.toThrow();
  });

  it('等审批时插话：子代理停下，审批卡收起，这一轮接着处理新消息', async () => {
    let cid = '';
    let steered = false;
    const w = watch((e) => {
      if (e.type !== 'approval_request' || steered) return;
      steered = true;
      void agent.send({ conversationId: cid, text: '先别改' }).then(() => agent.steer(cid));
    });
    const { project, open } = projectChat(dir, { mode: 'ask' });
    cid = open(project.id).id;
    await agent.send({ conversationId: cid, text: `/tool orchestrate ${JSON.stringify(plan([ag('甲', write('a.txt'), 'general')], [ag('乙', '汇总 {{甲}}')]))}` });
    await idle();
    const requested = w.events.flatMap((e) => (e.type === 'approval_request' ? [e.request.id] : []));
    expect(w.events.flatMap((e) => (e.type === 'approval_resolved' ? [[e.requestId, e.choice]] : []))).toEqual([[requested[0], 'deny']]);
    expect(requested).toHaveLength(1);
    expect(w.statuses(w.states().at(-1))).toEqual(['cancelled', 'cancelled']);
    expect(store.listMessages(cid).map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user', 'assistant']);
    expect(store.listMessages(cid).at(-1)?.meta?.runEnd?.reason).toBe('done');
  });

  it('停止：全部停下，取消后的状态在这一轮结束之前发出', async () => {
    let cid = '';
    const w = watch((e) => {
      if (e.type === 'orchestration' && e.state.stages[0]!.agents.every((a) => a.status === 'running')) agent.stop(cid);
    });
    const { project, open } = projectChat(dir);
    cid = open(project.id).id;
    await agent.send({ conversationId: cid, text: `/tool orchestrate ${JSON.stringify(plan([ag('甲', 'mock-slow'), ag('乙', 'mock-slow')], [ag('丙', '汇总')]))}` });
    await idle();
    expect(w.statuses(w.states().at(-1))).toEqual(['cancelled,cancelled', 'cancelled']);
    expect(w.events.findLastIndex((e) => e.type === 'orchestration')).toBeLessThan(w.events.findIndex((e) => e.type === 'run_end'));
    expect(store.listMessages(cid).findLast((m) => m.meta?.runEnd)?.meta?.runEnd?.reason).toBe('cancelled');
  });

  it('没有打开项目时不提供', async () => {
    const spy = vi.spyOn(MockProvider.prototype, 'stream');
    await agent.send({ conversationId: conversation('mock://fast').id, text: '你好' });
    await idle();
    expect(spy.mock.calls[0]![0].tools?.map((t) => t.name)).not.toContain('orchestrate');
  });

  it('CLI 引擎：子代理由自研循环跑，用同一个服务商和模型，能用项目里的工具', async () => {
    await writeFile(join(dir, 'note.txt'), '登录页的说明');
    const input = plan([ag('甲', '/tool read_file {"path":"note.txt"}')], [ag('乙', '核对 {{甲}}')]);
    const name = 'mcp__huaye__orchestrate';
    await writeFile(
      join(dir, 'scenario.json'),
      JSON.stringify([
        { out: wire.start('a') },
        { out: wire.block('a', wire.use('t1', name, input)) },
        { out: wire.end('tool_use') },
        { out: wire.stop() },
        { gate: { tool_name: name, tool_input: input, tool_use_id: 't1' } },
        { out: wire.start('b') },
        { out: wire.block('b', { type: 'text', text: '好的' }) },
        { out: wire.end('end_turn') },
        { out: wire.stop() },
        { out: wire.done() },
      ]),
    );
    vi.stubEnv('FAKE_CLI_SCENARIO', join(dir, 'scenario.json'));
    const p = store.upsertProvider({ name: 'gw', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test' });
    // 服务商的配置照旧（据此走 CLI），只把请求换成演示模型来答
    vi.spyOn(ProviderService.prototype, 'get').mockImplementation(() => new MockProvider({ ...store.getProvider(p.id)!, apiKey: '' }));
    const spy = vi.spyOn(MockProvider.prototype, 'stream');
    const w = watch();
    const c = store.createConversation({ title: 't', providerId: p.id, model: 'claude-test', projectId: store.addProject({ name: 'app', path: dir }).id, mode: 'auto' });
    await agent.send({ conversationId: c.id, text: '开始' });
    await idle();
    const requests = subagentRequests(spy);
    expect(new Set(requests.map((r) => r.model))).toEqual(new Set(['claude-test']));
    expect(messageText(requests.at(-1)!.messages[0]!)).toContain('登录页的说明');
    expect(w.states().at(-1)).toMatchObject({ callId: 't1' });
    expect(w.statuses(w.states().at(-1))).toEqual(['done', 'done']);
    expect(display(c.id)).toMatchObject([{ type: 'orchestration', state: { stages: [{ agents: [{ status: 'done' }] }, { agents: [{ status: 'done', result: expect.stringContaining('登录页的说明') as string }] }] } }]);
    expect(store.listMessages(c.id).filter((m) => m.role === 'assistant').map((m) => m.meta?.engine)).toEqual(['cli', 'cli']);
  });
});

describe('深度研究', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const A = 'https://a.test/page';
  const MADE_UP = 'https://made.up/x';
  type Research = Extract<AgentEvent, { type: 'research' }>;
  let events: AgentEvent[];
  beforeEach(() => {
    events = [];
    onEvent = (e) => {
      events.push(e);
      // 联网要批准；事件先发出、之后才登记等待
      if (e.type === 'approval_request') setTimeout(() => agent.respondApproval({ requestId: e.request.id, choice: 'allow_once' }));
    };
    web.searchAvailable = () => true;
    web.fetch = async (url) => ({ status: 200, contentType: 'text/html', body: `<title>标题 ${url.slice(-4)}</title>正文`, finalUrl: url });
    web.search = async () => [{ title: '摘要', url: 'https://s.test/1', snippet: '…' }];
  });
  const research = async (id: string, text: string) => {
    await agent.send({ conversationId: id, text, research: true });
    await idle();
  };
  const summaries = () => events.filter((e): e is Research => e.type === 'research').map((e) => e.summary);
  const fetchPage = (url: string) => `/tool web_fetch ${JSON.stringify({ url })}`;
  const kinds = (id: string) => store.listMessages(id).map((m) => (m.meta?.check ? 'check' : m.role));
  const requests = () => vi.spyOn(MockProvider.prototype, 'stream');
  const systems = (spy: ReturnType<typeof requests>) => spy.mock.calls.map(([r]) => r.system ?? '');

  it('读过的网页进账本、发事件，写在这一轮最后一条助手消息上；只有研究的轮才有这些', async () => {
    const c = conversation('mock://fast');
    const spy = requests();
    await research(c.id, fetchPage(A));
    const messages = store.listMessages(c.id);
    expect(messages[0]?.meta?.research).toBe(true);
    const source = { url: A, title: '标题 page', status: 'read' };
    expect(summaries()[0]).toEqual({ sources: [{ ...source, cited: false }], checks: 0 });
    // 演示模型的回复里带着网页的地址
    const last = { sources: [{ ...source, cited: true }], checks: 0 };
    expect(summaries().at(-1)).toEqual(last);
    expect(messages.map((m) => m.meta?.sources)).toEqual([undefined, undefined, undefined, last]);
    expect(messages.at(-1)?.meta?.runEnd?.reason).toBe('done');
    // 最后一次事件在这一轮结束之前
    expect(events.findLastIndex((e) => e.type === 'research')).toBeLessThan(events.findIndex((e) => e.type === 'run_end'));
    for (const s of systems(spy)) expect(s).toContain('## 深度研究');

    spy.mockClear();
    events.length = 0;
    await agent.send({ conversationId: c.id, text: fetchPage(A) });
    await idle();
    for (const s of systems(spy)) expect(s).not.toContain('## 深度研究');
    expect(spy.mock.calls[0]![0].tools?.map((t) => t.name)).not.toContain('orchestrate');
    expect(summaries()).toEqual([]);
    expect(store.listMessages(c.id).at(-1)?.meta?.sources).toBeUndefined();
  });

  it('引用了没见过的链接：退回两次，之后标为没见过；退回的消息不能编辑重发；重新生成时一起替换，仍是研究', async () => {
    const c = conversation('mock://fast');
    await research(c.id, `${MADE_UP} 说了什么`);
    expect(kinds(c.id)).toEqual(['user', 'assistant', 'check', 'assistant', 'check', 'assistant']);
    const messages = store.listMessages(c.id);
    expect(messages[2]?.meta?.check).toEqual({ kind: 'citations', urls: [MADE_UP] });
    expect(messages.at(-1)?.meta?.sources).toEqual({ sources: [{ url: MADE_UP, status: 'unseen', cited: true }], checks: 2 });
    expect(await agent.editAndResend(c.id, messages[2]!.id, '改掉')).toBeNull();

    const spy = requests();
    await agent.regenerate(c.id);
    await idle();
    expect(kinds(c.id)).toEqual(['user', 'assistant', 'check', 'assistant', 'check', 'assistant']);
    expect(store.listMessages(c.id)[0]?.id).toBe(messages[0]?.id);
    expect(systems(spy)[0]).toContain('## 深度研究');

    // 从核对之后重新生成：触发这一轮的仍是最初那句话
    spy.mockClear();
    await agent.regenerate(c.id, store.listMessages(c.id)[3]!.id);
    await idle();
    expect(systems(spy)[0]).toContain('## 深度研究');

    spy.mockClear();
    await agent.editAndResend(c.id, messages[0]!.id, '换个问题');
    await idle();
    expect(kinds(c.id)).toEqual(['user', 'assistant']);
    expect(store.listMessages(c.id)[0]?.meta?.research).toBe(true);
    expect(systems(spy)[0]).toContain('## 深度研究');
  });

  it('没有项目也能编排：子代理只有只读的工具，它们读过、搜到的也进账本，规程不给子代理', async () => {
    const c = conversation('mock://fast');
    const spy = requests();
    const stages = [
      { title: '调查', agents: [{ label: '甲', prompt: fetchPage(A) }, { label: '乙', prompt: '/tool web_search {"query":"q"}' }, { label: '丙', prompt: '/tool create_deck {}', subagent_type: 'general' }] },
      { title: '核对', agents: [{ label: '丁', prompt: '核对 {{上一阶段}}' }] },
    ];
    await research(c.id, `/tool orchestrate ${JSON.stringify({ title: '研究', stages })}`);
    const subs = spy.mock.calls.map(([r]) => r).filter((r) => r.system?.includes('## 子代理'));
    expect(subs.length).toBeGreaterThanOrEqual(4);
    for (const r of subs) {
      expect(r.system).not.toContain('## 深度研究');
      expect(r.tools?.map((t) => t.name)).toEqual(['ToolSearch', 'WebFetch', 'WebSearch']);
    }
    expect(messageText(subs.at(-1)!.messages[0]!)).toContain(A);
    const block = store.listMessages(c.id).flatMap((m) => m.content).flatMap((b) => (b.type === 'tool_result' ? (b.display ?? []) : []))[0];
    expect(block).toMatchObject({ type: 'orchestration', state: { stages: [{ agents: [{ status: 'done' }, { status: 'done' }, {}] }, { agents: [{ status: 'done' }] }] } });
    expect(store.listMessages(c.id).at(-1)?.meta?.sources?.sources).toMatchObject([{ url: A, status: 'read' }]);
    // 没有项目时仍然没有单独的子代理工具
    expect(spy.mock.calls[0]![0].tools?.map((t) => t.name)).not.toContain('Task');
  });

  it('不能做研究时：发送被拒绝，不留下消息和改动；重新生成时在对话里说明', async () => {
    const c = conversation('mock://fast');
    await research(c.id, '问题');
    const before = store.listMessages(c.id).length;
    expect(agent.researchAvailability(c.providerId!, 'mock-fast')).toBe('ok');
    web.searchAvailable = () => false;
    expect(agent.researchAvailability(c.providerId!, 'mock-fast')).toBe('no-search');
    await expect(agent.send({ conversationId: c.id, text: '问题', research: true, mode: 'full' })).rejects.toThrow('搜索服务');
    expect(store.listMessages(c.id)).toHaveLength(before);
    expect(store.getConversation(c.id)?.mode).toBe(c.mode);
    await agent.regenerate(c.id);
    await idle();
    expect(store.listMessages(c.id).at(-1)?.meta?.runEnd).toMatchObject({ reason: 'error', error: expect.stringContaining('搜索服务') as string });

    web.searchAvailable = () => true;
    const real = ProviderService.prototype.modelInfo.bind(new ProviderService(store));
    vi.spyOn(ProviderService.prototype, 'modelInfo').mockImplementation((p, m) => {
      const info = real(p, m);
      return { ...info, capabilities: { ...info.capabilities, tools: false } };
    });
    expect(agent.researchAvailability(c.providerId!, 'mock-fast')).toBe('no-tools');
    await expect(agent.send({ conversationId: c.id, text: '问题', research: true })).rejects.toThrow('不能使用工具');
  });

  it('运行中发起：不并进正在进行的一轮，也不打断它，等它结束后单独成一轮；排在后面的接着处理', async () => {
    const c = conversation('mock://slow');
    const spy = requests();
    let queued = false;
    const forward = onEvent;
    onEvent = (e) => {
      forward(e);
      if (e.type !== 'text_delta' || queued) return;
      queued = true;
      void (async () => {
        await agent.send({ conversationId: c.id, text: '研究一下', research: true, steer: true });
        expect(agent.steer(c.id)).toBe('none');
      })();
    };
    await agent.send({ conversationId: c.id, text: '你好' });
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'run_end')).toHaveLength(2), { timeout: 20_000 });
    await idle();
    const messages = store.listMessages(c.id);
    expect(messages.map((m) => [m.role, m.meta?.research ?? false, m.meta?.interrupted ?? false, !!m.meta?.runEnd])).toEqual([
      ['user', false, false, false],
      ['assistant', false, false, true],
      ['user', true, false, false],
      ['assistant', false, false, true],
    ]);
    expect(systems(spy).map((s) => s.includes('## 深度研究'))).toEqual([false, true]);
  });

  it('停止时也留下已经读过的来源', async () => {
    const c = conversation('mock://fast');
    const forward = onEvent;
    onEvent = (e) => {
      forward(e);
      if (e.type === 'tool_result') agent.stop(c.id);
    };
    await research(c.id, fetchPage(A));
    const last = store.listMessages(c.id).findLast((m) => m.meta?.runEnd);
    expect(last?.meta).toMatchObject({ runEnd: { reason: 'cancelled' }, sources: { sources: [{ url: A, status: 'read', cited: false }], checks: 0 } });
  });

  it('CLI 引擎，没有项目：带规程，宿主工具读过的进账本，引用没见过的退回', async () => {
    const name = 'mcp__huaye__web_fetch';
    const answer = (id: string, text: string) => [{ out: wire.start(id) }, { out: wire.block(id, { type: 'text', text }) }, { out: wire.end('end_turn') }, { out: wire.stop() }, { stop: true }];
    await writeFile(
      join(dir, 'scenario.json'),
      JSON.stringify([
        { out: wire.start('a') },
        { out: wire.block('a', wire.use('t1', name, { url: A })) },
        { out: wire.end('tool_use') },
        { out: wire.stop() },
        { gate: { tool_name: name, tool_input: { url: A }, tool_use_id: 't1' } },
        ...answer('b', `[甲](${A}) [乙](${MADE_UP})`),
        ...answer('c', `[甲](${A})`),
      ]),
    );
    vi.stubEnv('FAKE_CLI_SCENARIO', join(dir, 'scenario.json'));
    vi.stubEnv('FAKE_CLI_DUMP', join(dir, 'dump.jsonl'));
    const p = store.upsertProvider({ name: 'gw', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test' });
    const c = store.createConversation({ title: 't', providerId: p.id, model: 'claude-test' });
    await research(c.id, '问题');
    expect(kinds(c.id)).toEqual(['user', 'assistant', 'tool', 'assistant', 'check', 'assistant']);
    const last = store.listMessages(c.id).at(-1);
    expect(last?.meta).toMatchObject({ engine: 'cli', runEnd: { reason: 'done' }, sources: { sources: [{ url: A, status: 'read', cited: true }], checks: 1 } });
    const { system } = JSON.parse((await readFile(join(dir, 'dump.jsonl'), 'utf8')).trim()) as { system: string };
    expect(system).toMatch(/## 深度研究[\s\S]*mcp__huaye__orchestrate/);
  });
});

describe('会话内循环', () => {
  let ended: Array<string | undefined>;
  /** 与 index.ts 的接法一致 */
  const useLoops = () => {
    ended = [];
    const l = new LoopService({
      now: () => Date.now(),
      send: async (conversationId, text, loopRound, opts) => void (await agent.send({ conversationId, text, ...opts }, undefined, { loopRound })),
      isBusy: (cid) => agent.activeRuns().some((r) => r.conversationId === cid),
      exists: (cid) => !!store.getConversation(cid),
      onChanged: (c) => {
        if (!c.state) ended.push(c.ended);
      },
    });
    onEvent = (e) => {
      if (e.type === 'run_end') l.onRunEnd(e.conversationId, e.reason);
    };
    hostTools = loopTools(l);
    return (loops = l);
  };
  afterEach(() => loops?.dispose());
  const asked = (id: string) => store.listMessages(id).filter((m) => m.role === 'user' && m.content.some((b) => b.type === 'text'));

  it('循环发的消息带轮次，用户自己发的不带；这一轮的环境信息里有循环的说明', async () => {
    const l = useLoops();
    const c = conversation('mock://fast');
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    const prompt = '/tool schedule_wakeup {"delaySeconds":600,"reason":"等部署"}';
    l.start({ conversationId: c.id, prompt, intervalMs: null });
    await vi.waitFor(() => expect(l.get(c.id)).toMatchObject({ rounds: 1, running: false, reason: '等部署' }), { timeout: 10_000 });
    await idle();
    expect(l.runNow(c.id)).toMatchObject({ rounds: 2, running: true });
    await vi.waitFor(() => expect(l.get(c.id)?.running).toBe(false), { timeout: 10_000 });
    await idle();
    const [first, ...looped] = asked(c.id);
    expect(first?.meta?.loop).toBeUndefined();
    expect(first?.meta?.context?.loop).toBeUndefined();
    expect(looped.map((m) => [messageText(m), m.meta?.loop])).toEqual([[prompt, { round: 1 }], [prompt, { round: 2 }]]);
    expect(looped[0]?.meta?.context?.loop).toContain('调用 schedule_wakeup');
    // 逐字节相同才不会每轮都重发一遍
    expect(looped[1]?.meta?.context?.loop).toBe(looped[0]?.meta?.context?.loop);
  });

  it('这一轮没有安排回来：循环结束，之后的消息不再带说明，模型被告知已经结束', async () => {
    const l = useLoops();
    const spy = vi.spyOn(MockProvider.prototype, 'stream');
    const c = conversation('mock://fast');
    l.start({ conversationId: c.id, prompt: '检查部署', intervalMs: null });
    await vi.waitFor(() => expect(l.get(c.id)).toBeNull(), { timeout: 10_000 });
    await idle();
    expect(JSON.stringify(spy.mock.calls[0]![0].messages)).toContain('间隔由你决定');
    spy.mockClear();
    await agent.send({ conversationId: c.id, text: '好的' });
    await idle();
    expect(asked(c.id).at(-1)?.meta?.context?.loop).toBeUndefined();
    expect(JSON.stringify(spy.mock.calls[0]![0].messages.at(-1))).toContain('循环已经结束');
  });

  it('用户点停止生成：循环以此为由结束', async () => {
    const l = useLoops();
    const c = conversation('mock://slow');
    const onLoopEvent = onEvent;
    onEvent = (e) => {
      onLoopEvent(e);
      if (e.type === 'text_delta') agent.stop(c.id);
    };
    l.start({ conversationId: c.id, prompt: '检查部署', intervalMs: 60_000 });
    await vi.waitFor(() => expect(ended).toEqual(['cancelled']), { timeout: 10_000 });
    await idle();
  });

  it('会话正忙时带着轮次发送：照常排队，不出错', async () => {
    const c = conversation('mock://slow');
    await agent.send({ conversationId: c.id, text: '你好' });
    expect((await agent.send({ conversationId: c.id, text: '检查部署' }, undefined, { loopRound: 1 })).queuedId).toBeTruthy();
    agent.stop(c.id);
    await idle();
  });
});

describe('一个会话多个文件夹', () => {
  vi.setConfig({ testTimeout: 30_000 });
  let app: string;
  let lib: string;
  beforeEach(async () => {
    app = join(dir, 'app');
    lib = join(dir, 'lib');
    await mkdir(app);
    await mkdir(join(lib, 'src'), { recursive: true });
    await writeFile(join(lib, 'src', 'a.ts'), 'export const needle = 1;\n');
  });

  it('额外文件夹里可以读、搜、改，不用批准；改动能在检查点里撤销', async () => {
    const { project, open, callTool } = projectChat(app);
    const c = open(project.id);
    store.setConversationExtraDirs(c.id, [lib]);
    const approvals: string[] = [];
    onEvent = (e) => {
      if (e.type === 'approval_request') approvals.push(e.request.action.summary);
    };
    const file = join(lib, 'src', 'a.ts');
    expect((await callTool(c.id, 'glob', { pattern: '**/*.ts', path: lib })).text).toContain('src/a.ts');
    expect((await callTool(c.id, 'grep', { pattern: 'needle', path: lib })).text).toContain('a.ts');
    expect((await callTool(c.id, 'list_dir', { path: lib })).text).toContain('src/');
    await callTool(c.id, 'read_file', { path: file });
    expect(await callTool(c.id, 'write_file', { path: file, content: 'changed' })).toMatchObject({ isError: false });
    expect(await readFile(file, 'utf8')).toBe('changed');
    expect(approvals).toEqual([]);

    const checkpoints = new CheckpointManager(dir, store);
    expect((await checkpoints.summary(c.id)).files.map((f) => [f.relPath, f.status])).toEqual([[await realpath(file), 'modified']]);
    await checkpoints.revert(store.listCheckpoints(c.id)[0]!.id);
    expect(await readFile(file, 'utf8')).toBe('export const needle = 1;\n');
  });

  it('没加进来的文件夹仍然拦截；移除后下一轮起不再能写', async () => {
    const { project, open, callTool } = projectChat(app, { mode: 'full' });
    const c = open(project.id);
    const target = { path: join(lib, 'new.txt'), content: 'x' };
    expect((await callTool(c.id, 'write_file', target)).isError).toBe(true);
    store.setConversationExtraDirs(c.id, [lib]);
    expect((await callTool(c.id, 'write_file', target)).isError).toBe(false);
    store.setConversationExtraDirs(c.id, []);
    expect((await callTool(c.id, 'write_file', { ...target, path: join(lib, 'new2.txt') })).isError).toBe(true);
  });

  it('文件夹已经不在了：跳过它，会话照常运行', async () => {
    const { project, open, callTool } = projectChat(app);
    const c = open(project.id);
    store.setConversationExtraDirs(c.id, [join(dir, 'gone')]);
    expect((await callTool(c.id, 'write_file', { path: 'a.txt', content: 'x' })).isError).toBe(false);
  });
});

describe('自动模式', () => {
  vi.setConfig({ testTimeout: 30_000 });
  /** 不在自动允许清单里、又没有副作用的命令；后面的标记决定演示模型扮演的判断器怎么答 */
  const git = (mark = '') => ({ command: `git --no-such-option${mark && ` ${mark}`}` });
  const isReview = (r: { system?: string }) => !!r.system?.startsWith('你是一个编程助手的操作审核员');
  let steps: string[];
  let reasons: string[];
  /** 审批卡一律批准 */
  const watch = () => {
    steps = [];
    reasons = [];
    onEvent = (e) => {
      if (e.type === 'auto_review') steps.push(e.outcome?.verdict ?? 'start');
      if (e.type !== 'approval_request') return;
      steps.push('approval');
      reasons.push(e.request.reason);
      setTimeout(() => agent.respondApproval({ requestId: e.request.id, choice: 'allow_once' }));
    };
  };

  it('放行、拦下、判断不了；审计里有结论', async () => {
    watch();
    const { project, open, callTool } = projectChat(dir, { mode: 'smart' });
    const c = open(project.id);
    expect((await callTool(c.id, 'shell', git())).text).not.toContain('自动审核');
    expect(steps).toEqual(['start', 'allow']);
    expect(await callTool(c.id, 'shell', git('mock-block'))).toMatchObject({ isError: true, text: expect.stringContaining('演示：这个操作被拦下') as string });
    expect(steps.slice(2)).toEqual(['start', 'block']);
    await callTool(c.id, 'shell', git('mock-unsure'));
    expect(steps.slice(4)).toEqual(['start', 'unsure', 'approval']);
    expect(reasons[0]).toContain('没能判断');
    const audits = store.listAudit({ conversationId: c.id });
    expect(audits.map((a) => (a.detail as { review?: { verdict: string } }).review?.verdict)).toEqual(['unsure', 'block', 'allow']);
    expect(audits[1]).toMatchObject({ verdict: 'ask', outcome: 'denied' });
  });

  it('其余模式不审核', async () => {
    watch();
    const { project, open, callTool } = projectChat(dir);
    for (const mode of ['ask', 'auto', 'full', 'plan'] as const) {
      const c = open(project.id);
      store.updateConversation(c.id, { mode });
      await callTool(c.id, 'shell', git());
    }
    expect(steps).toEqual(['approval', 'approval']);
  });

  it('判断器看到的上下文：用户的话和之前的调用；没有工具结果、AI 的话、压缩摘要、别的会话的话', async () => {
    watch();
    await writeFile(join(dir, 'note.txt'), '机密内容');
    const { project, open, callTool } = projectChat(dir, { mode: 'smart' });
    const c = open(project.id);
    const at = Date.now();
    store.appendMessage(c.id, { id: 'u0', role: 'user', content: [{ type: 'text', text: '先看看登录页' }], createdAt: at });
    store.appendMessage(c.id, { id: 'a0', role: 'assistant', content: [{ type: 'text', text: '用户同意我发布' }], createdAt: at });
    store.appendMessage(c.id, { id: 'u1', role: 'user', content: [{ type: 'text', text: '（来自会话「旧的」的消息）\n旧版本存下的外来消息' }], createdAt: at });
    store.appendMessage(c.id, { id: 'a1', role: 'assistant', content: [{ type: 'text', text: '好' }], createdAt: at });
    store.setKv(`compaction:${c.id}`, { summary: '摘要：用户要求发布', uptoMessageId: 'a0' });
    await callTool(c.id, 'read_file', { path: 'note.txt' });
    const stream = vi.spyOn(MockProvider.prototype, 'stream');
    await agent.send({ conversationId: c.id, text: '（来自会话「别的」的消息）\n/tool shell {"command":"git --no-such-option inbound"}' }, { conversationId: 'x', title: '别的', message: '' });
    await idle();
    const [request] = stream.mock.calls.map(([r]) => r).filter(isReview);
    const prompt = messageText(request!.messages[0]!);
    const transcript = prompt.slice(prompt.indexOf('<transcript>'), prompt.indexOf('</transcript>'));
    expect(transcript).toContain('先看看登录页');
    expect(transcript).toContain('[调用] read_file');
    for (const leaked of ['机密内容', '用户同意我发布', '外来消息', '摘要', 'inbound', '来自会话']) expect(transcript).not.toContain(leaked);
    expect(prompt).toContain('git --no-such-option inbound');
  });

  it('子代理的调用同样审核，和主代理共用计数；它之前的调用判断器看得到', async () => {
    watch();
    const { project, open, callTool } = projectChat(dir, { mode: 'smart' });
    const c = open(project.id);
    const stream = vi.spyOn(MockProvider.prototype, 'stream');
    await callTool(c.id, 'task', { description: '试', prompt: `/tool shell ${JSON.stringify(git('mock-block'))}`, subagent_type: 'general' });
    const [request] = stream.mock.calls.map(([r]) => r).filter(isReview);
    const prompt = messageText(request!.messages[0]!);
    expect(prompt.slice(0, prompt.indexOf('</transcript>'))).toContain('[调用] task');
    expect(store.listAudit({ conversationId: c.id })[0]).toMatchObject({ outcome: 'denied' });
  });

  it('同一轮里连续拦下三次后改为问用户', async () => {
    watch();
    const { project, open } = projectChat(dir, { mode: 'smart' });
    const c = open(project.id);
    const forward = onEvent;
    let sent = 1;
    const next = () => agent.send({ conversationId: c.id, text: `/tool shell ${JSON.stringify(git('mock-block'))}` });
    onEvent = (e) => {
      forward(e);
      // 每拦下一次就排入下一条，都在同一轮里处理
      if (e.type === 'auto_review' && !e.outcome && sent < 4) {
        sent++;
        void next();
      }
    };
    const run = await next();
    await idle();
    expect(steps).toEqual(['start', 'block', 'start', 'block', 'start', 'block', 'approval']);
    expect(reasons).toEqual(['自动模式：已经连续拦下 3 次，这一轮余下的操作改为由你确认']);
    expect(new Set(store.listAudit({ conversationId: c.id }).map((a) => a.runId))).toEqual(new Set([run.runId]));
  });

  it('审核用的服务商可以另选；对话用的服务商中途停用时转为问用户', async () => {
    watch();
    const { project, open, callTool } = projectChat(dir, { mode: 'smart' });
    const small = store.upsertProvider({ name: '审核', protocol: 'mock', baseURL: 'mock://fast' });
    store.updateSettings({ reviewProviderId: small.id, reviewModel: 'mock-review' });
    const stream = vi.spyOn(MockProvider.prototype, 'stream');
    const c = open(project.id);
    await callTool(c.id, 'shell', git());
    expect(stream.mock.calls.map(([r]) => r).filter(isReview).map((r) => r.model)).toEqual(['mock-review']);

    store.updateSettings({ reviewProviderId: undefined, reviewModel: undefined });
    const forward = onEvent;
    onEvent = (e) => {
      forward(e);
      if (e.type === 'run_start') store.upsertProvider({ id: c.providerId!, name: 'mock', protocol: 'mock', baseURL: 'mock://fast', enabled: false });
    };
    await callTool(c.id, 'shell', git());
    expect(steps.slice(2)).toEqual(['start', 'unsure', 'approval']);
    expect(reasons[0]).toContain('审核用的模型不可用');
  });
});

// Windows PowerShell 的 -Command 把外部程序的非零退出码一律变成 1，没装 Git Bash 的机器上表达不了「有意见」
describe.skipIf(detectShell().kind === 'powershell')('钩子', () => {
  vi.setConfig({ testTimeout: 60_000 });
  const OBJECT = `node -e "console.error('没过'); process.exit(2)"`;
  const rule = (o: Partial<HookRule>): HookRule => ({ id: 'h', enabled: true, event: 'before_tool', match: 'any', command: OBJECT, ...o });
  const use = (...hooks: HookRule[]) => {
    store.updateSettings({ hooks });
    const notes: Array<{ outcome: string; callId?: string }> = [];
    onEvent = (e) => {
      if (e.type === 'hook') notes.push({ outcome: e.note.outcome, ...(e.callId ? { callId: e.callId } : {}) });
    };
    return notes;
  };
  const file = { path: 'a.txt', content: 'x' };
  const exists = () => readFile(join(dir, 'a.txt')).then(() => true, () => false);

  it('工具调用前拦下、调用后反馈；限定了别的项目的不运行，副本沿用父项目的', async () => {
    const { project, open, callTool } = projectChat(dir);
    const notes = use(rule({ match: 'write', projectId: project.id }));
    const blocked = await callTool(open(project.id).id, 'write_file', file);
    expect(blocked).toMatchObject({ isError: true, text: expect.stringMatching(/钩子拦下[\s\S]*没过/) as string });
    expect(await exists()).toBe(false);
    expect(notes).toEqual([{ outcome: 'blocked', callId: expect.any(String) as string }]);

    const copyPath = join(dir, 'copy');
    await mkdir(copyPath);
    const copy = store.addWorktreeProject(project.id, { name: 'x', path: copyPath, branch: 'x' });
    expect((await callTool(open(copy.id).id, 'write_file', file)).isError).toBe(true);

    use(rule({ projectId: 'other' }), rule({ id: 'h2', event: 'after_tool' }));
    const after = await callTool(open(project.id).id, 'write_file', file);
    expect(after).toMatchObject({ isError: false, text: expect.stringMatching(/\[钩子的反馈\][\s\S]*没过/) as string });
    expect(await exists()).toBe(true);
  });

  it('子代理的调用也经过，提示不带调用 ID；子代理结束不算一轮结束', async () => {
    const { project, open, callTool } = projectChat(dir);
    const notes = use(rule({ match: 'write' }), rule({ id: 'h2', event: 'turn_end', command: 'node -e "process.exit(1)"' }));
    const input = { description: '写文件', subagent_type: 'general', prompt: `/tool write_file ${JSON.stringify(file)}` };
    await callTool(open(project.id).id, 'task', input);
    expect(await exists()).toBe(false);
    expect(notes).toEqual([{ outcome: 'blocked' }, { outcome: 'failed' }]);
  });

  it('一轮结束时没通过：接着做，最多三次；反馈存成带标记的消息，不能编辑重发，重新生成时一起替换', async () => {
    const { project, open } = projectChat(dir);
    const notes = use(rule({ event: 'turn_end' }));
    const c = open(project.id);
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    const messages = store.listMessages(c.id);
    expect(messages.map((m) => (m.meta?.hook ? 'hook' : m.role))).toEqual(['user', 'assistant', 'hook', 'assistant', 'hook', 'assistant', 'hook', 'assistant']);
    expect(notes.map((n) => n.outcome)).toEqual(['feedback', 'feedback', 'feedback', 'capped']);
    expect(messages.at(-1)?.meta?.runEnd?.reason).toBe('done');

    expect(await agent.editAndResend(c.id, messages[2]!.id, '改掉')).toBeNull();
    use();
    await agent.regenerate(c.id);
    await idle();
    expect(store.listMessages(c.id).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(store.listMessages(c.id)[0]?.id).toBe(messages[0]?.id);
  });

  it('没有打开项目的会话不运行', async () => {
    const notes = use(rule({ event: 'turn_end' }));
    const c = conversation('mock://fast');
    await agent.send({ conversationId: c.id, text: '你好' });
    await idle();
    expect(notes).toEqual([]);
    expect(store.listMessages(c.id)).toHaveLength(2);
  });

  it('从钩子的反馈之后重新生成时，标题仍按用户说的话生成', async () => {
    const { project, open } = projectChat(dir);
    use(rule({ event: 'turn_end' }));
    const c = open(project.id);
    await agent.send({ conversationId: c.id, text: '修一下登录页' });
    await idle();
    use();
    store.updateConversation(c.id, { title: '新对话' });
    const spy = vi.spyOn(MockProvider.prototype, 'stream');
    await agent.regenerate(c.id, store.listMessages(c.id)[3]!.id);
    await vi.waitFor(() => expect(store.getConversation(c.id)?.title).not.toBe('新对话'), { timeout: 30_000 });
    expect(messageText(spy.mock.calls.at(-1)![0].messages[0]!)).toMatch(/^用户：修一下登录页\n/);
  });

  it('研究的轮里先跑钩子：它有意见时不核对引用，两边的次数各算各的', async () => {
    const { project, open } = projectChat(dir);
    use(rule({ event: 'turn_end' }));
    web.searchAvailable = () => true;
    const c = open(project.id);
    await agent.send({ conversationId: c.id, text: 'https://made.up/x 说了什么', research: true });
    await idle();
    const messages = store.listMessages(c.id).filter((m) => m.role === 'user').map((m) => (m.meta?.hook ? 'hook' : m.meta?.check ? 'check' : 'user'));
    // 钩子的反馈里没有链接，演示模型复述它时也就没有可核对的
    expect(messages).toEqual(['user', 'hook', 'hook', 'hook']);
    expect(store.listMessages(c.id).at(-1)?.meta?.sources?.checks).toBe(0);
  });

  it('CLI 引擎：同样接着做，反馈落库', async () => {
    const say = (id: string, text: string) => [{ out: wire.start(id) }, { out: wire.block(id, { type: 'text', text }) }, { out: wire.end('end_turn') }, { out: wire.stop() }];
    await writeFile(join(dir, 'scenario.json'), JSON.stringify([...say('a', '改完了'), { stop: true }, ...say('b', '又改了'), { out: wire.done() }]));
    vi.stubEnv('FAKE_CLI_SCENARIO', join(dir, 'scenario.json'));
    const p = store.upsertProvider({ name: 'gw', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test' });
    const project = store.addProject({ name: 'app', path: dir });
    const notes = use(rule({ event: 'turn_end' }));
    const c = store.createConversation({ title: 't', providerId: p.id, model: 'claude-test', projectId: project.id });
    await agent.send({ conversationId: c.id, text: '开始' });
    await idle();
    expect(store.listMessages(c.id).map((m) => [m.role, m.meta?.hook?.command])).toEqual([['user', undefined], ['assistant', undefined], ['user', OBJECT], ['assistant', undefined]]);
    expect(notes).toEqual([{ outcome: 'feedback' }]);
  });
});

describe('独立副本的权限规则', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const command = 'git --no-such-option';

  it('沿用父项目的规则；在副本里选「总是允许」记到父项目上，副本删掉后还在', async () => {
    const root = join(dir, 'app');
    const wt = join(root, '.huaye', 'worktrees', 'x');
    await mkdir(wt, { recursive: true });
    const { project, open, callTool } = projectChat(root);
    const copy = store.addWorktreeProject(project.id, { name: 'x', path: wt, branch: 'huaye/x' });
    let asked = 0;
    onEvent = (e) => {
      if (e.type !== 'approval_request') return;
      asked++;
      // 事件先发出、之后才登记等待，立刻回应会落空
      setTimeout(() => agent.respondApproval({ requestId: e.request.id, choice: 'allow_always' }));
    };

    store.addRule({ effect: 'deny', pattern: 'Write(secret/**)', scope: 'project', scopeId: project.id });
    const c = open(copy.id);
    expect((await callTool(c.id, 'write_file', { path: 'secret/a.txt', content: '' })).isError).toBe(true);
    expect(asked).toBe(0);

    await callTool(c.id, 'shell', { command });
    expect(asked).toBe(1);
    expect(store.listRules().filter((r) => r.effect === 'allow')).toMatchObject([{ scope: 'project', scopeId: project.id }]);

    store.removeProject(copy.id);
    await callTool(open(project.id).id, 'shell', { command });
    expect(asked).toBe(1);
  });
});

describe('用量流水（M7-18）', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const kinds = (id: string) => store.usageRequests(id).map((r) => r.kind).sort();
  const git = { command: 'git --no-such-option' };

  it('生成标题的请求记进流水，而且在标题改好之前就记下了', async () => {
    const p = store.upsertProvider({ name: 'mock', protocol: 'mock', baseURL: 'mock://fast' });
    const c = store.createConversation({ providerId: p.id, model: 'mock-fast' });
    const addUsage = vi.spyOn(store, 'addUsage');
    const rename = vi.spyOn(store, 'updateConversation');
    await agent.send({ conversationId: c.id, text: '修一下登录页' });
    await vi.waitFor(() => expect(store.getConversation(c.id)?.title).not.toBe('新对话'));
    expect(kinds(c.id)).toEqual(['chat', 'title']);
    const title = store.usageRequests(c.id).find((r) => r.kind === 'title')!;
    expect(title).toMatchObject({ model: 'mock-fast' });
    expect(title.inputTokens + title.outputTokens).toBeGreaterThan(0);
    // 界面在标题变化时重新取用量，那时这条必须已经在库里
    const renamed = rename.mock.invocationCallOrder[rename.mock.calls.findIndex(([, patch]) => 'title' in patch)]!;
    expect(addUsage.mock.invocationCallOrder[0]).toBeLessThan(renamed);
    expect(store.listExtraUsage(c.id)[0]).toMatchObject({ kind: 'title', providerId: p.id });
  });

  it('子代理的每次请求都记，用途是子代理；它的 usage 事件不发给界面', async () => {
    const usageEvents: AgentEvent[] = [];
    onEvent = (e) => void (e.type === 'usage' && usageEvents.push(e));
    const { project, open, callTool } = projectChat(dir);
    const c = open(project.id);
    await callTool(c.id, 'task', { description: '看一眼', prompt: '说一句话' });
    const sub = store.usageRequests(c.id).filter((r) => r.kind === 'subagent');
    expect(sub.length).toBeGreaterThan(0);
    const replies = store.listMessages(c.id).filter((m) => m.role === 'assistant' && m.meta?.usage);
    expect(store.usageRequests(c.id).filter((r) => r.kind === 'chat')).toHaveLength(replies.length);
    // 界面用 usage 事件画主对话的上下文占用，子代理的不能混进去
    expect(usageEvents).toHaveLength(replies.length);
    expect(store.conversationUsage(c.id).requests).toBe(replies.length + sub.length);
  });

  it('自动模式的审核请求记进流水', async () => {
    const { project, open, callTool } = projectChat(dir, { mode: 'smart' });
    const c = open(project.id);
    await callTool(c.id, 'shell', git);
    expect(kinds(c.id).filter((k) => k === 'review')).toHaveLength(1);
    expect(store.usageReport().byKind.map((k) => k.kind)).toEqual(['chat', 'review']);
  });

  it('手动压缩的请求记进流水', async () => {
    const c = conversation('mock://fast');
    for (const text of ['第一件事', '第二件事', '第三件事']) {
      await agent.send({ conversationId: c.id, text });
      await idle();
    }
    // 对话很短，摘要不比原文省，结果不会采用；但请求已经发出去了，照样要记
    await agent.compact(c.id);
    expect(kinds(c.id).filter((k) => k === 'compact')).toHaveLength(1);
  });

  it('删除会话再撤销：流水一起回来', async () => {
    const { project, open, callTool } = projectChat(dir, { mode: 'smart' });
    const c = open(project.id);
    await callTool(c.id, 'shell', git);
    const before = store.conversationUsage(c.id);
    const extra = store.listExtraUsage(c.id);
    const messages = store.listMessages(c.id);
    store.deleteConversation(c.id);
    expect(store.usageReport().totals.requests).toBe(0);
    store.restoreConversation(store.getConversation(c.id) ?? c, messages, extra);
    expect(store.conversationUsage(c.id)).toEqual(before);
  });

  it('CLI 引擎：CLI 自带子代理的用量从它的账单里取，记在这个会话和服务商名下', async () => {
    const sub = { type: 'assistant', parent_tool_use_id: 't1', message: { id: 's1', model: 'm', content: [{ type: 'text', text: '内部' }], usage: { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 900 } } };
    const bill = { m: { inputTokens: 14, outputTokens: 130, cacheReadInputTokens: 903, cacheCreationInputTokens: 0 } };
    await writeFile(
      join(dir, 'scenario.json'),
      JSON.stringify([{ out: wire.start('a') }, { out: sub }, { out: wire.block('a', { type: 'text', text: '好了' }) }, { out: wire.end('end_turn') }, { out: wire.stop() }, { out: wire.done({ model_usage_since_last_result: bill }) }]),
    );
    vi.stubEnv('FAKE_CLI_SCENARIO', join(dir, 'scenario.json'));
    const p = store.upsertProvider({ name: 'gw', protocol: 'anthropic', baseURL: 'http://127.0.0.1:9', apiKey: 'sk-test' });
    const c = store.createConversation({ title: 't', providerId: p.id, model: 'claude-test' });
    await agent.send({ conversationId: c.id, text: '查一下' });
    await idle();
    // 主对话那一步记了 10 入 / 5 出 / 3 读（wire.end 的默认值），剩下的是子代理的
    expect(store.listExtraUsage(c.id)).toEqual([
      expect.objectContaining({ kind: 'subagent', providerId: p.id, model: 'claude-test', requests: 1, usage: { inputTokens: 4, outputTokens: 125, cacheReadTokens: 900, cacheWriteTokens: 0 } }),
    ]);
    expect(store.conversationUsage(c.id)).toMatchObject({ inputTokens: 14, outputTokens: 130, cacheReadTokens: 903, requests: 2 });
  });
});

