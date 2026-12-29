// 假 CLI：按 FAKE_CLI_SCENARIO 指定的步骤输出事件、询问闸门，让进程管理可以离线测试。
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const print = (o) => process.stdout.write(`${JSON.stringify({ session_id: 'sess-1', ...o })}\n`);

if (args.includes('--version')) {
  process.stdout.write(`${process.env.FAKE_CLI_VERSION ?? '2.1.358'} (Claude Code)\n`);
  process.exit(0);
}

let prompt = '';
for await (const c of process.stdin) prompt += c;
const settings = JSON.parse(readFileSync(opt('--settings'), 'utf8'));
const hook = settings.hooks.PreToolUse[0].hooks[0];
const systemFile = opt('--append-system-prompt-file');
if (process.env.FAKE_CLI_DUMP) {
  const system = systemFile ? readFileSync(systemFile, 'utf8') : null;
  appendFileSync(process.env.FAKE_CLI_DUMP, `${JSON.stringify({ args, prompt, system, env: process.env })}\n`);
}

if (process.env.FAKE_CLI_MISSING_SESSION && opt('--resume')) {
  print({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${opt('--resume')}`] });
  process.exit(1);
}

/** 与真实 CLI 一样，把调用 ID 放在 _meta 里 */
async function callMcp(name, args, id) {
  const [, server, ...rest] = name.split('__');
  const cfg = opt('--mcp-config') && JSON.parse(readFileSync(opt('--mcp-config'), 'utf8')).mcpServers[server];
  if (!cfg) return { content: 'ran' };
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { ...cfg.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: rest.join('__'), arguments: args, _meta: { 'claudecode/toolUseId': id } } }),
  }).catch(() => null);
  if (!res?.ok) return { content: `MCP HTTP ${res?.status ?? '无法连接'}` };
  const text = await res.text();
  const { result, error } = JSON.parse(text.split('\n').find((l) => l.startsWith('data: '))?.slice(6) ?? text);
  return error ? { content: error.message, is_error: true } : { content: result.content, ...(result.isError ? { is_error: true } : {}) };
}

for (const step of JSON.parse(readFileSync(process.env.FAKE_CLI_SCENARIO, 'utf8'))) {
  if (step.out) print(step.out);
  if (step.raw) process.stdout.write(step.raw);
  if (step.stderr) process.stderr.write(step.stderr);
  if (step.sleep) await new Promise((r) => setTimeout(r, step.sleep));
  if (step.gate) {
    const { token, ...input } = step.gate;
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: { ...hook.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ hook_event_name: 'PreToolUse', ...input }),
    });
    const decision = res.ok ? (await res.json()).hookSpecificOutput : { permissionDecision: 'deny', permissionDecisionReason: `HTTP ${res.status}` };
    const ok = decision.permissionDecision === 'allow';
    const ran = !ok ? null : input.tool_name.startsWith('mcp__') ? await callMcp(input.tool_name, input.tool_input, input.tool_use_id) : { content: 'ran' };
    print({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: input.tool_use_id, ...(ran ?? { content: decision.permissionDecisionReason, is_error: true }) }] },
    });
  }
  if (step.exit !== undefined) process.exit(step.exit);
}
