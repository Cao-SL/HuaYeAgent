import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { HOST_MCP_SERVER, type CliMcpServer } from '@huaye/claude-cli';
import { defineTool, textResult, toToolSpec, type Tool, type ToolOutput, type ToolRegistry } from '@huaye/agent-core';
import { summaryOf } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';

type HostTool = Tool<unknown, ToolServices>;

/** CLI 自己就有的能力，以及只为自研循环服务的工具，不再提供一份 */
const NATIVE = new Set(['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'apply_patch', 'shell', 'task', 'tool_search']);

export const hostToolName = (id: string): string => (id.startsWith('mcp__') ? id : `mcp__${HOST_MCP_SERVER}__${id}`);

/** 制作指南原本随 tool_search 返回；CLI 会截断过长的工具说明，所以单独做成一个可查询的工具 */
function guideTool(withGuide: HostTool[]): HostTool {
  return defineTool<{ tool: string }, ToolServices>({
    name: 'tool_guide',
    title: '工具指南',
    description: `返回工具的详细使用指南。第一次使用以下工具前先调用：${withGuide.map((t) => t.name).join('、')}。`,
    inputSchema: z.object({ tool: z.string().describe('工具名') }),
    kind: 'meta',
    readOnly: true,
    describe: (i) => ({ tool: 'tool_guide', kind: 'meta', ...summaryOf('action.toolSearch', { query: i.tool }) }),
    execute: async (i) => {
      const t = withGuide.find((x) => x.name === i.tool || hostToolName(x.name) === i.tool);
      return t?.guide ? textResult(t.guide) : textResult(`没有「${i.tool}」的指南。`, true);
    },
  }) as HostTool;
}

/** CLI 中的完整工具名 → HuaYe 提供的工具 */
export function hostTools(registry: ToolRegistry<ToolServices>): Map<string, HostTool> {
  const own = registry.list().filter((t) => !NATIVE.has(t.name));
  const guided = own.filter((t) => t.guide);
  const out = new Map<string, HostTool>();
  // 用户的 MCP 服务可能也叫 huaye，重名时以内置的为准
  for (const t of [...own.filter((x) => !x.name.startsWith('mcp__')), ...(guided.length ? [guideTool(guided)] : []), ...own]) {
    const name = hostToolName(t.name);
    if (!out.has(name)) out.set(name, t);
  }
  return out;
}

export interface HostToolServer {
  servers: Record<string, CliMcpServer>;
  close(): Promise<void>;
}

/** 从完整工具名拆出 MCP 服务名与工具名；拼回去必须与原名一致，否则 CLI 里的名字会对不上 */
function split(full: string): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(full);
  return m ? { server: m[1]!, tool: m[2]! } : null;
}

function toMcpResult(out: ToolOutput): CallToolResult {
  const content = out.content.flatMap((b): CallToolResult['content'] => {
    if (b.type === 'text') return [{ type: 'text', text: b.text }];
    return b.source.kind === 'base64' ? [{ type: 'image', data: b.source.data, mimeType: b.mimeType }] : [];
  });
  return { content: content.length ? content : [{ type: 'text', text: '（无输出）' }], ...(out.isError ? { isError: true } : {}) };
}

/**
 * 只监听本机的 MCP 服务，把 HuaYe 的工具提供给 CLI。
 * execute 收到的是调用 ID：参数以闸门放行时的为准，这里不接受请求里的参数。
 */
export async function startHostTools(
  tools: ReadonlyMap<string, HostTool>,
  execute: (callId: string, fullName: string) => Promise<ToolOutput>,
): Promise<HostToolServer> {
  const token = randomBytes(32).toString('hex');
  const groups = new Map<string, Array<{ full: string; name: string; tool: HostTool }>>();
  for (const [full, tool] of tools) {
    const s = split(full);
    if (!s) continue;
    const list = groups.get(s.server) ?? [];
    list.push({ full, name: s.tool, tool });
    groups.set(s.server, list);
  }

  const authorized = (header: string | undefined) => {
    const a = Buffer.from(header ?? '');
    const b = Buffer.from(`Bearer ${token}`);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const group = groups.get(decodeURIComponent((req.url ?? '').slice(1)));
    if (!authorized(req.headers.authorization) || !group) {
      req.resume();
      res.writeHead(authorized(req.headers.authorization) ? 404 : 403).end();
      return;
    }
    // 无状态模式没有服务端主动推送，按规范对 GET 返回 405
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const server = new Server({ name: 'huaye', version: '1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: group.map(({ name, tool }) => {
        const spec = toToolSpec(tool as Tool<unknown, unknown>);
        return { name, description: spec.description, inputSchema: { type: 'object' as const, ...spec.inputSchema } };
      }),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (r) => {
      const id = r.params._meta?.['claudecode/toolUseId'];
      const entry = group.find((g) => g.name === r.params.name);
      if (typeof id !== 'string' || !entry) return toMcpResult(textResult('调用未经批准，已拒绝。', true));
      return toMcpResult(await execute(id, entry.full));
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  };

  const http = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', () => {
      http.off('error', reject);
      resolve();
    });
  });
  const { port } = http.address() as AddressInfo;
  return {
    servers: Object.fromEntries([...groups.keys()].map((g) => [g, { url: `http://127.0.0.1:${port}/${encodeURIComponent(g)}`, token }])),
    close: () =>
      new Promise((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      }),
  };
}
