import { z } from 'zod';
import {
  ORCHESTRATE_CONCURRENCY,
  ORCHESTRATE_EARLY_RESULT_MAX,
  ORCHESTRATE_MAX_AGENTS,
  ORCHESTRATE_MAX_AGENTS_PER_STAGE,
  ORCHESTRATE_MAX_STAGES,
  ORCHESTRATE_PREV_REF,
  ORCHESTRATE_REF_MAX,
  ORCHESTRATE_RESULT_MAX,
  ORCHESTRATE_TOOL,
  summaryOf,
  type OrchestrationAgent,
  type OrchestrationAgentType,
  type OrchestrationState,
} from '@huaye/shared';
import type { TaskInput } from './harness-tools';
import { defineTool, textResult, type Tool, type ToolContext, type ToolOutput } from './tool';

// ───────────────────────── 计划 ─────────────────────────

export interface OrchestrateAgentInput {
  label: string;
  prompt: string;
  subagent_type?: OrchestrationAgentType;
}

export interface OrchestrateInput {
  title: string;
  stages: Array<{ title: string; agents: OrchestrateAgentInput[] }>;
}

const orchestrateSchema = z.object({
  title: z.string().min(1).describe('整个计划的简称，显示给用户'),
  stages: z
    .array(
      z.object({
        title: z.string().min(1).describe('阶段的简称，显示给用户'),
        agents: z
          .array(
            z.object({
              label: z.string().min(1).describe('标签：显示给用户，也供后面的阶段引用。整个计划里不能重复，不能含花括号'),
              prompt: z
                .string()
                .min(1)
                .describe(
                  `交给子代理的完整任务说明。写 {{标签}} 会换成更早阶段里那个子代理的结果，写 {{${ORCHESTRATE_PREV_REF}}} 会换成上一阶段全部结果；不能引用同阶段或之后的子代理`,
                ),
              subagent_type: z.enum(['explore', 'general']).optional().describe('默认 explore（只读）；general 可以修改文件和执行命令'),
            }),
          )
          .min(1, '每个阶段至少要有 1 个子代理')
          .max(ORCHESTRATE_MAX_AGENTS_PER_STAGE, `每个阶段最多 ${ORCHESTRATE_MAX_AGENTS_PER_STAGE} 个子代理`)
          .describe('这个阶段里并行的子代理'),
      }),
    )
    .min(1, '至少要有 1 个阶段')
    .max(ORCHESTRATE_MAX_STAGES, `最多 ${ORCHESTRATE_MAX_STAGES} 个阶段`)
    .describe(`按顺序执行的阶段，子代理总数不超过 ${ORCHESTRATE_MAX_AGENTS}`),
});

const REF_RE = /\{\{([^{}]*)\}\}/g;

const agentCount = (plan: OrchestrateInput): number => plan.stages.reduce((n, s) => n + s.agents.length, 0);

/** 检查 schema 表达不了的规则。返回给模型看的问题列表，空列表表示合格 */
export function checkPlan(plan: OrchestrateInput): string[] {
  const problems: string[] = [];
  const total = agentCount(plan);
  if (total > ORCHESTRATE_MAX_AGENTS) {
    problems.push(`子代理一共 ${total} 个，超过上限 ${ORCHESTRATE_MAX_AGENTS} 个。合并相近的任务，或者分两次编排。`);
  }

  const where = (s: number, a: number) => `第 ${s + 1} 阶段「${plan.stages[s]!.title}」的第 ${a + 1} 个子代理`;
  /** 标签 → 所在的阶段 */
  const stageOf = new Map<string, number>();
  plan.stages.forEach((stage, s) =>
    stage.agents.forEach((agent, a) => {
      const label = agent.label.trim();
      if (!label) problems.push(`${where(s, a)}：标签是空的，给它起一个名字。`);
      else if (/[{}]/.test(label)) problems.push(`${where(s, a)}：标签「${label}」含有花括号，去掉花括号。`);
      else if (label === ORCHESTRATE_PREV_REF) problems.push(`${where(s, a)}：标签不能叫「${ORCHESTRATE_PREV_REF}」，它用来引用上一阶段的全部结果，换一个名字。`);
      else if (stageOf.has(label)) problems.push(`${where(s, a)}：标签「${label}」与第 ${stageOf.get(label)! + 1} 阶段里的重复，标签在整个计划里不能重复，换一个名字。`);
      else stageOf.set(label, s);
    }),
  );

  plan.stages.forEach((stage, s) =>
    stage.agents.forEach((agent, a) => {
      // 同一处写错多次只说一遍
      for (const name of new Set([...agent.prompt.matchAll(REF_RE)].map((m) => m[1]!.trim()))) {
        const at = `${where(s, a)}「${agent.label.trim()}」`;
        if (name === ORCHESTRATE_PREV_REF) {
          if (s === 0) problems.push(`${at}：第一阶段前面没有阶段，不能用 {{${ORCHESTRATE_PREV_REF}}}，去掉它或者把这个子代理挪到后面的阶段。`);
          continue;
        }
        const from = stageOf.get(name);
        if (from === undefined) {
          problems.push(
            `${at}：任务说明里引用了 {{${name}}}，但没有标签叫「${name}」的子代理。检查有没有写错；如果这就是要写给子代理看的文字，不要用两个连着的花括号，改成文字描述。`,
          );
        } else if (from >= s) {
          const which = name === agent.label.trim() ? '它自己' : from === s ? '同一阶段的子代理，它们同时运行' : `第 ${from + 1} 阶段的子代理，那时还没有运行`;
          problems.push(`${at}：任务说明里的 {{${name}}} 引用的是${which}。只能引用更早阶段的子代理，调整阶段顺序或者去掉引用。`);
        }
      }
    }),
  );
  return problems;
}

// ───────────────────────── 结果与引用 ─────────────────────────

export interface OrchestrationOutcome {
  ok: boolean;
  /** 结论；失败时是原因 */
  text: string;
}
export interface LabeledOutcome extends OrchestrationOutcome {
  label: string;
}

/** 超长时留头尾：结论常在开头，未解决的问题、文件清单常在末尾。含说明在内不超过 max */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = (n: number) => `\n…（已截短，中间省略 ${n} 字）…\n`;
  const room = max - note(text.length).length;
  const head = Math.ceil(room * 0.7);
  // 切在代理对中间会留下半个字符，有的服务商收到会直接报错
  const start = text.slice(0, head).replace(/[\uD800-\uDBFF]$/, '');
  const end = text.slice(text.length - (room - head)).replace(/^[\uDC00-\uDFFF]/, '');
  return start + note(text.length - start.length - end.length) + end;
}

const refText = (o: OrchestrationOutcome): string => (o.ok ? clip(o.text, ORCHESTRATE_REF_MAX) : `（这个子代理失败了，没有结果。原因：${o.text}）`);

/**
 * 把任务说明里的引用换成结果。earlier 是更早阶段的全部结果，previous 是上一阶段的。
 * 一次替换完：结果里恰好也有 {{…}} 时，那是子代理写的文字，不能再当成引用。
 */
export function expandPrompt(prompt: string, earlier: readonly LabeledOutcome[], previous: readonly LabeledOutcome[]): string {
  return prompt.replace(REF_RE, (raw, inner: string) => {
    const name = inner.trim();
    if (name === ORCHESTRATE_PREV_REF) return previous.map((o) => `【${o.label}】\n${refText(o)}`).join('\n\n');
    const found = earlier.find((o) => o.label === name);
    return found ? refText(found) : raw;
  });
}

/** 交回主代理的文字 */
function report(title: string, stages: ReadonlyArray<{ title: string; outcomes: readonly LabeledOutcome[] }>): string {
  const all = stages.flatMap((s) => s.outcomes);
  const failed = all.filter((o) => !o.ok).length;
  const tail = failed === all.length ? '全部失败' : failed ? `${failed} 个失败` : '全部完成';
  const sections = stages.map((s, i) => {
    const max = i === stages.length - 1 ? ORCHESTRATE_RESULT_MAX : ORCHESTRATE_EARLY_RESULT_MAX;
    const items = s.outcomes.map((o) => (o.ok ? `### ${o.label}\n${clip(o.text, max)}` : `### ${o.label}（失败）\n原因：${o.text}`));
    return [`## 第 ${i + 1} 阶段：${s.title}`, ...items].join('\n\n');
  });
  return [`编排「${title}」已结束：${stages.length} 个阶段，${all.length} 个子代理，${tail}。`, ...sections].join('\n\n');
}

// ───────────────────────── 执行 ─────────────────────────

/** 步数变化最多这么久发一次：几个子代理同时跑时一秒能有很多步，每次都发界面要反复重画 */
const STATE_THROTTLE_MS = 250;
/** 失败原因会随每次进度事件发出，服务商的报错有时是一整页 */
const ERROR_MAX = 500;

export interface OrchestrationTask {
  label: string;
  /** 引用已经换成结果 */
  prompt: string;
  type: OrchestrationAgentType;
}

/** 测试注入 */
export interface OrchestrationClock {
  now(): number;
  /** 返回取消函数 */
  after(ms: number, fn: () => void): () => void;
}

const SYSTEM_CLOCK: OrchestrationClock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

export interface OrchestrationDeps {
  /** 跑一个子代理。失败时返回 ok: false 或抛错都可以；要响应 signal */
  runAgent(task: OrchestrationTask, onStep: (steps: number, action: string) => void, signal: AbortSignal): Promise<OrchestrationOutcome>;
  /** 每次给的都是新对象，不带结论 */
  onState(state: OrchestrationState): void;
  signal: AbortSignal;
  concurrency?: number;
  clock?: OrchestrationClock;
}

export interface OrchestrationResult {
  /** 最终状态，完成的子代理带结论 */
  state: OrchestrationState;
  /** 交回主代理的文字 */
  text: string;
  allFailed: boolean;
}

/**
 * 按计划跑完所有子代理。计划要先过 checkPlan。
 * 单个子代理失败不影响其他；signal 触发时抛 AbortError，在那之前已经把取消后的状态发出去。
 */
export async function runOrchestration(plan: OrchestrateInput, deps: OrchestrationDeps): Promise<OrchestrationResult> {
  const clock = deps.clock ?? SYSTEM_CLOCK;
  const state: OrchestrationState = {
    title: plan.title,
    stages: plan.stages.map((s) => ({
      title: s.title,
      agents: s.agents.map((a): OrchestrationAgent => ({ label: a.label.trim(), type: a.subagent_type ?? 'explore', status: 'pending', steps: 0 })),
    })),
  };
  const copy = (): OrchestrationState => ({ ...state, stages: state.stages.map((s) => ({ ...s, agents: s.agents.map((a) => ({ ...a })) })) });

  let sentAt = Number.NEGATIVE_INFINITY;
  let cancelTimer: (() => void) | null = null;
  const send = () => {
    cancelTimer?.();
    cancelTimer = null;
    sentAt = clock.now();
    deps.onState(copy());
  };
  const sendSoon = () => {
    if (cancelTimer) return;
    const wait = sentAt + STATE_THROTTLE_MS - clock.now();
    if (wait <= 0) send();
    else cancelTimer = clock.after(wait, send);
  };

  const outcomes: LabeledOutcome[][] = [];
  const startedAt = new Map<OrchestrationAgent, number>();

  const runOne = async (s: number, a: number): Promise<void> => {
    const agent = state.stages[s]!.agents[a]!;
    startedAt.set(agent, clock.now());
    agent.status = 'running';
    send();
    let outcome: OrchestrationOutcome;
    try {
      const prompt = expandPrompt(plan.stages[s]!.agents[a]!.prompt, outcomes.slice(0, s).flat(), outcomes[s - 1] ?? []);
      outcome = await deps.runAgent(
        { label: agent.label, prompt, type: agent.type },
        (steps, action) => {
          // 结束或取消之后才到的步数不能改已经定下来的状态
          if (agent.status !== 'running') return;
          agent.steps = steps;
          agent.action = action;
          sendSoon();
        },
        deps.signal,
      );
    } catch (e) {
      outcome = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    // 已经在取消时记过了
    if (deps.signal.aborted) return;
    if (!outcome.ok) outcome = { ok: false, text: clip(outcome.text.trim() || '未知错误', ERROR_MAX) };
    agent.status = outcome.ok ? 'done' : 'failed';
    agent.durationMs = clock.now() - startedAt.get(agent)!;
    delete agent.action;
    if (!outcome.ok) agent.error = outcome.text;
    outcomes[s]![a] = { ...outcome, label: agent.label };
    send();
  };

  const runAll = async (): Promise<void> => {
    for (let s = 0; s < state.stages.length && !deps.signal.aborted; s++) {
      outcomes[s] = [];
      const count = state.stages[s]!.agents.length;
      let next = 0;
      const worker = async () => {
        while (next < count && !deps.signal.aborted) await runOne(s, next++);
      };
      await Promise.all(Array.from({ length: Math.min(deps.concurrency ?? ORCHESTRATE_CONCURRENCY, count) }, worker));
    }
  };

  /** 在 abort 事件里同步记下并发出：宿主随后就会结束这次调用，再晚界面收到时运行已经结束了 */
  const cancel = (): Error => {
    for (const stage of state.stages) {
      for (const agent of stage.agents) {
        if (agent.status !== 'running' && agent.status !== 'pending') continue;
        if (agent.status === 'running') agent.durationMs = clock.now() - startedAt.get(agent)!;
        agent.status = 'cancelled';
        delete agent.action;
      }
    }
    send();
    return Object.assign(new Error('cancelled'), { name: 'AbortError' });
  };
  if (deps.signal.aborted) throw cancel();
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(cancel());
    deps.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    // 不等子代理自己停下：它们可能卡在不理会取消的操作上
    await Promise.race([runAll(), aborted]);
  } finally {
    deps.signal.removeEventListener('abort', onAbort);
  }

  const final = copy();
  final.stages.forEach((stage, s) =>
    stage.agents.forEach((agent, a) => {
      const o = outcomes[s]![a]!;
      if (o.ok) agent.result = clip(o.text, ORCHESTRATE_RESULT_MAX);
    }),
  );
  return {
    state: final,
    text: report(plan.title, final.stages.map((s, i) => ({ title: s.title, outcomes: outcomes[i]! }))),
    allFailed: outcomes.flat().every((o) => !o.ok),
  };
}

// ───────────────────────── 工具 ─────────────────────────

export interface OrchestrateHost<S> {
  /** 跑一个子代理，与 task 工具用的是同一个；每发起一次工具调用报一次 onStep */
  runAgent(task: TaskInput, ctx: ToolContext<S>, onStep: (steps: number, action: string) => void): Promise<ToolOutput>;
  onState(ctx: ToolContext<S>, state: OrchestrationState): void;
}

export function createOrchestrateTool<S>(host: OrchestrateHost<S>): Tool<OrchestrateInput, S> {
  return defineTool<OrchestrateInput, S>({
    name: ORCHESTRATE_TOOL,
    title: '编排',
    description:
      '按一份分阶段的计划派出多个子代理：阶段按顺序执行，同一阶段里的并行，后面的阶段可以引用前面的结果。过程和中间结果不占用你的上下文，全部结束后一次返回：最后一个阶段的结果较完整，更早的会截短。' +
      '适合分几步、每步并行派几个子代理、后一步要用前一步结果的工作，例如先分头调查、再交叉核对、最后汇总。只是并行查几件互不相关的事，直接在一次回复里发起多个 task 更简单。' +
      '任务说明要写全背景、目标和希望返回的内容，因为子代理看不到当前对话。同一阶段里的 general 子代理会同时改文件，要分给它们互不重叠的文件。',
    inputSchema: orchestrateSchema,
    // 与 task 相同：这里只是派发，子代理内部的每次调用各自走权限判定
    kind: 'read',
    readOnly: true,
    mainAgentOnly: true,
    longRunning: true,
    timeoutMs: 60 * 60_000,
    describe: (i) => ({ tool: ORCHESTRATE_TOOL, kind: 'read', ...summaryOf('action.orchestrate', { title: i.title, count: agentCount(i) }) }),
    async execute(input, ctx) {
      const problems = checkPlan(input);
      if (problems.length) return textResult(`计划有问题，没有执行任何子代理。改正后重新提交完整的计划：\n${problems.map((p) => `- ${p}`).join('\n')}`, true);
      const { state, text, allFailed } = await runOrchestration(input, {
        signal: ctx.signal,
        onState: (s) => host.onState(ctx, s),
        runAgent: async (task, onStep) => {
          // 简称会成为子代理运行中提醒里的目标，只写标签太含糊
          const out = await host.runAgent({ description: `${input.title}：${task.label}`, prompt: task.prompt, subagent_type: task.type }, ctx, onStep);
          return { ok: !out.isError, text: out.content.map((b) => (b.type === 'text' ? b.text : '')).join('') };
        },
      });
      return { ...textResult(text, allFailed), display: [{ type: 'orchestration', state }] };
    },
  });
}
