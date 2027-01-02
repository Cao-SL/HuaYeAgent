import type { ReactElement } from 'react';
import { Server } from 'lucide-react';
import { EmptyState } from '@huaye/ui';
import { useT } from '../../i18n';

/**
 * 远程项目用不了的功能：代替原来的内容显示一句说明，原来的组件不挂载。
 * compact 用在卡片、面板里的一小段，只有一行字。
 */
export function RemoteUnsupported({
  feature,
  compact = false,
}: {
  feature: 'files' | 'terminal' | 'git' | 'pr' | 'devServer';
  compact?: boolean;
}): ReactElement {
  const t = useT();
  const title = t(`remote.unsupported.${feature}`);
  if (compact) return <p className="text-xs break-words text-tertiary">{title}</p>;
  return <EmptyState className="flex-1" icon={<Server />} title={title} description={t('remote.unsupported.desc')} />;
}
