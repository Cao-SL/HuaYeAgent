import { Film, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { Button, Select, Spinner, type SelectOption } from '@huaye/ui';
import type { MediaModelOption } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { modelKey, parseModelKey } from './constants';
import { errorMessage, InlineStatus, SettingsGroup, SettingsPage, SettingsRow } from './parts';
import { t as translate } from '../../i18n/core';
import { useT } from '../../i18n';

const NONE = '__none__';

type Options = { image: MediaModelOption[]; video: MediaModelOption[] };

function toSelect(list: MediaModelOption[]): SelectOption[] {
  return [
    { value: NONE, label: translate('general.search.none') },
    ...list.map((o) => ({
      value: modelKey(o.providerId, o.id),
      label: o.displayName || o.id,
      description: o.supportsReference ? translate('media.withReference', { provider: o.providerName }) : o.providerName,
    })),
  ];
}

export function MediaPane(): ReactElement {
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  // 模型服务变化后可选项也会变，跟着刷新
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useT();

  useEffect(() => {
    let alive = true;
    Promise.all([api.media.options('image'), api.media.options('video')])
      .then(([image, video]) => {
        if (!alive) return;
        setOptions({ image, video });
        setError(null);
      })
      .catch((e: unknown) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [providers, models]);

  const imageValue =
    settings.imageProviderId && settings.imageModel ? modelKey(settings.imageProviderId, settings.imageModel) : NONE;
  const videoValue =
    settings.videoProviderId && settings.videoModel ? modelKey(settings.videoProviderId, settings.videoModel) : NONE;

  const pick = (kind: 'image' | 'video', v: string) => {
    const parsed = v === NONE ? null : parseModelKey(v);
    if (kind === 'image') void update({ imageProviderId: parsed?.providerId, imageModel: parsed?.modelId });
    else void update({ videoProviderId: parsed?.providerId, videoModel: parsed?.modelId });
  };

  const empty = options && options.image.length === 0 && options.video.length === 0;

  return (
    <SettingsPage title={t('settings.tab.media')} description={t('media.description')}>
      {error ? <InlineStatus tone="danger">{t('media.loadFailed', { error })}</InlineStatus> : null}
      <SettingsGroup title={t('media.models')} footer={t('media.models.footer')}>
        <SettingsRow icon={<ImageIcon />} label={t('media.image')} description={t('media.image.desc')}>
          {options ? (
            <Select
              aria-label={t('media.image')}
              size="sm"
              className="w-60"
              align="end"
              contentClassName="w-72"
              options={toSelect(options.image)}
              value={imageValue}
              onValueChange={(v) => pick('image', v)}
            />
          ) : (
            <Spinner size="sm" />
          )}
        </SettingsRow>
        <SettingsRow icon={<Film />} label={t('media.video')} description={t('media.video.desc')}>
          {options ? (
            <Select
              aria-label={t('media.video')}
              size="sm"
              className="w-60"
              align="end"
              contentClassName="w-72"
              options={toSelect(options.video)}
              value={videoValue}
              onValueChange={(v) => pick('video', v)}
            />
          ) : (
            <Spinner size="sm" />
          )}
        </SettingsRow>
      </SettingsGroup>
      {empty ? (
        <div className="flex items-center gap-3 rounded-lg bg-accent-soft px-4 py-3">
          <p className="flex-1 text-sm text-secondary">
            {t('media.empty')}
          </p>
          <Button size="sm" variant="primary" onClick={() => useApp.getState().openSettings('models')}>
            {t('media.goAdd')}
          </Button>
        </div>
      ) : null}
    </SettingsPage>
  );
}
