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

/** 已经成功执行的调用。官方文档没有保证这时一定带调用 ID */
export type FinishedCall = Omit<GateCall, 'id'> & { id?: string };
/** 工具成功之后调用；返回要交给模型的文字，null 表示没有意见。signal 的含义同 GateHandler */
export type PostToolHandler = (call: FinishedCall, signal: AbortSignal) => Promise<string | null>;
/** 主代理要结束时调用；返回文字时 CLI 不结束，把它交给模型接着做 */
export type StopHandler = (signal: AbortSignal) => Promise<string | null>;

export interface GateExtras {
  postTool?: PostToolHandler;
  stop?: StopHandler;
}

export interface Gate {
  url: string;
  /** 只有给了对应的处理函数才有；没有时不该让 CLI 来问 */
  postToolUrl?: string;
  stopUrl?: string;
  token: string;
  close(): Promise<void>;
}

const POST_TOOL_PATH = '/post-tool-use';
const STOP_PATH = '/stop';

const HookInputSchema = z.looseObject({
  hook_event_name: z.literal('PreToolUse'),
  tool_name: z.string().min(1),
  tool_input: z.unknown(),
  tool_use_id: z.string().min(1),
  agent_id: z.string().optional(),
});

const PostToolInputSchema = z.looseObject({
  hook_event_name: z.literal('PostToolUse'),
  tool_name: z.string().min(1),
  tool_input: z.unknown(),
  tool_use_id: z.string().min(1).optional(),
  agent_id: z.string().optional(),
});

const StopInputSchema = z.looseObject({ hook_event_name: z.literal('Stop') });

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

/** 工具执行之后和一轮结束时的回答。空响应表示没有意见；block 是 CLI 的说法，工具这时已经执行过，并不会撤销 */
function respondFeedback(res: ServerResponse, reason: string | null): void {
  if (reason === null) res.writeHead(200).end();
  else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ decision: 'block', reason }));
}

/**
 * 启动只监听本机的服务：CLI 每次调用工具前都会来问（权限闸门）；
 * 给了 extras 时，工具成功之后、一轮结束时也来问（用户配置的钩子）。
 */
export async function startGate(handler: GateHandler, extras: GateExtras = {}): Promise<Gate> {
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
      const waiting = AbortSignal.any([ctrl.signal, gone.signal]);
      if (req.url === POST_TOOL_PATH || req.url === STOP_PATH) {
        let feedback: string | null = null;
        try {
          const body: unknown = JSON.parse(await readBody(req));
          if (req.url === STOP_PATH) {
            StopInputSchema.parse(body);
            feedback = (await extras.stop?.(waiting)) ?? null;
          } else {
            const h = PostToolInputSchema.parse(body);
            const { name, input } = toInternalCall(h.tool_name, h.tool_input);
            const call = { ...(h.tool_use_id ? { id: h.tool_use_id } : {}), name, input, cliName: h.tool_name, subagent: h.agent_id !== undefined };
            feedback = (await extras.postTool?.(call, waiting)) ?? null;
          }
        } catch {
          // 与权限闸门相反，这里失败要放过：工具已经执行完，钩子出毛病也不能让 AI 停不下来
        }
        if (!res.destroyed) respondFeedback(res, waiting.aborted ? null : feedback);
        return;
      }
      let decision: GateDecision;
      try {
        const h = HookInputSchema.parse(JSON.parse(await readBody(req)));
        const call = toInternalCall(h.tool_name, h.tool_input);
        decision = await handler(
          { id: h.tool_use_id, name: call.name, input: call.input, cliName: h.tool_name, subagent: h.agent_id !== undefined },
          waiting,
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
  const base = `http://127.0.0.1:${port}`;

  return {
    url: `${base}/pre-tool-use`,
    ...(extras.postTool ? { postToolUrl: base + POST_TOOL_PATH } : {}),
    ...(extras.stop ? { stopUrl: base + STOP_PATH } : {}),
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
