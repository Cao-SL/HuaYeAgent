import type { Tool } from '@huaye/agent-core';
import type { ToolServices } from '@huaye/tools';

/** 一次运行的范围：工具据此只操作当前会话 / 项目 */
export interface HostToolScope {
  conversationId: string;
  projectId?: string;
  projectRoot: string | null;
}

export type HostTool = Tool<unknown, ToolServices>;
export type HostToolFactory = (scope: HostToolScope) => HostTool[];

/**
 * 主进程自己实现的工具（要用到窗口、数据库、子进程管理这些只有主进程有的东西）。
 * 每组工具在自己的文件里导出一个工厂，在 index.ts 启动时 register；AgentService 每次运行时取一遍。
 */
const factories: HostToolFactory[] = [];

export function registerHostTools(factory: HostToolFactory): void {
  factories.push(factory);
}

export function hostToolsFor(scope: HostToolScope): HostTool[] {
  return factories.flatMap((f) => f(scope));
}
