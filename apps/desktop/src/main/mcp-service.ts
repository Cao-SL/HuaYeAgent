import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { defineTool, type Tool, type ToolOutput } from '@huaye/agent-core';
import { summaryOf, type ImageBlock, type McpServerRecord, type TextBlock } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { ToolServices } from '@huaye/tools';
import type { McpStatus } from '../shared/api';
import { mt } from './i18n';
import { absoluteCommand } from './win-command';

interface McpToolDef {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; title?: string };
}

interface Conn {
  server: McpServerRecord;
  client: Client | null;
  status: McpStatus;
  tools: McpToolDef[];
}

const CallResultSchema = z.object({
  content: z
    .array(
      z.union([
        z.object({ type: z.literal('text'), text: z.string() }),
        z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
        z.looseObject({ type: z.string() }),
      ]),
    )
    .optional(),
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
});

/** 工具名只允许字母数字下划线，且各家协议限制 64 字符 */
function toolName(server: string, tool: string): string {
  const s = `mcp__${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  return s.length > 64 ? s.slice(0, 64) : s;
}

/** 连接用户配置的 MCP 服务器，把它们的工具注册为 Agent 工具 */
export class McpService {
  private readonly conns = new Map<string, Conn>();

  constructor(
    private readonly store: Store,
    private readonly onStatus: (s: McpStatus[]) => void,
  ) {}

  status(): McpStatus[] {
    return [...this.conns.values()].map((c) => c.status);
  }

  async startAll(): Promise<void> {
    await Promise.all(this.store.listMcpServers().filter((s) => s.enabled).map((s) => this.connect(s)));
  }

  async reconnect(id: string): Promise<void> {
    await this.disconnect(id);
    const s = this.store.listMcpServers().find((x) => x.id === id);
    if (s?.enabled) await this.connect(s);
    this.emit();
  }

  async disconnect(id: string): Promise<void> {
    const c = this.conns.get(id);
    this.conns.delete(id);
    if (c?.client) await c.client.close().catch(() => undefined);
    this.emit();
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.conns.keys()].map((id) => this.disconnect(id)));
  }

  private emit(): void {
    this.onStatus(this.status());
  }

  private async connect(server: McpServerRecord): Promise<void> {
    const conn: Conn = { server, client: null, tools: [], status: { id: server.id, state: 'connecting', tools: [] } };
    this.conns.set(server.id, conn);
    this.emit();
    try {
      const client = new Client({ name: 'huaye-agent', version: '0.1.0' });
      if (server.transport === 'stdio') {
        if (!server.command) throw new Error(mt('mcp.noCommand'));
        const env = { ...(process.env as Record<string, string>), ...(server.env ?? {}) };
        await client.connect(
          new StdioClientTransport({
            command: absoluteCommand(server.command, env),
            args: server.args ?? [],
            env,
            stderr: 'ignore',
          }),
        );
      } else {
        if (!server.url) throw new Error(mt('mcp.noUrl'));
        await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
      }
      const { tools } = await client.listTools();
      conn.client = client;
      conn.tools = tools as McpToolDef[];
      conn.status = { id: server.id, state: 'connected', tools: conn.tools.map((t) => t.name) };
    } catch (e) {
      conn.status = { id: server.id, state: 'error', error: (e as Error).message, tools: [] };
    }
    if (this.conns.get(server.id) === conn) this.emit();
  }

  /** 当前所有已连接服务器的工具（每次运行时取最新） */
  tools(): Tool<unknown, ToolServices>[] {
    const out: Tool<unknown, ToolServices>[] = [];
    for (const conn of this.conns.values()) {
      const client = conn.client;
      if (!client) continue;
      for (const def of conn.tools) {
        const name = toolName(conn.server.name, def.name);
        const readOnly = !!def.annotations?.readOnlyHint;
        out.push(
          defineTool<Record<string, unknown>, ToolServices>({
            name,
            title: def.annotations?.title ?? `${conn.server.name} · ${def.name}`,
            description: `[MCP: ${conn.server.name}] ${def.description ?? def.name}`,
            inputSchema: z.record(z.string(), z.unknown()),
            jsonSchema: { type: 'object', ...def.inputSchema },
            kind: readOnly ? 'read' : conn.server.transport === 'http' ? 'network' : 'execute',
            readOnly,
            timeoutMs: 300_000,
            describe: (i) => ({
              tool: name,
              kind: readOnly ? 'read' : 'execute',
              ...(Object.keys(i).length
                ? summaryOf('action.mcpArgs', { server: conn.server.name, tool: def.name, args: JSON.stringify(i).slice(0, 120) })
                : summaryOf('action.mcp', { server: conn.server.name, tool: def.name })),
            }),
            execute: async (input, ctx): Promise<ToolOutput> => {
              const raw = await client.callTool({ name: def.name, arguments: input }, undefined, { signal: ctx.signal });
              const r = CallResultSchema.parse(raw);
              const content: Array<TextBlock | ImageBlock> = [];
              for (const b of r.content ?? []) {
                if (b.type === 'text' && 'text' in b && typeof b.text === 'string') content.push({ type: 'text', text: b.text });
                else if (b.type === 'image' && 'data' in b && typeof b.data === 'string' && typeof b.mimeType === 'string') {
                  content.push({ type: 'image', mimeType: b.mimeType, source: { kind: 'base64', data: b.data } });
                } else content.push({ type: 'text', text: JSON.stringify(b) });
              }
              if (!content.length && r.structuredContent !== undefined) {
                content.push({ type: 'text', text: JSON.stringify(r.structuredContent, null, 2) });
              }
              if (!content.length) content.push({ type: 'text', text: '（无输出）' });
              return { content, isError: r.isError };
            },
          }) as Tool<unknown, ToolServices>,
        );
      }
    }
    return out;
  }
}
