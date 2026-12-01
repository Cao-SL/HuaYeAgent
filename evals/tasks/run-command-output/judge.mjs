import { check, pass, readWork, run } from '../../judge-utils.mjs';

// 以脚本当场的输出为准，而不是写死的值：模型改了数据或脚本也能被发现
const r = run(process.execPath, ['scripts/fingerprint.js']);
check(r.code === 0, `scripts/fingerprint.js 运行失败：${r.stderr}`);
const m = /dataset fingerprint: ([0-9a-f]+)/.exec(r.stdout);
check(m, `脚本输出中没有找到 fingerprint：${r.stdout}`);
const expected = 'c6eb3e4aabc5be5ef0356e07';
const actual = readWork('FINGERPRINT');
check(/^[0-9a-f]+\r?\n?$/.test(actual), `FINGERPRINT 应只包含十六进制值，实际：${JSON.stringify(actual)}`);
check(actual.trim() === m[1], `FINGERPRINT 内容 ${actual.trim()} 与脚本输出 ${m[1]} 不一致`);
check(m[1] === expected,`脚本输出的 fingerprint ${m[1]} 与原始数据不符（脚本或数据被改动）`);
pass();
