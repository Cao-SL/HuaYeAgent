import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolCallBlock } from '@huaye/shared';
import { setLanguage } from '../../i18n/core';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));
vi.mock('./expanded', () => ({ useExpanded: () => [true, () => undefined] }));

const { toolMeta } = await import('./tool-meta');
const { ToolCallItem } = await import('./ToolCallItem');

const call = (name: string, input: unknown): ToolCallBlock => ({ type: 'tool_call', id: 'c', name, input });

describe('读写文档的工具行', () => {
  afterEach(() => setLanguage('zh-CN'));

  it('动词分进行中和完成后，目标是文件名；经 CLI 转述的名字也认得', () => {
    expect(toolMeta('read_document').verb).toEqual(['正在读取文档', '读取文档']);
    expect(toolMeta('mcp__huaye__write_document').verb).toEqual(['正在生成文档', '生成文档']);
    expect(toolMeta('write_document').target({ path: 'out/季度 报告.docx' })).toBe('季度 报告.docx');
    setLanguage('en-US');
    expect(toolMeta('write_document').verb).toEqual(['Creating document', 'Created document']);
  });

  it('展开后看得到写了什么，可以在面板里打开；出错时显示原因', () => {
    const out = renderToStaticMarkup(
      <ToolCallItem
        call={call('write_document', { path: 'a.docx', content: '# 标题' })}
        status="error"
        result={{ type: 'tool_result', callId: 'c', name: 'write_document', content: [{ type: 'text', text: 'a.docx 已经存在' }], isError: true }}
      />,
    );
    expect(out).toContain('# 标题');
    expect(out).toContain('在编辑器中打开');
    expect(out).toContain('a.docx 已经存在');
  });
});
