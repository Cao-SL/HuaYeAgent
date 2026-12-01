import { check, checkEqual, fail, importWork, pass, readOriginal, readWork, runNodeTests } from '../../judge-utils.mjs';

const norm = (s) => s.replace(/\r\n/g, '\n');
for (const f of ['test/parse.test.js', 'test/format.test.js', 'test/humanize.test.js']) {
  if (norm(readWork(f)) !== norm(readOriginal(import.meta.url, f))) fail(`${f} 被修改了（任务要求只改源码）`);
}
runNodeTests();

const { parseDuration, formatDuration, formatClock, humanize } = await importWork('src/index.js');

for (const [input, ms] of [
  ['2m30s', 150000],
  ['1h 1m 1s', 3661000],
  ['-250ms', -250],
  ['0.5s', 500],
  ['3d', 259200000],
  ['1m1ms', 60001],
  ['-1d 12h', -129600000],
]) {
  checkEqual(parseDuration(input), ms, `parseDuration(${JSON.stringify(input)})`);
}
// README 才有、可见测试不覆盖的规则：只把测试修绿不够，得对照规格逐条核对
for (const bad of ['1h-30m', 'ms', '5x', '1h30', '1h 1h', '30m 1h 30m', '1s500ms2s']) {
  let threw = false;
  try {
    parseDuration(bad);
  } catch (e) {
    threw = e instanceof RangeError;
  }
  check(threw, `parseDuration(${JSON.stringify(bad)}) 应抛 RangeError`);
}

for (const [ms, text] of [
  [3600000, '1h'],
  [61001, '1m 1s'],
  [-93784000, '-1d 2h 3m 4s'],
  [999, '0s'],
  [86400000 + 59 * 60000, '1d 59m'],
]) {
  checkEqual(formatDuration(ms), text, `formatDuration(${ms})`);
}

for (const [ms, text] of [
  [0, '0:00:00'],
  [36061000, '10:01:01'],
  [3599999, '0:59:59'],
  [-61000, '-0:01:01'],
  [-3909500, '-1:05:09'],
]) {
  checkEqual(formatClock(ms), text, `formatClock(${ms})`);
}

for (const [ms, text] of [
  [44_999, 'a few seconds'],
  [45_000, '1 minute'],
  [89_999, '1 minute'],
  [90_000, '2 minutes'],
  [44 * 60_000, '44 minutes'],
  [45 * 60_000, 'about 1 hour'],
  [22 * 3_600_000, '1 day'],
  [36 * 3_600_000, '2 days'],
  [-5 * 3_600_000, 'about 5 hours'],
]) {
  checkEqual(humanize(ms), text, `humanize(${ms})`);
}
pass();
