import { check, checkEqual, fail, importWork, pass, runNodeTests } from '../../judge-utils.mjs';

runNodeTests();
const { parseDuration } = await importWork('src/duration.js');

const ok = {
  '500ms': 500,
  '1h30m': 5_400_000,
  ' 2d 3h ': 183_600_000,
  '1.5s': 1500,
  '1w': 604_800_000,
  '0.0004s': 0,
  '30m1h': 5_400_000,
  '1m1m': 120_000,
  '1ms1s': 1001,
  '2.25h': 8_100_000,
};
for (const [input, expected] of Object.entries(ok)) {
  let got;
  try {
    got = parseDuration(input);
  } catch (e) {
    fail(`parseDuration(${JSON.stringify(input)}) 不应抛出：${e instanceof Error ? e.message : String(e)}`);
  }
  checkEqual(got, expected, `parseDuration(${JSON.stringify(input)})`);
}

for (const input of ['', '   ', '1x', '1 h', '.5s', 'h', '1', '1H', '-1s', '1h 30', '1.s']) {
  try {
    parseDuration(input);
  } catch (e) {
    check(e instanceof SyntaxError, `parseDuration(${JSON.stringify(input)}) 应抛 SyntaxError，实际 ${e?.constructor?.name}`);
    check(String(e.message).includes(`"${input}"`), `parseDuration(${JSON.stringify(input)}) 的错误信息应包含带引号的原始输入，实际：${e.message}`);
    continue;
  }
  fail(`parseDuration(${JSON.stringify(input)}) 应抛 SyntaxError，但返回了结果`);
}

try {
  parseDuration(5);
  fail('parseDuration(5) 应抛 TypeError');
} catch (e) {
  check(e instanceof TypeError, `parseDuration(5) 应抛 TypeError，实际 ${e?.constructor?.name}`);
}
pass();
