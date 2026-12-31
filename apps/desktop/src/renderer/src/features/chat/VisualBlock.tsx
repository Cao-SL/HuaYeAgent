import type { ReactElement } from 'react';
import type { ChartBlock, WidgetBlock } from '@huaye/shared';
import { Chart, Spinner } from '@huaye/ui';
import { useT } from '../../i18n';
import { toolMeta } from './tool-meta';
import { WidgetFrame } from './WidgetFrame';

/** AI 画的图表或小页面，直接显示在回复里 */
export function VisualBlock({ callId, block }: { callId: string; block: ChartBlock | WidgetBlock }): ReactElement {
  if (block.type !== 'chart') return <WidgetFrame callId={callId} block={block} />;
  // 图表的点形外圈和扇形间隔按面板底色画，直接放在对话区的底色上会有色差
  return (
    <div className="msg-in my-2 w-full rounded-lg border border-border bg-surface p-4">
      <Chart spec={block.spec} />
    </div>
  );
}

/** 正在画 */
export function VisualWorking({ name }: { name: string }): ReactElement {
  const t = useT();
  return (
    <div className="msg-in flex items-center gap-2 py-1 text-sm text-tertiary">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-subtle text-secondary">{toolMeta(name).icon}</span>
      {t('visuals.drawing')}
      <Spinner size="xs" />
    </div>
  );
}
