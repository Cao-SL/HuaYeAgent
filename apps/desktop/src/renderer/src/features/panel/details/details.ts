import { routeEngine, type CanonicalMessage, type EngineRoute, type EngineRouteInput } from '@huaye/shared';
import { parseTodos, type TodoView } from '../../../lib/todo-plan';

/**
 * 最近一次 todo_write 写下的清单。与输入框上方的任务条不同，这里已全部完成的、上一轮留下的也显示：
 * 详情面板是用来回看的，不怕占位。
 *
 * @param liveInputs 正在流式输出的 todo_write 参数（按出现顺序），可能还不完整
 */
export function latestTodos(messages: readonly CanonicalMessage[], liveInputs: readonly unknown[]): TodoView[] {
  for (let i = liveInputs.length - 1; i >= 0; i--) {
    const todos = parseTodos(liveInputs[i]);
    if (todos) return todos;
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const { content } = messages[i]!;
    for (let k = content.length - 1; k >= 0; k--) {
      const b = content[k]!;
      const todos = b.type === 'tool_call' && b.name === 'todo_write' ? parseTodos(b.input) : null;
      if (todos) return todos;
    }
  }
  return [];
}

/**
 * 下一轮会用哪个引擎，规则与主进程一致。附件能不能交给 CLI 只有主进程知道，
 * 所以看最近一条回复是不是因为附件退回过：附件留在历史里，下一轮还会退回。
 */
export function currentEngine(messages: readonly CanonicalMessage[], input: Omit<EngineRouteInput, 'unsupportedAttachments'>): EngineRoute {
  const last = messages.findLast((m) => m.role === 'assistant');
  return routeEngine({ ...input, unsupportedAttachments: last?.meta?.engineFallback === 'attachments' });
}

/** AI 会读的项目说明文件，顺序与主进程 loadProjectMemory 相同：只读第一个存在的 */
export const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md', '.huaye/instructions.md'] as const;
export const NEW_MEMORY_FILE = MEMORY_FILES[0];

/** 从目录列表里挑出说明文件。Windows 和 macOS 的文件名不分大小写，agents.md 也会被读到 */
export function findMemoryFiles(paths: readonly string[]): string[] {
  const actual = new Map(paths.map((p) => [p.toLowerCase(), p]));
  return MEMORY_FILES.flatMap((name) => actual.get(name.toLowerCase()) ?? []);
}

export function affectsMemory(paths: readonly string[]): boolean {
  return paths.some((p) => p.toLowerCase() === '.huaye' || findMemoryFiles([p]).length > 0);
}
