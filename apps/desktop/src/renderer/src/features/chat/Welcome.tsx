import type { ReactElement } from 'react';
import { Code2, FolderOpen, ImagePlus, Lightbulb, Presentation, Video } from 'lucide-react';
import { cn } from '@huaye/ui';
import { useCurrentProject } from '../../stores/app';
import { openProjectFolder } from '../sidebar/Sidebar';
import { useT, type MessageKey } from '../../i18n';

interface Suggestion {
  id: string;
  icon: typeof Code2;
  title: MessageKey;
  hint: MessageKey;
  prompt: MessageKey;
  tone: string;
}

const GENERAL: Suggestion[] = [
  { id: 'deck', icon: Presentation, title: 'welcome.deck', hint: 'welcome.deck.hint', prompt: 'composer.cmd.ppt.template', tone: 'text-accent bg-accent-soft' },
  { id: 'image', icon: ImagePlus, title: 'welcome.image', hint: 'welcome.image.hint', prompt: 'composer.cmd.image.template', tone: 'text-success bg-success-soft' },
  { id: 'video', icon: Video, title: 'welcome.video', hint: 'welcome.video.hint', prompt: 'composer.cmd.video.template', tone: 'text-warning bg-warning-soft' },
  { id: 'explain', icon: Lightbulb, title: 'welcome.explain', hint: 'welcome.explain.hint', prompt: 'welcome.explain.prompt', tone: 'text-secondary bg-muted' },
];

const PROJECT: Suggestion[] = [
  { id: 'overview', icon: Code2, title: 'welcome.overview', hint: 'welcome.overview.hint', prompt: 'welcome.overview.prompt', tone: 'text-accent bg-accent-soft' },
  { id: 'issues', icon: Lightbulb, title: 'welcome.issues', hint: 'welcome.issues.hint', prompt: 'welcome.issues.prompt', tone: 'text-warning bg-warning-soft' },
  { id: 'tests', icon: Code2, title: 'welcome.tests', hint: 'welcome.tests.hint', prompt: 'welcome.tests.prompt', tone: 'text-success bg-success-soft' },
  { id: 'talk', icon: Presentation, title: 'welcome.talk', hint: 'welcome.talk.hint', prompt: 'welcome.talk.prompt', tone: 'text-secondary bg-muted' },
];

function greeting(): MessageKey {
  const h = new Date().getHours();
  if (h < 6) return 'welcome.greeting.night';
  if (h < 12) return 'welcome.greeting.morning';
  if (h < 14) return 'welcome.greeting.noon';
  if (h < 18) return 'welcome.greeting.afternoon';
  return 'welcome.greeting.evening';
}

export function Welcome({ onPick, composer }: { onPick(prompt: string): void; composer: ReactElement }): ReactElement {
  const project = useCurrentProject();
  const t = useT();
  const items = project ? PROJECT : GENERAL;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-[12vh]">
      <div className="w-full max-w-[720px]">
        <h1 className="msg-in mb-1 text-center text-2xl font-semibold tracking-tight text-primary">{t('welcome.title', { greeting: t(greeting()) })}</h1>
        <p className="msg-in mb-7 text-center text-sm text-tertiary">
          {project
            ? t.rich('welcome.inProject', { name: <span className="font-medium text-secondary">{project.name}</span> })
            : t('welcome.subtitle')}
        </p>
        {composer}
        <div className="mt-4 grid grid-cols-2 gap-2">
          {items.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onPick(t(s.prompt))}
              className="msg-in group flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition-[background-color,border-color,transform] duration-fast hover:border-border-strong hover:bg-subtle active:scale-[0.99]"
            >
              <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', s.tone)}>
                <s.icon className="size-4" strokeWidth={1.75} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-primary">{t(s.title)}</span>
                <span className="block truncate text-xs text-tertiary">{t(s.hint)}</span>
              </span>
            </button>
          ))}
        </div>
        {!project && (
          <button
            type="button"
            onClick={() => void openProjectFolder()}
            className="mx-auto mt-5 flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-tertiary transition-colors hover:bg-subtle hover:text-secondary"
          >
            <FolderOpen className="size-3.5" strokeWidth={1.75} />
            {t('welcome.openFolder')}
          </button>
        )}
      </div>
    </div>
  );
}
