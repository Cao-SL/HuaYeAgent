import { ANTHROPIC_STYLE, internalInput, internalName } from '@huaye/agent-core';

/** profile 里没有、但 CLI 会用到的别名：子代理在流里叫 Agent，Windows 上可能用 PowerShell 代替 Bash */
const ALIASES: Record<string, string> = { Agent: 'task', PowerShell: 'shell' };

/** 宿主内置工具所在的 MCP 服务名。CLI 里叫 mcp__huaye__<内部 ID>，参数名不变 */
export const HOST_MCP_SERVER = 'huaye';
const HOST_PREFIX = `mcp__${HOST_MCP_SERVER}__`;

/** CLI 的工具名与参数 → 内部 ID 与内部参数名。不认识的原样返回，由权限层按未知工具处理。 */
export function toInternalCall(name: string, input: unknown): { name: string; input: unknown } {
  if (name.startsWith(HOST_PREFIX)) return { name: name.slice(HOST_PREFIX.length), input };
  const id = ALIASES[name] ?? internalName(ANTHROPIC_STYLE, name);
  return { name: id, input: internalInput(ANTHROPIC_STYLE, id, input) };
}
