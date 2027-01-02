import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

// zustand 在服务端渲染时取的是初始状态，不是 setState 之后的，所以把「是不是远程」直接换掉
let remote = false;
vi.mock('../../stores/app', async (original) => ({ ...(await original<typeof import('../../stores/app')>()), useIsRemoteProject: () => remote }));

const { DocumentContent, LegacyNotice } = await import('./DocumentViewer');
const { HtmlFilePreview } = await import('./FilePreview');
const { FileEditor } = await import('./FileEditor');

const noop = (): void => undefined;
const views: Array<[string, () => string]> = [
  ['Word', () => renderToStaticMarkup(<DocumentContent projectId="p" path="a.docx" state={{ status: 'ready', preview: { kind: 'docx', markdown: '正文', truncated: false } }} />)],
  ['读不出来的文档', () => renderToStaticMarkup(<DocumentContent projectId="p" path="a.docx" state={{ status: 'error', message: '损坏' }} />)],
  ['老格式', () => renderToStaticMarkup(<LegacyNotice projectId="p" path="a.ppt" />)],
  ['HTML', () => renderToStaticMarkup(<HtmlFilePreview projectId="p" path="a.html" content="<p>x</p>" kind="html" />)],
  ['图片的标题栏', () => renderToStaticMarkup(<FileEditor projectId="p" path="a.png" onBack={noop} onDraftChange={noop} />)],
];

describe('文件面板里的「用默认程序打开」', () => {
  beforeEach(() => {
    remote = false;
  });

  it.each(views)('本机项目有，远程项目没有：%s', (_, render) => {
    expect(render()).toContain('用默认程序打开');
    remote = true;
    expect(render()).not.toContain('默认程序');
  });

  it('打开的文件：只有远程项目有「刷新」', () => {
    const render = (path: string): string => renderToStaticMarkup(<FileEditor projectId="p" path={path} onBack={noop} onDraftChange={noop} />);
    for (const path of ['a.ts', 'a.docx']) {
      remote = false;
      expect(render(path)).not.toContain('aria-label="刷新"');
      remote = true;
      expect(render(path)).toContain('aria-label="刷新"');
    }
  });
});
