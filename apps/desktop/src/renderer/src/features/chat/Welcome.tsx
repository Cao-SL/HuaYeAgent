import type { ReactElement } from 'react';
import { Code2, FlaskConical, ImagePlus, Lightbulb, Presentation, SearchCheck, Video, type LucideIcon } from 'lucide-react';
import { useCurrentProject } from '../../stores/app';
import { useT, type MessageKey } from '../../i18n';

interface Suggestion {
  id: string;
  icon: LucideIcon;
  title: MessageKey;
  prompt: MessageKey;
}

const GENERAL: Suggestion[] = [
  { id: 'deck', icon: Presentation, title: 'welcome.deck', prompt: 'composer.cmd.ppt.template' },
  { id: 'image', icon: ImagePlus, title: 'welcome.image', prompt: 'composer.cmd.image.template' },
  { id: 'video', icon: Video, title: 'welcome.video', prompt: 'composer.cmd.video.template' },
  { id: 'explain', icon: Lightbulb, title: 'welcome.explain', prompt: 'welcome.explain.prompt' },
];

const PROJECT: Suggestion[] = [
  { id: 'overview', icon: Code2, title: 'welcome.overview', prompt: 'welcome.overview.prompt' },
  { id: 'issues', icon: SearchCheck, title: 'welcome.issues', prompt: 'welcome.issues.prompt' },
  { id: 'tests', icon: FlaskConical, title: 'welcome.tests', prompt: 'welcome.tests.prompt' },
  { id: 'talk', icon: Presentation, title: 'welcome.talk', prompt: 'welcome.talk.prompt' },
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
        <h1 className="msg-in mb-6 text-center text-2xl font-semibold tracking-tight text-primary">
          {t('welcome.title', { greeting: t(greeting()) })}
        </h1>
        {composer}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {items.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onPick(t(s.prompt))}
              className="msg-in flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-sm text-secondary outline-none transition-colors duration-fast hover:border-border-strong hover:bg-subtle hover:text-primary focus-visible:ring-2 focus-visible:ring-accent active:bg-muted"
            >
              <s.icon className="size-3.5 shrink-0" strokeWidth={1.75} />
              {t(s.title)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
