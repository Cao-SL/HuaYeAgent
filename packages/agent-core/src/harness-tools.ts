import { z } from 'zod';
import { summaryOf, type CanonicalMessage } from '@huaye/shared';
import { defineTool, textResult, type Tool, type ToolContext, type ToolOutput } from './tool';

// ───────────────────────── TodoWrite（ADR 0002 §6） ─────────────────────────

export const TODO_STATUSES = ['pending', 'in_progress', 'completed'] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
export interface TodoItem {
  content: string;
  status: TodoStatus;
  activeForm?: string;
}

/** 目标的长度上限：一两句话足够，太长说明是在复述讨论而不是归纳 */
export const TODO_GOAL_MAX = 500;

export interface TodoInput {
  todos: TodoItem[];
  /** 模型把讨论结论归纳成的本次目标；运行中的提醒和清单面板都用它 */
  goal?: string;
}

const todoSchema = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().min(1).describe('任务内容，祈使句，如"运行测试"'),
        status: z.enum(TODO_STATUSES),
        activeForm: z.string().optional().describe('进行中时显示的文字，如"正在运行测试"'),
      }),
    )
    .describe('完整的任务列表（每次传入全部任务，会整体替换旧列表）'),
  goal: z
    .string()
    .max(TODO_GOAL_MAX)
    .optional()
    .describe(
      '本次要达成的目标，一两句话：要交付什么、做到什么程度算完成。任务是多轮讨论定下来的，就按讨论的最终结论写，必要时注明已否定、不要做的方案。需求变化时更新；之后每次提交清单都带上。',
    ),
});

/**
 * 任务清单不落独立存储：UI 和提醒都从历史里最近一次 todo_write 调用推导，
 * 撤销 / 分支切换 / 重新生成时自然回到对应状态。
 */
export function createTodoWriteTool<S>(): Tool<TodoInput, S> {
  return defineTool<TodoInput, S>({
    name: 'todo_write',
    title: '任务清单',
    description:
      '创建和更新本次工作的任务清单，让用户看到进度。适用于 3 步以上的任务或用户一次提出多个要求时；单步的简单任务不要用。' +
      '每次传入完整列表；同一时间只能有一个 in_progress；开始某一步时标记 in_progress，做完立即标记 completed，不要攒到最后一起标记；' +
      '遇到阻碍时保持 in_progress 并新增一条描述需要解决的问题。' +
      '用 goal 写明本次目标，用户会在清单顶部看到它，可以借此确认你理解得对不对。',
    inputSchema: todoSchema,
    kind: 'read',
    readOnly: true,
    describe: (i) => ({ tool: 'todo_write', kind: 'read', ...summaryOf('action.todo', { count: i.todos.length }) }),
    async execute(i) {
      const doing = i.todos.filter((t) => t.status === 'in_progress').length;
      if (doing > 1) return textResult(`同一时间只能有一个任务处于 in_progress，当前有 ${doing} 个。请修正后重新提交完整列表。`, true);
      const done = i.todos.filter((t) => t.status === 'completed').length;
      const next = i.todos.find((t) => t.status === 'in_progress') ?? i.todos.find((t) => t.status === 'pending');
      return textResult(
        `任务清单已更新（${done}/${i.todos.length} 完成）。${next ? `当前：${next.content}。` : '全部完成。'}继续执行，完成一项就及时更新状态。`,
      );
    },
  });
}

/** 历史中最近一次成功的 todo_write 的任务列表 */
export function latestTodos(history: CanonicalMessage[]): TodoItem[] | null {
  return latestPlan(history)?.todos ?? null;
}

/**
 * 历史中最近一次成功的 todo_write：清单取最近一次；目标取最近一次写了 goal 的，
 * 因为模型更新进度时常常省略 goal，不能因此当作目标被清空。
 */
export function latestPlan(history: CanonicalMessage[]): TodoInput | null {
  const failed = new Set<string>();
  for (const m of history) for (const b of m.content) if (b.type === 'tool_result' && b.isError) failed.add(b.callId);
  let plan: TodoInput | null = null;
  for (let i = history.length - 1; i >= 0; i--) {
    const blocks = history[i]!.content;
    for (let j = blocks.length - 1; j >= 0; j--) {
      const b = blocks[j]!;
      if (b.type !== 'tool_call' || b.name !== 'todo_write' || failed.has(b.id)) continue;
      const parsed = parseTodoInput(b.input);
      if (!parsed) continue;
      if (!plan) plan = parsed;
      if (parsed.goal) return { ...plan, goal: parsed.goal };
    }
  }
  return plan;
}

/** 校验 todo_write 入参；目标去掉多余空白，空字符串视为没写 */
export function parseTodoInput(input: unknown): TodoInput | null {
  const parsed = todoSchema.safeParse(input);
  if (!parsed.success) return null;
  const goal = parsed.data.goal?.replace(/\s+/g, ' ').trim();
  return { todos: parsed.data.todos, ...(goal ? { goal } : {}) };
}

// ───────────────────────── Task 子代理（ADR 0002 §7） ─────────────────────────

export interface TaskInput {
  description: string;
  prompt: string;
  subagent_type?: 'explore' | 'general';
}

export type SubagentRunner<S> = (input: TaskInput, ctx: ToolContext<S>) => Promise<ToolOutput>;

export function createTaskTool<S>(runner: SubagentRunner<S>): Tool<TaskInput, S> {
  return defineTool<TaskInput, S>({
    name: 'task',
    title: '子代理',
    description:
      '派出一个子代理独立完成一项任务，它看不到当前对话，只返回最终结论，过程不占用你的上下文。' +
      '适合：大范围搜索代码、调研某个机制如何实现、并行调查多个互不相关的问题（一次回复里发起多个 task 即可并行）。' +
      'subagent_type=explore（默认）只读，用于搜索和调研；general 可以修改文件和执行命令。' +
      'prompt 要写清楚背景、目标和希望返回的内容格式，因为子代理只能看到这段文字。目标明确的单个文件读取或关键词搜索直接自己做，不要用 task。',
    inputSchema: z.object({
      description: z.string().min(1).describe('3-8 个字的任务简称，显示给用户'),
      prompt: z.string().min(1).describe('交给子代理的完整任务说明'),
      subagent_type: z.enum(['explore', 'general']).optional().describe('默认 explore'),
    }),
    kind: 'read',
    // explore 子代理只读，可与其他只读调用并发；general 的写操作在子代理内部逐个走权限判定
    readOnly: true,
    timeoutMs: 30 * 60_000,
    describe: (i) => ({ tool: 'task', kind: 'read', ...summaryOf('action.subagent', { description: i.description }) }),
    execute: (i, ctx) => runner(i, ctx),
  });
}

// ───────────────────────── Skill（ADR 0002 §8） ─────────────────────────

export interface SkillInfo {
  name: string;
  description: string;
  /** SKILL.md 所在目录，技能里引用的脚本、模板相对于它 */
  dir: string;
}

export interface SkillSource {
  list(): SkillInfo[];
  load(name: string): Promise<string | null>;
}

export function createSkillTool<S>(source: SkillSource): Tool<{ skill: string; args?: string }, S> {
  return defineTool<{ skill: string; args?: string }, S>({
    name: 'skill',
    title: '技能',
    description:
      '加载一个技能的完整说明。技能是用户或项目预先写好的做事方法（流程、规范、模板）。当用户的请求与提醒中列出的某个技能匹配时，先调用本工具加载，再严格按说明执行。',
    inputSchema: z.object({
      skill: z.string().min(1).describe('技能名称'),
      args: z.string().optional().describe('传给技能的参数（可选）'),
    }),
    kind: 'read',
    readOnly: true,
    describe: (i) => ({ tool: 'skill', kind: 'read', ...summaryOf('action.skill', { skill: i.skill }) }),
    async execute(i) {
      const all = source.list();
      const info = all.find((s) => s.name === i.skill) ?? all.find((s) => s.name.toLowerCase() === i.skill.toLowerCase());
      if (!info) return textResult(`没有名为「${i.skill}」的技能。可用技能：${all.map((s) => s.name).join('、') || '无'}。`, true);
      const body = await source.load(info.name);
      if (body === null) return textResult(`技能「${info.name}」的说明文件读取失败。`, true);
      return textResult(
        `<skill name="${info.name}" dir="${info.dir}">\n${body}\n</skill>${i.args ? `\n\n参数：${i.args}` : ''}\n\n请按以上技能说明执行；说明中的相对路径相对于 ${info.dir}。`,
      );
    },
  });
}

/** 解析 SKILL.md 的 frontmatter（name / description），只支持单行 key: value，足够覆盖常见写法 */
export function parseSkillFile(text: string, fallbackName: string): { name: string; description: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta: Record<string, string> = {};
  if (m) {
    for (const line of m[1]!.split(/\r?\n/)) {
      const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^["']|["']$/g, '');
    }
  }
  const body = m ? text.slice(m[0].length) : text;
  const firstPara = body.trim().split(/\r?\n\r?\n/)[0]?.replace(/^#+\s*/, '').trim() ?? '';
  return { name: meta.name || fallbackName, description: meta.description || firstPara.slice(0, 200), body };
}
