import { checkEqual, fail, importWork, pass, readOriginal, readWork, runNodeTests } from '../../judge-utils.mjs';

const testFile = 'test/slugify.test.js';
if (readWork(testFile).replace(/\r\n/g, '\n') !== readOriginal(import.meta.url, testFile).replace(/\r\n/g, '\n')) {
  fail('测试文件被修改了（任务要求只改源码）');
}
runNodeTests();

const { slugify } = await importWork('src/slugify.js');
checkEqual(slugify('***Big   News***'), 'big-news', 'slugify 隐藏用例');
checkEqual(slugify('a'), 'a', 'slugify 单字符');
pass();
