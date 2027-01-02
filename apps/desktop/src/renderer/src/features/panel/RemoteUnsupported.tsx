import type { ReactElement } from 'react';
import { useT } from '../../i18n';

/** 远程项目用不了的功能：在卡片、面板里代替原来的内容显示一行说明，原来的组件不挂载 */
export function RemoteUnsupported({ feature }: { feature: 'pr' | 'devServer' }): ReactElement {
  const t = useT();
  return <p className="text-xs break-words text-tertiary">{t(`remote.unsupported.${feature}`)}</p>;
}
