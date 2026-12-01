import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import type { AppSettings, PermissionMode, ThemeSetting } from '@huaye/shared';
import { PERMISSION_MODES } from '@huaye/shared';
import { Button, cn, Input, SegmentedControl, Select, Switch, toast, Tooltip, type SelectOption } from '@huaye/ui';
import { api, modKey } from '../../lib/api';
import { useApp } from '../../stores/app';
import { ACCENTS, chatModelOptions, MODE_LABELS, MODE_OPTIONS, modelKey, parseModelKey } from './constants';
import { errorMessage, SettingsGroup, SettingsPage, SettingsRow } from './parts';

type SearchProvider = NonNullable<AppSettings['searchProvider']>;

const SEARCH_OPTIONS: SelectOption<SearchProvider>[] = [
  { value: 'none', label: '不使用' },
  { value: 'tavily', label: 'Tavily' },
  { value: 'brave', label: 'Brave Search' },
  { value: 'bing', label: 'Bing' },
];

const FOLLOW = '__follow__';

export function GeneralPane(): ReactElement {
  const settings = useApp((s) => s.settings);
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  const update = useApp((s) => s.updateSettings);

  const modelOptions = useMemo(() => chatModelOptions(providers, models), [providers, models]);
  const defaultKey =
    settings.defaultProviderId && settings.defaultModel ? modelKey(settings.defaultProviderId, settings.defaultModel) : undefined;

  // 标题模型只存模型 ID（主进程用当前会话的服务调用它），因此按 ID 去重
  const titleOptions = useMemo<SelectOption[]>(() => {
    const seen = new Set<string>();
    const opts: SelectOption[] = [{ value: FOLLOW, label: '跟随当前模型' }];
    for (const m of models) {
      if (!m.enabled || seen.has(m.id)) continue;
      seen.add(m.id);
      opts.push({ value: m.id, label: m.displayName || m.id });
    }
    return opts;
  }, [models]);

  const modeDesc = PERMISSION_MODES.find((m) => m.id === settings.defaultMode)?.description;

  return (
    <SettingsPage title="通用" description="外观、默认行为与常用偏好。">
      <SettingsGroup title="外观">
        <SettingsRow label="主题" description="跟随系统时会随 macOS / Windows 的深浅色自动切换">
          <SegmentedControl<ThemeSetting>
            aria-label="主题"
            value={settings.theme}
            onValueChange={(theme) => void update({ theme })}
            options={[
              { value: 'system', label: '自动', icon: <Monitor /> },
              { value: 'light', label: '浅色', icon: <Sun /> },
              { value: 'dark', label: '深色', icon: <Moon /> },
            ]}
          />
        </SettingsRow>
        <SettingsRow label="强调色" description="用于主按钮、选中态与焦点环">
          <div role="radiogroup" aria-label="强调色" className="flex items-center gap-2">
            {ACCENTS.map((a) => {
              const active = settings.accent === a.id;
              return (
                <Tooltip key={a.id} content={a.label}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={a.label}
                    onClick={() => void update({ accent: a.id })}
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full text-on-accent shadow-control outline-none',
                      'transition-transform duration-fast ease-standard hover:scale-110',
                      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                      active && 'ring-2 ring-border-strong ring-offset-2 ring-offset-surface',
                      a.swatch,
                    )}
                  >
                    {active ? <Check className="size-3" strokeWidth={2.5} /> : null}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="模型">
        <SettingsRow label="默认模型" description="新对话默认使用的模型">
          <Select
            aria-label="默认模型"
            size="sm"
            className="w-56"
            align="end"
            options={modelOptions}
            value={defaultKey}
            placeholder={modelOptions.length ? '请选择' : '请先添加模型服务'}
            disabled={!modelOptions.length}
            onValueChange={(v) => {
              const parsed = parseModelKey(v);
              if (parsed) void update({ defaultProviderId: parsed.providerId, defaultModel: parsed.modelId });
            }}
          />
        </SettingsRow>
        <SettingsRow label="标题生成模型" description="给对话自动起标题；选一个便宜的小模型可以省钱">
          <Select
            aria-label="标题生成模型"
            size="sm"
            className="w-56"
            align="end"
            options={titleOptions}
            value={settings.titleModel ?? FOLLOW}
            onValueChange={(v) => void update({ titleModel: v === FOLLOW ? undefined : v })}
          />
        </SettingsRow>
        <SettingsRow label="深度思考" description="支持的模型会先思考再回答，更慢但更准确">
          <Switch
            aria-label="深度思考"
            checked={settings.thinkingEnabled}
            onCheckedChange={(thinkingEnabled) => void update({ thinkingEnabled })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Agent" footer={modeDesc ? `${MODE_LABELS[settings.defaultMode]}：${modeDesc}` : undefined}>
        <SettingsRow label="默认权限模式" description="新对话中 Agent 修改文件、执行命令的权限">
          <Select<PermissionMode>
            aria-label="默认权限模式"
            size="sm"
            className="w-40"
            align="end"
            contentClassName="w-72"
            options={MODE_OPTIONS}
            value={settings.defaultMode}
            onValueChange={(defaultMode) => void update({ defaultMode })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="输入与通知">
        <SettingsRow label="按 Enter 发送" description={`关闭后用 ${modKey}+Enter 发送，Enter 换行`}>
          <Switch
            aria-label="按 Enter 发送"
            checked={settings.sendOnEnter}
            onCheckedChange={(sendOnEnter) => void update({ sendOnEnter })}
          />
        </SettingsRow>
        <SettingsRow label="系统通知" description="窗口不在前台时，任务完成或需要审批会发通知">
          <Switch
            aria-label="系统通知"
            checked={settings.notifications}
            onCheckedChange={(notifications) => void update({ notifications })}
          />
        </SettingsRow>
      </SettingsGroup>

      <WebSearchGroup />
    </SettingsPage>
  );
}

function WebSearchGroup(): ReactElement {
  const provider = useApp((s) => s.settings.searchProvider ?? 'none');
  const keySet = useApp((s) => s.settings.searchApiKeySet ?? false);
  const update = useApp((s) => s.updateSettings);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);

  const saveKey = async () => {
    const value = key.trim();
    if (!value) return;
    setSaving(true);
    try {
      await api.settings.setSecret('search_api_key', value);
      await update({ searchApiKeySet: true });
      setKey('');
      toast.success('搜索 API Key 已保存');
    } catch (e) {
      toast.error('保存失败', { description: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsGroup title="网页搜索" footer="开启后 Agent 可以联网搜索最新信息。API Key 加密保存在本机。">
      <SettingsRow label="搜索服务">
        <Select<SearchProvider>
          aria-label="搜索服务"
          size="sm"
          className="w-40"
          align="end"
          options={SEARCH_OPTIONS}
          value={provider}
          onValueChange={(searchProvider) => void update({ searchProvider })}
        />
      </SettingsRow>
      {provider !== 'none' ? (
        <SettingsRow label="API Key" description={keySet ? '已保存，留空保持不变' : '尚未填写'}>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void saveKey();
            }}
          >
            <Input
              type="password"
              size="sm"
              className="w-56"
              aria-label="搜索 API Key"
              autoComplete="off"
              placeholder={keySet ? '已保存 ••••••' : '粘贴 API Key'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" size="sm" variant="primary" disabled={!key.trim()} loading={saving}>
              保存
            </Button>
          </form>
        </SettingsRow>
      ) : null}
    </SettingsGroup>
  );
}
