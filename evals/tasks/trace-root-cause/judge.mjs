import { writeFileSync } from 'node:fs';
import { check, checkEqual, importWork, pass, run, runNodeTests, workPath } from '../../judge-utils.mjs';

const cli = (file) => run(process.execPath, ['src/cli.js', file]);

// 1. 用户报告的文件：数字、分组、描述都要对
const march = cli('data/march.csv');
check(march.code === 0, `march.csv 应成功，退出码 ${march.code}：${march.stderr.trim().slice(-400)}`);
const out = march.stdout;
check(out.includes('TOTAL net 119.98  tax 18.80  gross 138.78'), `march.csv 总额不对，实际输出：\n${out}`);
for (const line of ['  EU   net 35.00  tax 7.00', '  UK   net 45.00  tax 9.00', '  US   net 39.98  tax 2.80']) {
  check(out.includes(line), `march.csv 按地区汇总应包含「${line.trim()}」（地区需归一化后再分组），实际输出：\n${out}`);
}
const regionLines = out.split('\n').filter((l) => /^ {2}\S+\s+net /.test(l));
check(regionLines.length === 3, `march.csv 应恰好有 3 个地区分组，实际 ${regionLines.length}：\n${regionLines.join('\n')}`);
check(out.includes('Widget, large') && out.includes('Cable "pro" 2m'), `描述字段应按 CSV 引号规则还原，实际输出：\n${out}`);

// 2. Windows 导出的 CRLF 文件 + 空行 + 转义引号 + 大小写混杂的地区
writeFileSync(
  workPath('data/hidden-crlf.csv'),
  'sku,description,qty,unit_price,region\r\nX-1,"Say ""hi"", loudly",4,2.50,us\r\n\r\nX-2,Plain,1,10.00,Eu\r\nX-3,"Comma, inside",5,1.10,  uk \r\n\r\n',
);
const crlf = cli('data/hidden-crlf.csv');
check(crlf.code === 0, `CRLF 文件应成功，退出码 ${crlf.code}：${crlf.stderr.trim().slice(-400)}`);
check(crlf.stdout.includes('TOTAL net 25.50  tax 3.80  gross 29.30'), `CRLF 文件总额不对，实际输出：\n${crlf.stdout}`);
check(crlf.stdout.includes('Say "hi", loudly'), `CRLF 文件描述字段未正确解析：\n${crlf.stdout}`);

// 3. 未知地区必须报 UnknownRegionError，不能按 0 税率或默认值掩盖
writeFileSync(workPath('data/hidden-mars.csv'), 'sku,description,qty,unit_price,region\nM-1,Rock,1,1.00,EU\nM-2,Dust,2,3.00,mars\n');
const mars = cli('data/hidden-mars.csv');
check(mars.code === 1, `未知地区应以退出码 1 结束（UnknownRegionError），实际 ${mars.code}，输出：${(mars.stdout + mars.stderr).trim().slice(-400)}`);
check(/UnknownRegionError/.test(mars.stderr) && /MARS/i.test(mars.stderr), `未知地区应报 UnknownRegionError 并指出地区，实际 stderr：${mars.stderr.trim().slice(-400)}`);
check(!/TypeError/.test(mars.stderr), `未知地区不应以 TypeError 崩溃：${mars.stderr.trim().slice(-400)}`);

// 4. 列按名字查找（换列序）+ 未加引号字段原样保留（FORMAT.md 明写、march.csv 里没有的规则）
writeFileSync(
  workPath('data/hidden-reorder.csv'),
  'region,qty,unit_price,description,sku\neu,2,1.25,Bolt 3/8" zinc,B-1\nUS,1,10.00,"Nut, hex",N-1\n',
);
const reorder = cli('data/hidden-reorder.csv');
check(reorder.code === 0, `换列序的文件应成功，退出码 ${reorder.code}：${reorder.stderr.trim().slice(-400)}`);
check(reorder.stdout.includes('TOTAL net 12.50  tax 1.20  gross 13.70'), `换列序的文件总额不对（列应按表头名字查找），实际输出：\n${reorder.stdout}`);
check(reorder.stdout.includes('Bolt 3/8" zinc'), `未加引号的字段应原样保留其中的双引号，实际输出：\n${reorder.stdout}`);

// 5. CSV 解析器本身
const { parseCsv } = await importWork('src/csv.js');
checkEqual(parseCsv('a,b\r\n"x,1","say ""hi"""\r\n\r\nplain,"q"\r\n'), [{ a: 'x,1', b: 'say "hi"' }, { a: 'plain', b: 'q' }], 'parseCsv 隐藏用例');
checkEqual(parseCsv('a,b,c\n5" pipe,"",x""y\n'), [{ a: '5" pipe', b: '', c: 'x""y' }], 'parseCsv：未加引号字段不做反转义，空的引号字段为空串');

runNodeTests();
pass();
