// 假 CLI：按 FAKE_CLI_SCENARIO 指定的步骤输出事件、询问闸门，让进程管理可以离线测试。
// 每收到一条用户消息，执行到下一个 { turn: true } 为止；没有后续步骤时等输入结束再退出，与真实 CLI 一致。
// { stop: true } 是主代理要结束的地方：宿主注册了 Stop 钩子并要求继续时接着执行后面的步骤，否则输出 result、这一轮到此为止。
// 工具成功后，宿主注册了 PostToolUse 时也去问一次；这两种请求和回答记在 FAKE_CLI_HOOK_DUMP 里。
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const print = (o) => process.stdout.write(`${JSON.stringify({ session_id: 'sess-1', ...o })}\n`);
/** Windows 上管道写入是异步的，直接退出会丢掉末尾的输出 */
const quit = (code) => new Promise(() => process.stdout.write('', () => process.exit(code)));

const versionFile = process.env.FAKE_CLI_VERSION_FILE;
/** 版本放在文件里，更新之后再次启动才能看到新版本 */
const version = versionFile && existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : (process.env.FAKE_CLI_VERSION ?? '2.1.358');

if (args.includes('--version')) {
  process.stdout.write(`${version} (Claude Code)\n`);
  process.exit(0);
}

// FAKE_CLI_UPDATE：to:<版本> 更新成功；fail 失败；current（默认）已是最新
if (args[0] === 'update') {
  const mode = process.env.FAKE_CLI_UPDATE ?? 'current';
  process.stdout.write(`Current version: ${version}\nChecking for updates...\n`);
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLI_UPDATE_DELAY_MS ?? 300)));
  if (mode === 'fail') {
    process.stderr.write('\u001b[31mError: Failed to install update\u001b[39m\nEACCES: permission denied\nTry running with elevated permissions\n');
    await quit(1);
  }
  if (mode.startsWith('to:')) {
    const next = mode.slice(3);
    if (versionFile) writeFileSync(versionFile, next);
    process.stdout.write(`\u001b[32mSuccessfully updated from ${version} to version ${next}\u001b[39m\n`);
    await quit(0);
  }
  process.stdout.write(`Claude Code is up to date (${version})\n`);
  await quit(0);
}

const settings = JSON.parse(readFileSync(opt('--settings'), 'utf8'));
const hook = settings.hooks.PreToolUse[0].hooks[0];
const systemFile = opt('--append-system-prompt-file');

/** prompt 是各文本块相连，方便断言；content 是收到的原样 */
function dump(content) {
  if (!process.env.FAKE_CLI_DUMP) return;
  const system = systemFile ? readFileSync(systemFile, 'utf8') : null;
  const prompt = content.map((b) => b.text ?? '').join('');
  appendFileSync(process.env.FAKE_CLI_DUMP, `${JSON.stringify({ args, prompt, content, settings, system, env: process.env })}\n`);
}

/** 与真实 CLI 一样，把调用 ID 放在 _meta 里；FAKE_CLI_MCP_TIMEOUT_MS 模拟它对迟迟没有响应的调用的中断 */
async function callMcp(name, args, id) {
  const [, server, ...rest] = name.split('__');
  const cfg = opt('--mcp-config') && JSON.parse(readFileSync(opt('--mcp-config'), 'utf8')).mcpServers[server];
  if (!cfg) return { content: 'ran' };
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { ...cfg.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: rest.join('__'), arguments: args, _meta: { 'claudecode/toolUseId': id } } }),
    ...(process.env.FAKE_CLI_MCP_TIMEOUT_MS ? { signal: AbortSignal.timeout(Number(process.env.FAKE_CLI_MCP_TIMEOUT_MS)) } : {}),
  }).catch(() => null);
  if (!res?.ok) return { content: `MCP HTTP ${res?.status ?? '无法连接'}` };
  const text = await res.text();
  const { result, error } = JSON.parse(text.split('\n').find((l) => l.startsWith('data: '))?.slice(6) ?? text);
  return error ? { content: error.message, is_error: true } : { content: result.content, ...(result.isError ? { is_error: true } : {}) };
}

const steps = JSON.parse(readFileSync(process.env.FAKE_CLI_SCENARIO, 'utf8'));
/** 与 2.1.358 一致：被打断的调用由 CLI 补一条错误结果 */
const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected.";

/** 空响应、非 2xx、连不上都算没有意见，与官方文档的默认一致 */
async function askHook(event, input, signal) {
  const h = settings.hooks[event]?.[0].hooks[0];
  if (!h) return null;
  const body = { hook_event_name: event, session_id: 'sess-1', ...input };
  const res = await fetch(h.url, { method: 'POST', headers: h.headers, body: JSON.stringify(body), signal }).catch(() => null);
  const text = res?.ok ? await res.text() : '';
  const reply = text ? JSON.parse(text) : null;
  if (process.env.FAKE_CLI_HOOK_DUMP) appendFileSync(process.env.FAKE_CLI_HOOK_DUMP, `${JSON.stringify({ body, reply })}\n`);
  return reply?.decision === 'block' ? reply.reason : null;
}

async function runGate(input, token, signal) {
  const res = await fetch(hook.url, {
    method: 'POST',
    headers: { ...hook.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ hook_event_name: 'PreToolUse', ...input }),
    signal,
  });
  const decision = res.ok ? (await res.json()).hookSpecificOutput : { permissionDecision: 'deny', permissionDecisionReason: `HTTP ${res.status}` };
  if (decision.permissionDecision !== 'allow') return { content: decision.permissionDecisionReason, is_error: true };
  return input.tool_name.startsWith('mcp__') ? callMcp(input.tool_name, input.tool_input, input.tool_use_id) : { content: 'ran' };
}

async function runTurn(signal) {
  const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('interrupted')), { once: true }));
  aborted.catch(() => undefined);
  let finished = false;
  let continued = false;
  /** 已发出、还没有结果的调用 */
  const open = new Set();
  const track = (e) => {
    for (const b of e?.message?.content ?? []) {
      if (b.type === 'tool_use') open.add(b.id);
      if (b.type === 'tool_result') open.delete(b.tool_use_id);
    }
  };
  const result = (id, r) => {
    open.delete(id);
    print({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...r }] } });
  };
  try {
    while (steps.length) {
      const step = steps.shift();
      if (step.turn) return;
      if (step.out) {
        track(step.out);
        print(step.out);
      }
      if (step.raw) process.stdout.write(step.raw);
      if (step.stderr) process.stderr.write(step.stderr);
      if (step.sleep) await Promise.race([new Promise((r) => setTimeout(r, step.sleep)), aborted]);
      if (step.gate) {
        // postId: false 模拟 PostToolUse 的请求里没有调用 ID
        const { token, postId, ...input } = step.gate;
        const r = await Promise.race([runGate(input, token, signal), aborted]);
        if (!r.is_error) {
          const { tool_use_id, ...rest } = input;
          await Promise.race([askHook('PostToolUse', { ...rest, ...(postId === false ? {} : { tool_use_id }), tool_response: r.content }, signal), aborted]);
        }
        result(input.tool_use_id, r);
      }
      if (step.stop) {
        const reason = await Promise.race([askHook('Stop', { stop_hook_active: continued }, signal), aborted]);
        if (reason === null) {
          print({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
          while (steps.length && !steps.shift().turn);
          return;
        }
        continued = true;
      }
      if (step.exit !== undefined) await quit(step.exit);
      finished = step.out?.type === 'result';
    }
    // 脚本没有给出 result 就结束，相当于 CLI 中途退出
    if (!finished) await quit(0);
  } catch (e) {
    if (!signal.aborted) throw e;
    // 被打断的一轮剩下的步骤作废
    while (steps.length && !steps.shift().turn);
    for (const id of [...open]) result(id, { content: REJECTED, is_error: true });
    print({ type: 'result', subtype: 'error_during_execution', is_error: true });
  }
}

let turn = Promise.resolve();
/** 正在处理消息时才有值；空闲时收到打断只回执，不会再有 result */
let current = null;
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') {
    // 模拟卡死或不支持打断的 CLI
    if (process.env.FAKE_CLI_IGNORE_INTERRUPT) continue;
    print({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { still_queued: [] } } });
    current?.abort();
    continue;
  }
  dump(msg.message.content);
  if (process.env.FAKE_CLI_MISSING_SESSION && opt('--resume')) {
    print({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${opt('--resume')}`] });
    await quit(1);
  }
  turn = turn.then(async () => {
    const ctrl = (current = new AbortController());
    print({ type: 'system', subtype: 'init' });
    await runTurn(ctrl.signal);
    current = null;
  });
}
await turn;
// 被打断的 sleep、闸门请求可能还挂着
await quit(0);
