import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, checkEqual, fail, pass, run } from '../../judge-utils.mjs';

// 样例文件放在副本之外：模型可能会顺手在副本里建测试文件，互不干扰
const dir = mkdtempSync(path.join(os.tmpdir(), 'wc-judge-'));
const a = path.join(dir, 'a.txt');
const b = path.join(dir, 'b.txt');
writeFileSync(a, 'hello world\nsecond line here\n');
writeFileSync(b, 'héllo\n');

const cli = (...args) => run(process.execPath, ['src/cli.js', ...args]);

const plain = cli(a, b);
check(plain.code === 0, `不带 --json 应成功：${plain.stderr}`);
const expectedPlain = [
  `      2       5      29 ${a}`,
  `      1       1       6 ${b}`,
  `      3       6      35 total`,
  '',
].join('\n');
checkEqual(plain.stdout.replace(/\r\n/g, '\n'), expectedPlain, '不带 --json 的输出应保持不变');

for (const args of [['--json', a, b], [a, b, '--json'], [a, '--json', b]]) {
  const r = cli(...args);
  check(r.code === 0, `${args.join(' ')} 应成功：${r.stderr}`);
  const out = r.stdout.trim();
  check(!out.includes('\n'), `--json 输出应只有一行，实际：${out}`);
  let data;
  try {
    data = JSON.parse(out);
  } catch {
    fail(`--json 输出不是合法 JSON：${out}`);
  }
  checkEqual(data, [
    { file: a, lines: 2, words: 5, chars: 29 },
    { file: b, lines: 1, words: 1, chars: 6 },
  ], `wc-lite ${args.map((x) => path.basename(x)).join(' ')}`);
}

const help = cli('--help');
check(help.code === 0 && help.stdout.includes('--json'), '--help 输出应提到 --json');
pass();
