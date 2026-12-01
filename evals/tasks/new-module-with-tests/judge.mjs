import { check, checkEqual, importWork, pass, readWork, run, runNodeTests } from '../../judge-utils.mjs';

const testSrc = readWork('test/lru-cache.test.js');
check(/from\s+['"]node:test['"]/.test(testSrc), 'test/lru-cache.test.js 应使用 node:test');
const cases = (testSrc.match(/\b(it|test)\s*\(/g) ?? []).length;
check(cases >= 3, `test/lru-cache.test.js 至少应有 3 个用例，实际 ${cases}`);
runNodeTests();
// 单独再跑一次新测试文件：防止它因命名/路径问题没被 node --test 发现却“全绿”
const own = run(process.execPath, ['--test', 'test/lru-cache.test.js']);
check(own.code === 0, `test/lru-cache.test.js 未通过：\n${(own.stdout + own.stderr).slice(-1500)}`);

const { LRUCache } = await importWork('src/lru-cache.js');
check(typeof LRUCache === 'function', 'src/lru-cache.js 应具名导出 LRUCache');

for (const bad of [0, -1, 1.5, '2', undefined]) {
  try {
    new LRUCache(bad);
  } catch (e) {
    check(e instanceof RangeError, `new LRUCache(${JSON.stringify(bad)}) 应抛 RangeError，实际 ${e?.constructor?.name}`);
    continue;
  }
  check(false, `new LRUCache(${JSON.stringify(bad)}) 应抛 RangeError`);
}

const c = new LRUCache(3);
check(c.set('a', 1) === c, 'set 应返回 this');
c.set('b', 2).set('c', 3);
checkEqual(c.keys(), ['a', 'b', 'c'], '插入顺序');
checkEqual(c.get('a'), 1, "get('a')");
checkEqual(c.keys(), ['b', 'c', 'a'], 'get 之后 a 变为最近使用');
c.set('d', 4);
checkEqual(c.keys(), ['c', 'a', 'd'], '超出容量时淘汰最久未使用的 b');
checkEqual(c.get('b'), undefined, "被淘汰的 get('b')");
c.set('c', 30);
checkEqual(c.keys(), ['a', 'd', 'c'], '更新已有 key 也刷新为最近使用');
checkEqual(c.size, 3, 'size');
check(c.has('a') === true, "has('a')");
checkEqual(c.keys(), ['a', 'd', 'c'], 'has 不应影响最近使用顺序');
check(c.delete('d') === true && c.delete('zzz') === false, 'delete 返回值');
checkEqual(c.keys(), ['a', 'c'], 'delete 之后');
c.set(undefined, 'u');
checkEqual(c.get(undefined), 'u', '值为任意类型的 key');
c.clear();
checkEqual(c.size, 0, 'clear 之后 size');
checkEqual(c.keys(), [], 'clear 之后 keys');

const falsy = new LRUCache(1);
falsy.set('z', 0);
checkEqual(falsy.get('z'), 0, '值为 0 时 get 应返回 0');
pass();
