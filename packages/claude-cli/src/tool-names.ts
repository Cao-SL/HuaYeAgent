import { ANTHROPIC_STYLE, internalInput, internalName } from '@huaye/agent-core';

/** profile 里没有、但 CLI 会用到的别名：子代理在流里叫 Agent，Windows 上可能用 PowerShell 代替 Bash */
const ALIASES: Record<string, string> = { Agent: 'task', PowerShell: 'shell' };

/** CLI 的工具名与参数 → 内部 ID 与内部参数名。不认识的原样返回，由权限层按未知工具处理。 */
export function toInternalCall(name: string, input: unknown): { name: string; input: unknown } {
  const id = ALIASES[name] ?? internalName(ANTHROPIC_STYLE, name);
  return { name: id, input: internalInput(ANTHROPIC_STYLE, id, input) };
}
