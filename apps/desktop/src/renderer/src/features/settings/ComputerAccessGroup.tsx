import { useEffect, type ReactElement } from 'react';
import { Switch } from '@huaye/ui';
import { useT } from '../../i18n';
import { useApp } from '../../stores/app';
import { useComputer } from '../../stores/computer';
import { SettingsGroup, SettingsRow } from './parts';

/** 「电脑操作」总开关；这台电脑用不了时整项不出现 */
export function ComputerAccessGroup(): ReactElement | null {
  const t = useT();
  const supported = useComputer((s) => s.supported);
  const enabled = useApp((s) => s.settings.computerUse);
  const update = useApp((s) => s.updateSettings);

  useEffect(() => void useComputer.getState().loadSupported(), []);

  if (!supported) return null;
  return (
    <SettingsGroup title={t('computer.settings.title')} footer={t('computer.settings.footer')}>
      <SettingsRow label={t('computer.settings.enabled')} description={t('computer.settings.enabled.desc')}>
        <Switch aria-label={t('computer.settings.enabled')} checked={enabled} onCheckedChange={(computerUse) => void update({ computerUse })} />
      </SettingsRow>
    </SettingsGroup>
  );
}
