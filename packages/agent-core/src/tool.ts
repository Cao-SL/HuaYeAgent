import { z } from 'zod';
import type {
  ActionDescriptor,
  DisplayBlock,
  GuardedFs,
  ImageBlock,
  SandboxExecutor,
  TextBlock,
  ToolKind,
  ToolSpec,
} from '@huaye/shared';
import type { FileReadState } from './read-state';

export interface ToolDescribeContext {
  cwd: string;
  projectRoot: string | null;
  resolvePath(p: string): string;
}

export interface ToolContext<S = unknown> {
  cwd: string;
  projectRoot: string | null;
  conversationId: string;
  runId: string;
  callId: string;
  fs: GuardedFs;
  /** 无项目或禁用执行时为 null */
  exec: SandboxExecutor | null;
  signal: AbortSignal;
  progress(text: string): void;
  /** 本会话的文件读取状态：read 写入，edit / write 校验（ADR 0002 §3） */
  readState: FileReadState;
  /** 宿主注入的业务服务（媒体、PPT、资产等），由 @huaye/tools 定义具体类型 */
  services: S;
}

export interface ToolOutput {
  content: Array<TextBlock | ImageBlock>;
  isError?: boolean;
  display?: DisplayBlock[];
}

export interface Tool<I = unknown, S = unknown> {
  name: string;
  /** 给人看的名称 */
  title: string;
  description: string;
  inputSchema: z.ZodType<I>;
  /** 覆盖由 zod 生成的 JSON Schema（如 PPT 工具已有手工优化、兼容 Gemini 的 schema） */
  jsonSchema?: Record<string, unknown>;
  kind: ToolKind;
  /** 只读工具可与其他只读工具并发执行 */
  readOnly?: boolean;
  /** 单次执行超时（毫秒），默认 120s；0 表示不限时 */
  timeoutMs?: number;
  /**
   * 执行过程就是在等用户操作（如提问），可能等很久。CLI 引擎据此改在权限闸门里执行：
   * MCP 调用挂几分钟就会被 CLI 中断，闸门不会。子代理不提供这类工具。
   */
  awaitsUser?: boolean;
  /**
   * 一次执行可能要很多分钟（如编排一批子代理）。CLI 引擎据此改在权限闸门里执行，理由同 awaitsUser；
   * 和它不同的是这类工具不等用户操作
   */
  longRunning?: boolean;
  /** 只给主代理用。子代理看不到完整的对话，不该由它做影响以后会话的决定（如存、删记忆） */
  mainAgentOnly?: boolean;
  /**
   * deferred：不常驻 tools 列表，只在提醒里列出名字，模型用 tool_search 加载后才可调用（ADR 0002 §5）。
   * 用于不常用、schema 又大的工具（媒体、PPT、MCP），避免挤占上下文和干扰工具选择。
   */
  loading?: 'eager' | 'deferred';
  /** 一句话说明，用于 deferred 工具列表；缺省取 description 第一句 */
  summary?: string;
  /** 较长的使用指南：不放常驻 system，随 tool_search 加载时一并返回 */
  guide?: string;
  describe(input: I, ctx: ToolDescribeContext): ActionDescriptor;
  execute(input: I, ctx: ToolContext<S>): Promise<ToolOutput>;
}

/** 便于类型推断的工具定义助手 */
export function defineTool<I, S = unknown>(t: Tool<I, S>): Tool<I, S> {
  return t;
}

export function textResult(text: string, isError = false): ToolOutput {
  return { content: [{ type: 'text', text }], isError };
}

/** zod → 各家都能接受的 JSON Schema（去掉 $schema，内联定义） */
export function toToolSpec(tool: Tool<unknown, unknown>): ToolSpec {
  if (tool.jsonSchema) return { name: tool.name, description: tool.description, inputSchema: tool.jsonSchema };
  const schema = z.toJSONSchema(tool.inputSchema, { target: 'draft-2020-12', unrepresentable: 'any' }) as Record<
    string,
    unknown
  >;
  delete schema.$schema;
  return { name: tool.name, description: tool.description, inputSchema: schema };
}

export class ToolRegistry<S = unknown> {
  private readonly tools = new Map<string, Tool<unknown, S>>();

  register<I>(tool: Tool<I, S>): this {
    this.tools.set(tool.name, tool as unknown as Tool<unknown, S>);
    return this;
  }

  unregister(name: string): void {
    this.tools.delete(name);
  }

  get(name: string): Tool<unknown, S> | undefined {
    return this.tools.get(name);
  }

  list(): Array<Tool<unknown, S>> {
    return [...this.tools.values()];
  }

  specs(filter?: (t: Tool<unknown, S>) => boolean): ToolSpec[] {
    return this.list()
      .filter((t) => (filter ? filter(t) : true))
      .map((t) => toToolSpec(t as Tool<unknown, unknown>));
  }
}
