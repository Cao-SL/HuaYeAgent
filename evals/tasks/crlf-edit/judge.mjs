import { check, checkEqual, importWork, pass, readWork } from '../../judge-utils.mjs';

const raw = readWork('src/config.js');
const crlf = (raw.match(/\r\n/g) ?? []).length;
const loneLf = (raw.match(/(?<!\r)\n/g) ?? []).length;
check(crlf >= 20, `文件应保持 CRLF 换行（CRLF 数 ${crlf}）`);
check(loneLf === 0, `文件中出现了 ${loneLf} 处 LF 换行，破坏了 CRLF 风格`);

const { config, describe } = await importWork('src/config.js');
checkEqual(config.server, { host: '127.0.0.1', port: 8080, requestTimeoutMs: 30000, trustProxy: false }, 'config.server');
checkEqual(config.logging, { level: 'warn', format: 'json' }, 'config.logging');
checkEqual(config.upstreams.map((u) => u.port), [4001, 4002], 'upstreams 端口不应被改动');
checkEqual(describe(), '127.0.0.1:8080 (2 upstreams)', 'describe()');
const keys = Object.keys(config.server);
check(keys.indexOf('requestTimeoutMs') === keys.indexOf('port') + 1, `requestTimeoutMs 应紧跟在 port 之后，实际顺序：${keys.join(', ')}`);
pass();
