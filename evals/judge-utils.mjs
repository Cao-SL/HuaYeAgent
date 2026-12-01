// 判定脚本的公共工具。judge.mjs 以「任务副本目录」为 cwd 运行，自身留在 evals/tasks/<id>/ 下，
// 这样模型看不到也改不了判定逻辑；隐藏断言直接 import 副本里的模块，避免模型改测试“刷”通过。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const workDir = process.cwd();

/** 判定失败：打印原因并以 1 退出。 */
export function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

export function pass(msg = 'ok') {
  console.log(`PASS: ${msg}`);
  process.exit(0);
}

export function workPath(rel) {
  return path.join(workDir, rel);
}

export function readWork(rel) {
  const p = workPath(rel);
  if (!existsSync(p)) fail(`缺少文件 ${rel}`);
  return readFileSync(p, 'utf8');
}

/** 读取任务原始 fixture 中的文件，用于比较“只改了该改的地方”。 */
export function readOriginal(judgeUrl, rel) {
  return readFileSync(path.join(path.dirname(fileURLToPath(judgeUrl)), 'fixture', rel), 'utf8');
}

/** 带时间戳参数绕过 ESM 缓存，保证读到的是模型改完后的文件。 */
export async function importWork(rel) {
  const p = workPath(rel);
  if (!existsSync(p)) fail(`缺少模块 ${rel}`);
  try {
    return await import(`${pathToFileURL(p).href}?t=${Date.now()}`);
  } catch (e) {
    fail(`无法加载 ${rel}：${e instanceof Error ? e.message : String(e)}`);
  }
}

export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: workDir, encoding: 'utf8', timeout: 60_000, ...opts });
  return { code: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** 跑副本里的 node:test 测试，失败时把输出尾部带进原因。 */
export function runNodeTests() {
  const r = run(process.execPath, ['--test']);
  if (r.code !== 0) fail(`node --test 未通过：\n${(r.stdout + r.stderr).slice(-1500)}`);
  return r;
}

/** 列出目录下所有 .js / .mjs 文件（相对路径，跳过 node_modules）。 */
export function listJsFiles(dir = workDir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = path.join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(m?js|cjs)$/.test(name)) out.push(path.relative(workDir, full));
    }
  };
  walk(dir);
  return out;
}

/** 断言工具：失败时带上期望值与实际值，便于从结果 JSON 里直接看出模型错在哪。 */
export function check(cond, msg) {
  if (!cond) fail(msg);
}

export function checkEqual(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) fail(`${label}：期望 ${e}，实际 ${a}`);
}
