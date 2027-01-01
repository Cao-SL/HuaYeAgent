import {
  COMPUTER_ACCESS_TOOL,
  ComputerAccessInputSchema,
  type ComputerAccessRequest,
  type ComputerAccessResultBlock,
  type ComputerApp,
  type ToolCallBlock,
  type ToolResultBlock,
} from '@huaye/shared';
import { toolId } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';

export type AccessSegment = { kind: 'access'; call: ToolCallBlock } | { kind: 'calls'; calls: ToolCallBlock[] };

/** 把授权申请从相邻的调用里拆出来：合进一行摘要的话，等用户点的卡片就看不见了。别的扩展里的同名工具不算 */
export function splitAccess(calls: ToolCallBlock[]): AccessSegment[] {
  const out: AccessSegment[] = [];
  for (const call of calls) {
    const last = out.at(-1);
    if (toolId(call.name) === COMPUTER_ACCESS_TOOL) out.push({ kind: 'access', call });
    else if (last?.kind === 'calls') last.calls.push(call);
    else out.push({ kind: 'calls', calls: [call] });
  }
  return out;
}

export type AccessPhase =
  | { kind: 'waiting'; request: ComputerAccessRequest }
  | { kind: 'decided'; block: ComputerAccessResultBlock }
  | { kind: 'cancelled' }
  /** 还没有申请可点、没对上程序、出错等，按普通工具调用显示 */
  | { kind: 'plain' };

/**
 * 停止或插话打断时，两种引擎写进结果的固定说法。结果里没有别的标记能区分「被打断」和「工具自己报错」；
 * 认不出来时按普通的失败显示，点开能看到原文，不会说错。
 */
const INTERRUPTED = /^(?:用户中断了操作|用户插话，操作已中断|操作已取消|工具执行出错：(?:已取消|cancelled)$)/;

const wasInterrupted = (r: ToolResultBlock): boolean => r.content.some((b) => b.type === 'text' && INTERRUPTED.test(b.text.trim()));

export interface AccessFacts {
  callId: string;
  status: ToolStatus;
  result?: ToolResultBlock;
  /** 这一轮还在运行 */
  live: boolean;
  /** 这个会话正在等用户决定的申请，不一定是这一次调用的 */
  pending?: ComputerAccessRequest | null;
  /** 这个窗口刚提交的决定 */
  decided?: ComputerAccessResultBlock;
}

export function accessPhase({ callId, status, result, live, pending, decided }: AccessFacts): AccessPhase {
  if (result) {
    const block = result.display?.find((b) => b.type === 'computer_access_result');
    if (block) return { kind: 'decided', block };
    return { kind: result.isError && wasInterrupted(result) ? 'cancelled' : 'plain' };
  }
  // 还在运行却失败了，是钩子拦下或工具报错，原因在普通的工具行里显示
  if (status === 'error') return { kind: live ? 'plain' : 'cancelled' };
  // 以主进程说的为准：只有它确实在等这一次调用，才给可以点的按钮。CLI 引擎会在消息收完之前就开始等，那时是 pending
  if ((status === 'running' || status === 'pending') && pending?.callId === callId) return { kind: 'waiting', request: pending };
  return decided ? { kind: 'decided', block: decided } : { kind: 'plain' };
}

/** 卡片上还勾着的程序 */
export function checkedApps(request: ComputerAccessRequest, unchecked: readonly string[] = []): ComputerApp[] {
  return request.apps.filter((a) => !unchecked.includes(a.id));
}

/** 决定里同意的和没同意的程序名 */
export function decisionNames({ apps, allowed }: ComputerAccessResultBlock): { allowed: string[]; refused: string[] } {
  const yes = apps.filter((a) => allowed.includes(a.exe));
  const no = apps.filter((a) => !allowed.includes(a.exe));
  return { allowed: yes.map((a) => a.name), refused: no.map((a) => a.name) };
}

/** 模型申请时写的程序名；参数不合格时为空 */
export function requestedNames(call: Pick<ToolCallBlock, 'input'>): string[] {
  return ComputerAccessInputSchema.safeParse(call.input).data?.apps ?? [];
}

/**
 * 卡片出现后这么久之内不响应快捷键。卡片是 AI 让它出现的，时机用户预料不到：
 * 正要按给别处的 Y（比如上一张审批卡）落到刚冒出来的这张上，就等于替用户同意了看屏幕。
 */
export const ACCESS_KEY_GUARD_MS = 800;

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat' | 'defaultPrevented'>;

/** 和审批卡一样用 Y / N。按住不放的重复按键不算：上一张审批卡的 Y 还没松开时，不能把这张也点了 */
export function accessShortcut(e: KeyLike): 'allow' | 'deny' | null {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return null;
  const k = e.key.toLowerCase();
  return k === 'y' ? 'allow' : k === 'n' ? 'deny' : null;
}
