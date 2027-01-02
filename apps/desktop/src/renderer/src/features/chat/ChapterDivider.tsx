import type { ReactElement } from 'react';
import { Tooltip } from '@huaye/ui';
import { useT } from '../../i18n';

/**
 * 换章节的分段记号。用标题而不是 separator：separator 里的内容读屏不会当文字读，能聚焦的 separator 又会被当成可拖动的分隔条；
 * 用标题的话，读屏还能按标题在章节之间跳。
 */
export function ChapterDivider({ callId, title, summary }: { callId: string; title: string; summary?: string | undefined }): ReactElement {
  const t = useT();
  return (
    <Tooltip
      disabled={!summary}
      content={
        <>
          <span className="block">{title}</span>
          <span className="block font-normal">{summary}</span>
        </>
      }
    >
      <h2
        data-chapter-id={callId}
        aria-label={t('chapters.divider', { title })}
        // 有概括时提示气泡里已经有完整标题，不再叠一个系统提示
        title={summary ? undefined : title}
        // 概括只在提示气泡里，键盘也要能看到
        tabIndex={summary ? 0 : undefined}
        className="msg-in group/chapter my-6 flex scroll-mt-4 items-center gap-2 outline-none"
      >
        <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
        <span className="min-w-0 truncate rounded-sm px-1 text-xs font-medium text-secondary group-focus-visible/chapter:ring-2 group-focus-visible/chapter:ring-accent">
          {title}
        </span>
        <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
      </h2>
    </Tooltip>
  );
}
