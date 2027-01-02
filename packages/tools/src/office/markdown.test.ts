import { describe, expect, it } from 'vitest';
import { parseMarkdown, type Block, type Inline } from './markdown';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...children: Inline[]): Block => ({ type: 'paragraph', children });
const inline = (md: string): Inline[] => {
  const [b] = parseMarkdown(md);
  return b?.type === 'paragraph' ? b.children : [];
};

describe('parseMarkdown：块', () => {
  it('标题、段落、分隔线', () => {
    expect(parseMarkdown('# 一 #\n###### 六\n正文\n#标签不是标题\n\n---\n* * *\n####### 七个井号')).toEqual([
      { type: 'heading', level: 1, children: [t('一')] },
      { type: 'heading', level: 6, children: [t('六')] },
      p(t('正文 #标签不是标题')),
      { type: 'rule' },
      { type: 'rule' },
      p(t('####### 七个井号')),
    ]);
  });

  it('软换行合并：中文之间不加空格，英文之间加；行尾两个空格或反斜杠是硬换行', () => {
    expect(inline('中文\n中文')).toEqual([t('中文中文')]);
    expect(inline('**中文**\n中文')).toEqual([{ type: 'strong', children: [t('中文')] }, t('中文')]);
    expect(inline('hello\nworld')).toEqual([t('hello world')]);
    expect(inline('甲  \n乙\\\n丙')).toEqual([t('甲'), { type: 'break' }, t('乙'), { type: 'break' }, t('丙')]);
  });

  it('列表：嵌套、有序的起始编号、两格缩进也算嵌套', () => {
    expect(parseMarkdown('- a\n  - b\n    - c\n- d')).toEqual([
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [
          [
            p(t('a')),
            {
              type: 'list',
              ordered: false,
              start: 1,
              items: [[p(t('b')), { type: 'list', ordered: false, start: 1, items: [[p(t('c'))]] }]],
            },
          ],
          [p(t('d'))],
        ],
      },
    ]);
    const [list] = parseMarkdown('3. 三\n  - 两格\n    - 四格\n4. 四');
    expect(list).toMatchObject({ type: 'list', ordered: true, start: 3, items: { length: 2 } });
    expect(list?.type === 'list' && list.items[0]?.[1]).toMatchObject({ type: 'list', items: [[p(t('两格')), { type: 'list' }]] });
  });

  it('列表项里的多段落和代码块', () => {
    const [list, after] = parseMarkdown('1. 第一段\n\n   第二段\n\n   ```js\n   - 不是列表\n     x\n   ```\n2. 下一项\n续行\n\n列表外');
    expect(list).toEqual({
      type: 'list',
      ordered: true,
      start: 1,
      items: [[p(t('第一段')), p(t('第二段')), { type: 'code', lang: 'js', text: '- 不是列表\n  x' }], [p(t('下一项续行'))]],
    });
    expect(after).toEqual(p(t('列表外')));
  });

  it('有序和无序相邻时是两个列表；段落里的「2024. 」不是列表', () => {
    expect(parseMarkdown('- a\n1. b').map((b) => b.type)).toEqual(['list', 'list']);
    expect(parseMarkdown('截至\n2024. 之后').map((b) => b.type)).toEqual(['paragraph']);
    expect(parseMarkdown('要点：\n- a').map((b) => b.type)).toEqual(['paragraph', 'list']);
  });

  it('代码块：里面的 Markdown 不解析，没有结尾时到文末', () => {
    expect(parseMarkdown('```python title\n# 注释\n| a |\n**x**\n\n  缩进\n```\n~~~\n```\n')).toEqual([
      { type: 'code', lang: 'python', text: '# 注释\n| a |\n**x**\n\n  缩进' },
      { type: 'code', lang: '', text: '```\n' },
    ]);
  });

  it('引用：嵌套、里面有列表、懒续行', () => {
    expect(parseMarkdown('> 一\n续\n> > 二\n>\n> - 三')).toEqual([
      {
        type: 'quote',
        children: [
          p(t('一续')),
          { type: 'quote', children: [p(t('二'))] },
          { type: 'list', ordered: false, start: 1, items: [[p(t('三'))]] },
        ],
      },
    ]);
  });

  it('表格：对齐、行内格式、转义的竖线、<br>、缺的和多的单元格', () => {
    expect(parseMarkdown('说明\n| 名称 | 数量 | 备注 |\n|:--|--:|:-:|\n| **甲** | 1 | a\\|b `x\\|y` |\n| 乙<br>丙 | 2 |\n| 1 | 2 | 3 | 4 |\n后文')).toEqual([
      p(t('说明')),
      {
        type: 'table',
        align: ['left', 'right', 'center'],
        header: [[t('名称')], [t('数量')], [t('备注')]],
        rows: [
          [[{ type: 'strong', children: [t('甲')] }], [t('1')], [t('a|b '), { type: 'code', text: 'x|y' }]],
          [[t('乙'), { type: 'break' }, t('丙')], [t('2')], []],
          [[t('1')], [t('2')], [t('3')]],
        ],
      },
      p(t('后文')),
    ]);
    expect(parseMarkdown('a | b\n--- | ---\n1 | 2')[0]).toMatchObject({ type: 'table', rows: { length: 1 } });
    expect(parseMarkdown('a | b\n---')[0]?.type).toBe('paragraph');
  });

  it('很深的嵌套和故意构造的输入不会栈溢出、不会卡住', () => {
    const start = Date.now();
    parseMarkdown('>'.repeat(5000) + ' x');
    parseMarkdown('- '.repeat(5000) + 'x');
    for (const s of ['*a ', '[', '[a](', '`a``', '![', '**a_', 'a* ', '<http://', '$a\\']) {
      JSON.stringify(parseMarkdown(s.repeat(20_000)));
    }
    JSON.stringify(parseMarkdown('*a '.repeat(3000) + 'b*'.repeat(3000)));
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('parseMarkdown：行内', () => {
  it('加粗、斜体、加粗斜体、删除线、嵌套', () => {
    expect(inline('**粗** *斜* ***都有*** ~~删~~ __b__ _i_')).toEqual([
      { type: 'strong', children: [t('粗')] },
      t(' '),
      { type: 'em', children: [t('斜')] },
      t(' '),
      { type: 'em', children: [{ type: 'strong', children: [t('都有')] }] },
      t(' '),
      { type: 'del', children: [t('删')] },
      t(' '),
      { type: 'strong', children: [t('b')] },
      t(' '),
      { type: 'em', children: [t('i')] },
    ]);
    expect(inline('**a*b***')).toEqual([{ type: 'strong', children: [t('a'), { type: 'em', children: [t('b')] }] }]);
    expect(inline('*a**b***')).toEqual([{ type: 'em', children: [t('a'), { type: 'strong', children: [t('b')] }] }]);
  });

  it('中文标点紧贴着强调符号', () => {
    expect(inline('**注意：**请先备份')).toEqual([{ type: 'strong', children: [t('注意：')] }, t('请先备份')]);
    expect(inline('他说**“好”**然后')).toEqual([t('他说'), { type: 'strong', children: [t('“好”')] }, t('然后')]);
    expect(inline('中**"引号"**文')).toEqual([t('中'), { type: 'strong', children: [t('"引号"')] }, t('文')]);
  });

  it('不是强调的星号、下划线、波浪号', () => {
    for (const s of ['3 * 4 * 5', 'snake_case_name', '10~20~30', '** 空格 **', '2*3']) expect(inline(s)).toEqual([t(s)]);
  });

  it('行内代码', () => {
    expect(inline('用 `a*b*` 和 `` ` `` 以及 `没有结尾')).toEqual([
      t('用 '),
      { type: 'code', text: 'a*b*' },
      t(' 和 '),
      { type: 'code', text: '`' },
      t(' 以及 `没有结尾'),
    ]);
  });

  it('链接、图片、自动链接', () => {
    expect(inline('[**文**字](https://a.com/x_(y) "标题")')).toEqual([
      { type: 'link', href: 'https://a.com/x_(y)', children: [{ type: 'strong', children: [t('文')] }, t('字')] },
    ]);
    expect(inline('![图 *1*](a b.png) ![图 *1*](<a b.png>)')).toEqual([
      t('![图 '),
      { type: 'em', children: [t('1')] },
      t('](a b.png) '),
      { type: 'image', alt: '图 1', src: 'a b.png' },
    ]);
    const auto = (href: string): Inline => ({ type: 'link', href, children: [t(href)] });
    expect(inline('见 https://a.com/b?c=1。另见（https://b.cn）和<https://c.com>')).toEqual([
      t('见 '),
      auto('https://a.com/b?c=1'),
      t('。另见（'),
      auto('https://b.cn'),
      t('）和'),
      auto('https://c.com'),
    ]);
    expect(inline('**https://a.com/**后面')).toEqual([{ type: 'strong', children: [auto('https://a.com/')] }, t('后面')]);
    expect(inline('[https://a.com](https://b.com)')).toEqual([{ type: 'link', href: 'https://b.com', children: [t('https://a.com')] }]);
    expect(inline('[ ] 待办 [^1] [x]')).toEqual([t('[ ] 待办 [^1] [x]')]);
  });

  it('转义；HTML 标签当文字', () => {
    expect(inline('\\*a\\* \\# C:\\Users \\[x\\](y)')).toEqual([t('*a* # C:\\Users [x](y)')]);
    expect(inline('<b>x</b> a<br>b')).toEqual([t('<b>x</b> a<br>b')]);
  });
});
