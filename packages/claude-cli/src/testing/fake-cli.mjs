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
    print({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: input.tool_use_id, content: ok ? 'ran' : decision.permissionDecisionReason, ...(ok ? {} : { is_error: true }) }] },
    });
  }
  if (step.exit !== undefined) process.exit(step.exit);
}
