import { useEffect, useState, type ReactElement, type RefObject } from 'react';
import { TableOfContents } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, IconButton } from '@huaye/ui';
import { useT } from '../../i18n';
import { useIsFocusedSide } from '../../stores/app';
import { currentChapter, type Chapter } from './chapters';

/** 命令面板通过这个事件打开目录，由有焦点的一侧响应 */
export const OPEN_CHAPTERS_EVENT = 'huaye:open-chapters';

/** 滚动位置可能是小数，差几像素也算到底 */
const END_SLACK = 4;

const dividersIn = (list: HTMLElement): HTMLElement[] => [...list.querySelectorAll<HTMLElement>('[data-chapter-id]')];

function chapterInView(list: HTMLElement | null): string | null {
  if (!list) return null;
  const { top } = list.getBoundingClientRect();
  return currentChapter(
    dividersIn(list).map((el) => ({ id: el.dataset.chapterId ?? '', top: el.getBoundingClientRect().top - top })),
    { height: list.clientHeight, atEnd: list.scrollHeight - list.scrollTop - list.clientHeight < END_SLACK },
  );
}

/** 顶栏的目录：列出这一侧会话的各章，选一项跳过去 */
export function ChapterMenu({
  chapters,
  list,
  onJump,
}: {
  chapters: Chapter[];
  /** 这一侧的消息列表。分屏时两侧各有一个，只在自己这个里面找分隔线 */
  list: RefObject<HTMLElement | null>;
  onJump(target: HTMLElement): void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const focused = useIsFocusedSide();
  const t = useT();

  useEffect(() => {
    if (!focused) return;
    const onOpen = (): void => {
      setCurrent(chapterInView(list.current));
      setOpen(true);
    };
    window.addEventListener(OPEN_CHAPTERS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAPTERS_EVENT, onOpen);
  }, [focused, list]);

  const jump = (id: string): void => {
    const target = list.current && dividersIn(list.current).find((el) => el.dataset.chapterId === id);
    if (target) onJump(target);
  };

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) setCurrent(chapterInView(list.current));
        setOpen(next);
      }}
    >
      <DropdownMenuTrigger asChild>
        <IconButton label={t('chapters.menu')} icon={<TableOfContents />} tooltipSide="bottom" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" numberKeys className="w-72">
        <DropdownMenuRadioGroup value={current ?? ''} onValueChange={jump}>
          {chapters.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id} className="py-1">
              <span className="block truncate" title={c.title}>
                {c.title}
              </span>
              {c.summary && (
                <span className="block truncate text-xs text-tertiary group-data-[highlighted]/item:text-on-accent/90" title={c.summary}>
                  {c.summary}
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
