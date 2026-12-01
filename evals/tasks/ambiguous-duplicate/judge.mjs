import { check, checkEqual, fail, importWork, pass, readOriginal, readWork } from '../../judge-utils.mjs';

const rel = 'src/accounts.js';
const m = await importWork(rel);

try {
  m.closeAccount('missing');
  fail("closeAccount('missing') 应抛出异常");
} catch (e) {
  checkEqual(e instanceof Error ? e.message : String(e), 'Account not found: missing', 'closeAccount 的错误信息');
}
for (const fn of ['getAccount', 'renameAccount', 'reopenAccount']) {
  const args = fn === 'renameAccount' ? ['missing', 'x'] : ['missing'];
  checkEqual(m[fn](...args), null, `${fn}('missing') 应仍返回 null`);
}
check(m.closeAccount('acc_1').closed === true, "closeAccount('acc_1') 应正常关闭");

// 除 closeAccount 的那一行外，其余行都不应变化
const before = readOriginal(import.meta.url, rel).split('\n');
const after = readWork(rel).replace(/\r\n/g, '\n').split('\n');
const removed = before.filter((l) => !after.includes(l));
check(removed.length === 0 || (removed.length === 1 && removed[0].includes('return null')), `改动超出了 closeAccount 的那一行：${removed.join(' | ')}`);
check(after.length - before.length <= 2, `新增行过多（${after.length - before.length} 行）`);
pass();
