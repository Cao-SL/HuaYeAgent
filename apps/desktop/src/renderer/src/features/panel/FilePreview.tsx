import { useCallback, useState, type ReactElement } from 'react';
import { ExternalLink, Maximize, Minimize, ShieldCheck } from 'lucide-react';
import { Button, EmptyState, HtmlPreview, IconButton, Markdown, ScrollArea, cn } from '@huaye/ui';
import { api } from '../../lib/api';
import { useApp, useIsRemoteProject } from '../../stores/app';
import { useT } from '../../i18n';
import { dirOf, fileUrl, resolveProjectPath } from './preview-kind';
import { FileIcon, attempt, baseName, formatSize } from './shared';

const EXTERNAL = /^(?:https?:|mailto:)/i;

/** 文档里的链接：网页交给系统浏览器，相对链接在面板内打开，其余不理会 */
export function useFileLink(path: string): (href: string) => void {
  const dir = dirOf(path);
  return useCallback(
    (href: string): void => {
      if (EXTERNAL.test(href)) return void api.system.openExternal(href);
      const p = resolveProjectPath(dir, href);
      if (p) useApp.getState().openPanel('files', { filePath: p });
    },
    [dir],
  );
}

/** 文件面板里的 Markdown：与对话同一套渲染；相对路径图片走 huaye-file:，相对链接在面板内打开 */
export function MarkdownPreview({
  projectId,
  path,
  content,
  version,
}: {
  projectId: string;
  path: string;
  content: string;
  version: number;
}): ReactElement {
  const dir = dirOf(path);
  const resolveImage = useCallback(
    (src: string): string | undefined => {
      if (/^(?:https?:|data:)/i.test(src)) return src;
      const p = resolveProjectPath(dir, src);
      return p ? fileUrl(projectId, p, { version }) : undefined;
    },
    [projectId, dir, version],
  );
  const onLinkClick = useFileLink(path);
  return (
    <ScrollArea className="selectable flex-1">
      <div className="mx-auto max-w-3xl px-5 py-4">
        <Markdown key={version} content={content} resolveImage={resolveImage} onLinkClick={onLinkClick} />
      </div>
    </ScrollArea>
  );
}

/** HTML / SVG：沙箱 iframe，不执行脚本（项目里的 HTML 来源不明） */
export function HtmlFilePreview({
  projectId,
  path,
  content,
  kind,
}: {
  projectId: string;
  path: string;
  content: string;
  kind: 'html' | 'svg';
}): ReactElement {
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        <HtmlPreview
          fill
          code={content}
          kind={kind}
          allowScripts={false}
          // SVG 不设 base：fill="url(#渐变)" 这类片段引用会被解析到 base 指向的地址而失效
          baseHref={kind === 'html' ? fileUrl(projectId, dirOf(path), { dir: true }) : undefined}
          title={baseName(path)}
        />
      </div>
      {kind === 'html' ? (
        <div className="flex h-8 shrink-0 items-center gap-1.5 border-t border-border px-3 text-xs text-tertiary">
          <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{t('preview.noScripts')}</span>
          {!remote && (
            <Button size="sm" variant="ghost" icon={<ExternalLink />} onClick={() => void attempt(() => api.files.open(projectId, path))}>
              {t('preview.openDefault')}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ImagePreview({
  projectId,
  path,
  size,
  version,
}: {
  projectId: string;
  path: string;
  size: number;
  version: number;
}): ReactElement {
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  const [fit, setFit] = useState(true);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <EmptyState
        className="flex-1"
        icon={<FileIcon name={path} />}
        title={t('preview.imageFailed')}
        description={`${baseName(path)} · ${formatSize(size)}`}
        action={remote ? undefined : <Button onClick={() => void attempt(() => api.files.open(projectId, path))}>{t('preview.openDefault')}</Button>}
      />
    );
  }
  const label = fit ? t('preview.actualSize') : t('preview.fit');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScrollArea orientation="both" className="flex-1 bg-subtle">
        <div className={cn('flex items-center justify-center p-4', fit ? 'size-full' : 'min-h-full min-w-full w-max')}>
          <img
            src={fileUrl(projectId, path, { version })}
            alt={baseName(path)}
            draggable={false}
            onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
            onClick={() => setFit(!fit)}
            className={cn('shadow-control', fit ? 'max-h-full max-w-full cursor-zoom-in object-contain' : 'max-w-none cursor-zoom-out')}
          />
        </div>
      </ScrollArea>
      <div className="flex h-8 shrink-0 items-center gap-2 border-t border-border px-3 text-xs text-tertiary tabular-nums">
        <span className="min-w-0 flex-1 truncate">
          {dims ? `${dims.w} × ${dims.h} · ` : ''}
          {formatSize(size)}
        </span>
        <IconButton label={label} size="sm" icon={fit ? <Maximize /> : <Minimize />} onClick={() => setFit(!fit)} />
      </div>
    </div>
  );
}
