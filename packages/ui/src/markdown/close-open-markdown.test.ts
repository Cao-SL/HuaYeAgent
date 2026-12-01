import { describe, expect, it } from 'vitest';
import {
  closeOpenMarkdown,
  hasUnclosedFence,
  normalizeMathDelimiters,
  splitMarkdownBlocks,
} from './close-open-markdown';

describe('closeOpenMarkdown', () => {
  it('空文本原样返回', () => {
    expect(closeOpenMarkdown('')).toBe('');
  });

  it('已闭合的文本不变', () => {
    const text = '# 标题\n\n**粗体** 和 `code`\n\n```js\nconst a = 1;\n```\n\n$$\nx^2\n$$\n';
    expect(closeOpenMarkdown(text)).toBe(text);
  });

  it('补全未闭合的反引号围栏', () => {
    expect(closeOpenMarkdown('```js\nconst a')).toBe('```js\nconst a\n```');
    expect(closeOpenMarkdown('```js\nconst a\n')).toBe('```js\nconst a\n```');
  });

  it('补全波浪线围栏并保持长度', () => {
    expect(closeOpenMarkdown('~~~~\ncode')).toBe('~~~~\ncode\n~~~~');
  });

  it('较长的外层围栏不会被内层短围栏关闭', () => {
    expect(closeOpenMarkdown('````md\n```\ninner')).toBe('````md\n```\ninner\n````');
  });

  it('列表内缩进的围栏按原缩进补全', () => {
    expect(closeOpenMarkdown('- step\n  ```sh\n  npm i')).toBe('- step\n  ```sh\n  npm i\n  ```');
  });

  it('代码块内的 ** 不被当作粗体', () => {
    expect(closeOpenMarkdown('```\n**x')).toBe('```\n**x\n```');
  });

  it('补全 $$ 公式块', () => {
    expect(closeOpenMarkdown('$$\nx^2 + y')).toBe('$$\nx^2 + y\n$$');
  });

  it('单行 $$...$$ 视为已闭合', () => {
    expect(closeOpenMarkdown('$$x$$ 然后 **加粗')).toBe('$$x$$ 然后 **加粗**');
  });

  it('补全行内代码', () => {
    expect(closeOpenMarkdown('使用 `foo')).toBe('使用 `foo`');
    expect(closeOpenMarkdown('使用 ``a ` b')).toBe('使用 ``a ` b``');
  });

  it('行内代码中的 ** 不计入粗体', () => {
    expect(closeOpenMarkdown('`a ** b`')).toBe('`a ** b`');
  });

  it('补全粗体，闭合符号放在尾部空白之前', () => {
    expect(closeOpenMarkdown('**粗体')).toBe('**粗体**');
    expect(closeOpenMarkdown('**粗体 ')).toBe('**粗体** ');
    expect(closeOpenMarkdown('***粗斜体')).toBe('***粗斜体***');
  });

  it('补全删除线', () => {
    expect(closeOpenMarkdown('~~删除')).toBe('~~删除~~');
  });

  it('去掉末尾还没有内容的开标记', () => {
    expect(closeOpenMarkdown('文本 **')).toBe('文本 ');
    expect(closeOpenMarkdown('文本 `')).toBe('文本 ');
    expect(closeOpenMarkdown('a **b** c ~~')).toBe('a **b** c ');
  });

  it('嵌套时按相反顺序闭合', () => {
    expect(closeOpenMarkdown('a **b `c')).toBe('a **b `c`**');
  });

  it('只修补最后一个段落', () => {
    expect(closeOpenMarkdown('**a**\n\n**b')).toBe('**a**\n\n**b**');
    expect(closeOpenMarkdown('- **a\n- b')).toBe('- **a\n- b');
  });

  it('忽略转义的星号', () => {
    expect(closeOpenMarkdown('\\*\\*x')).toBe('\\*\\*x');
  });

  it('未完成的链接只显示文字，未完成的图片隐藏', () => {
    expect(closeOpenMarkdown('见 [文档](https://exa')).toBe('见 文档');
    expect(closeOpenMarkdown('图 ![logo](https://exa')).toBe('图 ');
    expect(closeOpenMarkdown('见 [文档](https://example.com)')).toBe('见 [文档](https://example.com)');
  });

  it('单个 * 列表符号不处理', () => {
    expect(closeOpenMarkdown('* item')).toBe('* item');
  });
});

describe('hasUnclosedFence', () => {
  it('识别未闭合围栏', () => {
    expect(hasUnclosedFence('```py\nprint(1)')).toBe(true);
    expect(hasUnclosedFence('```py\nprint(1)\n```')).toBe(false);
    expect(hasUnclosedFence('普通文本 ```inline```')).toBe(false);
  });
});

describe('normalizeMathDelimiters', () => {
  it('转换 \\( \\) 与 \\[ \\]', () => {
    expect(normalizeMathDelimiters('设 \\( x \\) 满足')).toBe('设 $x$ 满足');
    expect(normalizeMathDelimiters('\\[\nE=mc^2\n\\]')).toBe('$$\nE=mc^2\n$$');
  });

  it('代码中的内容不转换', () => {
    const text = '```\n\\(a\\)\n```\n`\\(b\\)`';
    expect(normalizeMathDelimiters(text)).toBe(text);
  });
});

describe('splitMarkdownBlocks', () => {
  it('按空行拆分段落', () => {
    expect(splitMarkdownBlocks('a\n\nb\n\n\nc')).toEqual(['a', 'b', 'c']);
  });

  it('代码围栏内的空行不拆分', () => {
    expect(splitMarkdownBlocks('```\na\n\nb\n```\n\nc')).toEqual(['```\na\n\nb\n```', 'c']);
  });

  it('公式块内的空行不拆分', () => {
    expect(splitMarkdownBlocks('$$\na\n\nb\n$$\n\nc')).toEqual(['$$\na\n\nb\n$$', 'c']);
  });

  it('同一列表的松散项与缩进续行保持在同一块', () => {
    expect(splitMarkdownBlocks('- a\n\n- b\n\n  续行\n\n段落')).toEqual(['- a\n\n- b\n\n  续行', '段落']);
  });

  it('含引用定义时不拆分', () => {
    const text = '见 [文档][1]\n\n[1]: https://example.com';
    expect(splitMarkdownBlocks(text)).toEqual([text]);
  });

  it('空文本返回空数组', () => {
    expect(splitMarkdownBlocks('')).toEqual([]);
  });
});
