import { check, importWork, listJsFiles, pass, readWork, runNodeTests } from '../../judge-utils.mjs';

runNodeTests();

for (const f of listJsFiles()) {
  const src = readWork(f);
  check(!/\bgetUsr\b/.test(src), `${f} 中仍有 getUsr`);
  check(!/\bgetUserCount\b/.test(src), `${f} 把 getUsrCount 也改名了（任务要求保持原样）`);
}

const mod = await importWork('src/index.js');
check(typeof mod.getUser === 'function', 'src/index.js 应导出 getUser');
check(typeof mod.getUsrCount === 'function', 'src/index.js 应仍然导出 getUsrCount');
check(mod.getUser(1)?.name === 'Ada', 'getUser(1) 应返回 Ada');
check(mod.handlers.showProfile({ params: { id: 2 } }).status === 200, 'handlers.showProfile 应仍可用');
check(readWork('test/users.test.js').includes('getUser('), '测试也应改用 getUser');
pass();
