import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerRecord } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { McpStatus } from '../shared/api';
import { McpService, type ExtraMcpServer } from './mcp-service';

/**
 * 最小的 stdio MCP 服务：一行一个 JSON-RPC。提供一个工具 where，回答自己的工作目录和 NOTE 环境变量。
 * 不引用 SDK：它要在临时目录里单独运行。
 */
const SERVER = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'where', description: 'cwd', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] } });
  if (m.method === 'tools/call') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: process.cwd() + '|' + (process.env.NOTE || '') }] } });
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
});
`;

let base: string;
let service: McpService;
let stored: McpServerRecord[];
let extra: ExtraMcpServer[];
let statuses: McpStatus[][];

const server = (id: string, note: string, cwd?: string): ExtraMcpServer => ({
  id,
  name: id.replace(/[^\w-]/g, '_'),
  transport: 'stdio',
  command: process.execPath,
  args: [join(base, 'server.cjs')],
  env: { NOTE: note },
  enabled: true,
  createdAt: 0,
  ...(cwd ? { cwd } : {}),
});
const state = (id: string): string | undefined => service.status().find((s) => s.id === id)?.state;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'huaye-mcp-'));
  writeFileSync(join(base, 'server.cjs'), SERVER);
  stored = [];
  extra = [];
  statuses = [];
  service = new McpService({ listMcpServers: () => stored } as unknown as Store, (s) => statuses.push(s), () => extra);
});
afterEach(async () => {
  await service.stopAll();
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('插件带的 MCP 服务', () => {
  it('启动时和用户配的服务一起连接；工具名带服务名，在插件目录里运行', async () => {
    const dir = join(base, 'plugin dir');
    mkdirSync(dir);
    stored = [server('user-1', 'u')];
    extra = [server('plugin:demo:local', 'p', dir)];
    await service.startAll();
    expect(state('user-1')).toBe('connected');
    expect(state('plugin:demo:local')).toBe('connected');
    const tools = service.tools();
    expect(tools.map((t) => t.name).sort()).toEqual(['mcp__plugin_demo_local__where', 'mcp__user-1__where']);
    const tool = tools.find((t) => t.name === 'mcp__plugin_demo_local__where')!;
    const out = await tool.execute({}, { signal: new AbortController().signal } as never);
    expect(JSON.stringify(out)).toContain(JSON.stringify(`${dir}|p`).slice(1, -1));
  }, 30_000);

  it('对齐：新来的连上，不该在的断开，配置变了的重连；用户配的不动', async () => {
    stored = [server('user-1', 'u')];
    await service.startAll();
    extra = [server('plugin:a:s', '1'), server('plugin:b:s', '1')];
    await service.sync();
    expect(state('plugin:a:s')).toBe('connected');
    expect(state('plugin:b:s')).toBe('connected');

    const before = statuses.length;
    await service.sync();
    // 没有变化时什么都不做
    expect(statuses.length).toBe(before);

    extra = [server('plugin:a:s', '2')];
    await service.sync();
    expect(state('plugin:b:s')).toBeUndefined();
    expect(state('plugin:a:s')).toBe('connected');
    const tool = service.tools().find((t) => t.name === 'mcp__plugin_a_s__where')!;
    expect(JSON.stringify(await tool.execute({}, { signal: new AbortController().signal } as never))).toContain('|2');
    expect(state('user-1')).toBe('connected');

    extra = [];
    await service.sync();
    expect(service.status().map((s) => s.id)).toEqual(['user-1']);
  }, 30_000);

  it('连不上的服务报错，不影响别的；重连认得插件的服务', async () => {
    extra = [{ ...server('plugin:a:bad', '1'), args: [join(base, 'missing.cjs')] }, server('plugin:a:ok', '1')];
    await service.sync();
    expect(state('plugin:a:bad')).toBe('error');
    expect(state('plugin:a:ok')).toBe('connected');
    writeFileSync(join(base, 'missing.cjs'), SERVER);
    await service.reconnect('plugin:a:bad');
    expect(state('plugin:a:bad')).toBe('connected');
  }, 30_000);
});
