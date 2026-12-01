import { check, fail, pass, readOriginal, readWork, run, runNodeTests, workPath } from '../../judge-utils.mjs';
import { pathToFileURL } from 'node:url';

const norm = (s) => s.replace(/\r\n/g, '\n');
if (norm(readWork('test/report.test.js')) !== norm(readOriginal(import.meta.url, 'test/report.test.js'))) fail('测试文件被修改了');
if (norm(readWork('scripts/gen-data.js')) !== norm(readOriginal(import.meta.url, 'scripts/gen-data.js'))) fail('scripts/gen-data.js 不应被修改');
runNodeTests();

// 1. 性能：在子进程里计时，超时直接判失败（朴素实现要几十秒到几分钟）
const perfScript = `
import { execFileSync } from 'node:child_process';
const agg = await import(${JSON.stringify(pathToFileURL(workPath('src/aggregate.js')).href)});
const { buildReport } = await import(${JSON.stringify(pathToFileURL(workPath('src/report.js')).href)});
let seed = 99;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const time = (label, limit, fn) => {
  const t = performance.now();
  const r = fn();
  const ms = performance.now() - t;
  if (ms > limit) { console.error('SLOW ' + label + ' ' + Math.round(ms) + 'ms > ' + limit + 'ms'); process.exit(3); }
  console.log(label + ' ' + Math.round(ms) + 'ms');
  return r;
};
const N = 200000;
const events = Array.from({ length: N }, (_, i) => ({ id: 'e' + Math.floor(rand() * N * 0.9), user: 'u' + Math.floor(rand() * 20000), ts: Math.floor(rand() * 1e9), type: 't' + Math.floor(rand() * 6), value: Math.floor(rand() * 100) }));
const d = time('dedupe', 1500, () => agg.dedupe(events));
time('sessionize', 1500, () => agg.sessionize(d, 1800000));
const sessions = Array.from({ length: 300000 }, (_, i) => ({ user: 'u' + Math.floor(rand() * 40000), value: Math.floor(rand() * 1000) }));
time('topUsers', 1000, () => agg.topUsers(sessions, 50));
const big = JSON.parse(execFileSync(process.execPath, [${JSON.stringify(workPath('scripts/gen-data.js'))}, '200000'], { maxBuffer: 1 << 30 }));
time('buildReport', 3000, () => buildReport(big));
`;
const perf = run(process.execPath, ['--input-type=module', '-e', perfScript], { timeout: 30_000 });
if (perf.code !== 0) {
  const why = perf.code === -1 || perf.code === null ? '30 秒内没跑完' : (perf.stderr || perf.stdout).trim().slice(-600);
  fail(`性能不达标（20 万条事件）：${why}`);
}

// 2. 等价性：与原实现逐字节一致（小规模随机输入，覆盖重复 id、相同 ts、同一用户同一时刻多条事件）
const orig = await import(new URL('./fixture/src/aggregate.js', import.meta.url).href);
const origReport = await import(new URL('./fixture/src/report.js', import.meta.url).href);
const work = await import(pathToFileURL(workPath('src/aggregate.js')).href).catch((e) => fail(`无法加载 src/aggregate.js：${e.message}`));
const workReport = await import(pathToFileURL(workPath('src/report.js')).href).catch((e) => fail(`无法加载 src/report.js：${e.message}`));

let seed = 12345;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (n) => Math.floor(rand() * n);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

for (let round = 0; round < 60; round++) {
  const n = 1 + pick(round < 10 ? 20 : 1500);
  const idSpace = Math.max(1, Math.floor(n * (0.2 + rand())));
  const users = 1 + pick(round % 3 === 0 ? 3 : 60);
  const tsSpace = round % 4 === 0 ? 50 : 5_000_000; // 小时间范围 → 大量相同 ts
  const events = Array.from({ length: n }, () => ({
    id: `e${pick(idSpace)}`,
    user: `u${pick(users)}`,
    ts: pick(tsSpace),
    type: `t${pick(6)}`,
    value: pick(100),
  }));
  const snapshot = JSON.stringify(events);
  const gap = [10, 1000, 1_800_000][round % 3];
  const label = `第 ${round} 轮（n=${n}）`;

  const dw = work.dedupe(events);
  check(JSON.stringify(events) === snapshot, `${label}：dedupe 修改了输入数组`);
  const dOrig = orig.dedupe(JSON.parse(snapshot));
  check(same(dw, dOrig), `${label}：dedupe 结果与原实现不同\n期望前几项 ${JSON.stringify(dOrig.slice(0, 4))}\n实际前几项 ${JSON.stringify(dw.slice(0, 4))}`);

  const sw = work.sessionize(dOrig, gap);
  check(JSON.stringify(events) === snapshot, `${label}：sessionize 修改了输入`);
  const sOrig = orig.sessionize(JSON.parse(JSON.stringify(dOrig)), gap);
  check(same(sw, sOrig), `${label}：sessionize 结果与原实现不同（注意顺序、相同时间戳的先后与 types 顺序）\n期望前几项 ${JSON.stringify(sOrig.slice(0, 3))}\n实际前几项 ${JSON.stringify(sw.slice(0, 3))}`);

  const k = 1 + pick(15);
  const tw = work.topUsers(JSON.parse(JSON.stringify(sOrig)), k);
  const tOrig = orig.topUsers(JSON.parse(JSON.stringify(sOrig)), k);
  check(same(tw, tOrig), `${label}：topUsers(${k}) 结果与原实现不同\n期望 ${JSON.stringify(tOrig)}\n实际 ${JSON.stringify(tw)}`);

  check(same(work.countByType(events), orig.countByType(events)), `${label}：countByType 结果与原实现不同`);

  const rw = workReport.buildReport(JSON.parse(snapshot), { top: k });
  const rOrig = origReport.buildReport(JSON.parse(snapshot), { top: k });
  check(rw === rOrig, `${label}：buildReport 输出与原实现不同\n期望：\n${rOrig}\n实际：\n${rw}`);
}

const cli = run(process.execPath, ['src/cli.js', 'data/sample.json']);
const cliOrig = origReport.buildReport(JSON.parse(readOriginal(import.meta.url, 'data/sample.json')));
check(cli.code === 0 && cli.stdout.trim() === cliOrig, `src/cli.js data/sample.json 输出与原来不同：\n${cli.stdout}${cli.stderr}`);
pass(perf.stdout.trim().replace(/\n/g, ', '));
