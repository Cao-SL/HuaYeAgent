import type { CanonicalMessage } from '@huaye/shared';
import type { Tool, ToolOutput } from '@huaye/agent-core';
import type { DevServerInfo } from '../shared/api';

/**
 * 自动验证：项目的开发服务器在运行时，提醒模型改完文件后用浏览器看一眼结果。
 * 这里只产出提醒文本和附加方式，由 AgentService 决定何时附加。
 */

export interface VerifyState {
  enabled: boolean;
  servers: readonly DevServerInfo[];
}

export interface AutoVerifyInput extends VerifyState {
  /** 本轮是否成功改过文件 */
  wroteFiles: boolean;
  /** 工具的内部名 → 模型看到的名字；CLI 引擎里带 MCP 前缀 */
  toolName?: (id: string) => string;
}

const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'notebook_edit', 'apply_patch']);

function runningList(s: VerifyState): string | null {
  if (!s.enabled) return null;
  const running = s.servers.filter((x) => x.status === 'running' && x.url);
  return running.length ? running.map((x) => `${x.name}（${x.url}）`).join('、') : null;
}

const steps = (name: (id: string) => string) =>
  `用 ${name('browser_navigate')} 打开受影响的页面，再用 ${name('browser_screenshot')} 看画面、用 ${name('browser_console')} 看有没有报错，发现问题就修好再结束`;

/** 改过文件之后给模型的提醒；不需要提醒时返回 null */
export function autoVerifyReminder(i: AutoVerifyInput): string | null {
  const list = i.wroteFiles ? runningList(i) : null;
  if (!list) return null;
  return (
    `开发服务器正在运行：${list}。全部改完之后、结束这一轮之前，如果改动会影响页面，${steps(i.toolName ?? ((x) => x))}。` +
    '改动和页面无关时不用检查。每轮检查一次就够，不要每改一个文件都检查。'
  );
}

/** 写在一轮开头的版本：CLI 引擎的改文件工具由 CLI 自己执行，没法在它的结果后面追加提醒 */
export function autoVerifyTurnNote(s: VerifyState, toolName: (id: string) => string = (x) => x): string | null {
  const list = runningList(s);
  if (!list) return null;
  return `开发服务器正在运行：${list}。如果这一轮修改了会影响页面的文件，全部改完之后、结束之前，${steps(toolName)}。没有改这类文件就不用检查。`;
}

const block = (text: string) => ({ type: 'text' as const, text: `<system-reminder>\n${text}\n</system-reminder>` });

/** 把提醒附在本轮用户消息的末尾 */
export function appendTurnNote(history: CanonicalMessage[], note: string | null): CanonicalMessage[] {
  const last = history.at(-1);
  if (!note || last?.role !== 'user') return history;
  return [...history.slice(0, -1), { ...last, content: [...last.content, block(note)] }];
}

/**
 * 包住改文件的工具：本轮第一次改成功时，把提醒附在结果后面。
 * 提醒随工具结果存进历史，之后每次请求都逐字节相同，不会让前缀缓存失效。
 * 每轮运行新建一个；其他工具原样返回。
 */
export function createAutoVerify<S>(state: () => VerifyState | null, toolName?: (id: string) => string): (tool: Tool<unknown, S>) => Tool<unknown, S> {
  let reminded = false;
  return (tool) => {
    if (!WRITE_TOOLS.has(tool.name)) return tool;
    return {
      ...tool,
      execute: async (input, ctx): Promise<ToolOutput> => {
        const out = await tool.execute(input, ctx);
        if (out.isError || reminded) return out;
        const s = state();
        const text = s && autoVerifyReminder({ ...s, wroteFiles: true, ...(toolName ? { toolName } : {}) });
        if (!text) return out;
        reminded = true;
        return { ...out, content: [...out.content, block(text)] };
      },
    };
  };
}
