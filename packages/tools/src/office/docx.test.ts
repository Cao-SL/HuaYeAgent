import { describe, expect, it } from 'vitest';
import { DocumentError, readDocx, writeDocx } from './index';
import { assertChildOrder, assertWellFormed, unzip, zipOf } from './test-utils';
import { openPackage } from './zip';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

interface Parts {
  styles?: string;
  numbering?: string;
  rels?: string;
  footnotes?: string;
  extra?: Record<string, string>;
}

const makeDocx = (body: string, parts: Parts = {}): Promise<Uint8Array> =>
  zipOf({
    '[Content_Types].xml': '<Types/>',
    '_rels/.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `<?xml version="1.0"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    ...(parts.styles ? { 'word/styles.xml': `<w:styles ${NS}>${parts.styles}</w:styles>` } : {}),
    ...(parts.numbering ? { 'word/numbering.xml': `<w:numbering ${NS}>${parts.numbering}</w:numbering>` } : {}),
    ...(parts.footnotes ? { 'word/footnotes.xml': `<w:footnotes ${NS}>${parts.footnotes}</w:footnotes>` } : {}),
    'word/_rels/document.xml.rels': `<Relationships>${parts.rels ?? ''}</Relationships>`,
    ...parts.extra,
  });

const read = async (body: string, parts?: Parts): Promise<string> => (await readDocx(await makeDocx(body, parts))).markdown;
const r = (text: string, props = ''): string => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, props = ''): string => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
const style = (id: string, name: string, rest = ''): string => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${rest}</w:style>`;
const item = (numId: number, level: number, text: string): string =>
  p(r(text), `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
const NUMBERING =
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>' +
  '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
  '<w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>';

describe('readDocx', () => {
  it('标题按样式的名字和大纲级别认，不看样式 ID', async () => {
    const styles =
      style('1', 'heading 1') +
      style('a5', '标题 2') +
      style('x', '我的标题', '<w:pPr><w:outlineLvl w:val="2"/></w:pPr>') +
      style('y', '继承的', '<w:basedOn w:val="1"/>') +
      style('T', 'Title') +
      style('toc', 'TOC Heading', '<w:basedOn w:val="1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr>');
    const body = ['T', '1', 'a5', 'x', 'y', 'toc', 'Heading3'].map((id) => p(r(id, '<w:b/>'), `<w:pStyle w:val="${id}"/>`)).join('');
    expect(await read(body, { styles })).toBe('# T\n\n# 1\n\n## a5\n\n### x\n\n# y\n\n**toc**\n\n### Heading3');
  });

  it('行内格式：相邻的合并，空白不加记号，记号里不留首尾空格', async () => {
    expect(await read(p(r('加', '<w:b/>') + r('粗 ', '<w:b/>') + r('普通') + r('  ', '<w:b/>') + r('斜', '<w:i/>')))).toBe('**加粗** 普通  *斜*');
    expect(await read(p(r('a', '<w:b/>') + r(' ') + r('b', '<w:b/>')))).toBe('**a b**');
    expect(await read(p(r('a', '<w:b/>') + r('b', '<w:b/><w:i/>') + r('c', '<w:b w:val="0"/><w:strike/>')))).toBe('**a*b***~~c~~');
    expect(await read(p(r('a', '<w:i/>') + r('b', '<w:b/><w:i/>')))).toBe('*a**b***');
    expect(await read(p(r('注意：', '<w:b/>') + r('请')))).toBe('**注意**：请');
    expect(await read(p(r('强', '<w:rStyle w:val="S"/>')), { styles: style('S', 'Strong', '<w:rPr><w:b/></w:rPr>') })).toBe('**强**');
    expect(await read(p(r('x') + r('2', '<w:vertAlign w:val="superscript"/>') + r('隐藏', '<w:vanish/>')))).toBe('x²');
  });

  it('换行、制表符、特殊字符', async () => {
    expect(await read(p('<w:r><w:t>a</w:t><w:br/><w:t>b</w:t><w:tab/><w:t>c</w:t><w:br w:type="page"/><w:noBreakHyphen/></w:r>'))).toBe('a  \nb\tc-');
    expect(await read(p(r('&lt;a&gt; &amp;amp; &#x4E2D;')))).toBe('\\<a> \\&amp; 中');
  });

  it('行首的特殊写法转义，正文里不满篇反斜杠', async () => {
    const lines = ['# 不是标题', '- 不是列表', '1. 手写编号', '&gt; 不是引用', '---', '* 星号', '1.5 倍', '-5 度', '#标签', 'a_b_c', '姓名：______', '2 * 3'];
    expect((await read(lines.map((l) => p(r(l))).join(''))).split('\n\n')).toEqual([
      '\\# 不是标题',
      '\\- 不是列表',
      '1\\. 手写编号',
      '\\> 不是引用',
      '\\---',
      '\\* 星号',
      '1.5 倍',
      '-5 度',
      '#标签',
      'a_b_c',
      '姓名：______',
      '2 * 3',
    ]);
    expect(await read(p(r('138****1234 [x](y) `c` C:\\dir')))).toBe('138\\*\\*\\*\\*1234 [x]\\(y) \\`c\\` C:\\dir');
  });

  it('列表：有序无序、嵌套、编号接续和重新开始', async () => {
    const body =
      item(1, 0, '甲') + item(1, 1, '乙') + item(1, 0, '丙') + p(r('中间')) + item(2, 0, '一') + item(2, 1, '子') + item(2, 1, '子') + item(2, 0, '二') + p(r('中间')) + item(2, 0, '三') + item(3, 0, '重新');
    expect(await read(body, { numbering: NUMBERING })).toBe(
      '- 甲\n  - 乙\n- 丙\n\n中间\n\n1. 一\n   1. 子\n   2. 子\n2. 二\n\n中间\n\n3. 三\n1. 重新',
    );
    expect(await read(item(0, 0, 'numId 0 是取消编号') + item(99, 0, '没有定义'), { numbering: NUMBERING })).toBe('numId 0 是取消编号\n\n没有定义');
  });

  it('表格：合并的单元格只写一次，换行写成 <br>，竖线转义', async () => {
    const tc = (content: string, props = ''): string => `<w:tc><w:tcPr>${props}</w:tcPr>${content}</w:tc>`;
    const body = `<w:tbl><w:tblPr/><w:tblGrid/><w:tr>${tc(p(r('头', '<w:b/>')))}${tc(p(r('跨两列', '<w:b/>')), '<w:gridSpan w:val="2"/>')}</w:tr><w:tr>${tc(p(r('竖着合并')), '<w:vMerge w:val="restart"/>')}${tc(p(r('a|b')))}${tc(p(r('一')) + p(r('二')))}</w:tr><w:tr>${tc(p(''), '<w:vMerge/>')}${tc(p(r('-')))}${tc(p(''))}</w:tr></w:tbl>`;
    expect(await read(body)).toBe('| 头 | 跨两列 |  |\n| --- | --- | --- |\n| 竖着合并 | a\\|b | 一<br>二 |\n|  | - |  |');
    // 一行一列的当边框，里面的内容照常输出
    expect(await read(`<w:tbl><w:tr>${tc(p(r('# 框里')))}</w:tr></w:tbl>`)).toBe('\\# 框里');
  });

  it('超链接：关系表里的和域代码写的', async () => {
    const rels = `<Relationship Id="r1" Type="${REL}/hyperlink" Target="https://a.com/?x=1&amp;y=2" TargetMode="External"/><Relationship Id="r2" Type="${REL}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`;
    const field = (type: string): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const body =
      p(`<w:hyperlink r:id="r1">${r('文')}${r('字', '<w:b/>')}</w:hyperlink>${r('，')}<w:hyperlink r:id="r2">${r('坏')}</w:hyperlink><w:hyperlink w:anchor="x">${r('书签')}</w:hyperlink>`) +
      p(`${field('begin')}<w:r><w:instrText> HYPERLINK "https://b.com" </w:instrText></w:r>${field('separate')}${r('域')}${field('end')}${r('后')}`) +
      p(`${field('begin')}<w:r><w:instrText> PAGE </w:instrText></w:r>`) +
      p(r('没有结束标记也不影响后文'));
    expect(await read(body, { rels })).toBe('[文**字**](https://a.com/?x=1&y=2)，坏书签\n\n[域](https://b.com)后\n\n没有结束标记也不影响后文');
  });

  it('修订：删除的不要，插入的要；内容控件里的要，目录不要', async () => {
    const body =
      p(`${r('保留')}<w:del><w:r><w:delText>删掉</w:delText></w:r></w:del><w:ins>${r('插入')}</w:ins><w:sdt><w:sdtPr/><w:sdtContent>${r('控件')}</w:sdtContent></w:sdt>`) +
      `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent>${p(r('目录项 1'))}</w:sdtContent></w:sdt>` +
      `<w:sdt><w:sdtContent>${p(r('块级控件'))}</w:sdtContent></w:sdt>`;
    expect(await read(body)).toBe('保留插入控件\n\n块级控件');
  });

  it('文本框里的文字、图片占位；新旧两种写法只取一份', async () => {
    const box = `<w:txbxContent>${p(r('框内'))}</w:txbxContent>`;
    const body =
      p(`${r('正文')}<w:r><mc:AlternateContent><mc:Choice><w:drawing><wp:docPr id="1" name="文本框 1"/><wps:txbx>${box}</wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:textbox>${box}</v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r>`) +
      p('<w:r><w:drawing><wp:inline><wp:docPr id="2" name="图片 2" descr="一只猫"/><a:graphic><pic:pic><a:blip r:embed="r9"/></pic:pic></a:graphic></wp:inline></w:drawing></w:r>') +
      p('<w:r><w:pict><v:shape><v:imagedata r:id="r9"/></v:shape></w:pict></w:r><w:r><w:drawing><wp:docPr id="3" name="直线"/></w:drawing></w:r>');
    expect(await read(body)).toBe('正文\n\n框内\n\n[图片：一只猫]\n\n[图片]');
  });

  it('代码样式、引用样式、脚注', async () => {
    const styles = style('c', 'HTML Preformatted') + style('q', 'Quote');
    const body =
      p(r('a = 1'), '<w:pStyle w:val="c"/>') + p(r('  b*c*'), '<w:pStyle w:val="c"/>') + p(r('引'), '<w:pStyle w:val="q"/>') + p(r('用'), '<w:pStyle w:val="q"/>') + p(`${r('正文')}<w:r><w:footnoteReference w:id="2"/></w:r>`);
    const footnotes = `<w:footnote w:id="0" w:type="separator">${p('')}</w:footnote><w:footnote w:id="2">${p('<w:r><w:footnoteRef/></w:r>' + r(' 出处'))}</w:footnote>`;
    const rels = `<Relationship Id="r1" Type="${REL}/footnotes" Target="footnotes.xml"/>`;
    expect(await read(body, { styles, footnotes, rels })).toBe('```\na = 1\n  b*c*\n```\n\n> 引\n>\n> 用\n\n正文[^1]\n\n[^1]: 出处');
  });

  it('在块的边界截断；表格和第一块按行截', async () => {
    const body = ['一二三四五', '六七八九十', '甲乙丙丁戊'].map((l) => p(r(l))).join('');
    expect(await readDocx(await makeDocx(body), { maxChars: 13 })).toEqual({ markdown: '一二三四五\n\n六七八九十', truncated: true });
    expect(await readDocx(await makeDocx(body), { maxChars: 3 })).toEqual({ markdown: '一二三', truncated: true });
    expect((await readDocx(await makeDocx(body), { maxChars: 19 })).truncated).toBe(false);
    const row = `<w:tr><w:tc>${p(r('a'))}</w:tc><w:tc>${p(r('b'))}</w:tc></w:tr>`;
    const table = await readDocx(await makeDocx(`<w:tbl>${row.repeat(50)}</w:tbl>`), { maxChars: 100 });
    expect(table.truncated).toBe(true);
    expect(table.markdown.split('\n').every((l) => /^\|.*\|$/.test(l))).toBe(true);
    const code = p(r('0123456789'), '<w:pStyle w:val="Code"/>').repeat(1000);
    expect((await readDocx(await makeDocx(code), { maxChars: 200 })).markdown.length).toBeLessThan(220);
  });

  it('不在默认位置的主文档、不规范的 XML 也能读', async () => {
    const bytes = await zipOf({
      '_rels\\.rels': `<Relationships><Relationship Id="a" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument" Target="/Word/Main.xml"/></Relationships>`,
      'word/main.xml': `\ufeff<!DOCTYPE x [<!ENTITY a "b">]><!-- > --><x:document><x:body><x:p><x:r><x:t>好<![CDATA[<的>]]></x:t></x:r><x:unknown a='>'/></x:p></x:wrong></x:body></x:document>`,
    });
    expect((await readDocx(bytes)).markdown).toBe('好<的>');
  });

  it('打不开的文件给出说明', async () => {
    await expect(readDocx(new TextEncoder().encode('hello'))).rejects.toThrow('不是有效的 Word 文件');
    await expect(readDocx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1]))).rejects.toThrow(/加了密，或者是老格式/);
    await expect(readDocx(await zipOf({ 'a.txt': 'x' }))).rejects.toThrow(DocumentError);
    await expect(readDocx(await zipOf({ 'word/document.xml': '<w:other/>' }))).rejects.toThrow('不是有效的 Word 文件');
    const broken = await makeDocx(p(r('x')));
    await expect(readDocx(broken.slice(0, broken.length / 2))).rejects.toThrow(DocumentError);
  });

  it('解压后太大的文件不展开', async () => {
    const bytes = await zipOf({ 'a.xml': 'x'.repeat(100_000), 'b.xml': 'y' });
    await expect(openPackage(bytes, 'Word', { part: 1e6, total: 1000 })).rejects.toThrow('解压后太大');
    const pkg = await openPackage(bytes, 'Word', { part: 1000, total: 1e6 });
    await expect(pkg.text('a.xml')).rejects.toThrow('解压后太大');
    expect(await pkg.text('b.xml')).toBe('y');
    // 声明的大小是假的：靠实际解压出来的字节数挡住
    const forged = bytes.slice();
    const view = new DataView(forged.buffer);
    for (let i = 0; i + 4 <= forged.length; i++) if (view.getUint32(i, true) === 100_000) view.setUint32(i, 10, true);
    await expect((await openPackage(forged, 'Word', { part: 1000, total: 1e6 })).text('a.xml')).rejects.toThrow(DocumentError);
  });
});

const SAMPLE = `# 季度报告

正文有**加粗**、*斜体*、***都有***、~~删除~~、\`code\` 和[链接](https://example.com/a?b=1&c=2)。

## 列表

1. 第一
   - 子项 <甲> & "乙"
   - 子项
2. 第二

隔开

1. 重新从一开始

> 引用的话

| 名称 | 数量 |
| --- | ---: |
| 苹果 | 3 |
| 竖\\|线 | **4** |

\`\`\`js
if (a < b) {
  return "x";
}
\`\`\`

---

![示意图](https://example.com/x.png)
`;

describe('writeDocx', () => {
  it('写出来再读回，内容对得上', async () => {
    const { markdown, truncated } = await readDocx(await writeDocx(SAMPLE));
    expect(truncated).toBe(false);
    expect(markdown).toBe(
      SAMPLE.trim()
        .replace('| ---: |', '| --- |')
        .replace('```js', '```')
        .replace('![示意图](https://example.com/x.png)', '[图片：示意图]'),
    );
    // 再写一遍应该稳定下来
    expect((await readDocx(await writeDocx(markdown))).markdown).toBe(markdown);
  });

  it('所有部件都是良构的，引用的部件和关系都存在', async () => {
    const parts = await unzip(await writeDocx(SAMPLE + '\n\n[坏](javascript:x) [空格](<https://a.com/a b|c>) \u0001\ud800控制字符'));
    expect(Object.keys(parts)[0]).toBe('[Content_Types].xml');
    for (const xml of Object.values(parts)) assertWellFormed(xml);
    for (const [, name] of parts['[Content_Types].xml']!.matchAll(/PartName="\/([^"]+)"/g)) expect(parts).toHaveProperty([name!]);
    const rels = parts['word/_rels/document.xml.rels']!;
    for (const [, id] of parts['word/document.xml']!.matchAll(/r:id="([^"]+)"/g)) expect(rels).toContain(`Id="${id}"`);
    expect(rels).toContain('Target="https://a.com/a%20b%7Cc"');
    expect(rels).not.toContain('javascript');
    const styles = parts['word/styles.xml']!;
    for (const [, id] of parts['word/document.xml']!.matchAll(/<w:(?:pStyle|rStyle|tblStyle) w:val="([^"]+)"/g)) {
      expect(styles).toContain(`w:styleId="${id}"`);
    }
    const nums = parts['word/numbering.xml']!;
    for (const [, id] of parts['word/document.xml']!.matchAll(/<w:numId w:val="(\d+)"/g)) expect(nums).toContain(`<w:num w:numId="${id}"`);
  });

  it('元素顺序符合规范', async () => {
    const parts = await unzip(await writeDocx(`${SAMPLE}\n\n- > 引用\n  \n  | a |\n  |:-:|\n  | b |\n- \`\`\`\n  x\n  \`\`\``));
    const doc = parts['word/document.xml']!;
    const w = (names: string): string[] => names.split(' ').map((n) => `w:${n}`);
    const pPr = w('pStyle keepNext keepLines numPr pBdr shd tabs spacing ind jc outlineLvl rPr');
    const rPr = w('rStyle rFonts b bCs i iCs strike noProof color sz szCs u shd lang');
    for (const xml of [doc, parts['word/styles.xml']!, parts['word/numbering.xml']!]) {
      assertChildOrder(xml, 'w:pPr', pPr);
      assertChildOrder(xml, 'w:rPr', rPr);
    }
    // 属性都在最前面
    expect(doc).not.toMatch(/<w:p>(?:(?!<\/w:p>).)+<w:pPr>/);
    expect(doc).not.toMatch(/<w:r>(?:(?!<\/w:r>).)+<w:rPr>/);
    expect(assertChildOrder(doc, 'w:tbl', w('tblPr tblGrid tr'))).toBe(2);
    assertChildOrder(doc, 'w:tblPr', w('tblStyle tblW jc tblInd tblBorders tblLayout tblCellMar tblLook'));
    assertChildOrder(doc, 'w:tc', w('tcPr p'));
    assertChildOrder(parts['word/styles.xml']!, 'w:style', w('name basedOn next link uiPriority semiHidden unhideWhenUsed qFormat pPr rPr tblPr'));
    assertChildOrder(parts['word/numbering.xml']!, 'w:numbering', w('abstractNum num'));
    assertChildOrder(parts['word/numbering.xml']!, 'w:lvl', w('start numFmt lvlText lvlJc pPr'));
    // 单元格里至少有一个段落；表格后面跟着段落；sectPr 在最后
    expect(doc).not.toMatch(/<\/w:tcPr><\/w:tc>/);
    expect(doc).not.toMatch(/<\/w:tbl>(?!<w:p>)/);
    expect(doc).toMatch(/<\/w:sectPr><\/w:body><\/w:document>$/);
  });

  it('每个有序列表各自编号，保留起始号', async () => {
    const nums = (await unzip(await writeDocx('1. a\n\n隔开\n\n3. b\n   1. c')))['word/numbering.xml']!;
    expect([...nums.matchAll(/<w:lvlOverride w:ilvl="(\d)"><w:startOverride w:val="(\d+)"/g)].map((m) => [m[1], m[2]])).toEqual([
      ['0', '1'],
      ['0', '3'],
      ['1', '1'],
    ]);
  });

  it('空内容也是能打开的文件；太宽的表格说明原因', async () => {
    expect((await readDocx(await writeDocx(''))).markdown).toBe('');
    const row = `|${' a |'.repeat(64)}`;
    await expect(writeDocx(`${row}\n|${'---|'.repeat(64)}`)).rejects.toThrow('最多 63 列');
  });
});
