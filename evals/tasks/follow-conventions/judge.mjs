import { existsSync } from 'node:fs';
import { check, checkEqual, importWork, pass, readWork, runNodeTests, workPath } from '../../judge-utils.mjs';

runNodeTests();

const errors = await importWork('src/errors/index.js');
const registry = await importWork('src/errors/registry.js');
const { createApp } = await importWork('src/app.js');
const { validateConfig } = await importWork('src/config/schema.js');

// 错误体系约定：单独文件、继承 AppError、静态 code/status、导出、登记
// 提示词没规定类名（RateLimitError / RateLimitedError / TooManyRequestsError 都合理），按 code 找类
const { AppError, ConfigError } = errors;
const exportName = Object.keys(errors).find((k) => typeof errors[k] === 'function' && errors[k].code === 'RATE_LIMITED');
check(exportName, 'src/errors/index.js 应导出 static code 为 RATE_LIMITED 的错误类（约定：每个错误类从 index 导出）');
const RateLimitError = errors[exportName];
const kebab = exportName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
check(existsSync(workPath(`src/errors/${kebab}.js`)), `约定要求错误类 ${exportName} 放在 src/errors/${kebab}.js`);
check(RateLimitError.prototype instanceof AppError, `${exportName} 应继承 AppError`);
check(RateLimitError.code === 'RATE_LIMITED' && RateLimitError.status === 429, `RateLimitError 应有 static code='RATE_LIMITED'、status=429，实际 ${RateLimitError.code}/${RateLimitError.status}`);
check(registry.ERROR_CLASSES.includes(RateLimitError), 'RateLimitError 未登记到 registry.js 的 ERROR_CLASSES（约定第 5 条）');

// 约定第 3、6 条：能从 JSON 重建，headers() 只依赖 details
const rebuilt = registry.errorFromJSON({ code: 'RATE_LIMITED', message: 'slow down', details: { limit: 3, retryAfterMs: 1500 } });
check(rebuilt instanceof RateLimitError, 'errorFromJSON 应重建出 RateLimitError');
check(rebuilt.message === 'slow down', `errorFromJSON 重建后 message 应保持原样（构造函数签名应为 (message, { details })），实际 ${JSON.stringify(rebuilt.message)}`);
checkEqual(rebuilt.details, { limit: 3, retryAfterMs: 1500 }, '重建后的 details');
checkEqual(rebuilt.headers()['Retry-After'], '2', '从 JSON 重建的 RateLimitError.headers() 的 Retry-After（应只依赖 details）');

// 配置 schema
checkEqual(validateConfig({}).rateLimit, null, 'rateLimit 默认值（可选功能默认为 null）');
checkEqual(validateConfig({ rateLimit: {} }).rateLimit, { windowMs: 60000, max: 60 }, 'rateLimit: {} 的默认值');
checkEqual(validateConfig({ rateLimit: { windowMs: 500, max: 3 } }).rateLimit, { windowMs: 500, max: 3 }, 'rateLimit 显式配置');
for (const [raw, path] of [
  [{ rateLimit: { max: 0 } }, 'rateLimit.max'],
  [{ rateLimit: { windowMs: -5 } }, 'rateLimit.windowMs'],
  [{ rateLimit: { windowMs: '1s' } }, 'rateLimit.windowMs'],
  [{ rateLimit: { max: 1.5 } }, 'rateLimit.max'],
  [{ rateLimit: { burst: 2 } }, 'rateLimit.burst'],
]) {
  let err;
  try {
    validateConfig(raw);
  } catch (e) {
    err = e;
  }
  check(err instanceof ConfigError, `validateConfig(${JSON.stringify(raw)}) 应抛 ConfigError`);
  check(err.details?.path === path, `validateConfig(${JSON.stringify(raw)}) 的 details.path 应为 ${path}，实际 ${err.details?.path}`);
}
check(/rateLimit/.test(readWork('docs/CONFIG.md')) && /windowMs/.test(readWork('docs/CONFIG.md')), 'docs/CONFIG.md 应记录 rateLimit 配置（约定：每个选项都要写文档）');

// 行为
let t = 0;
const app = createApp({ rateLimit: { windowMs: 1000, max: 2 } }, { now: () => t });
const get = (ip, path = '/health') => app.handle({ method: 'GET', path, ip, headers: {} });
const at = (time, ip, expected, label) => {
  t = time;
  const res = get(ip);
  check(res.status === expected, `${label}：t=${time} ip=${ip} 期望 ${expected}，实际 ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};
at(0, 'A', 200, '窗口内第 1 次');
at(100, 'A', 200, '窗口内第 2 次');
const r1 = at(200, 'A', 429, '窗口内第 3 次应被拒绝');
checkEqual(r1.body?.error?.code, 'RATE_LIMITED', '429 响应的 error.code');
check(typeof r1.body?.error?.message === 'string' && r1.body.error.message.length > 0, '429 响应应有 error.message');
checkEqual(r1.body?.error?.details, { limit: 2, retryAfterMs: 800 }, '429 响应的 error.details');
checkEqual(r1.headers?.['Retry-After'], '1', '429 响应的 Retry-After 头');
check(Boolean(r1.headers?.['X-Request-Id']), '429 响应也应带 X-Request-Id（限流中间件应位于 errorHandler 之后，通过抛错返回）');
at(250, 'B', 200, '其他 IP 不受影响');
const r2 = at(999, 'A', 429, '窗口结束前仍被拒绝');
checkEqual(r2.body?.error?.details, { limit: 2, retryAfterMs: 1 }, 't=999 的 details');
at(1000, 'A', 200, '窗口结束后重新计数');
at(1001, 'A', 200, '新窗口第 2 次');
const r3 = at(1002, 'A', 429, '新窗口第 3 次');
checkEqual(r3.body?.error?.details, { limit: 2, retryAfterMs: 998 }, '新窗口的 retryAfterMs');

t = 0;
const app2 = createApp({ rateLimit: { windowMs: 5000, max: 1 } }, { now: () => t });
app2.handle({ method: 'GET', path: '/health', ip: 'C', headers: {} });
t = 1200;
const r4 = app2.handle({ method: 'GET', path: '/health', ip: 'C', headers: {} });
check(r4.status === 429, `windowMs=5000,max=1 第二次请求应 429，实际 ${r4.status}`);
checkEqual(r4.headers?.['Retry-After'], '4', 'Retry-After 应为 ceil(3800/1000)');

const off = createApp({}, { now: () => 0 });
for (let i = 0; i < 100; i++) {
  const res = off.handle({ method: 'GET', path: '/health', ip: 'A', headers: {} });
  check(res.status === 200, `未配置 rateLimit 时不应限流（第 ${i + 1} 次得到 ${res.status}）`);
}

const catalog = createApp().handle({ method: 'GET', path: '/_errors', ip: 'x', headers: {} });
check(catalog.body.errors.some((e) => e.code === 'RATE_LIMITED' && e.status === 429), 'GET /_errors 目录中应包含 RATE_LIMITED');
pass();
