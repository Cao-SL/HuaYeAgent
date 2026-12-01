import type { CanonicalMessage, ContentBlock, ModelProvider, ToolSpec } from '@huaye/shared';
import { toToolSpec, type Tool } from './tool';

/**
 * HarnessProfile（ADR 0002 §2）：同一套内部工具，按模型换成它在训练里最熟悉的"外观"。
 *
 * 内部 ID（read_file、shell…）是唯一事实来源：历史、权限、审计、UI 只认内部 ID 与内部参数名。
 * profile 只在两个边界生效：发请求时把工具与历史翻译成对外名称，收到工具调用时翻译回来。
 */
export interface HarnessProfile {
  id: 'anthropic-style' | 'codex-style';
  match(model: string, protocol: ModelProvider['config']['protocol']): boolean;
  /** 对外工具名，未列出的沿用内部 ID */
  toolNames: Partial<Record<string, string>>;
  /** 顶层参数改名：内部参数名 → 对外参数名 */
  paramNames: Partial<Record<string, Record<string, string>>>;
  /** 覆盖描述；内部校验仍以 Tool.inputSchema 为准 */
  toolOverrides: Partial<Record<string, { description?: string }>>;
  /** 本 profile 启用哪些工具（传入已注册的内部 ID） */
  enabledTools(all: string[]): string[];
  /** 拼到静态 system 中的片段 */
  systemPromptSections: string[];
  /**
   * 动态信息的注入通道。目前两个 profile 都用 user-reminder：
   * 会话中途的 system 消息在各家兼容实现里支持参差，user 消息里的文本块是唯一处处可用的方式。
   */
  reminderChannel: 'system-message' | 'user-reminder';
}

const FILE_PATH = { path: 'file_path' };

export const ANTHROPIC_STYLE: HarnessProfile = {
  id: 'anthropic-style',
  match: () => true,
  toolNames: {
    read_file: 'Read',
    write_file: 'Write',
    edit_file: 'Edit',
    list_dir: 'LS',
    glob: 'Glob',
    grep: 'Grep',
    shell: 'Bash',
    web_fetch: 'WebFetch',
    web_search: 'WebSearch',
    todo_write: 'TodoWrite',
    task: 'Task',
    tool_search: 'ToolSearch',
    skill: 'Skill',
  },
  paramNames: {
    read_file: FILE_PATH,
    write_file: FILE_PATH,
    edit_file: FILE_PATH,
    grep: { case_insensitive: '-i', context: '-C', before: '-B', after: '-A' },
    shell: { timeout_ms: 'timeout' },
  },
  toolOverrides: {},
  enabledTools: (all) => all.filter((t) => t !== 'apply_patch'),
  systemPromptSections: [
    `## 修改文件
- 修改已有文件优先用 Edit 做精确替换；只有新建文件或整体重写时才用 Write。
- 编辑前必须先 Read 该文件（工具会拒绝编辑没读过或读后被改动的文件）；编辑成功后不需要再读一遍确认。
- 一次回复里可以并行发起多个互不依赖的只读调用（例如同时 Read 几个文件、同时 Grep 几个关键词）。`,
  ],
  reminderChannel: 'user-reminder',
};

export const CODEX_STYLE: HarnessProfile = {
  id: 'codex-style',
  // GPT 系列在 shell + apply_patch 这套工具上训练得最充分
  match: (model, protocol) => protocol === 'openai' && /^(gpt-|o\d|codex)/i.test(model.replace(/^.*\//, '')),
  toolNames: { todo_write: 'update_plan' },
  paramNames: { shell: { timeout_ms: 'timeout_ms' } },
  toolOverrides: {},
  enabledTools: (all) =>
    all.includes('apply_patch') ? all.filter((t) => t !== 'edit_file' && t !== 'write_file') : all,
  systemPromptSections: [
    `## 修改文件
- 用 apply_patch 修改文件，补丁格式：以 "*** Begin Patch" 开头、"*** End Patch" 结尾；每个文件用 "*** Add File: 路径" / "*** Update File: 路径" / "*** Delete File: 路径" 开始；
  Update 的每个片段以 "@@" 开头，上下文行以空格开头，删除行以 "-" 开头，新增行以 "+" 开头。修改前先读取文件，确保上下文行与文件一致。
- 不要用 shell 里的 echo/sed/cat 重定向去改文件；读文件可以用 read_file 或 shell。`,
  ],
  reminderChannel: 'user-reminder',
};

export const HARNESS_PROFILES: HarnessProfile[] = [CODEX_STYLE, ANTHROPIC_STYLE];

export function selectProfile(model: string, protocol: ModelProvider['config']['protocol']): HarnessProfile {
  return HARNESS_PROFILES.find((p) => p.match(model, protocol)) ?? ANTHROPIC_STYLE;
}

/** 内部 ID → 对外名称 */
export function externalName(profile: HarnessProfile | undefined, id: string): string {
  return profile?.toolNames[id] ?? id;
}

/** 对外名称 → 内部 ID；不认识的原样返回（由循环报"未知工具"） */
export function internalName(profile: HarnessProfile | undefined, name: string): string {
  if (!profile) return name;
  for (const [id, ext] of Object.entries(profile.toolNames)) if (ext === name) return id;
  return name;
}

function renameKeys(input: unknown, map: Record<string, string> | undefined, reverse: boolean): unknown {
  if (!map || !input || typeof input !== 'object' || Array.isArray(input)) return input;
  const lookup = reverse ? Object.fromEntries(Object.entries(map).map(([a, b]) => [b, a])) : map;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const nk = lookup[k] ?? k;
    // 模型偶尔同时给出内部名与对外名，以对外名（profile 告诉它的那个）为准
    if (reverse && nk in out && k === nk) continue;
    out[nk] = v;
  }
  return out;
}

/** 工具输入：内部参数 → 对外参数（发回历史时用） */
export function externalInput(profile: HarnessProfile | undefined, id: string, input: unknown): unknown {
  return renameKeys(input, profile?.paramNames[id], false);
}

/** 工具输入：对外参数 → 内部参数（收到调用时用） */
export function internalInput(profile: HarnessProfile | undefined, id: string, input: unknown): unknown {
  return renameKeys(input, profile?.paramNames[id], true);
}

/** 键排序后的深拷贝：tools 前缀逐字节稳定，缓存才不会无故失效（ADR 0002 §4） */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

function renameSchema(schema: Record<string, unknown>, map: Record<string, string> | undefined): Record<string, unknown> {
  if (!map) return schema;
  const props = schema.properties as Record<string, unknown> | undefined;
  if (!props) return schema;
  const next: Record<string, unknown> = { ...schema, properties: Object.fromEntries(Object.entries(props).map(([k, v]) => [map[k] ?? k, v])) };
  if (Array.isArray(schema.required)) next.required = (schema.required as string[]).map((k) => map[k] ?? k);
  return next;
}

/**
 * 生成发给模型的 tools 列表：只含 eager 工具与已加载的 deferred 工具，按对外名称排序。
 * 排序保证"加载新工具"之外的任何情况下 tools 前缀都不变。
 */
export function exposeTools<S>(
  tools: Array<Tool<unknown, S>>,
  profile: HarnessProfile | undefined,
  loadedDeferred: ReadonlySet<string> = new Set(),
): ToolSpec[] {
  const ids = tools.map((t) => t.name);
  const enabled = new Set(profile ? profile.enabledTools(ids) : ids);
  return tools
    .filter((t) => enabled.has(t.name) && (t.loading !== 'deferred' || loadedDeferred.has(t.name)))
    .map((t) => {
      const spec = toToolSpec(t as Tool<unknown, unknown>);
      return {
        name: externalName(profile, t.name),
        description: profile?.toolOverrides[t.name]?.description ?? spec.description,
        inputSchema: sortKeys(renameSchema(spec.inputSchema, profile?.paramNames[t.name])) as Record<string, unknown>,
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 把历史里的工具调用与结果换成对外名称和参数名 */
export function toExternalHistory(messages: CanonicalMessage[], profile: HarnessProfile | undefined): CanonicalMessage[] {
  if (!profile) return messages;
  return messages.map((m) => {
    if (!m.content.some((b) => b.type === 'tool_call' || b.type === 'tool_result')) return m;
    const content = m.content.map((b): ContentBlock => {
      if (b.type === 'tool_call') return { ...b, name: externalName(profile, b.name), input: externalInput(profile, b.name, b.input) };
      if (b.type === 'tool_result') return { ...b, name: externalName(profile, b.name) };
      return b;
    });
    return { ...m, content };
  });
}
