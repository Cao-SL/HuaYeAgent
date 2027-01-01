import { isHostCheckMessage, type CanonicalMessage, type ToolCallBlock } from '@huaye/shared';

export interface TodoView {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

export interface TodoPlan {
  todos: TodoView[];
  /** AI 归纳的本次目标（todo_write 的 goal）；省略时沿用同一轮里之前写过的 */
  goal?: string;
}

export function parseGoal(input: unknown): string | undefined {
  const goal = input && typeof input === 'object' ? (input as { goal?: unknown }).goal : undefined;
  const g = typeof goal === 'string' ? goal.replace(/\s+/g, ' ').trim() : '';
  return g || undefined;
}

export function parseTodos(input: unknown): TodoView[] | null {
  const list = input && typeof input === 'object' ? (input as { todos?: unknown }).todos : undefined;
  if (!Array.isArray(list)) return null;
  const out: TodoView[] = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') return null;
    const { content, status, activeForm } = t as Record<string, unknown>;
    if (typeof content !== 'string' || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) return null;
    out.push({ content, status, activeForm: typeof activeForm === 'string' ? activeForm : undefined });
  }
  return out;
}

/**
 * 当前任务清单：取最近一次 todo_write 的入参。清单只活在历史里，
 * 所以撤销、重新生成、切换分支后面板自然回到对应状态。
 * 上一轮留下的、已全部完成的清单不再显示，避免长期占位。
 * 目标取同一轮里最近一次写了 goal 的调用：AI 更新进度时常省略 goal，不能让目标一闪而过。
 *
 * @param liveInputs 正在流式输出的 todo_write 调用参数（按出现顺序）
 * @param running 是否有运行中的任务
 */
export function currentTodoPlan(messages: CanonicalMessage[], liveInputs: unknown[], running: boolean): TodoPlan | null {
  let todos: TodoView[] | null = null;
  /** 先看到的清单为准，之后只为找目标继续往前翻：'stop' 表示不显示面板，'skip' 表示接着往前找 */
  const visit = (input: unknown): TodoPlan | 'skip' | 'stop' => {
    const parsed = parseTodos(input);
    if (!todos) {
      if (!parsed || !(running || parsed.some((t) => t.status !== 'completed'))) return 'stop';
      todos = parsed;
    } else if (!parsed) return 'skip';
    const goal = parseGoal(input);
    return goal ? { todos, goal } : 'skip';
  };

  for (let k = liveInputs.length - 1; k >= 0; k--) {
    // 流式输出中的调用参数可能还不完整，解析失败就看更早的
    if (!todos && !parseTodos(liveInputs[k])) continue;
    const r = visit(liveInputs[k]);
    if (r === 'stop') return null;
    if (r !== 'skip') return r;
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    // 钩子的输出、引用核对的结果不是用户说的话，没有开始新的一轮
    if (m.role === 'user' && !isHostCheckMessage(m) && !m.content.some((b) => b.type === 'tool_result')) {
      // 找到清单后，目标只在同一轮里找
      if (todos) return { todos };
      // 越过了本轮用户消息：只在运行中沿用上一轮未完成的清单
      if (!running) return null;
    }
    const calls = m.content.filter((b): b is ToolCallBlock => b.type === 'tool_call' && b.name === 'todo_write').reverse();
    for (const call of calls) {
      const r = visit(call.input);
      if (r === 'stop') return null;
      if (r !== 'skip') return r;
    }
  }
  return todos ? { todos } : null;
}
