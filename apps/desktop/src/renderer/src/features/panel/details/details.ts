import { MEMORY_FILES, NEW_MEMORY_FILE, findMemoryFiles } from '../../../lib/project-instructions';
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

export { MEMORY_FILES, NEW_MEMORY_FILE, findMemoryFiles };

/** paths 为空表示不知道哪些文件变了（远程项目里 AI 执行完命令之后），当作可能变了 */
export function affectsMemory(paths: readonly string[]): boolean {
  return paths.length === 0 || paths.some((p) => p.toLowerCase() === '.huaye' || findMemoryFiles([p]).length > 0);
}
