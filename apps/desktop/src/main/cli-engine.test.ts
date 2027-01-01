import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as realSleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrchestrateTool, defineTool, FileReadState, hookBlockText, hookFeedbackText, hookTurnEndMessage, StepInterrupter, ToolRegistry, type AgentDeps, type AskReviewer, type BeforeEnd, type OrchestrateHost, type ReviewOutcome, type Tool, type ToolHooks } from '@huaye/agent-core';
import { createPermissionChecker } from '@huaye/permissions';
import { createGuardedFs } from '@huaye/sandbox';
import type { AgentEvent, ApprovalResponse, CanonicalMessage, PermissionMode, ToolResultBlock } from '@huaye/shared';
import { Store } from '@huaye/storage';
import { createBuiltinTools, type ToolServices } from '@huaye/tools';
import { buildCliSystemPrompt, hasUnsupportedAttachments, runCliTurn, withTurnContext } from './cli-engine';
import { wire } from '../../../../packages/claude-cli/src/testing/wire';
import { hostTools, startHostTools } from './cli-host-tools';
import { LoopService } from './loops';
import { PendingQuestions } from './pending-questions';
import { askTools } from './tools/ask-tools';
import { memoryTools } from './tools/memory-tools';
import { chapterTools } from './tools/chapter-tools';
import { loopTools } from './tools/loop-tools';
import { visualTools } from './tools/visual-tools';

const FAKE = fileURLToPath(new URL('../../../../packages/claude-cli/src/testing/fake-cli.mjs', import.meta.url));
const user = (id: string, text: string): CanonicalMessage => ({ id, role: 'user', content: [{ type: 'text', text }], createdAt: 0 });

// 每个用例都要启动真实的 Node 进程，机器忙时默认的 5 秒不够
vi.setConfig({ testTimeout: 20_000 });

let dir: string;
let project: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'huaye-engine-'));
  project = join(dir, 'app');
  await mkdir(project);
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

const done = [{ out: wire.block('end', { type: 'text', text: '完成' }) }, { out: wire.done() }];
const call = (id: string, name: string, input: object) => [
  { out: wire.start(`m-${id}`) },
  { out: wire.block(`m-${id}`, wire.use(id, name, input)) },
  { out: wire.end('tool_use') },
  { out: wire.stop() },
  { gate: { tool_name: name, tool_input: input, tool_use_id: id } },
];

const pictureRuns = vi.fn();
const picture = defineTool<{ prompt: string }, ToolServices>({
  name: 'generate_image',
  title: '生成图片',
  description: '生成图片',
  inputSchema: z.object({ prompt: z.string() }),
  kind: 'generate',
  describe: (i) => ({ tool: 'generate_image', kind: 'generate', summary: `生成图片：${i.prompt}` }),
  execute: async (i, ctx) => {
    pictureRuns(i);
    ctx.progress('正在生成');
    return { content: [{ type: 'text', text: '已生成' }], display: [{ type: 'media_output', kind: 'image', assetId: 'a1', mimeType: 'image/png' }] };
  },
});

const blocks: NonNullable<ToolResultBlock['display']> = [
  { type: 'media_output', kind: 'video', assetId: 'v1', mimeType: 'video/mp4' },
  { type: 'deck', deckId: 'd1', title: '汇报' },
  { type: 'review', findings: [{ id: 'f1', file: 'a.ts', line: 3, severity: 'high', title: '空指针', detail: '说明' }] },
  { type: 'task_suggestion', title: '补测试', prompt: '给 a.ts 补测试' },
];
const report = defineTool<Record<string, never>, ToolServices>({
  name: 'report_blocks',
  title: '展示',
  description: '展示',
  inputSchema: z.object({}),
  kind: 'meta',
  describe: () => ({ tool: 'report_blocks', kind: 'meta', summary: '展示' }),
  execute: async () => ({ content: [{ type: 'text', text: '已展示' }], display: blocks }),
});

const slowStopped = vi.fn();
/** 只有收到取消信号才会结束 */
const slowPicture = defineTool<{ prompt: string }, ToolServices>({
  name: 'slow_picture',
  title: '慢图片',
  description: '慢',
  inputSchema: z.object({ prompt: z.string() }),
  kind: 'generate',
  describe: () => ({ tool: 'slow_picture', kind: 'generate', summary: '慢' }),
  execute: async (_i, ctx) => {
    ctx.progress('正在生成');
    await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r(), { once: true }));
    slowStopped();
    return { content: [{ type: 'text', text: '已停' }], isError: true };
  },
});

async function turn(steps: object[], o: { mode?: PermissionMode; answer?: ApprovalResponse['choice']; stopOnApproval?: AbortController; steerOnApproval?: boolean; steerOnProgress?: boolean; projectRoot?: string | null; questions?: PendingQuestions; memory?: Store; loops?: LoopService; orchestrate?: OrchestrateHost<ToolServices>; interrupter?: StepInterrupter; env?: NodeJS.ProcessEnv; reviewer?: AskReviewer; hooks?: Partial<ToolHooks>; beforeEnd?: BeforeEnd } = {}) {
  pictureRuns.mockClear();
  const scenario = join(dir, 'scenario.json');
  const dump = join(dir, 'dump.jsonl');
  await writeFile(scenario, JSON.stringify(steps));
  const tools: ToolRegistry<ToolServices> = createBuiltinTools({ files: true, shell: true, web: true, search: false, image: false, video: false, deck: true });
  tools.register(picture);
  tools.register(slowPicture);
  tools.register(report);
  if (o.questions) for (const t of askTools(o.questions)({ conversationId: 'c1', projectRoot: project })) tools.register(t);
  for (const t of visualTools()({ conversationId: 'c1', projectRoot: project })) tools.register(t);
  for (const t of chapterTools()({ conversationId: 'c1', projectRoot: project })) tools.register(t);
  if (o.loops) for (const t of loopTools(o.loops)({ conversationId: 'c1', projectRoot: project })) tools.register(t);
  if (o.orchestrate) tools.register(createOrchestrateTool(o.orchestrate));
  if (o.memory) for (const t of memoryTools({ store: o.memory, enabled: () => true, changed: () => undefined })({ conversationId: 'c1', projectRoot: project })) tools.register(t);
  const interrupter = o.interrupter ?? new StepInterrupter();
  const events: AgentEvent[] = [];
  const outcomes: string[] = [];
  const verdicts: string[] = [];
  const snapshot = vi.fn(async (_p: string) => undefined);
  const fs = createGuardedFs({ cwd: project, readRoots: [], writeRoots: [project] });
  const deps = {
    tools,
    permissions: createPermissionChecker(),
    permissionContext: () => ({ mode: o.mode ?? 'auto', projectRoot: project, rules: [] }),
    requestApproval: (req: { id: string }, signal: AbortSignal) =>
      new Promise((resolve, reject) => {
        if (o.answer) resolve({ requestId: req.id, choice: o.answer, feedback: '不要' });
        signal.addEventListener('abort', () => reject(new Error('cancelled')));
        o.stopOnApproval?.abort();
        if (o.steerOnApproval) interrupter.interrupt();
      }),
    ...(o.reviewer ? { reviewer: o.reviewer } : {}),
    ...(o.hooks ? { hooks: { beforeTool: async () => ({}), afterTool: async () => ({}), ...o.hooks } } : {}),
    toolContext: (c: { id: string }, signal: AbortSignal, progress: (t: string) => void) => ({ runId: 'r1', callId: c.id, signal, progress, readState: new FileReadState() }),
    describeContext: () => ({ cwd: project, projectRoot: project, resolvePath: (p: string) => join(project, p) }),
    audit: (_a: unknown, d: { verdict: string }) => verdicts.push(d.verdict),
    auditOutcome: (_id: number, outcome: string) => outcomes.push(outcome),
    emit: (e: AgentEvent) => {
      events.push(e);
      o.questions?.track({ ...e, conversationId: 'c1' });
      if (o.steerOnProgress && e.type === 'tool_progress') interrupter.interrupt();
    },
  } as unknown as AgentDeps<ToolServices>;
  const result = await runCliTurn(deps, {
    runId: 'r1',
    conversationId: 'c1',
    command: { path: process.execPath, prefixArgs: [FAKE] },
    provider: { id: 'p', name: 'P', protocol: 'anthropic', apiKey: 'sk-secret-key', enabled: true },
    model: 'claude-x',
    info: { contextWindow: 200_000 },
    cwd: project,
    projectRoot: o.projectRoot === undefined ? project : o.projectRoot,
    configDir: join(dir, 'cfg'),
    systemPrompt: '',
    history: [user('u1', '开始')],
    contextStart: null,
    session: null,
    maxSteps: 50,
    thinking: { enabled: false },
    interrupter,
    takeQueued: async () => [user('q1', '换个方向')],
    ...(o.beforeEnd ? { beforeEnd: o.beforeEnd } : {}),
    signal: (o.stopOnApproval ?? new AbortController()).signal,
    fs,
    snapshot,
    baseEnv: { ...process.env, FAKE_CLI_SCENARIO: scenario, FAKE_CLI_DUMP: dump, ...o.env },
  });
  const toolResults = result.messages.flatMap((m) => m.content).filter((b): b is ToolResultBlock => b.type === 'tool_result');
  const { args, settings } = JSON.parse((await readFile(dump, 'utf8')).trim().split('\n').at(-1)!) as { args: string[]; settings: { hooks: object } };
  return { result, events, outcomes, verdicts, snapshot, toolResults, args, cliHooks: Object.keys(settings.hooks) };
}

describe('runCliTurn', () => {
  it('自动模式改文件：放行前先做快照，并记录审计结果', async () => {
    const r = await turn([...call('t1', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }), ...done]);
    expect(r.toolResults[0]?.isError).toBeUndefined();
    expect(r.snapshot).toHaveBeenCalledTimes(1);
    expect(r.snapshot.mock.calls[0]?.[0]).toMatch(/a\.ts$/);
    expect(r.verdicts).toEqual(['allow']);
    expect(r.outcomes).toEqual(['ok']);
  });

  const write = [...call('t1', 'Write', { file_path: 'a.ts', content: '' }), ...done];
  it('需要批准：同意后做快照并执行', async () => {
    const yes = await turn(write, { mode: 'ask', answer: 'allow_once' });
    expect(yes.events.filter((e) => e.type.startsWith('approval_')).map((e) => e.type)).toEqual(['approval_request', 'approval_resolved']);
    expect(yes.snapshot).toHaveBeenCalledTimes(1);
  });

  it('需要批准：拒绝时把理由告诉模型，不做快照', async () => {
    const no = await turn(write, { mode: 'ask', answer: 'deny' });
    expect(no.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('不要') as string }] });
    expect(no.snapshot).not.toHaveBeenCalled();
    expect(no.outcomes).toEqual(['denied']);
  });

  it('等待批准时停止：收起审批，不放行', async () => {
    const r = await turn(call('t1', 'Bash', { command: 'npm publish' }), { mode: 'ask', stopOnApproval: new AbortController() });
    expect(r.result.reason).toBe('cancelled');
    expect(r.outcomes).toEqual(['cancelled']);
    expect(r.toolResults[0]?.isError).toBe(true);
  });

  it('等待批准时插话：收起审批卡片，按取消记审计，运行继续', async () => {
    const r = await turn([...call('t1', 'Bash', { command: 'npm publish' }), { turn: true }, ...done], { mode: 'ask', steerOnApproval: true });
    expect(r.result.reason).toBe('done');
    expect(r.events.filter((e) => e.type.startsWith('approval_'))).toMatchObject([{ type: 'approval_request' }, { type: 'approval_resolved', choice: 'deny' }]);
    expect(r.outcomes).toEqual(['cancelled']);
    expect(r.result.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
  });

  it('插话时停掉正在执行的宿主工具，按取消记审计', async () => {
    slowStopped.mockClear();
    const r = await turn([...call('t1', 'mcp__huaye__slow_picture', { prompt: '猫' }), { turn: true }, ...done], { steerOnProgress: true });
    expect(r.result.reason).toBe('done');
    expect(slowStopped).toHaveBeenCalledTimes(1);
    expect(r.outcomes).toEqual(['cancelled']);
    expect(r.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('已中断') as string }] });
  });

  describe('规则给出「询问」后先审核', () => {
    const publish = [...call('t1', 'Bash', { command: 'npm publish' }), ...done];
    const reviewer = (review: (signal: AbortSignal) => Promise<ReviewOutcome>) => ({ next: () => ({ by: 'reviewer' as const }), review: (_r: unknown, signal: AbortSignal) => review(signal), userApproved: vi.fn() });
    const says = (verdict: ReviewOutcome['verdict']) => reviewer(async () => ({ verdict, reason: '会发布出去' }));
    const steps = (r: Awaited<ReturnType<typeof turn>>) =>
      r.events.flatMap((e) => (e.type === 'auto_review' ? [e.outcome?.verdict ?? 'start'] : e.type.startsWith('approval_') ? [e.type] : []));

    it('放行：不弹审批卡，CLI 照常执行', async () => {
      const r = await turn(publish, { mode: 'smart', reviewer: says('allow') });
      expect(steps(r)).toEqual(['start', 'allow']);
      expect(r.toolResults[0]?.isError).toBeUndefined();
      expect(r.outcomes).toEqual(['ok']);
    });

    it('拦下：不执行，原因交给模型，审计按拒绝记', async () => {
      const r = await turn(publish, { mode: 'smart', reviewer: says('block') });
      expect(steps(r)).toEqual(['start', 'block']);
      expect(r.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/自动审核.*会发布出去[\s\S]*不要换一种写法/) as string }] });
      expect(r.outcomes).toEqual(['denied']);
      expect(r.result.reason).toBe('done');
    });

    it('判断不了：弹审批卡，批准后执行并告诉审核者', async () => {
      const rv = says('unsure');
      const r = await turn(publish, { mode: 'smart', reviewer: rv, answer: 'allow_once' });
      expect(steps(r)).toEqual(['start', 'unsure', 'approval_request', 'approval_resolved']);
      expect(r.events.find((e) => e.type === 'approval_request')).toMatchObject({ request: { reason: expect.stringContaining('没能判断') as string, reasonRef: { key: 'decision.reviewUnsure' } } });
      expect(rv.userApproved).toHaveBeenCalledTimes(1);
      expect(r.toolResults[0]?.isError).toBeUndefined();
    });

    it('审核期间插话：不等判断器，按取消记审计，运行继续', async () => {
      const interrupter = new StepInterrupter();
      const rv = reviewer(() => {
        interrupter.interrupt();
        return new Promise(() => undefined);
      });
      const r = await turn([...call('t1', 'Bash', { command: 'npm publish' }), { turn: true }, ...done], { mode: 'smart', reviewer: rv, interrupter });
      expect(r.result.reason).toBe('done');
      expect(steps(r)).toEqual(['start']);
      expect(r.outcomes).toEqual(['cancelled']);
      expect(r.toolResults[0]?.isError).toBe(true);
    });

    it('审核期间停止：不放行', async () => {
      const ctrl = new AbortController();
      const rv = reviewer(() => {
        ctrl.abort();
        return Promise.resolve({ verdict: 'allow', reason: '' });
      });
      const r = await turn(call('t1', 'Bash', { command: 'npm publish' }), { mode: 'smart', reviewer: rv, stopOnApproval: ctrl });
      expect(r.result.reason).toBe('cancelled');
      expect(steps(r)).toEqual(['start']);
      expect(r.outcomes).toEqual(['cancelled']);
    });

    it('CLI 收到的启动参数与接受编辑模式相同，不带应用自己的模式名', async () => {
      // 临时文件的路径每次都不同，只比其余的
      const fixed = (args: string[]) => args.map((a) => a.replace(/run-\w+/, 'run'));
      const [auto, smart] = [await turn(done, { mode: 'auto' }), await turn(done, { mode: 'smart' })];
      expect(fixed(smart.args)).toEqual(fixed(auto.args));
      expect(smart.args[smart.args.indexOf('--permission-mode') + 1]).toBe('default');
      expect(smart.args.join(' ')).not.toContain('smart');
    });
  });

  describe('用户配置的钩子', () => {
    const edit = call('t1', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' });
    /** 假 CLI 记下的钩子请求和回答 */
    const asked = async () =>
      (await readFile(join(dir, 'hooks.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { reply: { reason: string } | null }).reply?.reason ?? null);
    const env = () => ({ FAKE_CLI_HOOK_DUMP: join(dir, 'hooks.jsonl') });

    it('没有钩子时 CLI 只来问权限', async () => {
      expect((await turn([...edit, ...done])).cliHooks).toEqual(['PreToolUse']);
      expect((await turn([...edit, ...done], { hooks: {} })).cliHooks).toEqual(['PreToolUse', 'PostToolUse']);
      expect((await turn([...edit, ...done], { beforeEnd: async () => null })).cliHooks).toEqual(['PreToolUse', 'Stop']);
    });

    it('调用前拦下：不审核、不出审批、不做快照，审计按拒绝记', async () => {
      const beforeTool = vi.fn(async () => ({ block: '别动 a.ts' }));
      const afterTool = vi.fn(async () => ({}));
      const next = vi.fn(() => ({ by: 'user' as const }));
      const r = await turn([...edit, ...done], { mode: 'ask', hooks: { beforeTool, afterTool }, reviewer: { next, review: vi.fn(), userApproved: vi.fn() } });
      expect(beforeTool.mock.calls[0]).toMatchObject([{ callId: 't1', action: { tool: 'edit_file', kind: 'write', paths: [expect.stringMatching(/a\.ts$/)] } }, expect.anything()]);
      expect(r.toolResults[0]).toMatchObject({ isError: true, content: [{ text: hookBlockText('别动 a.ts') }] });
      expect(next).not.toHaveBeenCalled();
      expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
      expect(r.snapshot).not.toHaveBeenCalled();
      expect([r.verdicts, r.outcomes]).toEqual([['ask'], ['denied']]);
      expect(afterTool).not.toHaveBeenCalled();
    });

    it('规则拒绝的不运行钩子', async () => {
      const beforeTool = vi.fn(async () => ({}));
      await turn([...call('t1', 'Write', { file_path: '../outside.txt', content: '' }), ...done], { mode: 'full', hooks: { beforeTool } });
      expect(beforeTool).not.toHaveBeenCalled();
    });

    it('调用前的钩子运行期间插话：不执行，按取消记审计，运行继续', async () => {
      const interrupter = new StepInterrupter();
      const beforeTool = () => (interrupter.interrupt(), new Promise<never>(() => undefined));
      const r = await turn([...edit, { turn: true }, ...done], { interrupter, hooks: { beforeTool } });
      expect(r.result.reason).toBe('done');
      expect(r.outcomes).toEqual(['cancelled']);
      expect(r.toolResults[0]?.isError).toBe(true);
    });

    it('调用后：用同一份操作描述，反馈交给 CLI；没有调用 ID 时重新算；子代理的不带调用 ID', async () => {
      const afterTool = vi.fn<ToolHooks['afterTool']>().mockResolvedValueOnce({ feedback: '格式不对' }).mockResolvedValue({});
      const variant = (id: string, extra: object) => call(id, 'Edit', { file_path: 'b.ts', old_string: 'x', new_string: 'y' }).map((s) => ('gate' in s ? { gate: { ...s.gate, ...extra } } : s));
      await turn([...edit, ...variant('t2', { postId: false }), ...variant('t3', { agent_id: 'x' }), ...done], { hooks: { afterTool }, env: env() });
      expect(afterTool.mock.calls.map(([c]) => [c.callId, c.action.tool, c.action.kind])).toEqual([['t1', 'edit_file', 'write'], ['', 'edit_file', 'write'], ['', 'edit_file', 'write']]);
      expect(afterTool.mock.calls[1]![0].action.paths![0]).toMatch(/b\.ts$/);
      expect(await asked()).toEqual([hookFeedbackText('格式不对'), null, null]);
    });

    it('一轮结束时：返回的消息并入本轮，CLI 接着做', async () => {
      const message = hookTurnEndMessage('npm test', '1 failed');
      const beforeEnd = vi.fn<BeforeEnd>().mockResolvedValueOnce(message).mockResolvedValue(null);
      const answer = (id: string) => [{ out: wire.start(id) }, { out: wire.block(id, { type: 'text', text: id }) }, { out: wire.end('end_turn') }, { out: wire.stop() }];
      const r = await turn([...answer('a'), { stop: true }, ...answer('b'), { stop: true }], { beforeEnd, env: env() });
      expect(r.result.messages.map((m) => m.role)).toEqual(['assistant', 'user', 'assistant']);
      expect(r.result.messages[1]).toBe(message);
      expect(beforeEnd.mock.calls.map(([, last]) => last.text)).toEqual(['a', 'b']);
      expect(await asked()).toEqual([(message.content[0] as { text: string }).text, null]);
    });
  });

  it('越界写入在完全模式下也拒绝', async () => {
    const r = await turn([...call('t1', 'Write', { file_path: '../outside.txt', content: '' }), ...done], { mode: 'full' });
    expect(r.verdicts).toEqual(['deny']);
    expect(r.toolResults[0]).toMatchObject({ isError: true });
  });

  it('CLI 自己落盘的长输出可以直接读，配置目录里的其他文件不行', async () => {
    const artifact = join('..', 'cfg', 'projects', 'p', 's', 'tool-results', 'x.txt');
    const r = await turn([...call('t1', 'Read', { file_path: artifact }), ...call('t2', 'Read', { file_path: join('..', 'cfg', 'projects', 'p', 's.jsonl') }), ...done], { mode: 'ask', answer: 'deny' });
    expect(r.verdicts).toEqual(['allow', 'ask']);
  });

  it('宿主工具：执行一次，产物和进度交给界面', async () => {
    const r = await turn([...call('t1', 'mcp__huaye__generate_image', { prompt: '猫' }), ...done]);
    expect(pictureRuns.mock.calls).toEqual([[{ prompt: '猫' }]]);
    expect(r.toolResults[0]).toMatchObject({ name: 'generate_image', content: [{ text: '已生成' }], display: [{ assetId: 'a1' }] });
    expect(r.events).toContainEqual({ type: 'tool_progress', runId: 'r1', callId: 't1', text: '正在生成' });
  });

  it('宿主工具的展示内容原样进入 tool_result 事件和保存的消息，不经过 CLI', async () => {
    const r = await turn([...call('t1', 'mcp__huaye__report_blocks', {}), ...done]);
    expect(r.toolResults[0]?.display).toEqual(blocks);
    expect(r.events.find((e) => e.type === 'tool_result')).toMatchObject({ result: { callId: 't1', display: blocks } });
  });

  it('没有打开项目时不提供文件和命令工具', async () => {
    const withProject = await turn(done);
    const without = await turn(done, { projectRoot: null });
    const tools = (args: string[]) => args[args.indexOf('--tools') + 1];
    expect(tools(withProject.args)).toContain('Edit');
    expect(tools(without.args)).toBe('');
  });
});

describe('提问', () => {
  const ask = { questions: [{ question: '用哪个库？', options: [{ label: 'A' }, { label: 'B' }] }] };
  const name = 'mcp__huaye__ask_user';
  const answers = [{ selected: ['B'] }];
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each<PermissionMode>(['ask', 'plan'])('%s 模式：不出审批，等了很久才回答也有效', async (mode) => {
    // 只假造本进程的计时器；子进程和网络照常。AbortSignal.timeout 不受假计时器控制，换成等价的写法
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController();
      setTimeout(() => c.abort(), ms);
      return c.signal;
    });
    const onWaiting = vi.fn(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      // 真实地等过假 CLI 的 MCP 上限：在 MCP 调用里等的话会被中断
      await realSleep(2_600);
      expect(questions.answer({ conversationId: 'c1', callId: 't1', answers })).toBe(true);
    });
    const questions: PendingQuestions = new PendingQuestions(() => void onWaiting());
    const r = await turn([...call('t1', name, ask), ...done], { mode, questions, env: { FAKE_CLI_MCP_TIMEOUT_MS: '2000' } });
    expect(onWaiting).toHaveBeenCalledTimes(1);
    expect(r.result.reason).toBe('done');
    expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(r.toolResults).toHaveLength(1);
    expect(r.toolResults[0]).toMatchObject({ callId: 't1', name: 'ask_user', content: [{ text: expect.stringContaining('用哪个库？ → B') as string }], display: [{ type: 'question_result', answers }] });
    expect(r.toolResults[0]?.isError).toBeUndefined();
    expect(r.outcomes).toEqual(['ok']);
  });

  it('等待时停止：提问作废，按取消记审计', async () => {
    const stop = new AbortController();
    const questions = new PendingQuestions(() => stop.abort());
    const r = await turn(call('t1', name, ask), { questions, stopOnApproval: stop });
    expect(r.result.reason).toBe('cancelled');
    expect(r.outcomes).toEqual(['cancelled']);
    expect(r.toolResults[0]?.isError).toBe(true);
    expect(questions.answer({ conversationId: 'c1', callId: 't1', answers })).toBe(false);
  });

  it('等待时插话：提问作废，运行继续', async () => {
    const interrupter = new StepInterrupter();
    const questions = new PendingQuestions(() => interrupter.interrupt());
    const r = await turn([...call('t1', name, ask), { turn: true }, ...done], { questions, interrupter });
    expect(r.result.reason).toBe('done');
    expect(r.outcomes).toEqual(['cancelled']);
    expect(r.result.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
    expect(questions.current('c1')).toBeUndefined();
  });

  it('子代理不能提问', async () => {
    const onWaiting = vi.fn();
    const steps = call('t1', name, ask).map((s) => ('gate' in s ? { gate: { ...s.gate, agent_id: 'a1' } } : s));
    const r = await turn([...steps, ...done], { questions: new PendingQuestions(onWaiting) });
    expect(onWaiting).not.toHaveBeenCalled();
    expect(r.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('子代理') as string }] });
  });
});

describe('编排', () => {
  const name = 'mcp__huaye__orchestrate';
  const plan = { title: '审查', stages: [{ title: '查', agents: [{ label: '甲', prompt: '查甲' }] }, { title: '汇总', agents: [{ label: '乙', prompt: '看 {{甲}}' }] }] };
  const host = (run: OrchestrateHost<ToolServices>['runAgent'], onState: OrchestrateHost<ToolServices>['onState'] = () => undefined): OrchestrateHost<ToolServices> => ({ runAgent: run, onState });

  it.each<PermissionMode>(['ask', 'plan'])('%s 模式：在闸门里执行，不出审批；比 MCP 调用的上限更久也取得到结果', async (mode) => {
    const prompts: string[] = [];
    const states: string[] = [];
    const run: OrchestrateHost<ToolServices>['runAgent'] = async (t, _ctx, onStep) => {
      prompts.push(t.prompt);
      onStep(1, '读文件');
      // 两个阶段加起来超过假 CLI 的 MCP 上限：在 MCP 调用里执行的话会被中断
      await realSleep(1_300);
      return { content: [{ type: 'text', text: `${t.description}的结果` }] };
    };
    const r = await turn([...call('t1', name, plan), ...done], {
      mode,
      orchestrate: host(run, (ctx, s) => states.push(`${ctx.callId}:${s.stages.map((x) => x.agents[0]!.status).join()}`)),
      env: { FAKE_CLI_MCP_TIMEOUT_MS: '2000' },
    });
    expect(prompts).toEqual(['查甲', '看 审查：甲的结果']);
    expect(r.result.reason).toBe('done');
    expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect([...new Set(states)]).toEqual(['t1:running,pending', 't1:done,pending', 't1:done,running', 't1:done,done']);
    expect(r.toolResults).toHaveLength(1);
    expect(r.toolResults[0]).toMatchObject({ callId: 't1', name: 'orchestrate', content: [{ text: expect.stringContaining('审查：乙的结果') as string }], display: [{ type: 'orchestration', state: { title: '审查' } }] });
    expect(r.toolResults[0]?.isError).toBeUndefined();
    expect(r.outcomes).toEqual(['ok']);
  });

  it('执行时插话：子代理收到取消，不再启动后面的，按取消记审计，运行继续', async () => {
    const interrupter = new StepInterrupter();
    const aborted = vi.fn();
    const run = vi.fn((_t: unknown, ctx: { signal: AbortSignal }) => {
      ctx.signal.addEventListener('abort', aborted);
      setTimeout(() => interrupter.interrupt(), 50);
      return new Promise<never>(() => undefined);
    });
    const states: string[] = [];
    const r = await turn([...call('t1', name, plan), { turn: true }, ...done], { interrupter, orchestrate: host(run, (_c, s) => states.push(s.stages.map((x) => x.agents[0]!.status).join())) });
    expect(r.result.reason).toBe('done');
    expect(run).toHaveBeenCalledTimes(1);
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toBe('cancelled,cancelled');
    expect(r.outcomes).toEqual(['cancelled']);
    expect(r.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('已中断') as string }] });
    expect(r.result.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
  });

  it('执行时停止：全部停下，这一轮以取消结束', async () => {
    const stop = new AbortController();
    const run = vi.fn(() => (stop.abort(), new Promise<never>(() => undefined)));
    const r = await turn(call('t1', name, plan), { stopOnApproval: stop, orchestrate: host(run) });
    expect(r.result.reason).toBe('cancelled');
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.outcomes).toEqual(['cancelled']);
  });

  it('计划有问题、全部失败：模型收到报错；CLI 的子代理不能用', async () => {
    const run = vi.fn(async () => ({ content: [{ type: 'text' as const, text: '坏了' }], isError: true }));
    const bad = await turn([...call('t1', name, { ...plan, stages: [plan.stages[1]] }), ...done], { orchestrate: host(run) });
    expect(bad.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('没有标签叫「甲」') as string }] });
    const sub = await turn([...call('t1', name, plan).map((s) => ('gate' in s ? { gate: { ...s.gate, agent_id: 'a1' } } : s)), ...done], { orchestrate: host(run) });
    expect(sub.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('子代理不能使用') as string }] });
    expect(run).not.toHaveBeenCalled();
    const failed = await turn([...call('t1', name, plan), ...done], { orchestrate: host(run) });
    expect(failed.toolResults[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('全部失败') as string }], display: [{ type: 'orchestration' }] });
    expect(failed.outcomes).toEqual(['error']);
  });
});

describe('回复内可视化', () => {
  const chart = { type: 'bar', title: '季度收入', labels: ['一季度', '二季度'], series: [{ name: '收入', values: [10, null] }] };

  it.each<PermissionMode>(['ask', 'plan'])('%s 模式：图表和小页面都不出审批，展示块交给界面', async (mode) => {
    const r = await turn([...call('t1', 'mcp__huaye__show_chart', chart), ...call('t2', 'mcp__huaye__show_widget', { title: '示意图', code: '<svg></svg>' }), ...done], { mode });
    expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(r.verdicts).toEqual(['allow', 'allow']);
    expect(r.toolResults).toMatchObject([
      { name: 'show_chart', display: [{ type: 'chart', spec: chart }] },
      { name: 'show_widget', display: [{ type: 'widget', kind: 'svg', title: '示意图' }] },
    ]);
  });

  it('数据对不上时模型收到报错，不显示图', async () => {
    const r = await turn([...call('t1', 'mcp__huaye__show_chart', { ...chart, series: [{ name: '收入', values: [10] }] }), ...done]);
    expect(r.toolResults[0]).toMatchObject({ name: 'show_chart', isError: true });
    expect(r.toolResults[0]?.display).toBeUndefined();
    expect(JSON.stringify(r.toolResults[0]?.content)).toContain('values 个数必须与 labels 相同');
  });
});

describe('章节', () => {
  it.each<PermissionMode>(['ask', 'plan'])('%s 模式：标记章节不出审批，展示块交给界面', async (mode) => {
    const r = await turn([...call('t1', 'mcp__huaye__mark_chapter', { title: '排查登录失败', summary: '先复现' }), ...done], { mode });
    expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(r.verdicts).toEqual(['allow']);
    expect(r.toolResults).toMatchObject([{ name: 'mark_chapter', display: [{ type: 'chapter', title: '排查登录失败', summary: '先复现' }] }]);
  });

  it('标题不合法时模型收到报错，不出分隔线；子代理标不了', async () => {
    const bad = await turn([...call('t1', 'mcp__huaye__mark_chapter', { title: '' }), ...done]);
    expect(bad.toolResults[0]).toMatchObject({ name: 'mark_chapter', isError: true });
    expect(bad.toolResults[0]?.display).toBeUndefined();
    expect(JSON.stringify(bad.toolResults[0]?.content)).toContain('章节标题不能为空');
    const steps = call('t1', 'mcp__huaye__mark_chapter', { title: '子代理的章节' });
    const sub = await turn([...steps.map((s) => ('gate' in s ? { gate: { ...s.gate, agent_id: 'a1' } } : s)), ...done]);
    expect(sub.toolResults[0]).toMatchObject({ isError: true });
    expect(sub.toolResults[0]?.display).toBeUndefined();
  });
});

describe('循环', () => {
  const wakeup = (input: object) => [...call('t1', 'mcp__huaye__schedule_wakeup', input), ...done];
  let loops: LoopService;
  beforeEach(() => {
    loops = new LoopService({ now: () => Date.now(), send: async () => undefined, isBusy: () => false, exists: () => true, onChanged: () => undefined });
  });
  afterEach(() => loops.dispose());

  it.each<PermissionMode>(['ask', 'plan'])('%s 模式：安排稍后回来、结束循环都不出审批', async (mode) => {
    loops.start({ conversationId: 'c1', prompt: '检查部署', intervalMs: null });
    const r = await turn(wakeup({ delaySeconds: 300, reason: '等部署' }), { mode, loops });
    expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(r.verdicts).toEqual(['allow']);
    expect(r.toolResults).toMatchObject([{ name: 'schedule_wakeup', content: [{ text: expect.stringContaining('已安排 300 秒后') as string }] }]);
    expect(loops.get('c1')).toMatchObject({ reason: '等部署' });

    const stopped = await turn(wakeup({ stop: true, reason: '部署好了' }), { mode, loops });
    expect(stopped.verdicts).toEqual(['allow']);
    expect(stopped.toolResults[0]?.isError).toBeFalsy();
    expect(loops.get('c1')).toBeNull();
  });

  it('没有循环时模型收到报错', async () => {
    const r = await turn(wakeup({ delaySeconds: 300, reason: '等部署' }), { loops });
    expect(r.toolResults[0]).toMatchObject({ name: 'schedule_wakeup', isError: true });
    expect(JSON.stringify(r.toolResults[0]?.content)).toContain('只能由用户用 /loop 开启');
  });
});

describe('记忆', () => {
  const save = { scope: 'global', type: 'user', title: '称呼', content: '叫我小林' };
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
  });
  afterEach(() => store.close());

  it.each<PermissionMode>(['ask', 'plan'])('%s 模式：存、读、删都不出审批，展示块交给界面', async (mode) => {
    const old = store.saveMemory({ scope: 'global', type: 'project', title: '旧约定', description: '', content: '旧约定的正文', source: 'user' });
    const r = await turn(
      [...call('t1', 'mcp__huaye__memory_save', save), ...call('t2', 'mcp__huaye__memory_read', { ids: [old.id] }), ...call('t3', 'mcp__huaye__memory_delete', { id: old.id }), ...done],
      { mode, memory: store },
    );
    expect(r.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(r.verdicts).toEqual(['allow', 'allow', 'allow']);
    expect(r.outcomes).toEqual(['ok', 'ok', 'ok']);
    expect(store.listMemories()).toMatchObject([{ ...save, source: 'ai', conversationId: 'c1' }]);
    expect(r.toolResults).toMatchObject([
      { name: 'memory_save', display: [{ type: 'memory_note', action: 'created', title: '称呼' }] },
      { name: 'memory_read', content: [{ text: expect.stringContaining('旧约定的正文') as string }] },
      { name: 'memory_delete', display: [{ type: 'memory_note', action: 'deleted', title: '旧约定' }] },
    ]);
  });

  it('子代理不能存和删，可以读', async () => {
    const m = store.saveMemory({ scope: 'global', type: 'user', title: 'x', description: '', content: '正文', source: 'user' });
    const steps = [...call('t1', 'mcp__huaye__memory_save', save), ...call('t2', 'mcp__huaye__memory_delete', { id: m.id }), ...call('t3', 'mcp__huaye__memory_read', { ids: [m.id] })];
    const r = await turn([...steps.map((s) => ('gate' in s ? { gate: { ...s.gate, agent_id: 'a1' } } : s)), ...done], { memory: store });
    expect(r.toolResults.map((x) => !!x.isError)).toEqual([true, true, false]);
    expect(store.listMemories()).toEqual([m]);
  });
});

describe('startHostTools', () => {
  const registry = new ToolRegistry<ToolServices>().register(picture);
  const post = (url: string, token: string, body: object) =>
    fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
    });
  const callBody = (meta?: object) => ({ method: 'tools/call', params: { name: 'generate_image', arguments: { prompt: 'x' }, ...(meta ? { _meta: meta } : {}) } });

  it('没有令牌、没有调用 ID 都不会执行', async () => {
    const execute = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'ran' }] }));
    const s = await startHostTools(hostTools(registry), execute);
    const { url, token } = s.servers.huaye!;
    try {
      expect((await post(url, 'wrong', callBody({ 'claudecode/toolUseId': 't' }))).status).toBe(403);
      expect(await (await post(url, token, callBody())).text()).toContain('未经批准');
      expect(execute).not.toHaveBeenCalled();
      expect(await (await post(url, token, callBody({ 'claudecode/toolUseId': 't' }))).text()).toContain('ran');
      expect(execute).toHaveBeenCalledWith('t', 'mcp__huaye__generate_image');
      expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
    } finally {
      await s.close();
    }
  });

  it('用户的 MCP 工具保持原名，按服务分组；重名时内置优先', async () => {
    const named = (name: string) => ({ ...(picture as unknown as Tool<unknown, ToolServices>), name, title: name });
    const r = new ToolRegistry<ToolServices>().register(named('mcp__huaye__generate_image')).register(named('generate_image')).register(named('mcp__my_db__query'));
    const map = hostTools(r);
    expect([...map.keys()].sort()).toEqual(['mcp__huaye__generate_image', 'mcp__my_db__query']);
    expect(map.get('mcp__huaye__generate_image')?.title).toBe('generate_image');
    const s = await startHostTools(map, async () => ({ content: [] }));
    expect(Object.keys(s.servers).sort()).toEqual(['huaye', 'my_db']);
    const list = await (await post(s.servers.my_db!.url, s.servers.my_db!.token, { method: 'tools/list' })).text();
    expect(list).toContain('"name":"query"');
    await s.close();
  });
});

describe('上下文', () => {
  const ctx = { date: '2026-12-30', mode: 'auto' as const };
  it('环境信息附在最后一条用户消息上，不改动原历史', () => {
    const h = [user('u1', '你好')];
    const out = withTurnContext(h, { ...ctx, skills: [['review', '审查']] });
    const text = JSON.stringify(out[0]);
    expect(text).toContain('2026-12-30');
    expect(text).toContain('mcp__huaye__skill');
    expect(h[0]?.content).toHaveLength(1);
  });

  it('目标被清除时告诉模型', () => {
    expect(JSON.stringify(withTurnContext([user('u', 'x')], ctx, { goal: '旧目标' }))).toContain('已清除会话目标');
    expect(JSON.stringify(withTurnContext([user('u', 'x')], { ...ctx, goal: '新' }, { goal: '旧' }))).not.toContain('已清除');
  });

  it('记忆不随每轮的消息附带：它在系统提示词里，否则续接的会话里会越积越多', () => {
    const memory = '- [m1]（用户）称呼';
    expect(JSON.stringify(withTurnContext([user('u', 'x')], { ...ctx, memory }))).not.toContain('称呼');
    expect(JSON.stringify(withTurnContext([user('u', 'x')], ctx, { goal: undefined }))).not.toContain('记忆');
    const prompt = buildCliSystemPrompt({ memory: true, memories: memory });
    expect(prompt).toContain('列在下面');
    expect(prompt).toContain(`### 已有的记忆`);
    expect(prompt).toContain(memory);
    // 开关关着时，即使传了内容也不带
    expect(buildCliSystemPrompt({ memory: false, memories: memory })).toBe('');
  });

  it('只有本轮消息里 CLI 传不了的附件才需要退回', () => {
    const src = { kind: 'base64' as const, data: '' };
    const img = (mimeType: string) => ({ type: 'image' as const, mimeType, source: src });
    const file = (mimeType: string) => ({ type: 'file' as const, mimeType, name: 'f', source: src });
    const of = (...content: CanonicalMessage['content']) => ({ ...user('u', ''), content });
    const reply: CanonicalMessage = { id: 'a', role: 'assistant', content: [{ type: 'text', text: '好' }], createdAt: 0 };
    expect(hasUnsupportedAttachments([of(img('image/png'), img('image/JPG'), file('application/pdf'))])).toBe(false);
    expect(hasUnsupportedAttachments([of(img('image/svg+xml'))])).toBe(true);
    expect(hasUnsupportedAttachments([reply, of(file('application/zip')), user('u2', '看看')])).toBe(true);
    expect(hasUnsupportedAttachments([of(file('application/zip')), reply, user('u2', '继续')])).toBe(false);
  });

  it('系统提示词只含有内容的部分', () => {
    expect(buildCliSystemPrompt({ globalInstructions: ' ', custom: '角色' })).toBe('## 本会话的额外指示\n角色');
    expect(buildCliSystemPrompt({ memory: false })).toBe('');
    expect(buildCliSystemPrompt({ research: 'orchestrate' })).toMatch(/^## 深度研究[\s\S]*mcp__huaye__orchestrate[\s\S]*mcp__huaye__web_search[\s\S]*mcp__huaye__web_fetch/);
    expect(buildCliSystemPrompt({ memory: true })).toMatch(/^## 记忆[\s\S]*mcp__huaye__memory_save[\s\S]*mcp__huaye__memory_delete/);
    expect(buildCliSystemPrompt({ extraDirs: '## 额外的文件夹\n- /lib', projectMemory: '用 pnpm' })).toMatch(/^## 额外的文件夹\n- \/lib\n\n## 项目说明/);
  });
});
