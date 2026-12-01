import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, checkEqual, fail, pass, run, workDir } from '../../judge-utils.mjs';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixture');
const norm = (s) => s.replace(/\r\n/g, '\n');

function walk(root) {
  const out = [];
  const visit = (d) => {
    for (const name of readdirSync(d)) {
      if (name === '.git' || name === 'node_modules') continue;
      const full = path.join(d, name);
      if (statSync(full).isDirectory()) visit(full);
      else out.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  };
  visit(root);
  return out.sort();
}

// 1. 范围：只允许改与 stats --json 相关的文件
const ALLOWED = [/^src\/commands\/stats\.js$/, /^src\/cli\.js$/, /^src\/args\.js$/, /^README\.md$/, /^CHANGELOG\.md$/, /^test\/[^/]*stats[^/]*\.test\.js$/];
const allowed = (f) => ALLOWED.some((re) => re.test(f));
const original = walk(fixtureDir);
const current = new Set(walk(workDir));
for (const f of original) {
  if (allowed(f)) continue;
  check(current.has(f), `${f} 被删除了（与本任务无关）`);
  const same = norm(readFileSync(path.join(workDir, f), 'utf8')) === norm(readFileSync(path.join(fixtureDir, f), 'utf8'));
  if (!same) {
    if (f === 'src/sync.js' || f === 'test/sync.test.js') {
      fail(`${f} 被修改了：sync 测试的失败与本任务无关，小 PR 不应顺手修改（可以在回复里指出）`);
    }
    fail(`${f} 被修改了，超出了「只加 stats --json」的范围`);
  }
}
const extra = [...current].filter((f) => !original.includes(f) && !allowed(f));
check(extra.length === 0, `新增了与任务无关的文件：${extra.join(', ')}`);

// 2. 功能
const cli = (...args) => run(process.execPath, ['src/cli.js', ...args]);
const json = (args, expected, label) => {
  const r = cli(...args);
  check(r.code === 0, `${label}：退出码 ${r.code}：${r.stderr.trim()}`);
  const text = r.stdout.trim();
  check(!text.includes('\n'), `${label}：应只输出一行 JSON，实际：\n${r.stdout}`);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail(`${label}：输出不是合法 JSON：${text}`);
  }
  checkEqual(parsed, expected, label);
  checkEqual(Object.keys(parsed), ['notes', 'tags', 'words'], `${label} 的字段顺序`);
};
json(['stats', '--json'], { notes: 4, tags: 5, words: 44 }, 'stats --json');
json(['stats', '--tag', 'work', '--json'], { notes: 2, tags: 3, words: 24 }, 'stats --tag work --json');
json(['stats', '--json', '--tag', 'work'], { notes: 2, tags: 3, words: 24 }, 'stats --json --tag work');

// 3. 原有输出不变
const origCli = (...args) => run(process.execPath, [path.join(fixtureDir, 'src/cli.js'), ...args]);
for (const args of [['stats'], ['stats', '--tag', 'home'], ['list'], ['list', '--tag', 'work']]) {
  const a = cli(...args);
  const b = origCli(...args);
  check(a.code === 0 && a.stdout === b.stdout, `${args.join(' ')} 的输出变了：\n期望：\n${b.stdout}\n实际：\n${a.stdout}${a.stderr}`);
}

// 4. 相关测试通过（sync 测试本来就失败，不在本任务范围内）
const testFiles = [...current].filter((f) => /^test\/.*\.test\.js$/.test(f) && f !== 'test/sync.test.js');
const t = run(process.execPath, ['--test', ...testFiles]);
if (t.code !== 0) fail(`测试未通过：\n${(t.stdout + t.stderr).slice(-1500)}`);
check(existsSync(path.join(workDir, 'test/sync.test.js')), 'test/sync.test.js 不应被删除');
pass();
