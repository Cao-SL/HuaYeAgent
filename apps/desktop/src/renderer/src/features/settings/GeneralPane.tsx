import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { MAX_STEPS_DEFAULT, MAX_STEPS_OPTIONS, resolveCompactionConfig, type AppSettings, type PermissionMode, type ThemeSetting } from '@huaye/shared';
import { Button, cn, formatShortcut, Input, SegmentedControl, Select, Switch, toast, Tooltip, type SelectOption } from '@huaye/ui';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { LANGUAGES, useT, type Language } from '../../i18n';
import { ACCENTS, chatModelOptions, modeDetail, modeLabel, modelKey, modeOptions, parseModelKey } from './constants';
import { errorMessage, SettingsGroup, SettingsPage, SettingsRow } from './parts';
import { THINKING_LEVELS, thinkingLevelOf, thinkingLevelPatch, type ThinkingLevel } from '../../lib/thinking';
import { MaxTokensInput, RATIO_STEPS } from '../chat/ContextMeter';

type SearchProvider = NonNullable<AppSettings['searchProvider']>;

const FOLLOW = '__follow__';

export function GeneralPane(): ReactElement {
  const settings = useApp((s) => s.settings);
  const providers = useApp((s) => s.providers);
  const models = useApp((s) => s.models);
  const update = useApp((s) => s.updateSettings);
  const t = useT();

  // 演示服务名随语言显示，所以语言也是依赖
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const modelOptions = useMemo(() => chatModelOptions(providers, models), [providers, models, t.lang]);
  const defaultKey =
    settings.defaultProviderId && settings.defaultModel ? modelKey(settings.defaultProviderId, settings.defaultModel) : undefined;

  // 标题模型只存模型 ID（主进程用当前会话的服务调用它），因此按 ID 去重
  const titleOptions = useMemo<SelectOption[]>(() => {
    const seen = new Set<string>();
    const opts: SelectOption[] = [{ value: FOLLOW, label: t('general.titleModel.follow') }];
    for (const m of models) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      opts.push({ value: m.id, label: m.displayName || m.id });
    }
    return opts;
  }, [models, t]);

  // 每次渲染重新生成，切换语言后选项文案随之更新；只有几项，开销可忽略
  const modes = modeOptions();

  return (
    <SettingsPage title={t('settings.tab.general')} description={t('general.description')}>
      <SettingsGroup title={t('general.appearance')}>
        <SettingsRow label={t('general.language')} description={t('general.language.desc')}>
          <SegmentedControl<Language>
            aria-label={t('general.language')}
            value={settings.language}
            onValueChange={(lang) => void useApp.getState().setLanguage(lang)}
            // 语言名始终用各自的母语书写，看不懂当前界面的人也能找到自己的语言
            options={LANGUAGES.map((l) => ({ value: l.id, label: l.label }))}
          />
        </SettingsRow>
        <SettingsRow label={t('general.theme')} description={t('general.theme.desc')}>
          <SegmentedControl<ThemeSetting>
            aria-label={t('general.theme')}
            value={settings.theme}
            onValueChange={(theme) => void update({ theme })}
            options={[
              { value: 'system', label: t('general.theme.system'), icon: <Monitor /> },
              { value: 'light', label: t('general.theme.light'), icon: <Sun /> },
              { value: 'dark', label: t('general.theme.dark'), icon: <Moon /> },
            ]}
          />
        </SettingsRow>
        <SettingsRow label={t('general.accent')} description={t('general.accent.desc')}>
          <div role="radiogroup" aria-label={t('general.accent')} className="flex items-center gap-2">
            {ACCENTS.map((a) => {
              const active = settings.accent === a.id;
              const label = t(a.label);
              return (
                <Tooltip key={a.id} content={label}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={label}
                    onClick={() => void update({ accent: a.id })}
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full text-white shadow-control',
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

      <SettingsGroup title={t('general.models')}>
        <SettingsRow label={t('settings.defaultModel')} description={t('general.defaultModel.desc')}>
          <Select
            aria-label={t('settings.defaultModel')}
            size="sm"
            className="w-56"
            align="end"
            options={modelOptions}
            value={defaultKey}
            placeholder={modelOptions.length ? t('ui.selectPlaceholder') : t('general.defaultModel.none')}
            disabled={!modelOptions.length}
            onValueChange={(v) => {
              const parsed = parseModelKey(v);
              if (parsed) void update({ defaultProviderId: parsed.providerId, defaultModel: parsed.modelId });
            }}
          />
        </SettingsRow>
        <SettingsRow label={t('general.titleModel')} description={t('general.titleModel.desc')}>
          <Select
            aria-label={t('general.titleModel')}
            size="sm"
            className="w-56"
            align="end"
            options={titleOptions}
            value={settings.titleModel ?? FOLLOW}
            onValueChange={(v) => void update({ titleModel: v === FOLLOW ? undefined : v })}
          />
        </SettingsRow>
        <SettingsRow label={t('general.thinking')} description={t('general.thinking.desc')}>
          <SegmentedControl<ThinkingLevel>
            aria-label={t('general.thinking')}
            size="sm"
            options={THINKING_LEVELS.map((l) => ({ value: l.id, label: t(l.label) }))}
            value={thinkingLevelOf(settings)}
            onValueChange={(level) => void update(thinkingLevelPatch(level))}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t('general.compact')} footer={t('general.compact.footer')}>
        <SettingsRow label={t('context.ratio')} description={t('general.compact.ratio.desc')}>
          <Select
            aria-label={t('context.ratio')}
            size="sm"
            className="w-40"
            align="end"
            options={RATIO_STEPS.map((r) => ({ value: String(r), label: `${Math.round(r * 100)}%` }))}
            value={String(resolveCompactionConfig({ ratio: settings.compactRatio }).ratio)}
            onValueChange={(v) => void update({ compactRatio: Number(v) })}
          />
        </SettingsRow>
        <SettingsRow label={t('context.maxTokens')} description={t('general.compact.maxTokens.desc')}>
          <MaxTokensInput
            className="w-40"
            value={settings.compactMaxTokens}
            placeholder={t('general.compact.none')}
            onCommit={(v) => void update({ compactMaxTokens: v ?? null })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title="Agent"
        footer={t('general.modeFooter', { mode: modeLabel(settings.defaultMode), detail: modeDetail(settings.defaultMode) })}
      >
        <SettingsRow label={t('general.defaultMode')} description={t('general.defaultMode.desc')}>
          <Select<PermissionMode>
            aria-label={t('general.defaultMode')}
            size="sm"
            className="w-40"
            align="end"
            contentClassName="w-72"
            options={modes}
            value={settings.defaultMode}
            onValueChange={(defaultMode) => void update({ defaultMode })}
          />
        </SettingsRow>
        <SettingsRow label={t('general.maxSteps')} description={t('general.maxSteps.desc')}>
          <Select
            aria-label={t('general.maxSteps')}
            size="sm"
            className="w-40"
            align="end"
            options={MAX_STEPS_OPTIONS.map((n) => ({ value: String(n), label: String(n) }))}
            value={String(settings.maxSteps ?? MAX_STEPS_DEFAULT)}
            onValueChange={(v) => void update({ maxSteps: Number(v) })}
          />
        </SettingsRow>
        <BranchPrefixRow />
      </SettingsGroup>

      <SettingsGroup title={t('general.input')}>
        <SettingsRow label={t('general.sendOnEnter')} description={t('general.sendOnEnter.desc', { keys: formatShortcut('Mod+Enter') })}>
          <Switch
            aria-label={t('general.sendOnEnter')}
            checked={settings.sendOnEnter}
            onCheckedChange={(sendOnEnter) => void update({ sendOnEnter })}
          />
        </SettingsRow>
        <SettingsRow label={t('suggest.setting')} description={t('suggest.setting.desc')}>
          <Switch
            aria-label={t('suggest.setting')}
            checked={settings.inputSuggestions}
            onCheckedChange={(inputSuggestions) => void update({ inputSuggestions })}
          />
        </SettingsRow>
        <SettingsRow label={t('general.notifications')} description={t('general.notifications.desc')}>
          <Switch
            aria-label={t('general.notifications')}
            checked={settings.notifications}
            onCheckedChange={(notifications) => void update({ notifications })}
          />
        </SettingsRow>
        <SettingsRow label={t('general.keepAwake')} description={t('general.keepAwake.desc')}>
          <Switch aria-label={t('general.keepAwake')} checked={settings.keepAwake} onCheckedChange={(keepAwake) => void update({ keepAwake })} />
        </SettingsRow>
      </SettingsGroup>

      <WebSearchGroup />
    </SettingsPage>
  );
}

/** 与主进程 settings.update 的校验一致 */
const BRANCH_PREFIX = /^[A-Za-z0-9._/-]{0,40}$/;

function BranchPrefixRow(): ReactElement {
  const saved = useApp((s) => s.settings.worktreeBranchPrefix);
  const update = useApp((s) => s.updateSettings);
  const [draft, setDraft] = useState<string | null>(null);
  const t = useT();
  const value = draft ?? saved;
  const invalid = !BRANCH_PREFIX.test(value.trim());

  const commit = (): void => {
    // 不合规时留着让用户改，不悄悄丢掉
    if (draft === null || invalid) return;
    setDraft(null);
    const next = draft.trim();
    if (next === saved) return;
    void update({ worktreeBranchPrefix: next }).catch((e: unknown) => toast.error(t('common.saveFailed'), { description: errorMessage(e) }));
  };

  return (
    <SettingsRow
      label={t('worktree.prefix')}
      description={invalid ? <span className="text-danger">{t('worktree.prefix.invalid')}</span> : t('worktree.prefix.desc')}
    >
      <Input
        size="sm"
        className="w-40"
        aria-label={t('worktree.prefix')}
        spellCheck={false}
        autoComplete="off"
        value={value}
        invalid={invalid}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit();
        }}
      />
    </SettingsRow>
  );
}

function WebSearchGroup(): ReactElement {
  const provider = useApp((s) => s.settings.searchProvider ?? 'none');
  const keySet = useApp((s) => s.settings.searchApiKeySet ?? false);
  const update = useApp((s) => s.updateSettings);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const t = useT();

  const searchOptions: SelectOption<SearchProvider>[] = [
    { value: 'none', label: t('general.search.none') },
    { value: 'tavily', label: 'Tavily' },
    { value: 'brave', label: 'Brave Search' },
    { value: 'bing', label: 'Bing' },
  ];

  const saveKey = async () => {
    const value = key.trim();
    if (!value) return;
    setSaving(true);
    try {
      await api.settings.setSecret('search_api_key', value);
      await update({ searchApiKeySet: true });
      setKey('');
      toast.success(t('general.search.saved'));
    } catch (e) {
      toast.error(t('common.saveFailed'), { description: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsGroup title={t('general.search')} footer={t('general.search.footer')}>
      <SettingsRow label={t('general.search.provider')}>
        <Select<SearchProvider>
          aria-label={t('general.search.provider')}
          size="sm"
          className="w-40"
          align="end"
          options={searchOptions}
          value={provider}
          onValueChange={(searchProvider) => void update({ searchProvider })}
        />
      </SettingsRow>
      {provider !== 'none' ? (
        <SettingsRow label="API Key" description={keySet ? t('common.keySavedKeep') : t('common.keyNotSet')}>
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
              aria-label={t('general.search.keyLabel')}
              autoComplete="off"
              placeholder={keySet ? t('common.keySavedMask') : t('common.pasteKey')}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" size="sm" variant="primary" disabled={!key.trim()} loading={saving}>
              {t('common.save')}
            </Button>
          </form>
        </SettingsRow>
      ) : null}
    </SettingsGroup>
  );
}
