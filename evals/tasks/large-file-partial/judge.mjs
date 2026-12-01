import { check, checkEqual, importWork, pass, readOriginal, readWork } from '../../judge-utils.mjs';

const rel = 'src/error-codes.js';
// 引号风格不算错，只要求同一行、同一格式
const target = /^ {2}E2593: \{ status: 429, message: (['"])Quota exceeded for project\1 \},$/;
const before = readOriginal(import.meta.url, rel).split('\n');
const after = readWork(rel).replace(/\r\n/g, '\n').split('\n');

check(after.length === before.length, `行数从 ${before.length} 变成了 ${after.length}，应只改一行`);
const changed = [];
for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) changed.push(i + 1);
check(changed.length === 1, `应恰好改动 1 行，实际改动 ${changed.length} 行（前几处：${changed.slice(0, 5).join(', ')}）`);
check(target.test(after[changed[0] - 1]), `第 ${changed[0]} 行应为 E2593 的修正版本，实际：${after[changed[0] - 1]}`);

const { lookup } = await importWork(rel);
checkEqual(lookup('E2593'), { status: 429, message: 'Quota exceeded for project' }, "lookup('E2593')");
pass();
