import { Film, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { Button, Select, Spinner, type SelectOption } from '@huaye/ui';
import type { MediaModelOption } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { modelKey, parseModelKey } from './constants';
import { errorMessage, InlineStatus, SettingsGroup, SettingsPage, SettingsRow } from './parts';

const NONE = '__none__';

type Options = { image: MediaModelOption[]; video: MediaModelOption[] };

function toSelect(list: MediaModelOption[]): SelectOption[] {
  return [
    { value: NONE, label: '不使用' },
    ...list.map((o) => ({
      value: modelKey(o.providerId, o.id),
      label: o.displayName || o.id,
      description: `${o.providerName}${o.supportsReference ? ' · 支持参考图' : ''}`,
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
    <SettingsPage title="图片与视频" description="选择生成图片、视频时使用的模型，对话中输入 /image 即可调用。">
      {error ? <InlineStatus tone="danger">读取可用模型失败：{error}</InlineStatus> : null}
      <SettingsGroup
        title="生成模型"
        footer="可选项来自已配置的模型服务：OpenAI（gpt-image、DALL·E、Sora）与 Gemini（Imagen、Veo 等）。Anthropic 暂不提供图片或视频生成。"
      >
        <SettingsRow icon={<ImageIcon />} label="图片模型" description="文生图、以图改图">
          {options ? (
            <Select
              aria-label="图片模型"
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
        <SettingsRow icon={<Film />} label="视频模型" description="文生视频、图生视频；生成通常需要几分钟">
          {options ? (
            <Select
              aria-label="视频模型"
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
            当前的模型服务里没有可用的图片或视频模型。添加 OpenAI 或 Gemini 的 API Key 后即可使用。
          </p>
          <Button size="sm" variant="primary" onClick={() => useApp.getState().openSettings('models')}>
            去添加
          </Button>
        </div>
      ) : null}
    </SettingsPage>
  );
}
