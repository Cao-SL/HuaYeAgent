import { messageText, newId, type ActionDescriptor, type CanonicalMessage } from '@huaye/shared';

/**
 * 钩子在引擎里的接口。运行命令、匹配规则、计数都在宿主那边；
 * 这里只约定两种引擎在哪几处调用它，以及交给模型的文字怎么写（两种引擎要一样）。
 */

export interface HookCall {
  callId: string;
  action: ActionDescriptor;
}

export interface ToolHooks {
  /** 工具调用前。block 是钩子的输出（可以为空串）；给了就不执行这次调用 */
  beforeTool(call: HookCall, signal: AbortSignal): Promise<{ block?: string }>;
  /** 工具成功之后。feedback 是钩子的输出；给了就附在结果后面交给模型 */
  afterTool(call: HookCall, signal: AbortSignal): Promise<{ feedback?: string }>;
}

const shown = (output: string): string => output.trim() || '（钩子没有输出）';

/** 调用前被钩子拦下时，代替工具结果交给模型的文字 */
export function hookBlockText(output: string): string {
  return `用户配置的钩子拦下了这个操作，没有执行。钩子的输出：\n${shown(output)}\n\n这是用户设的检查，不要换一种写法绕过；按输出里的要求调整，或者向用户说明情况。`;
}

/** 调用后钩子有反馈时，附在工具结果后面的文字 */
export function hookFeedbackText(output: string): string {
  // 措辞要明确这是没通过的检查：只写「请据此处理」时，实测模型会把它当成附带的说明而不去做
  return `[钩子的反馈] 用户配置的钩子在这一步之后做了检查，没有通过。先按下面的输出处理好，再继续；处理不了就向用户说明原因。\n${shown(output)}`;
}

/** 「一轮结束时」的钩子没有通过时交给模型的文字 */
export function hookTurnEndText(output: string): string {
  return `用户配置的「一轮结束时」钩子没有通过，输出如下。请处理后再结束；处理不了就向用户说明原因。\n\n${shown(output)}`;
}

/**
 * 「一轮结束时」钩子的反馈，存成一条带标记的用户角色消息：协议上只有用户消息能让模型接着做，
 * 但它不是用户说的话，界面和自动模式的判断器都靠 meta.hook 把它区分开
 */
export function hookTurnEndMessage(command: string, output: string): CanonicalMessage {
  return {
    id: newId('msg'),
    role: 'user',
    content: [{ type: 'text', text: hookTurnEndText(output) }],
    createdAt: Date.now(),
    meta: { hook: { command } },
  };
}

/** 运行被打断时返回 null；钩子抛错时用 fallback：钩子自己出毛病不能让这次调用失败 */
async function settled<T>(run: (signal: AbortSignal) => Promise<T>, fallback: T, signal: AbortSignal): Promise<{ value: T } | null> {
  if (signal.aborted) return null;
  let stop: (() => void) | undefined;
  // 结束钩子的进程要花时间，不能让「停止」等它
  const aborted = new Promise<null>((resolve) => {
    stop = () => resolve(null);
    signal.addEventListener('abort', stop, { once: true });
  });
  const ran = (async () => run(signal))().then(
    (value) => ({ value }),
    () => ({ value: fallback }),
  );
  try {
    const r = await Promise.race([ran, aborted]);
    // 结果和打断同时到达时以打断为准，与自动审核一致
    return signal.aborted ? null : r;
  } finally {
    if (stop) signal.removeEventListener('abort', stop);
  }
}

export type BeforeToolStep =
  | { kind: 'pass' }
  /** text 代替工具结果交给模型 */
  | { kind: 'block'; text: string }
  /** 钩子运行期间被停止或插话打断 */
  | { kind: 'interrupted' };

/** 规则判断之后、审核和审批之前的一步，两种引擎共用 */
export async function runBeforeTool(hooks: ToolHooks | undefined, call: HookCall, signal: AbortSignal): Promise<BeforeToolStep> {
  if (!hooks) return { kind: 'pass' };
  const r = await settled((s) => hooks.beforeTool(call, s), {}, signal);
  if (!r) return { kind: 'interrupted' };
  return r.value.block === undefined ? { kind: 'pass' } : { kind: 'block', text: hookBlockText(r.value.block) };
}

/** 工具成功之后的一步，返回要附给模型的文字。被打断时也是 null：工具已经执行过，它的结果不能因此作废 */
export async function runAfterTool(hooks: ToolHooks | undefined, call: HookCall, signal: AbortSignal): Promise<string | null> {
  if (!hooks) return null;
  const r = await settled((s) => hooks.afterTool(call, s), {}, signal);
  return r?.value.feedback === undefined ? null : hookFeedbackText(r.value.feedback);
}

/** 这一轮最后一段回答 */
export interface LastAnswer {
  text: string;
}

/** 一轮结束前的检查（「一轮结束时」的钩子、研究的引用核对）由宿主以这个形状提供；返回消息表示还不能结束，把它交给模型接着做 */
export type BeforeEnd = (signal: AbortSignal, last: LastAnswer) => Promise<CanonicalMessage | null>;

/**
 * 这一轮到目前为止的「回答」：最后一次工具调用之后、最后一条不是助手的消息（工具结果、宿主的检查、
 * 用户中途说的话）之后，助手说的全部文字。
 * 不只取最后一条：模型写完报告后可能再被催一次（以为它还没做完），补一句不带链接的小结，
 * 那时要核对的、要算引用的仍然是前面那份报告。被退回过的回答在检查消息之前，不算
 */
export function trailingAnswer(messages: ReadonlyArray<Pick<CanonicalMessage, 'role' | 'content'>>): string {
  const parts: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'assistant' || m.content.some((b) => b.type === 'tool_call')) break;
    const text = messageText(m).trim();
    if (text) parts.unshift(text);
  }
  return parts.join('\n\n');
}

export async function runBeforeEnd(beforeEnd: BeforeEnd | undefined, signal: AbortSignal, last: LastAnswer): Promise<CanonicalMessage | null> {
  if (!beforeEnd) return null;
  return (await settled((s) => beforeEnd(s, last), null, signal))?.value ?? null;
}
