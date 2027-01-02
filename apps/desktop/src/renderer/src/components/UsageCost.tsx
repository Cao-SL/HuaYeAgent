import type { UsageCost } from '@huaye/shared';
import { Tooltip } from '@huaye/ui';
import { CircleAlert } from 'lucide-react';
import type { ReactElement } from 'react';
import { useT, type Translator } from '../i18n';
import { exactUsd, formatUsd } from '../lib/usage';

/**
 * 估算费用的三种样子：有价格是金额；没有价格是「—」；只算了一部分时金额前面带一个小图标，说明放在提示里。
 * 图标放前面，数字才能和同一列的其他行右对齐。
 *
 * focusable 为 false 用在两处：外层已经是按钮；或浮层里（打开时焦点会落到第一个可聚焦元素，提示会跟着弹出来）。
 * 这时键盘用户看不到提示，调用方要在附近把 usage.cost.partial 写出来。
 */
export function CostValue({ cost, focusable = true }: { cost: UsageCost | undefined; focusable?: boolean }): ReactElement {
  const t = useT();
  // relative：sr-only 是绝对定位，不圈在这里会跑出表格的滚动区，把外层撑出多余的滚动
  if (!cost) {
    return (
      <span className="relative text-tertiary" title={t('usage.cost.none')}>
        <span aria-hidden>—</span>
        <span className="sr-only">{t('usage.cost.none')}</span>
      </span>
    );
  }
  if (!cost.partial) return <span title={exactUsd(cost.usd)}>{formatUsd(cost.usd)}</span>;
  return (
    <Tooltip content={t('usage.cost.partial')}>
      <span
        tabIndex={focusable ? 0 : undefined}
        className="relative rounded-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <CircleAlert aria-hidden className="mr-1 inline size-3 text-tertiary" strokeWidth={1.75} />
        {formatUsd(cost.usd)}
        <span className="sr-only"> {t('usage.cost.incomplete')}</span>
      </span>
    </Tooltip>
  );
}

/** 只能放纯文字的地方（柱状图的提示）用 */
export function costText(t: Translator, cost: UsageCost | undefined): string {
  if (!cost) return '—';
  const amount = formatUsd(cost.usd);
  return cost.partial ? t('usage.cost.partial.text', { amount }) : amount;
}
