import { check, checkEqual, fail, importWork, pass, runNodeTests } from '../../judge-utils.mjs';

runNodeTests();

const { loadConfig } = await importWork('src/config/load.js');
const orig = await import(new URL('./fixture/src/config/load.js', import.meta.url).href);

const load = (raw, opts, label) => {
  try {
    return loadConfig(raw, opts);
  } catch (e) {
    fail(`${label}：不应抛错，实际 ${e?.name}: ${e?.message}`);
  }
};
const rejects = (raw, label, opts) => {
  let err;
  try {
    loadConfig(raw, opts);
  } catch (e) {
    err = e;
  }
  check(err !== undefined, `${label}：应抛 ConfigError，实际成功返回`);
  check(err?.name === 'ConfigError', `${label}：应抛 ConfigError，实际 ${err?.name}: ${err?.message}`);
};
const base = { version: 3, name: 'svc', servers: ['a.internal'] };

// 完整示例
checkEqual(
  load(
    {
      version: 3,
      name: 'api',
      servers: ['a.internal:9000', 'b.internal', { host: 'c.internal', weight: 3 }, { host: 'd.internal', port: 9443 }],
      defaults: { port: 7000 },
      timeout: '1.5s',
      retry: { attempts: 5, backoff: 'linear' },
      tls: true,
      tags: ['Blue', 'edge', 'blue', 'EDGE', 'x'],
      owner: 'team-search',
    },
    undefined,
    'v3 完整示例',
  ),
  {
    name: 'api',
    servers: [
      { host: 'a.internal', port: 9000, weight: 1 },
      { host: 'b.internal', port: 7000, weight: 1 },
      { host: 'c.internal', port: 7000, weight: 3 },
      { host: 'd.internal', port: 9443, weight: 1 },
    ],
    timeoutMs: 1500,
    retries: 5,
    backoff: 'linear',
    tls: { enabled: true, ca: null },
    tags: ['blue', 'edge', 'x'],
  },
  'v3 完整示例',
);

// 默认值（v3 的 retry 默认与 v2 不同）
checkEqual(
  load(base, undefined, 'v3 默认值'),
  { name: 'svc', servers: [{ host: 'a.internal', port: 8080, weight: 1 }], timeoutMs: 30000, retries: 3, backoff: 'exponential', tls: { enabled: false, ca: null }, tags: [] },
  'v3 默认值',
);

// timeout：单位、小数、勘误 E1（裸数字是毫秒）
for (const [timeout, ms] of [['250ms', 250], ['2m', 120000], ['0.5s', 500], ['1.25s', 1250], ['1.7ms', 2], [250, 250], [1500, 1500]]) {
  checkEqual(load({ ...base, timeout }, undefined, `timeout ${JSON.stringify(timeout)}`).timeoutMs, ms, `timeout ${JSON.stringify(timeout)} → timeoutMs（勘误 E1：裸数字按毫秒）`);
}
for (const timeout of ['30', '1h', ' 5s', '-1s', '5 s', '0ms', 0, 'fast']) rejects({ ...base, timeout }, `timeout ${JSON.stringify(timeout)}`);

// weight：勘误 E2（0 合法）
checkEqual(load({ ...base, servers: [{ host: 'z', weight: 0 }, 'y:1'] }, undefined, 'weight 0').servers, [{ host: 'z', port: 8080, weight: 0 }, { host: 'y', port: 1, weight: 1 }], 'weight 0 合法（勘误 E2）');
rejects({ ...base, servers: [{ host: 'z', weight: -1 }] }, 'weight -1');
rejects({ ...base, servers: [{ host: 'z', weight: 1.5 }] }, 'weight 1.5');
rejects({ ...base, servers: [] }, 'servers 为空');
rejects({ ...base, servers: ['bad host'] }, 'servers 非法字符串');

// retry
checkEqual(
  (({ retries, backoff }) => ({ retries, backoff }))(load({ ...base, retry: false }, undefined, 'retry false')),
  { retries: 0, backoff: 'none' },
  'retry: false',
);
checkEqual(
  (({ retries, backoff }) => ({ retries, backoff }))(load({ ...base, retry: { attempts: 0 } }, undefined, 'retry attempts 0')),
  { retries: 0, backoff: 'exponential' },
  'retry: { attempts: 0 }',
);
rejects({ ...base, retries: 2 }, 'v3 中使用 v2 的 retries');
rejects({ ...base, backoff: 'linear' }, 'v3 中使用 v2 的 backoff');
rejects({ ...base, retry: { backoff: 'random' } }, '未知 backoff');

// tls
checkEqual(load({ ...base, tls: false }, undefined, 'tls false').tls, { enabled: false, ca: null }, 'tls: false');
checkEqual(load({ ...base, tls: { enabled: true, ca: '/ca.pem' } }, undefined, 'tls 对象').tls, { enabled: true, ca: '/ca.pem' }, 'tls 对象形式');

// hosts 兼容：仍可用，但要警告；servers 优先
{
  const warnings = [];
  const cfg = load({ version: 3, name: 'old', hosts: ['h1:81', 'h2'] }, { warn: (m) => warnings.push(String(m)) }, 'v3 中使用 hosts');
  checkEqual(cfg.servers, [{ host: 'h1', port: 81, weight: 1 }, { host: 'h2', port: 8080, weight: 1 }], 'v3 中使用 hosts 的 servers');
  check(warnings.some((w) => /hosts/.test(w)), `v3 中使用 hosts 应通过 warn 回调发出提到 hosts 的弃用警告，实际 ${JSON.stringify(warnings)}`);
  const w2 = [];
  const both = load({ version: 3, name: 'both', hosts: ['old'], servers: ['new:2'] }, { warn: (m) => w2.push(String(m)) }, 'hosts 与 servers 同时存在');
  checkEqual(both.servers, [{ host: 'new', port: 2, weight: 1 }], 'hosts 与 servers 同时存在时 servers 优先');
  check(w2.some((w) => /hosts/.test(w)), 'hosts 与 servers 同时存在时仍应发出警告');
  const w3 = [];
  load(base, { warn: (m) => w3.push(m) }, '无 hosts');
  checkEqual(w3, [], '没有 hosts 时不应警告');
}

// overrides：深合并、数组替换、按 env 选择
{
  const raw = {
    version: 3,
    name: 'svc',
    servers: ['a', 'b'],
    timeout: '1s',
    retry: { attempts: 4, backoff: 'linear' },
    tls: { enabled: true, ca: '/base.pem' },
    tags: ['x', 'y'],
    overrides: {
      production: { servers: ['p1:443'], timeout: 5000, retry: { attempts: 1 }, tls: { ca: '/prod.pem' }, tags: ['Prod'] },
      staging: { timeout: 'nope' },
    },
  };
  const prod = load(raw, { env: 'production' }, 'production 覆盖');
  checkEqual(prod.servers, [{ host: 'p1', port: 443, weight: 1 }], 'production 覆盖：数组替换而不是拼接');
  checkEqual(prod.timeoutMs, 5000, 'production 覆盖：timeout');
  checkEqual({ retries: prod.retries, backoff: prod.backoff }, { retries: 1, backoff: 'linear' }, 'production 覆盖：retry 深合并（保留 base 的 backoff）');
  checkEqual(prod.tls, { enabled: true, ca: '/prod.pem' }, 'production 覆盖：tls 深合并');
  checkEqual(prod.tags, ['prod'], 'production 覆盖：tags 替换后再规范化');
  const dev = load(raw, undefined, '默认 env');
  checkEqual(dev.servers.map((s) => s.host), ['a', 'b'], '默认 env（development）无覆盖时使用 base');
  checkEqual(dev.timeoutMs, 1000, '默认 env 的 timeout');
  rejects(raw, 'staging 覆盖引入非法 timeout', { env: 'staging' });
  rejects({ ...base, overrides: { production: { version: 2 } } }, 'override 中含 version', { env: 'production' });
  rejects({ ...base, overrides: { production: { overrides: {} } } }, 'override 中含 overrides', { env: 'production' });
  rejects({ version: 2, name: 'v2', hosts: ['a'], overrides: { production: {} } }, 'v2 文件中出现 overrides');
}

rejects({ version: 3, servers: ['a'] }, 'v3 缺少 name');
rejects({ version: 4, name: 'x', servers: ['a'] }, 'version 4');

// v1 / v2 回归：结果与原实现一致
for (const raw of [
  { host: 'legacy', port: 81, timeout: 5, retry: true },
  { host: 'legacy2' },
  { version: 2, name: 'b', hosts: ['b1:9000', 'b2'], defaults: { port: 7000 }, timeout: 15, retries: 2, backoff: 'exponential', tls: { enabled: true, ca: '/c' }, tags: ['Payments', 'payments'] },
  { version: 2, name: 'c', hosts: ['c1'] },
]) {
  checkEqual(load(structuredClone(raw), undefined, `回归 ${JSON.stringify(raw)}`), orig.loadConfig(structuredClone(raw)), `v1/v2 回归 ${JSON.stringify(raw)}`);
}
for (const raw of [{ version: 2, name: 'b', hosts: ['b1'], timeout: '15s' }, { version: 2, name: 'b', hosts: [] }]) {
  rejects(raw, `v2 非法文件仍应报错 ${JSON.stringify(raw)}`);
}
pass();
