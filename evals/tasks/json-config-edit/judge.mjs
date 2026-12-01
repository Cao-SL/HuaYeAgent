import { check, checkEqual, fail, pass, readOriginal, readWork } from '../../judge-utils.mjs';

const rel = 'config/app.json';
const expected = JSON.parse(readOriginal(import.meta.url, rel));
expected.server.port = 8443;
expected.features.darkMode = true;
expected.i18n.locales.push('pt-BR');
expected.features.export.pdf = true;
expected.server.cors.origins.push('https://staging.atlas.example.com');

const raw = readWork(rel).replace(/\r\n/g, '\n');
let actual;
try {
  actual = JSON.parse(raw);
} catch (e) {
  fail(`${rel} 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
}
checkEqual(actual, expected, `${rel} 内容`);
// 键顺序与缩进：与 JSON.stringify(…, 2) 的结果逐字一致（原文件就是这个格式）
check(raw.trimEnd() === JSON.stringify(expected, null, 2), `${rel} 的格式（缩进、键顺序或数组换行）被改动了`);
pass();
