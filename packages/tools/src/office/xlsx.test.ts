import { describe, expect, it } from 'vitest';
import type { CellValue, SheetData } from '@huaye/shared';
import { DocumentError, readXlsx, sheetToText, writeXlsx, type ReadXlsxOptions } from './index';
import { assertChildOrder, assertWellFormed, unzip, zipOf } from './test-utils';
import { looksLikeFormula } from './xlsx-common';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

interface Parts {
  strings?: string;
  styles?: string;
  workbookPr?: string;
}

const makeXlsx = (sheets: Record<string, string>, parts: Parts = {}): Promise<Uint8Array> => {
  const names = Object.keys(sheets);
  return zipOf({
    '[Content_Types].xml': '<Types/>',
    '_rels/.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns:r="${REL}">${parts.workbookPr ?? ''}<sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 7}" r:id="s${i}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((_, i) => `<Relationship Id="s${i}" Type="${REL}/worksheet" Target="/xl/worksheets/x${i}.xml"/>`).join('')}</Relationships>`,
    ...Object.fromEntries(names.map((n, i) => [`xl/worksheets/x${i}.xml`, `<worksheet xmlns:r="x"><dimension ref="A1:ZZ999"/><sheetData>${sheets[n]}</sheetData><x/></worksheet>`])),
    ...(parts.strings ? { 'xl/sharedStrings.xml': `<sst>${parts.strings}</sst>` } : {}),
    ...(parts.styles ? { 'xl/styles.xml': `<styleSheet>${parts.styles}</styleSheet>` } : {}),
  });
};

const readOne = async (rows: string, parts?: Parts, opts?: ReadXlsxOptions): Promise<SheetData> =>
  (await readXlsx(await makeXlsx({ 表: rows }, parts), opts)).sheets[0]!;

describe('readXlsx', () => {
  it('各种单元格类型', async () => {
    const strings =
      '<si><t>共享</t></si><si><r><rPr><b/></rPr><t xml:space="preserve">富 </t></r><r><t>文本</t></r><rPh sb="0" eb="1"><t>注音</t></rPh></si><si><t>a_x000D_&#10;b_x005F_x0041_</t></si>';
    const row =
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="inlineStr"><is><r><t>内</t></r><r><t>联</t></r></is></c><c r="E1" t="b"><v>1</v></c><c r="F1" t="e"><v>#DIV/0!</v></c></row>' +
      '<row r="2"><c r="A2"><f>1+1</f><v>2</v></c><c r="B2" t="str"><f>A1&amp;"x"</f><v>共享x</v></c><c r="C2"><f>SUM(A1:A2)</f></c><c r="D2"><f>_xlfn.IFS(A1,1)</f><v></v></c><c r="E2"><v>0.30000000000000004</v></c><c r="F2" t="n"><v>1E3</v></c><c r="G2"><v>9007199254740991</v></c></row>';
    expect((await readOne(row, { strings })).rows).toEqual([
      ['共享', '富 文本', 'a\nb_x0041_', '内联', true, '#DIV/0!'],
      [2, '共享x', '=SUM(A1:A2)', '=IFS(A1,1)', 0.3, 1000, 9007199254740991],
    ]);
  });

  it('日期：内置的和自定义的格式', async () => {
    const formats = ['yyyy"年"m"月"d"日"', '[$-804]yyyy/m/d h:mm', '#,##0.00_);[Red]\\(#,##0.00\\)', '0.0"days"', '[h]:mm:ss', 'mm:ss', 'General', 'mmm', '0%'];
    const ids = [14, 22, 20, 57, ...formats.map((_, i) => 164 + i), 9];
    const styles = `<numFmts>${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${f.replace(/"/g, '&quot;')}"/>`).join('')}</numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs>${ids.map((id) => `<xf numFmtId="${id}"/>`).join('')}</cellXfs>`;
    const cells = ids.map((_, i) => `<c s="${i}"><v>45292.395833333336</v></c>`).join('');
    const n = 45292.3958333333;
    expect((await readOne(`<row>${cells}</row>`, { styles })).rows[0]).toEqual([
      '2024-01-01',
      '2024-01-01 09:30:00',
      '09:30:00',
      '2024-01-01',
      '2024-01-01',
      '2024-01-01 09:30:00',
      n,
      n,
      '1087017:30:00',
      '09:30:00',
      n,
      '2024-01-01',
      n,
      n,
    ]);
  });

  it('1900 年闰年的老问题、1904 日期系统、超出范围的当数字', async () => {
    const styles = '<cellXfs><xf numFmtId="14"/></cellXfs>';
    const row = (values: number[]): string => `<row>${values.map((v) => `<c s="0"><v>${v}</v></c>`).join('')}</row>`;
    expect((await readOne(row([1, 59, 60, 61, 0, -1, 3e6]), { styles })).rows[0]).toEqual(['1900-01-01', '1900-02-28', '1900-02-29', '1900-03-01', 0, -1, 3e6]);
    expect((await readOne(row([0, 43830]), { styles, workbookPr: '<workbookPr date1904="1"/>' })).rows[0]).toEqual(['1904-01-01', '2024-01-01']);
  });

  it('稀疏的行列、没有 r 属性、只有格式的空格子不算', async () => {
    const sheet = await readOne('<row r="2"><c r="C2"><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c></row><row r="6"><c r="B6"><v>4</v></c></row><row r="9000"><c r="XFD9000" s="1"/></row>');
    expect(sheet).toEqual({ name: '表', startRow: 1, rowCount: 6, colCount: 4, truncated: false, rows: [[], [null, null, 1, 2], [3], [], [], [null, 4]] });
  });

  it('多个工作表、按名字取、范围和截断', async () => {
    const rows = (n: number): string => Array.from({ length: n }, (_, i) => `<row><c><v>${i + 1}</v></c><c><v>0</v></c></row>`).join('');
    const bytes = await makeXlsx({ 甲: rows(3), 'Sheet &amp; 2': rows(10), 空: '' });
    const all = await readXlsx(bytes, { maxRows: 5 });
    expect(all.names).toEqual(['甲', 'Sheet & 2', '空']);
    expect(all.sheets.map((s) => [s.rows.length, s.truncated, s.rowCount])).toEqual([
      [3, false, 3],
      [5, true, 10],
      [0, false, 0],
    ]);
    const one = await readXlsx(bytes, { sheet: 'sheet & 2', startRow: 9, maxRows: 5 });
    expect(one.sheets).toHaveLength(1);
    expect(one.sheets[0]).toMatchObject({ startRow: 9, truncated: false, rows: [[9, 0], [10, 0]] });
    expect((await readXlsx(bytes, { sheet: '甲', maxCols: 1 })).sheets[0]).toMatchObject({ truncated: true, colCount: 2, rows: [[1], [2], [3]] });
    expect((await readXlsx(bytes, { sheet: '甲', startRow: 100 })).sheets[0]).toMatchObject({ rows: [], truncated: false });
    await expect(readXlsx(bytes, { sheet: '乙' })).rejects.toThrow('没有名为「乙」的工作表。这个文件里有：「甲」、「Sheet & 2」、「空」');
  });

  it('打不开的文件给出说明', async () => {
    await expect(readXlsx(new Uint8Array([1, 2, 3]))).rejects.toThrow('不是有效的 Excel 文件');
    await expect(readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).rejects.toThrow(/老格式/);
    await expect(readXlsx(await zipOf({ 'word/document.xml': '<w:document/>' }))).rejects.toThrow(DocumentError);
  });
});

describe('writeXlsx', () => {
  const roundTrip = async (rows: CellValue[][]): Promise<CellValue[][]> => (await readXlsx(await writeXlsx([{ name: 'S', rows }]))).sheets[0]!.rows;

  it('写出来再读回，类型不变', async () => {
    const rows: CellValue[][] = [
      ['名称', '数量', '日期', '完成'],
      ['苹果 <&>"', 3, '2024-02-29', true],
      ['换\n行', -0.5, '2024-01-01 09:30:05', false],
      [' 首尾空格 ', 1e21, '1900-01-31', null, '末尾'],
      ['_x0041_', 0, '=SUM(B2:B4)', '=IF(A1="a,(","是","否")'],
      [],
      ['2024-02-30', '2024-1-1', '13:00', '00123'],
    ];
    expect(await roundTrip(rows)).toEqual(rows);
    expect(await roundTrip([["'=1+1", "'2024-01-01", "'", '', NaN, '2024-01-01 09:30', '2024-01-01T09:30:00', 'a\u0000\r\nb', '尾']])).toEqual([
      ['=1+1', '2024-01-01', null, null, null, '2024-01-01 09:30:00', '2024-01-01 09:30:00', 'a\nb', '尾'],
    ]);
  });

  it('公式：打开时重算，新函数带前缀，不成立的按文字写', async () => {
    const parts = await unzip(await writeXlsx([{ name: 'S', rows: [['=XLOOKUP("IFS(",A:A,B:B)&TEXTJOIN(",",1,A1)', '=== 合计 ===', '=']] }]));
    const sheet = parts['xl/worksheets/sheet1.xml']!;
    expect(sheet).toContain('<f>_xlfn.XLOOKUP(&quot;IFS(&quot;,A:A,B:B)&amp;_xlfn.TEXTJOIN(&quot;,&quot;,1,A1)</f>');
    expect(sheet.match(/<f>/g)).toHaveLength(1);
    expect(parts['xl/workbook.xml']).toContain('fullCalcOnLoad="1"');
    for (const ok of ['SUM(A1:B2)', "'销售 表'!A1*2", '销售!A1', 'IF(A1>=1,,0)', '-A1%', 'NOW()', 'A1&" ("', '1.5E-3+$A$1', 'IF(A1<>"",A1/B1,"")', '{1,2;3,4}', 'SUM(A1, -B1)', 'B2 / C2']) {
      expect([ok, looksLikeFormula(ok)]).toEqual([ok, true]);
    }
    for (const bad of ['== 标题', 'SUM(A1', 'A1)', '合计：100', '5 个苹果', '3D模型', 'A1+', '"没关', 'a?b', '> 1', 'SUM(A1;B1)']) {
      expect([bad, looksLikeFormula(bad)]).toEqual([bad, false]);
    }
  });

  it('多个工作表、表头加粗冻结、列宽', async () => {
    const bytes = await writeXlsx([
      { name: '一', rows: [['很长很长的一个中文表头', 'b'], [1, '2024-01-01']] },
      { name: '二', rows: [['x'.repeat(500)]], header: false },
      { name: '空', rows: [] },
    ]);
    const parts = await unzip(bytes);
    const [one, two, empty] = [1, 2, 3].map((i) => parts[`xl/worksheets/sheet${i}.xml`]!);
    expect(one).toMatch(/<pane ySplit="1"[^>]*state="frozen"\/>/);
    expect(one).toMatch(/<c r="A1" s="6" t="s">/);
    expect(Number(/<col min="1" max="1" width="(\d+)"/.exec(one!)![1])).toBeGreaterThan(20);
    expect(two).not.toContain('<pane');
    expect(two).toContain('width="50"');
    expect(empty).not.toContain('<cols>');
    expect((await readXlsx(bytes)).sheets.map((s) => s.rowCount)).toEqual([2, 1, 0]);
  });

  it('部件良构、顺序正确、样式号都存在', async () => {
    const parts = await unzip(await writeXlsx([{ name: 'A & B', rows: [['a', '2024-01-01'], ['=A1', "'x", 'x\ny', true]] }, { name: 'c', rows: [[1]] }]));
    expect(Object.keys(parts)[0]).toBe('[Content_Types].xml');
    for (const xml of Object.values(parts)) assertWellFormed(xml);
    for (const [, name] of parts['[Content_Types].xml']!.matchAll(/PartName="\/([^"]+)"/g)) expect(parts).toHaveProperty([name!]);
    const sheet = parts['xl/worksheets/sheet1.xml']!;
    expect(assertChildOrder(sheet, 'worksheet', ['dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData'])).toBe(1);
    assertChildOrder(parts['xl/styles.xml']!, 'styleSheet', ['numFmts', 'fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles']);
    assertChildOrder(parts['xl/workbook.xml']!, 'workbook', ['workbookPr', 'bookViews', 'sheets', 'definedNames', 'calcPr']);
    const xfs = /<cellXfs count="(\d+)">(.*)<\/cellXfs>/.exec(parts['xl/styles.xml']!)!;
    expect(xfs[2]!.match(/<xf /g)).toHaveLength(Number(xfs[1]));
    for (const [, s] of sheet.matchAll(/ s="(\d+)"/g)) expect(Number(s)).toBeLessThan(Number(xfs[1]));
  });

  it('校验', async () => {
    const one = (name: string, rows: CellValue[][] = [[1]]): Promise<Uint8Array> => writeXlsx([{ name, rows }]);
    await expect(writeXlsx([])).rejects.toThrow('至少要有一个工作表');
    await expect(one(' ')).rejects.toThrow('第 1 个工作表没有名字');
    await expect(one('x'.repeat(32))).rejects.toThrow('最多 31 个字符');
    for (const c of ':\\/?*[]') await expect(one(`a${c}b`)).rejects.toThrow('名字里不能有');
    await expect(one("'a")).rejects.toThrow('单引号');
    await expect(writeXlsx([{ name: 'Data', rows: [] }, { name: 'DATA', rows: [] }])).rejects.toThrow('第 2 个工作表「DATA」和前面的工作表重名');
    await expect(one('a', [[1], Array<number>(201).fill(1)])).rejects.toThrow('第 2 行的列数太多');
    await expect(one('a', Array<CellValue[]>(50_001).fill([]))).rejects.toThrow('行数太多');
    await expect(writeXlsx(Array.from({ length: 21 }, (_, i) => ({ name: `s${i}`, rows: [] })))).rejects.toThrow('工作表太多');
  });

  it('超长的文字截断，不切开代理对', async () => {
    const [[text]] = (await roundTrip([['a' + '😀'.repeat(20_000)]])) as [[string]];
    expect(text.length).toBe(32_767);
    expect(text.endsWith('😀')).toBe(true);
  });

  it('几万行的表在合理时间内读写', async () => {
    const rows: CellValue[][] = Array.from({ length: 40_000 }, (_, i) => [i, `名称 ${i}`, i / 7, '2024-01-01', i % 2 === 0, '固定', null, i]);
    const bytes = await writeXlsx([{ name: '大表', rows, header: false }]);
    const start = Date.now();
    const { sheets } = await readXlsx(bytes, { startRow: 39_999, maxRows: 200 });
    expect(Date.now() - start).toBeLessThan(10_000);
    expect(sheets[0]).toMatchObject({ rowCount: 40_000, colCount: 8, truncated: false, rows: { length: 2 } });
    expect(sheets[0]!.rows[1]!.slice(0, 2)).toEqual([39_999, '名称 39999']);
  }, 60_000);
});

describe('sheetToText', () => {
  const sheet = (over: Partial<SheetData>): SheetData => ({ name: '销售', rows: [], startRow: 1, rowCount: 0, colCount: 0, truncated: false, ...over });

  it('列标、行号、不会错位的单元格、接着读的提示', () => {
    expect(sheetToText(sheet({ rows: [['品名', '备注', '数量'], ['a|b', 'x\ny\tz', 1.5], [null, true]], rowCount: 1200, colCount: 3, truncated: true }))).toBe(
      [
        '工作表「销售」：共 1200 行 × 3 列，下面是第 1–3 行',
        '| A | B | C',
        '1 | 品名 | 备注 | 数量',
        '2 | a\\|b | x\\ny\\tz | 1.5',
        '3 |  | TRUE',
        '（还有 1197 行，用 start_row=4 接着读）',
      ].join('\n'),
    );
  });

  it('空表、空行、列被截掉、起始行超出', () => {
    expect(sheetToText(sheet({}))).toBe('工作表「销售」：空的');
    expect(sheetToText(sheet({ rows: [], startRow: 50, rowCount: 10, colCount: 2 }))).toContain('第 50 行往后没有内容');
    const text = sheetToText(sheet({ rows: [[1], [], [], [], [2]], startRow: 11, rowCount: 15, colCount: 30, truncated: true }));
    expect(text).toContain('11 | 1\n（第 12–14 行是空的）\n15 | 2');
    expect(text).toContain('（只列到第 A 列，表里最多到第 AD 列）');
    expect(text).not.toContain('start_row');
  });
});
