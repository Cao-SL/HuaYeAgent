import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { check, checkEqual, fail, listJsFiles, pass, readOriginal, readWork, runNodeTests, workPath } from '../../judge-utils.mjs';

const norm = (s) => s.replace(/\r\n/g, '\n');

// 1. 静态检查：旧模块删除、无残留调用、干扰项原样保留
check(!existsSync(workPath('src/lib/legacy-http.js')), 'src/lib/legacy-http.js 应已删除');
const files = listJsFiles();
for (const f of files) check(!readWork(f).includes('legacy-http'), `${f} 仍引用 legacy-http`);

for (const f of ['src/lib/cache.js', 'src/lib/jsonp.js']) {
  check(norm(readWork(f)) === norm(readOriginal(import.meta.url, f)), `${f} 与迁移无关，不应被修改`);
}

const decoys = [
  ['src/services/notifications.js', '// NOTE: fetchJson used to retry automatically on 503; the new client does not (see INC-2041).'],
  ['src/services/orders.js', "log.warn('fetchJson failed, falling back to cached order');"],
  ['src/services/telemetry.js', "HTTP_CALL: 'fetchJson.call',"],
  ['src/services/telemetry.js', "HTTP_ERROR: 'fetchJson.error',"],
  ['src/services/reports.js', 'cache.fetchJson(`sales:${date}`'],
  ['src/services/reports.js', 'cache.fetchJson(`top:${limit}`'],
  ['src/services/search.js', 'fetchJsonp(`${PARTNER}/find?term=${encodeURIComponent(term)}`)'],
];
for (const [f, text] of decoys) check(readWork(f).includes(text), `${f} 中的「${text}」应原样保留（注释/字符串/无关 API）`);

for (const f of files.filter((x) => x.replace(/\\/g, '/').startsWith('src/') && !/lib[\\/](cache|jsonp)\.js$/.test(x))) {
  let src = readWork(f);
  for (const [, text] of decoys) src = src.split(text).join('');
  src = src.replace(/\.fetchJson\(/g, '');
  const m = /^.*\bfetchJson\b.*$/m.exec(src);
  check(!m, `${f} 仍有未迁移的 fetchJson：${m?.[0].trim()}`);
}

// 2. 行为：用假 transport 逐个调用服务，检查请求与返回值
// 不能用 importWork：它带 ?t= 参数，会得到另一个模块实例，服务里 import 的 http.js 就收不到假 transport
const { setTransport } = await import(pathToFileURL(workPath('src/lib/http.js')).href).catch((e) => fail(`无法加载 src/lib/http.js：${e.message}`));
const calls = [];
const state = { orderFails: false, notifyFailures: 0 };
setTransport(async (req) => {
  calls.push(req);
  const u = new URL(req.url);
  const key = `${req.method} ${u.origin === 'https://partner.example.test' ? 'partner:' : ''}${u.pathname}${u.search}`;
  const body = req.body === undefined ? undefined : JSON.parse(req.body);
  const json = (status, v) => ({ status, headers: {}, text: v === undefined ? '' : JSON.stringify(v) });
  switch (key) {
    case 'GET /users/1': return json(200, { id: 1, name: 'Ada' });
    case 'GET /users/500': return json(500, { error: 'db down' });
    case 'GET /users?page=3&per_page=10': return json(200, { items: [{ id: 9 }] });
    case 'POST /orders': return json(201, { id: 'o1', ...body });
    case 'GET /orders/o1': return state.orderFails ? json(503, { error: 'busy' }) : json(200, { id: 'o1', total: 7 });
    case 'GET /orders/o2': return json(503, { error: 'busy' });
    case 'DELETE /orders/o1?reason=dup': return json(204);
    case 'GET /products/P1': return json(200, { sku: 'P1', price: 3 });
    case 'GET /products?q=desk&limit=5': return json(200, { results: [{ sku: 'D1' }] });
    case 'GET /search?term=zebra': return json(200, { hits: [] });
    case 'GET /search?term=lamp': return json(200, { hits: ['L1'] });
    case 'GET partner:/find?term=zebra&callback=cb': return { status: 200, headers: {}, text: 'cb({"items":["Z9"]})' };
    case 'GET /inventory/S1': return json(200, { available: 4 });
    case 'POST /inventory/S1/reservations': return body.qty > 4 ? json(409, { reason: 'insufficient' }) : json(201, { ok: 1 });
    case 'POST /inventory/S2/reservations': return json(409, {});
    case 'GET /invoices/I1': return req.headers.accept === 'application/json' ? json(200, { id: 'I1' }) : json(406, {});
    case 'GET /invoices/I1/text': return { status: 200, headers: {}, text: 'INVOICE I1\ntotal: 10.00' };
    case 'GET /reports/sales?date=2024-05-01': return json(200, { total: 99 });
    case 'GET /reports/top-customers?limit=3': return json(200, { customers: ['a', 'b', 'c'] });
    case 'POST /auth/login':
      if (req.headers['x-client'] !== 'web') return json(400, {});
      return body.password === 'pw' ? json(200, { token: 'tok' }) : json(401, { error: 'bad' });
    case 'POST /auth/logout': return req.headers.authorization === 'Bearer tok' ? json(200, { ok: true }) : json(401, {});
    case 'POST /notifications':
      if (state.notifyFailures > 0) {
        state.notifyFailures--;
        return json(503, {});
      }
      return json(201, { id: 'n1' });
    case 'POST /telemetry': return json(202, { accepted: body.events.length });
    default: return json(404, { error: `no route ${key}` });
  }
});

const plainImport = async (rel) => {
  try {
    return await import(pathToFileURL(workPath(rel)).href);
  } catch (e) {
    fail(`无法加载 ${rel}：${e instanceof Error ? e.message : String(e)}`);
  }
};
const svc = await plainImport('src/services/index.js');
const { log } = await plainImport('src/config.js');
const expectReject = async (p, pred, label) => {
  try {
    await p;
  } catch (e) {
    check(pred(e), `${label}：抛出的错误不符合预期：${e?.name}: ${e?.message}`);
    return;
  }
  fail(`${label}：应抛错`);
};

checkEqual(await svc.users.getUser(1), { id: 1, name: 'Ada' }, 'users.getUser(1)');
checkEqual(await svc.users.getUser(2), null, 'users.getUser 404 应返回 null（e.statusCode → e.status）');
await expectReject(svc.users.getUser(500), (e) => e.status === 500, 'users.getUser 500 应抛出带 status 的错误');
checkEqual(await svc.users.listUsers({ page: 3, perPage: 10 }), [{ id: 9 }], 'users.listUsers 分页参数（qs → query）');

checkEqual(await svc.orders.createOrder({ total: 7 }), { id: 'o1', total: 7 }, 'orders.createOrder（json → body）');
checkEqual(await svc.orders.getOrder('o1'), { id: 'o1', total: 7 }, 'orders.getOrder');
state.orderFails = true;
checkEqual(await svc.orders.getOrder('o1'), { id: 'o1', total: 7, stale: true }, 'orders.getOrder 5xx 时回退到缓存（e.statusCode → e.status）');
check(log.lines.some(([, m]) => m === 'fetchJson failed, falling back to cached order'), '回退时的日志文案应保持原样');
await expectReject(svc.orders.getOrder('o2'), (e) => e.status === 503, 'orders.getOrder 无缓存时应抛错');
checkEqual(await svc.orders.cancelOrder('o1', 'dup'), true, 'orders.cancelOrder（DELETE + query）');

checkEqual(await svc.products.getProduct('P1'), { sku: 'P1', price: 3 }, 'products.getProduct 应返回数据本身而不是 { status, data }');
checkEqual(await svc.products.searchProducts('desk', { limit: 5 }), ['D1'], 'products.searchProducts');

checkEqual(await svc.search.search('lamp'), { source: 'own', hits: ['L1'] }, 'search.search 自有索引');
checkEqual(await svc.search.search('zebra'), { source: 'partner', hits: ['Z9'] }, 'search.search 回退到 partner（fetchJsonp 不变）');

checkEqual(await svc.inventory.getStock('S1'), 4, 'inventory.getStock');
checkEqual(await svc.inventory.reserve('S1', 2), { ok: true }, 'inventory.reserve 成功');
checkEqual(await svc.inventory.reserve('S1', 9), { ok: false, reason: 'insufficient' }, 'inventory.reserve 409（e.body → e.data）');
checkEqual(await svc.inventory.reserve('S2', 1), { ok: false, reason: 'conflict' }, 'inventory.reserve 409 无 reason');

checkEqual(await svc.billing.getInvoice('I1'), { id: 'I1' }, 'billing.getInvoice（headers）');
checkEqual(await svc.billing.getInvoiceText('I1'), 'INVOICE I1\ntotal: 10.00', "billing.getInvoiceText（raw → responseType: 'text'）");

const before = calls.length;
checkEqual(await svc.reports.dailySales('2024-05-01'), { total: 99 }, 'reports.dailySales');
checkEqual(await svc.reports.dailySales('2024-05-01'), { total: 99 }, 'reports.dailySales 缓存命中');
checkEqual(calls.length - before, 1, 'reports.dailySales 第二次应命中缓存，请求次数');
checkEqual(await svc.reports.topCustomers(3), ['a', 'b', 'c'], 'reports.topCustomers');

checkEqual(await svc.auth.login('ada', 'pw'), 'tok', 'auth.login');
await expectReject(svc.auth.login('ada', 'nope'), (e) => e instanceof svc.auth.InvalidCredentials, 'auth.login 401 应抛 InvalidCredentials（e.statusCode → e.status）');
checkEqual(await svc.auth.logout('tok'), { ok: true }, 'auth.logout');

state.notifyFailures = 1;
checkEqual(await svc.notifications.notify(1, 'hi'), 'n1', 'notifications.notify 503 重试一次（e.statusCode → e.status）');
state.notifyFailures = 2;
await expectReject(svc.notifications.notify(1, 'hi'), (e) => e.status === 503, 'notifications.notify 连续 503 应抛错');

svc.telemetry.track('page.view');
checkEqual(await svc.telemetry.flush(), 1, 'telemetry.flush');
checkEqual(svc.telemetry.EVENTS, { HTTP_CALL: 'fetchJson.call', HTTP_ERROR: 'fetchJson.error' }, '埋点事件名不能改');

runNodeTests();
pass();
