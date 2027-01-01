import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ORCHESTRATE_EARLY_RESULT_MAX,
  ORCHESTRATE_MAX_AGENTS_PER_STAGE,
  ORCHESTRATE_MAX_STAGES,
  ORCHESTRATE_REF_MAX,
  ORCHESTRATE_RESULT_MAX,
  type OrchestrationState,
} from '@huaye/shared';
import {
  checkPlan,
  createOrchestrateTool,
  expandPrompt,
  runOrchestration,
  type OrchestrateAgentInput,
  type OrchestrateInput,
  type OrchestrationDeps,
  type OrchestrationOutcome,
  type OrchestrationTask,
} from './orchestrate';
import { toToolSpec, type Tool, type ToolContext, type ToolOutput } from './tool';

const ag = (label: string, prompt = `做${label}`, type?: 'explore' | 'general'): OrchestrateAgentInput => ({ label, prompt, ...(type ? { subagent_type: type } : {}) });
/** 阶段依次叫「一」「二」… */
const plan = (...stages: OrchestrateAgentInput[][]): OrchestrateInput => ({ title: '审查', stages: stages.map((agents, i) => ({ title: '一二三四五六'[i]!, agents })) });
const many = (n: number, prefix = 'x') => Array.from({ length: n }, (_, i) => ag(`${prefix}${i}`));

describe('checkPlan', () => {
  const only = (p: OrchestrateInput) => {
    const r = checkPlan(p);
    expect(r).toHaveLength(1);
    return r[0]!;
  };

  it('合格：引用更早阶段（隔一个阶段也行）、上一阶段，名字前后可以有空白', () => {
    expect(checkPlan(plan([ag('甲'), ag(' 乙 ')], [ag('丙', '{{甲}} {{ 乙 }} {{ 上一阶段 }}')], [ag('丁', '{{甲}}{{丙}}')]))).toEqual([]);
  });

  it('标签：空白、花括号、保留名、重复（去掉首尾空白后比较）', () => {
    expect(only(plan([ag('甲'), ag('  ')]))).toMatch(/第 1 阶段「一」的第 2 个子代理.*标签是空的/);
    expect(only(plan([ag('a}b')]))).toContain('花括号');
    expect(only(plan([ag(' 上一阶段')]))).toContain('不能叫「上一阶段」');
    expect(only(plan([ag('甲')], [ag('乙'), ag('甲 ')]))).toMatch(/第 2 阶段「二」的第 2 个子代理.*「甲」与第 1 阶段里的重复/);
  });

  it('引用：不存在的、它自己、同阶段、之后的阶段', () => {
    expect(only(plan([ag('甲')], [ag('乙', '看 {{甲方}}，再看 {{甲方}}')]))).toMatch(/第 2 阶段「二」的第 1 个子代理「乙」.*没有标签叫「甲方」/);
    expect(only(plan([ag('甲', '{{甲}}')]))).toContain('它自己');
    expect(only(plan([ag('甲', '{{乙}}'), ag('乙')]))).toContain('同一阶段');
    expect(only(plan([ag('甲', '{{乙}}')], [ag('乙')]))).toContain('第 2 阶段的子代理，那时还没有运行');
  });

  it('第一阶段不能用上一阶段的结果', () => {
    expect(only(plan([ag('甲', '汇总 {{上一阶段}}')]))).toContain('第一阶段前面没有阶段');
  });

  it('总数上限；几处问题一次全说出来', () => {
    expect(checkPlan(plan(many(8, 'a'), many(8, 'b')))).toEqual([]);
    expect(only(plan(many(8, 'a'), many(8, 'b'), [ag('c')]))).toMatch(/一共 17 个，超过上限 16 个/);
    expect(checkPlan(plan([ag('甲', '{{无}}'), ag('甲')]))).toHaveLength(2);
  });
});

describe('expandPrompt', () => {
  const ok = (label: string, text: string) => ({ label, ok: true, text });

  it('换成结果；上一阶段的每段带标签；没有引用时原样', () => {
    const a = ok('甲', 'A');
    const b = ok('乙', 'B');
    expect(expandPrompt('核对 {{ 甲 }}，$& 不变', [a, b], [b])).toBe('核对 A，$& 不变');
    expect(expandPrompt('{{上一阶段}}', [a, b], [a, b])).toBe('【甲】\nA\n\n【乙】\nB');
    expect(expandPrompt('{ 甲 }', [a], [a])).toBe('{ 甲 }');
  });

  it('只替换一遍：结果里的 {{…}} 和 $ 不再处理', () => {
    const all = [ok('甲', '模板是 {{乙}} 和 $1'), ok('乙', 'B')];
    expect(expandPrompt('{{甲}}|{{乙}}', all, all)).toBe('模板是 {{乙}} 和 $1|B');
  });

  it('失败的换成带原因的说明', () => {
    expect(expandPrompt('{{甲}}', [{ label: '甲', ok: false, text: '额度用完' }], [])).toMatch(/失败.*额度用完/);
  });

  it('过长时留头尾并注明，不切出半个字符', () => {
    const text = `开头${'😀'.repeat(ORCHESTRATE_REF_MAX)}结尾`;
    const out = expandPrompt('{{甲}}', [ok('甲', text)], []);
    expect(out.length).toBeLessThanOrEqual(ORCHESTRATE_REF_MAX);
    expect(out).toMatch(/^开头[\s\S]*已截短，中间省略 \d+ 字[\s\S]*结尾$/);
    // 有落单的半个字符时会抛错
    expect(() => encodeURIComponent(out)).not.toThrow();
    const exact = 'x'.repeat(ORCHESTRATE_REF_MAX);
    expect(expandPrompt('{{甲}}', [ok('甲', exact)], [])).toBe(exact);
  });
});

/** 手动控制每个子代理什么时候结束 */
function harness(extra: Partial<OrchestrationDeps> = {}) {
  const ctrl = new AbortController();
  const states: OrchestrationState[] = [];
  const tasks: OrchestrationTask[] = [];
  const running = new Map<string, { finish(o: OrchestrationOutcome): void; fail(e: Error): void; step(n: number, action?: string): void }>();
  let peak = 0;
  const deps: OrchestrationDeps = {
    signal: ctrl.signal,
    onState: (s) => states.push(s),
    runAgent: (task, onStep) =>
      new Promise<OrchestrationOutcome>((resolve, reject) => {
        tasks.push(task);
        running.set(task.label, { finish: resolve, fail: reject, step: (n, action = `第${n}步`) => onStep(n, action) });
        peak = Math.max(peak, running.size);
      }),
    ...extra,
  };
  const settle = async (label: string, how: string | Error | { failed: string } = `${label}的结果`) => {
    const r = running.get(label)!;
    running.delete(label);
    if (how instanceof Error) r.fail(how);
    else r.finish(typeof how === 'string' ? { ok: true, text: how } : { ok: false, text: how.failed });
    // 放行排在后面的微任务
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const last = () => states.at(-1)!;
  const statuses = (s = last()) => s.stages.map((x) => x.agents.map((a) => a.status).join(','));
  return { ctrl, deps, states, tasks, running, settle, last, statuses, peak: () => peak };
}

describe('runOrchestration', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('阶段按顺序；同一阶段最多 4 个同时跑，空出一个补一个，按计划的顺序启动', async () => {
    const h = harness();
    const done = runOrchestration(plan(many(6), [ag('汇总', '{{上一阶段}}')]), h.deps);
    expect([...h.running.keys()]).toEqual(['x0', 'x1', 'x2', 'x3']);
    expect(h.statuses()).toEqual(['running,running,running,running,pending,pending', 'pending']);
    await h.settle('x2');
    expect([...h.running.keys()]).toEqual(['x0', 'x1', 'x3', 'x4']);
    for (const l of ['x0', 'x1', 'x3', 'x4']) await h.settle(l);
    // 还有一个没完，下一阶段不能开始
    expect([...h.running.keys()]).toEqual(['x5']);
    await h.settle('x5');
    expect([...h.running.keys()]).toEqual(['汇总']);
    expect(h.peak()).toBe(4);
    // 结果按计划的顺序，不按完成的顺序
    expect(h.tasks.at(-1)!.prompt).toBe(many(6).map((a) => `【${a.label}】\n${a.label}的结果`).join('\n\n'));
    await h.settle('汇总');
    expect((await done).state.stages[1]!.agents[0]).toMatchObject({ status: 'done', result: '汇总的结果' });
  });

  it('并发数可以指定；类型默认只读；标签去掉首尾空白', async () => {
    const h = harness({ concurrency: 1 });
    const done = runOrchestration(plan([ag(' 甲 '), ag('乙', 'p', 'general')]), h.deps);
    expect(h.running.size).toBe(1);
    await h.settle('甲');
    await h.settle('乙');
    expect(h.tasks).toEqual([{ label: '甲', prompt: '做 甲 ', type: 'explore' }, { label: '乙', prompt: 'p', type: 'general' }]);
    await done;
  });

  it('返回失败或抛错都只记在自己身上，引用它的地方拿到原因', async () => {
    const h = harness();
    const done = runOrchestration(plan([ag('甲'), ag('乙'), ag('丙')], [ag('丁', '{{甲}}|{{乙}}|{{丙}}')]), h.deps);
    await h.settle('甲', { failed: '没有结论' });
    await h.settle('乙', new Error('连不上'));
    await h.settle('丙');
    expect(h.statuses()).toEqual(['failed,failed,done', 'running']);
    expect(h.tasks.at(-1)!.prompt).toMatch(/没有结论.*\|.*连不上.*\|丙的结果$/);
    await h.settle('丁');
    const r = await done;
    expect(r.allFailed).toBe(false);
    expect(r.state.stages[0]!.agents[1]).toMatchObject({ status: 'failed', error: '连不上' });
    expect(r.state.stages[0]!.agents[1]!.result).toBeUndefined();
    expect(r.text).toContain('2 个阶段，4 个子代理，2 个失败');
    expect(r.text).toContain('### 乙（失败）\n原因：连不上');
  });

  it('取消：同步发出取消后的状态，不再启动新的，之后的步数和结果都不算', async () => {
    const h = harness({ concurrency: 2 });
    const done = runOrchestration(plan([ag('甲'), ag('乙'), ag('丙')], [ag('丁')]), h.deps);
    const rejected = expect(done).rejects.toMatchObject({ name: 'AbortError' });
    await h.settle('甲');
    vi.advanceTimersByTime(1000);
    h.running.get('乙')!.step(1);
    h.running.get('丙')!.step(1);
    h.ctrl.abort();
    expect(h.statuses()).toEqual(['done,cancelled,cancelled', 'cancelled']);
    expect(h.last().stages[0]!.agents[1]).toEqual({ label: '乙', type: 'explore', status: 'cancelled', steps: 1, durationMs: 1000 });
    const count = h.states.length;
    h.running.get('乙')!.step(2);
    await h.settle('乙');
    await h.settle('丙', new Error('晚到的错误'));
    vi.runAllTimers();
    await rejected;
    expect(h.states).toHaveLength(count);
    expect(h.tasks).toHaveLength(3);
  });

  it('一开始就已经取消：一个都不启动', async () => {
    const h = harness();
    h.ctrl.abort();
    await expect(runOrchestration(plan([ag('甲')]), h.deps)).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.tasks).toEqual([]);
    expect(h.statuses()).toEqual(['cancelled']);
  });

  it('步数变化合并着发，开始和结束立即发；发出去的状态不再变，也不带结论', async () => {
    const h = harness();
    const done = runOrchestration(plan([ag('甲'), ag('乙')]), h.deps);
    expect(h.states).toHaveLength(2);
    const first = h.states[1]!;
    for (let i = 1; i <= 5; i++) h.running.get('甲')!.step(i);
    h.running.get('乙')!.step(1);
    expect(h.states).toHaveLength(2);
    vi.advanceTimersByTime(250);
    expect(h.states).toHaveLength(3);
    expect(h.last().stages[0]!.agents.map((a) => [a.steps, a.action])).toEqual([[5, '第5步'], [1, '第1步']]);
    expect(first.stages[0]!.agents[0]!.steps).toBe(0);

    // 隔得够久的第一步不用等
    vi.advanceTimersByTime(1000);
    h.running.get('甲')!.step(6);
    expect(h.states).toHaveLength(4);

    // 结束时把还压着的一起发掉，定时器不会再补发一次
    h.running.get('甲')!.step(7);
    await h.settle('甲');
    expect(h.states).toHaveLength(5);
    expect(h.last().stages[0]!.agents[0]).toEqual({ label: '甲', type: 'explore', status: 'done', steps: 7, durationMs: 1250 });
    await h.settle('乙');
    vi.runAllTimers();
    expect(h.states).toHaveLength(6);
    expect(h.statuses()).toEqual(['done,done']);
    await done;
  });

  it('交回的文字：最后阶段较完整，更早的截短并注明；存下来的结论按较长的上限', async () => {
    const h = harness();
    const done = runOrchestration(plan([ag('甲')], [ag('乙')]), h.deps);
    const long = `头${'x'.repeat(ORCHESTRATE_RESULT_MAX * 2)}尾`;
    await h.settle('甲', long);
    await h.settle('乙', long);
    const r = await done;
    expect(r.text).toMatch(/^编排「审查」已结束：2 个阶段，2 个子代理，全部完成。\n\n## 第 1 阶段：一\n\n### 甲\n头/);
    const [early, late] = r.text.split('## 第 2 阶段：二\n\n### 乙\n');
    const body = early!.split('### 甲\n')[1]!.trim();
    expect(body.length).toBeLessThanOrEqual(ORCHESTRATE_EARLY_RESULT_MAX);
    expect(body).toContain('已截短');
    expect(body.endsWith('尾')).toBe(true);
    expect(late!.length).toBeLessThanOrEqual(ORCHESTRATE_RESULT_MAX);
    expect(late!.length).toBeGreaterThan(ORCHESTRATE_RESULT_MAX - 20);
    for (const s of r.state.stages) expect(s.agents[0]!.result).toBe(late);
  });
});

describe('orchestrate 工具', () => {
  const ctx = () => ({ callId: 'c1', signal: new AbortController().signal }) as unknown as ToolContext;
  const make = (run: (prompt: string) => Partial<ToolOutput> & { text: string }) => {
    const runAgent = vi.fn(async (t: { prompt: string }): Promise<ToolOutput> => {
      const { text, ...o } = run(t.prompt);
      return { content: [{ type: 'text', text }], ...o };
    });
    const onState = vi.fn();
    return { runAgent, onState, tool: createOrchestrateTool({ runAgent, onState }) };
  };

  it('常驻、只给主代理、在闸门里执行；说明写明引用的写法；操作描述带标题和个数', () => {
    const { tool } = make(() => ({ text: '' }));
    expect(tool).toMatchObject({ name: 'orchestrate', kind: 'read', readOnly: true, mainAgentOnly: true, longRunning: true });
    expect(tool.loading).toBeUndefined();
    const spec = toToolSpec(tool as Tool<unknown, unknown>);
    expect(JSON.stringify(spec.inputSchema)).toMatch(/\{\{标签\}\}.*\{\{上一阶段\}\}/);
    // CLI 会截断超过 2048 字的工具说明
    expect(spec.description.length).toBeLessThan(600);
    expect(tool.describe(plan([ag('甲'), ag('乙')], [ag('丙')]), {} as never)).toMatchObject({ tool: 'orchestrate', summary: '编排：审查（3 个子代理）' });
  });

  it('数量上限由参数校验挡下，说明是中文', () => {
    const { tool } = make(() => ({ text: '' }));
    const message = (p: OrchestrateInput) => tool.inputSchema.safeParse(p).error?.issues[0]?.message;
    expect(message(plan(many(ORCHESTRATE_MAX_AGENTS_PER_STAGE + 1)))).toBe('每个阶段最多 8 个子代理');
    expect(message({ title: 't', stages: Array.from({ length: ORCHESTRATE_MAX_STAGES + 1 }, (_, i) => ({ title: 's', agents: [ag(`${i}`)] })) })).toBe('最多 6 个阶段');
    expect(message(plan([]))).toBe('每个阶段至少要有 1 个子代理');
    expect(message(plan([ag('甲')]))).toBeUndefined();
  });

  it('计划不合格：一个都不执行，返回全部问题', async () => {
    const { tool, runAgent, onState } = make(() => ({ text: 'x' }));
    const out = await tool.execute(plan([ag('甲', '{{乙}}')]), ctx());
    expect(out).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/没有执行任何子代理[\s\S]*\n- 第 1 阶段/) as string }] });
    expect(runAgent).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();
  });

  it('跑完：结果文字给模型，展示块给界面；宿主返回的错误算失败', async () => {
    const { tool, runAgent, onState } = make((p) => (p.includes('乙') ? { text: '坏了', isError: true } : { text: `${p}好了` }));
    const c = ctx();
    const out = await tool.execute(plan([ag('甲', '做甲', 'general'), ag('乙')]), c);
    expect(out.isError).toBe(false);
    expect(out.display).toMatchObject([{ type: 'orchestration', state: { title: '审查', stages: [{ agents: [{ status: 'done', result: '做甲好了' }, { status: 'failed', error: '坏了' }] }] } }]);
    expect(runAgent).toHaveBeenCalledWith({ description: '审查：甲', prompt: '做甲', subagent_type: 'general' }, c, expect.any(Function));
    expect(onState.mock.calls[0]![0]).toBe(c);
  });

  it('全部失败算出错，仍带展示块', async () => {
    const { tool } = make(() => ({ text: '坏了', isError: true }));
    const out = await tool.execute(plan([ag('甲')], [ag('乙', '{{甲}}')]), ctx());
    expect(out).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('全部失败') as string }], display: [{ type: 'orchestration' }] });
  });
});
