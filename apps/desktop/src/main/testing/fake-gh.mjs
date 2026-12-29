// 假的 GitHub CLI：按参数前缀返回预设结果，不访问网络。由 gh.test.ts 通过 HUAYE_GH 指定。
// FAKE_GH_SCENARIO 指向 JSON：[{ match, stdout?, stderr?, code?, after? }]，取第一个匹配项；
// after 表示只有先调用过该命令才生效（如创建之后 pr view 才有结果）。每次调用的参数追加到 FAKE_GH_LOG。
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const line = args.join(' ');
const log = process.env.FAKE_GH_LOG;
const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
appendFileSync(log, `${JSON.stringify({ args, prompt: process.env.GH_PROMPT_DISABLED, color: process.env.NO_COLOR, cwd: process.cwd() })}\n`);

const hit = JSON.parse(readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8')).find(
  (r) => line.startsWith(r.match) && (!r.after || calls.some((c) => c.args.join(' ').startsWith(r.after))),
);
if (!hit) {
  process.stderr.write(`fake-gh: unexpected call: ${line}\n`);
  process.exitCode = 99;
} else {
  process.stdout.write(typeof hit.stdout === 'string' ? hit.stdout : hit.stdout ? JSON.stringify(hit.stdout) : '');
  process.stderr.write(hit.stderr ?? '');
  process.exitCode = hit.code ?? 0;
}
