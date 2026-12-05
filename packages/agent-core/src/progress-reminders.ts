import type { CanonicalMessage, ContentBlock, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import { externalName, type HarnessProfile } from './profile';
import { parseTodoInput, type TodoInput } from './harness-tools';
import { reminderBlock } from './reminders';

/**
 * 长任务的收敛提醒（M6-25）：清单久未更新时提醒目标与进度，没有清单时定期重复目标，
 * 同一操作反复失败、长时间没有进展时提醒换思路或停下来问用户。
 *
 * 提醒附在工具结果里，而不是新增消息：四种协议都会把工具结果里的文本原样交给模型，
 * OpenAI Chat 的 tool 消息却装不下额外的文本块。
 *
 * 和 reminders.ts 一样是历史的纯函数，并且某条消息上的提醒只取决于它和它之前的历史：
 * 同一条消息在之后每次请求里渲染结果逐字节相同，前缀缓存不会因此失效。
 */

/** 清单有未完成项、连续这么多步没有更新时提醒进度 */
export const TODO_STALE_STEPS = 10;
/** 没有清单时，本轮每隔这么多步重复一次目标 */
export const GOAL_REMIND_EVERY = 20;
/** 进度 / 目标提醒之间至少间隔的步数；打转提醒同种之间也按它间隔 */
export const REMIND_MIN_GAP = 10;
/** 在最近这么多步内…… */
export const LOOP_WINDOW = 8;
/** ……同一操作失败这么多次，算原地打转 */
export const LOOP_FAILS = 3;
/** 连续这么多步既没有改文件、清单也没有推进，算没有进展 */
export const NO_PROGRESS_STEPS = 25;

/** 成功执行就算有实质进展的工具（内部 ID，与对外名称无关） */
const PROGRESS_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch', 'generate_image', 'generate_video', 'create_deck', 'update_slide']);

/** 进度提醒里最多列出几项未完成的任务 */
const LIST_LIMIT = 5;

export interface ProgressReminderOptions {
  profile?: HarnessProfile;
  /** 历史里没有 /goal、清单也没写目标时的兜底，例如子代理的任务描述 */
  goal?: string;
}

const isPlainUser = (m: CanonicalMessage) => m.role === 'user' && !m.content.some((b) => b.type === 'tool_result');
const hasToolResult = (m: CanonicalMessage) => m.content.some((b) => b.type === 'tool_result');

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stableStringify(x)}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

function shellCommand(input: unknown): string | undefined {
  const cmd = input && typeof input === 'object' ? (input as { command?: unknown }).command : undefined;
  return typeof cmd === 'string' ? cmd.trim() : undefined;
}

/** 判断「同一个操作」：命令行只比较去掉首尾空白后的命令；其他工具比较规范化后的完整参数 */
function callKey(name: string, input: unknown): string {
  const cmd = name === 'shell' ? shellCommand(input) : undefined;
  return cmd !== undefined ? `shell:${cmd}` : `${name}:${stableStringify(input)}`;
}

function callLabel(name: string, input: unknown, profile?: HarnessProfile): string {
  const cmd = name === 'shell' ? shellCommand(input) : undefined;
  const tool = externalName(profile, name);
  if (!cmd) return tool;
  return `${tool}：${cmd.length > 80 ? `${cmd.slice(0, 80)}…` : cmd}`;
}

const completedCount = (plan: TodoInput | null) => plan?.todos.filter((t) => t.status === 'completed').length ?? 0;

/** 把提醒附在这条消息最后一个工具结果的末尾，不修改原对象 */
function withReminder(m: CanonicalMessage, lines: string[]): CanonicalMessage {
  let idx = -1;
  m.content.forEach((b, i) => {
    if (b.type === 'tool_result') idx = i;
  });
  const content = m.content.map((b, i): ContentBlock => {
    if (i !== idx || b.type !== 'tool_result') return b;
    const r: ToolResultBlock = { ...b, content: [...b.content, { type: 'text', text: reminderBlock(lines) }] };
    return r;
  });
  return { ...m, content };
}

export function renderProgressReminders(messages: CanonicalMessage[], opts: ProgressReminderOptions = {}): CanonicalMessage[] {
  const { profile } = opts;
  const todo = externalName(profile, 'todo_write');
  const calls = new Map<string, ToolCallBlock>();

  let turn = 0;
  /** 用户 /goal 设定的目标，跟随最近一条带环境快照的用户消息 */
  let userGoal: string | undefined;
  let plan: TodoInput | null = null;
  let planGoal: string | undefined;
  let planTurn = -1;

  // 以下计数都以「步」为单位（一条助手消息 = 一次模型请求 = 一步），每轮重新开始
  let step = 0;
  let sinceTodo = 0;
  let noProgress = 0;
  let lastRemind = -Infinity;
  let lastGoalRemind = 0;
  let lastLoopRemind = -Infinity;
  let failures: Array<{ key: string; label: string; step: number }> = [];

  return messages.map((m) => {
    if (isPlainUser(m)) {
      // 排队插入的消息、压缩摘要不带环境快照：目标沿用之前的，不能当作被清除
      if (m.meta?.context) userGoal = m.meta.context.goal || undefined;
      turn++;
      step = 0;
      sinceTodo = 0;
      noProgress = 0;
      lastRemind = -Infinity;
      lastGoalRemind = 0;
      lastLoopRemind = -Infinity;
      failures = [];
      return m;
    }
    if (m.role === 'assistant') {
      step++;
      sinceTodo++;
      noProgress++;
      for (const b of m.content) if (b.type === 'tool_call') calls.set(b.id, b);
      return m;
    }
    if (!hasToolResult(m)) return m;

    for (const b of m.content) {
      if (b.type !== 'tool_result') continue;
      const input = calls.get(b.callId)?.input;
      if (b.isError) {
        failures.push({ key: callKey(b.name, input), label: callLabel(b.name, input, profile), step });
        continue;
      }
      if (PROGRESS_TOOLS.has(b.name)) noProgress = 0;
      if (b.name !== 'todo_write') continue;
      const next = parseTodoInput(input);
      if (!next) continue;
      // 上一轮的清单已经做完、这一轮另起清单却没写目标：旧目标不再适用
      if (planTurn !== turn && !next.goal && plan && completedCount(plan) === plan.todos.length) planGoal = undefined;
      if (completedCount(next) > completedCount(plan)) noProgress = 0;
      plan = next;
      if (next.goal) planGoal = next.goal;
      planTurn = turn;
      sinceTodo = 0;
    }

    const planActive = plan !== null && (planTurn === turn || plan.todos.some((t) => t.status !== 'completed'));
    const goal = userGoal ?? (planActive ? planGoal : undefined) ?? opts.goal;
    const unfinished = planActive && plan ? plan.todos.filter((t) => t.status !== 'completed') : [];
    const lines: string[] = [];

    if (unfinished.length && sinceTodo >= TODO_STALE_STEPS && step - lastRemind >= REMIND_MIN_GAP) {
      const doing = unfinished.find((t) => t.status === 'in_progress');
      const list = unfinished.slice(0, LIST_LIMIT).map((t) => `- ${t.status === 'in_progress' ? '[进行中] ' : ''}${t.content}`);
      if (unfinished.length > LIST_LIMIT) list.push(`- ……另有 ${unfinished.length - LIST_LIMIT} 项`);
      lines.push(
        [
          `任务清单已经 ${sinceTodo} 步没有更新。`,
          ...(goal ? [`本次目标：${goal}`] : []),
          `${doing ? '' : '当前没有进行中的项。'}未完成的 ${unfinished.length} 项：`,
          ...list,
          `做完的项用 ${todo} 标记完成；计划变了就更新清单；目标已经达成就收尾，向用户汇报结果。不要做目标以外的事。`,
        ].join('\n'),
      );
      lastRemind = step;
      lastGoalRemind = step;
    } else if (
      !unfinished.length &&
      goal &&
      step >= GOAL_REMIND_EVERY &&
      step - lastGoalRemind >= GOAL_REMIND_EVERY &&
      step - lastRemind >= REMIND_MIN_GAP
    ) {
      lines.push(`本次目标：${goal}\n继续围绕它推进，不要扩大范围；目标已经达成就停下来，向用户汇报结果。`);
      lastRemind = step;
      lastGoalRemind = step;
    }

    if (step - lastLoopRemind >= REMIND_MIN_GAP) {
      const recent = failures.filter((f) => f.step > step - LOOP_WINDOW);
      const counts = new Map<string, number>();
      for (const f of recent) counts.set(f.key, (counts.get(f.key) ?? 0) + 1);
      const hit = recent.find((f) => (counts.get(f.key) ?? 0) >= LOOP_FAILS);
      if (hit) {
        lines.push(
          `同一个操作（${hit.label}）最近已经失败 ${counts.get(hit.key)} 次。不要原样重试：先分析失败的原因，换一种办法；` +
            '如果需要用户提供信息或做决定，停下来说明情况并提问。',
        );
        lastLoopRemind = step;
      }
    }

    if (noProgress >= NO_PROGRESS_STEPS) {
      lines.push(
        `已经连续 ${noProgress} 步没有修改文件，任务清单也没有推进。回顾目标，判断当前方向是否正确；如果卡住了，向用户说明进展和阻碍，不要继续盲目尝试。` +
          '（如果这次任务本来就是调研、不需要修改文件，可以忽略这条。）',
      );
      noProgress = 0;
    }

    return lines.length ? withReminder(m, lines) : m;
  });
}
