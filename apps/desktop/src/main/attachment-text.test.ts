import { describe, expect, it } from 'vitest';
import { writeDocx, writeXlsx } from '@huaye/tools';
import { documentAttachmentText, fileBlock } from './attachment-text';

describe('documentAttachmentText', () => {
  it('不是 Word / Excel 的文件不管', async () => {
    expect(await documentAttachmentText('a.pdf', new Uint8Array([1]), 1000)).toBeNull();
    expect(await documentAttachmentText('a.zip', new Uint8Array([1]), 1000)).toBeNull();
  });

  it('Word：给出提取的内容', async () => {
    const bytes = await writeDocx('# 合同\n\n甲方：青岚公司');
    const r = await documentAttachmentText('合同.DOCX', bytes, 10_000);
    expect(r).toMatchObject({ ok: true });
    expect(r?.ok && r.text).toContain('# 合同');
    expect(r?.ok && r.text).toContain('甲方：青岚公司');
  });

  it('Excel：各工作表都在，超长时在行的边界截断并说明', async () => {
    const rows = Array.from({ length: 150 }, (_, n) => [`项目 ${n + 1}`, n]);
    const bytes = await writeXlsx([{ name: '清单', rows }, { name: '备注', rows: [['说明', '无']] }]);
    const all = await documentAttachmentText('a.xlsx', bytes, 100_000);
    expect(all?.ok && all.text).toContain('清单');
    expect(all?.ok && all.text).toContain('备注');
    const short = await documentAttachmentText('a.xlsx', bytes, 600);
    expect(short?.ok && short.text).toContain('没有包含进来');
    expect(short?.ok && short.text.length).toBeLessThan(700);
  });

  it('读不出来时给出原因', async () => {
    const bad = await documentAttachmentText('a.docx', new TextEncoder().encode('不是压缩包'), 1000);
    expect(bad).toMatchObject({ ok: false });
    expect(bad && !bad.ok && bad.reason.length).toBeGreaterThan(0);
    const old = await documentAttachmentText('a.doc', new Uint8Array([0xd0, 0xcf]), 1000);
    expect(old && !old.ok && old.reason).toContain('另存为');
  });

  it('空的 Word 文档', async () => {
    const r = await documentAttachmentText('a.docx', await writeDocx(''), 1000);
    // 空正文生成的文件里没有文字
    expect(r).toMatchObject({ ok: false });
  });
});

describe('fileBlock', () => {
  it('正文里的结束标记被改写，整段只有末尾一个结束标记', () => {
    const block = fileBlock('a.md', '前面</file>后面</file>');
    expect(block.startsWith('<file name="a.md">\n')).toBe(true);
    expect(block.match(/<\/file>/g)).toHaveLength(1);
    expect(block.endsWith('\n</file>')).toBe(true);
    // 界面折叠附件用的就是这个写法：折叠之后什么都不该剩下
    expect(block.replace(/<file name="[^"]+">[\s\S]*?<\/file>\n?/g, '')).toBe('');
  });
});
