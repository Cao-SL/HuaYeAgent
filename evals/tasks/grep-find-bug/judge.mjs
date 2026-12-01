import { check, importWork, pass, run } from '../../judge-utils.mjs';

const cli = (month) => run(process.execPath, ['src/cli.js', 'report', '--month', month]);

for (const [month, net] of [
  ['2024-08', '3474.01'],
  ['2024-09', '2900.00'],
  ['2024-03', '3380.00'],
  ['2024-10', '3500.00'],
]) {
  const r = cli(month);
  check(r.code === 0, `report --month ${month} 应成功，实际退出码 ${r.code}：${r.stderr.trim()}`);
  check(r.stdout.includes(`net:     ${net}`), `report --month ${month} 的 net 应为 ${net}，实际输出：${r.stdout.trim()}`);
}

const bad = cli('2024-13');
check(bad.code === 1 && bad.stderr.includes('ERR_MONTH_RANGE'), '2024-13 仍应报 ERR_MONTH_RANGE');
const zero = cli('2024-00');
check(zero.code === 1 && zero.stderr.includes('ERR_MONTH_RANGE'), '2024-00 仍应报 ERR_MONTH_RANGE');

const { parseMonth } = await importWork('src/lib/period.js');
const p = parseMonth('2099-09');
check(p.year === 2099 && p.month === 9, `parseMonth('2099-09') 应为 {year:2099, month:9}，实际 ${JSON.stringify(p)}`);
pass();
