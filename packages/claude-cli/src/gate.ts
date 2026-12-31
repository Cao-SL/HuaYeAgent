import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { toInternalCall } from './tool-names';

export interface GateCall {
  id: string;
  /** 内部 ID；不认识的工具为 CLI 原名 */
  name: string;
  /** 内部参数名 */
  input: unknown;
  /** CLI 使用的原名 */
  cliName: string;
  /** 由子代理发起 */
  subagent: boolean;
}

export type GateDecision = { allow: true } | { allow: false; reason: string };
/** signal 在运行结束、或 CLI 不再等待这次调用（被插话打断）时触发，用来收起还没回答的审批 */
export type GateHandler = (call: GateCall, signal: AbortSignal) => Promise<GateDecision>;

export interface Gate {
  url: string;
  token: string;
  close(): Promise<void>;
}

const HookInputSchema = z.looseObject({
  hook_event_name: z.literal('PreToolUse'),
  tool_name: z.string().min(1),
  tool_input: z.unknown(),
  tool_use_id: z.string().min(1),
  agent_id: z.string().optional(),
});

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function sameToken(header: string | undefined, token: string): boolean {
  const a = Buffer.from(header ?? '');
  const b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 必须每次都给出明确的 allow / deny：空响应会被 CLI 当作「没有意见」，只读工具会因此直接执行。
 */
function respond(res: ServerResponse, d: GateDecision): void {
  const body = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: d.allow ? 'allow' : 'deny',
      permissionDecisionReason: d.allow ? 'HuaYe' : d.reason,
    },
  });
  res.writeHead(200, { 'content-type': 'application/json' }).end(body);
}

/** 启动只监听本机的权限闸门：CLI 每次调用工具前都会来问。 */
export async function startGate(handler: GateHandler): Promise<Gate> {
  const token = randomBytes(32).toString('hex');
  const ctrl = new AbortController();

  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST' || !sameToken(req.headers.authorization, token)) {
        req.resume();
        res.writeHead(403).end();
        return;
      }
      // CLI 被打断时会直接断开还没回答的询问，没有其他通知
      const gone = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) gone.abort();
      });
      let decision: GateDecision;
      try {
        const h = HookInputSchema.parse(JSON.parse(await readBody(req)));
        const call = toInternalCall(h.tool_name, h.tool_input);
        decision = await handler(
          { id: h.tool_use_id, name: call.name, input: call.input, cliName: h.tool_name, subagent: h.agent_id !== undefined },
          AbortSignal.any([ctrl.signal, gone.signal]),
        );
        if (ctrl.signal.aborted) decision = { allow: false, reason: '运行已结束' };
      } catch (e) {
        decision = { allow: false, reason: `权限检查失败：${e instanceof Error ? e.message : String(e)}` };
      }
      if (!res.destroyed) respond(res, decision);
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/pre-tool-use`,
    token,
    close: () => {
      ctrl.abort();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
