import { check, checkEqual, importWork, pass, readWork, runNodeTests } from '../../judge-utils.mjs';

runNodeTests();

const { formatMoney } = await importWork('src/money.js');
check(typeof formatMoney === 'function', 'src/money.js 应具名导出 formatMoney');
checkEqual(formatMoney(123456789), '$1,234,567.89', 'formatMoney(123456789)');
checkEqual(formatMoney(-5, 'GBP'), '-£0.05', "formatMoney(-5, 'GBP')");
checkEqual(formatMoney(100000, 'EUR'), '€1,000.00', "formatMoney(100000, 'EUR')");

for (const f of ['src/orders.js', 'src/invoices.js', 'src/reports.js']) {
  const src = readWork(f);
  check(/from\s+['"]\.\/money\.js['"]/.test(src), `${f} 应从 './money.js' 导入 formatMoney`);
  check(!/function\s+formatMoney\b/.test(src) && !/(const|let|var)\s+formatMoney\s*=/.test(src), `${f} 中仍保留了 formatMoney 的重复实现`);
}
pass();
