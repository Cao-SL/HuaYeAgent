import type { ReactElement } from 'react';
import { MousePointerClick } from 'lucide-react';
import { Button, Kbd } from '@huaye/ui';
import type { ControlBarState } from '../../../shared/control-bar';

/** AI 正在操作电脑时，屏幕上始终在最上面的一条：在操作哪个程序、怎么叫停 */
export function ControlBar({ state, onStop }: { state: ControlBarState; onStop: () => void }): ReactElement {
  return (
    <div className="flex h-full items-center justify-center p-2">
      <div role="status" className="flex h-10 max-w-full min-w-0 items-center gap-2.5 rounded-xl border border-border bg-elevated pr-2 pl-3 shadow-sm">
        <MousePointerClick className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden />
        <span className="min-w-0 truncate text-sm font-medium text-primary" title={state.text}>
          {state.text}
        </span>
        {state.keys.length > 0 && <Kbd size="sm" keys={state.keys} className="shrink-0" />}
        <Button size="md" variant="danger" onClick={onStop}>
          {state.stop}
        </Button>
      </div>
    </div>
  );
}
