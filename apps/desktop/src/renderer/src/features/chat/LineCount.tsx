import type { ReactElement } from 'react';
import type { LineChange } from '../../lib/tool-call';

export function LineCount({ lines }: { lines: LineChange }): ReactElement {
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums">
      <span className="text-success">+{lines.added}</span>
      <span className="text-danger">−{lines.removed}</span>
    </span>
  );
}
