import { z } from 'zod';
import type {
  ActionDescriptor,
  DeckBlock,
  GuardedFs,
  ImageBlock,
  MediaOutputBlock,
  SandboxExecutor,
  TextBlock,
  ToolKind,
  ToolSpec,
} from '@huaye/shared';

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
  /** 宿主注入的业务服务（媒体、PPT、资产等），由 @huaye/tools 定义具体类型 */
  services: S;
}

export interface ToolOutput {
  content: Array<TextBlock | ImageBlock>;
  isError?: boolean;
  display?: Array<MediaOutputBlock | DeckBlock>;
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
  /** 单次执行超时（毫秒），默认 120s */
  timeoutMs?: number;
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
