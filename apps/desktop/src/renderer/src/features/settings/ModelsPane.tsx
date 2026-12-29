import { ChevronRight, Eye, EyeOff, KeyRound, ListPlus, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { canUseCli, defaultEngine, isClaudeModel, type EngineKind, type ModelCapabilityOverrides, type ModelRecord, type Protocol, type ProviderRecord } from '@huaye/shared';
import {
  Badge,
  Button,
  cn,
  EmptyState,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  Switch,
  toast,
  toastUndo,
  ToggleChip,
  type SelectOption,
} from '@huaye/ui';
import type { ProviderInput, TestResult } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { t as translate } from '../../i18n/core';
import {
  describeProviderError,
  protocolDefaultName,
  protocolLabel,
  protocolOptions as baseProtocolOptions,
  providerDisplayName,
} from './constants';
import { CliStatusRow } from './CliStatusRow';
import { ModelCatalogPanel } from './ModelCatalogPanel';
import { ModelLimitsButton } from './ModelLimitsPopover';
import {
  deleteWithUndo,
  Disclosure,
  errorMessage,
  Field,
  InlineStatus,
  SettingsPage,
  usePendingDeletes,
} from './parts';

const NEW = '__new__';

export function ModelsPane(): ReactElement {
  const providers = useApp((s) => s.providers);
  const pendingDeletes = usePendingDeletes();
  const [expanded, setExpanded] = useState<string | null>(null);
  // 新建服务商测试成功后，对应卡片挂载时自动展开「可添加的模型」
  const [pickFor, setPickFor] = useState<string | null>(null);
  const visible = providers.filter((p) => !pendingDeletes.has(`provider:${p.id}`));
  const t = useT();

  return (
    <SettingsPage
      title={t('settings.tab.models')}
      description={t('models.description')}
      actions={
        <Button size="md" icon={<Plus />} onClick={() => setExpanded(NEW)} disabled={expanded === NEW}>
          {t('models.add')}
        </Button>
      }
    >
      {visible.some((p) => canUseCli(p.protocol)) ? <CliStatusRow /> : null}
      {expanded === NEW ? (
        <ProviderCard
          expanded
          onToggle={() => setExpanded(null)}
          onSaved={(rec, pickModels) => {
            setExpanded(rec.id);
            if (pickModels) setPickFor(rec.id);
          }}
          onCancel={() => setExpanded(null)}
        />
      ) : null}
      {visible.map((p) => (
        <ProviderCard
          key={p.id}
          provider={p}
          expanded={expanded === p.id}
          onToggle={() => setExpanded(expanded === p.id ? null : p.id)}
          onSaved={(rec) => setExpanded(rec.id)}
          onCancel={() => setExpanded(null)}
          pickModels={pickFor === p.id}
          onPickShown={() => setPickFor(null)}
        />
      ))}
      {visible.length === 0 && expanded !== NEW ? (
        <EmptyState
          icon={<KeyRound />}
          title={t('models.empty')}
          description={t('models.empty.desc')}
          action={
            <Button variant="primary" icon={<Plus />} onClick={() => setExpanded(NEW)}>
              {t('models.add')}
            </Button>
          }
        />
      ) : null}
    </SettingsPage>
  );
}

function providerPayload(p: ProviderRecord, patch: Partial<ProviderInput> = {}): ProviderInput {
  // upsert 是整行覆盖，必须带上全部现有字段，否则 Base URL 等会被清空
  return {
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    baseURL: p.baseURL,
    openaiApi: p.openaiApi,
    extraHeaders: p.extraHeaders,
    enabled: p.enabled,
    ...patch,
  };
}

function ProviderCard({
  provider,
  expanded,
  onToggle,
  onSaved,
  onCancel,
  pickModels = false,
  onPickShown,
}: {
  provider?: ProviderRecord;
  expanded: boolean;
  onToggle: () => void;
  onSaved: (rec: ProviderRecord, pickModels: boolean) => void;
  onCancel: () => void;
  pickModels?: boolean;
  onPickShown?: () => void;
}): ReactElement {
  const models = useApp((s) => s.models);
  const count = provider ? models.filter((m) => m.providerId === provider.id).length : 0;
  const t = useT();

  const toggleEnabled = async (enabled: boolean) => {
    if (!provider) return;
    try {
      await api.providers.upsert(providerPayload(provider, { enabled }));
      await useApp.getState().refreshProviders();
    } catch (e) {
      toast.error(t('common.actionFailed'), { description: errorMessage(e) });
    }
  };

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border bg-surface transition-[border-color,box-shadow] duration-normal ease-standard',
        expanded ? 'border-border-strong shadow-control' : 'border-border',
      )}
    >
      <div className="flex min-h-12 items-center gap-3 px-3.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="-mx-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 py-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronRight
            className={cn('size-4 shrink-0 text-tertiary transition-transform duration-normal ease-standard', expanded && 'rotate-90')}
            strokeWidth={1.75}
          />
          <span className="truncate text-sm font-medium text-primary" title={provider ? providerDisplayName(provider) : undefined}>
            {provider ? providerDisplayName(provider) : t('models.newProvider')}
          </span>
          {provider ? (
            <>
              <Badge tone="neutral">{protocolLabel(provider.protocol)}</Badge>
              {provider.protocol === 'mock' ? null : provider.hasKey ? (
                <span className="shrink-0 font-mono text-xs text-tertiary">••••{provider.keyHint ?? ''}</span>
              ) : (
                <Badge tone="warning">{t('models.noKey')}</Badge>
              )}
              <span className="ml-auto shrink-0 pl-2 text-xs text-tertiary">
                {count ? t('models.count', { count }) : t('models.none')}
              </span>
            </>
          ) : null}
        </button>
        {provider ? (
          <Switch
            aria-label={t('common.enableName', { name: providerDisplayName(provider) })}
            checked={provider.enabled}
            onCheckedChange={(v) => void toggleEnabled(v)}
          />
        ) : null}
      </div>
      {expanded ? (
        <div className="animate-rise-in border-t border-border">
          <ProviderEditor provider={provider} onSaved={onSaved} onCancel={onCancel} />
          {provider ? <ModelList provider={provider} pickModels={pickModels} onPickShown={onPickShown} /> : null}
        </div>
      ) : null}
    </div>
  );
}

type Status = { tone: 'success' | 'danger' | 'neutral'; text: string } | null;

function resultStatus(r: TestResult): Status {
  return r.ok
    ? { tone: 'success', text: translate('models.testOk', { count: r.models }) }
    : { tone: 'danger', text: describeProviderError(r.error) };
}

function ProviderEditor({
  provider,
  onSaved,
  onCancel,
}: {
  provider?: ProviderRecord;
  onSaved: (rec: ProviderRecord, pickModels: boolean) => void;
  onCancel: () => void;
}): ReactElement {
  const [name, setName] = useState(provider?.name ?? '');
  const [protocol, setProtocol] = useState<Protocol>(provider?.protocol ?? 'openai');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [baseURL, setBaseURL] = useState(provider?.baseURL ?? '');
  const [openaiApi, setOpenaiApi] = useState<'chat' | 'responses'>(provider?.openaiApi ?? 'chat');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // 用户手动选过协议后，不再被 key 前缀猜测覆盖
  const protocolTouched = useRef(Boolean(provider));
  const nameTouched = useRef(Boolean(provider));
  const t = useT();

  useEffect(() => {
    const key = apiKey.trim();
    if (!key || protocolTouched.current) return;
    let alive = true;
    const timer = setTimeout(() => {
      void api.providers.guessProtocol(key).then((p) => {
        if (!alive || !p || protocolTouched.current) return;
        setProtocol(p);
        if (!nameTouched.current) setName(protocolDefaultName(p));
      });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [apiKey]);

  const isMock = protocol === 'mock';
  const protocolOptions: SelectOption<Protocol>[] = isMock
    ? [...baseProtocolOptions(), { value: 'mock', label: protocolLabel('mock') }]
    : baseProtocolOptions();

  const input = (): ProviderInput => ({
    id: provider?.id,
    name: name.trim() || protocolDefaultName(protocol),
    protocol,
    baseURL: baseURL.trim() || undefined,
    openaiApi: protocol === 'openai' ? openaiApi : undefined,
    extraHeaders: provider?.extraHeaders,
    enabled: provider?.enabled ?? true,
    // 留空表示保持原 key；传空串会被主进程当作「清除 key」
    apiKey: apiKey.trim() || undefined,
  });

  const dirty =
    !provider ||
    apiKey.trim() !== '' ||
    name.trim() !== provider.name ||
    protocol !== provider.protocol ||
    (baseURL.trim() || undefined) !== (provider.baseURL || undefined) ||
    (protocol === 'openai' && openaiApi !== (provider.openaiApi ?? 'chat'));

  const needsKey = !isMock && !provider?.hasKey && !apiKey.trim();

  const test = async () => {
    if (needsKey) {
      setStatus({ tone: 'danger', text: t('models.keyRequired') });
      return;
    }
    setTesting(true);
    setStatus(null);
    try {
      if (provider && !dirty) {
        // 已保存的服务直接测试，主进程会顺带更新已添加模型的元数据
        setStatus(resultStatus(await api.providers.test(provider.id)));
        await useApp.getState().refreshProviders();
      } else {
        setStatus(resultStatus(await api.providers.testDraft(input())));
      }
    } catch (e) {
      setStatus({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!name.trim() && provider) {
      setNameError(t('models.nameRequired'));
      return;
    }
    if (needsKey) {
      setStatus({ tone: 'danger', text: t('models.keyRequired') });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const connectionChanged =
        !provider || apiKey.trim() !== '' || protocol !== provider.protocol || (baseURL.trim() || undefined) !== provider.baseURL;
      const rec = await api.providers.upsert(input());
      let result: TestResult | null = null;
      if (connectionChanged) result = await api.providers.test(rec.id);
      await useApp.getState().refreshProviders();
      await ensureDefaultModel(rec.id);
      setApiKey('');
      if (provider) {
        setStatus(result ? resultStatus(result) : { tone: 'success', text: t('common.saved') });
      } else if (result && !result.ok) {
        toast.warning(t('models.addedButFailed', { name: rec.name }), { description: describeProviderError(result.error) });
      } else {
        toast.success(t('models.added', { name: rec.name }), {
          description: result?.ok && result.models ? t('models.fetchedPick', { count: result.models }) : undefined,
        });
      }
      // 新建的服务商列表是空的：拿到清单就直接展开挑选，不让用户再找按钮
      onSaved(rec, !provider && Boolean(result?.ok && result.models));
    } catch (e) {
      setStatus({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    if (!provider) return;
    onCancel();
    deleteWithUndo(`provider:${provider.id}`, t('common.deletedName', { name: providerDisplayName(provider) }), async () => {
      try {
        await api.providers.delete(provider.id);
      } catch (e) {
        toast.error(t('common.deleteFailed'), { description: errorMessage(e) });
      }
      await useApp.getState().refreshProviders();
    });
  };

  const idp = provider?.id ?? 'new';

  return (
    <form
      className="flex flex-col gap-4 px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {!isMock ? (
        <Field
          label="API Key"
          htmlFor={`${idp}-key`}
          hint={provider ? t('models.keyKeepHint') : t('models.keyNewHint')}
        >
          <Input
            id={`${idp}-key`}
            type={showKey ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            autoFocus={!provider}
            placeholder={provider?.hasKey ? t('models.keySaved', { hint: provider.keyHint ?? '' }) : 'sk-…'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            trailing={
              <IconButton
                size="xs"
                label={showKey ? t('common.hide') : t('common.show')}
                icon={showKey ? <EyeOff /> : <Eye />}
                onClick={() => setShowKey(!showKey)}
              />
            }
          />
        </Field>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('models.name')} htmlFor={`${idp}-name`} error={nameError}>
          <Input
            id={`${idp}-name`}
            value={name}
            maxLength={100}
            placeholder={protocolDefaultName(protocol)}
            invalid={Boolean(nameError)}
            onChange={(e) => {
              nameTouched.current = true;
              setNameError(null);
              setName(e.target.value);
            }}
          />
        </Field>
        <Field label={t('models.protocol')} htmlFor={`${idp}-protocol`}>
          <Select<Protocol>
            id={`${idp}-protocol`}
            aria-label={t('models.protocol')}
            className="w-full"
            options={protocolOptions}
            value={protocol}
            disabled={isMock}
            onValueChange={(p) => {
              protocolTouched.current = true;
              setProtocol(p);
              if (!nameTouched.current) setName(protocolDefaultName(p));
            }}
          />
        </Field>
      </div>

      {protocol === 'openai' ? (
        <Field label={t('models.apiType')} hint={t('models.apiType.hint')}>
          <SegmentedControl<'chat' | 'responses'>
            aria-label={t('models.apiType')}
            className="w-72"
            value={openaiApi}
            onValueChange={setOpenaiApi}
            options={[
              { value: 'chat', label: 'Chat Completions' },
              { value: 'responses', label: 'Responses' },
            ]}
          />
        </Field>
      ) : null}

      {!isMock ? (
        <Disclosure label={t('common.advanced')} defaultOpen={Boolean(provider?.baseURL)}>
          <Field label="Base URL" htmlFor={`${idp}-base`} hint={t('models.baseUrlHint')}>
            <Input
              id={`${idp}-base`}
              className="font-mono"
              spellCheck={false}
              placeholder="https://api.example.com/v1"
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
            />
          </Field>
        </Disclosure>
      ) : null}

      {status ? <InlineStatus tone={status.tone}>{status.text}</InlineStatus> : null}

      <div className="flex items-center gap-2">
        {provider ? (
          <Button variant="ghost" icon={<Trash2 />} className="text-danger hover:text-danger" onClick={remove}>
            {t('models.delete')}
          </Button>
        ) : null}
        <div className="flex-1" />
        {!provider ? (
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
        <Button onClick={() => void test()} loading={testing} disabled={saving}>
          {t('models.test')}
        </Button>
        <Button type="submit" variant="primary" loading={saving} disabled={testing || (Boolean(provider) && !dirty)}>
          {provider ? t('common.save') : t('common.add')}
        </Button>
      </div>
    </form>
  );
}

/** 还没有默认模型时，用刚配好的服务的第一个模型兜底，让用户保存后就能直接对话 */
async function ensureDefaultModel(providerId: string): Promise<void> {
  const { settings, models, updateSettings } = useApp.getState();
  if (settings.defaultProviderId && settings.defaultModel) return;
  const first = models.find((m) => m.providerId === providerId);
  if (first) await updateSettings({ defaultProviderId: providerId, defaultModel: first.id });
}

function ModelList({
  provider,
  pickModels,
  onPickShown,
}: {
  provider: ProviderRecord;
  pickModels: boolean;
  onPickShown?: () => void;
}): ReactElement {
  const allModels = useApp((s) => s.models);
  const pendingDeletes = usePendingDeletes();
  const [filter, setFilter] = useState('');
  const [newId, setNewId] = useState('');
  const [adding, setAdding] = useState(false);
  // key 变化即重新挂载面板、重新拉取清单
  const [catalog, setCatalog] = useState<{ key: number; refresh: boolean; preselect: boolean } | null>(
    pickModels ? { key: 0, refresh: false, preselect: true } : null,
  );
  const t = useT();

  useEffect(() => {
    if (pickModels) onPickShown?.();
    // 只在挂载时消费一次「新建后自动展开」的标记
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const models = useMemo(
    () => allModels.filter((m) => m.providerId === provider.id && !pendingDeletes.has(`model:${provider.id}:${m.id}`)),
    [allModels, provider.id, pendingDeletes],
  );
  const cliCapable = canUseCli(provider.protocol);
  const usesCli = (m: ModelRecord) => (m.engine ?? defaultEngine(m.id)) === 'cli';
  const q = filter.trim().toLowerCase();
  const shown = q ? models.filter((m) => m.id.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q)) : models;

  const saveOverrides = async (m: ModelRecord, overrides: ModelCapabilityOverrides | null) => {
    try {
      await api.providers.setModelCapabilities(m.providerId, m.id, overrides);
    } catch (e) {
      toast.error(t('common.actionFailed'), { description: errorMessage(e) });
    }
    await useApp.getState().refreshProviders();
  };

  // 就地切换，不弹确认：再点一次即撤销，或用「恢复自动识别」整体回退
  const toggleCap = (m: ModelRecord, key: keyof ModelCapabilityOverrides, value: boolean) => {
    useApp.setState((s) => ({
      models: s.models.map((x) =>
        x.providerId === m.providerId && x.id === m.id
          ? { ...x, capabilities: { ...x.capabilities, [key]: value }, capabilityOverrides: { ...x.capabilityOverrides, [key]: value } }
          : x,
      ),
    }));
    void saveOverrides(m, { ...m.capabilityOverrides, [key]: value });
  };

  const setEngine = async (m: ModelRecord, engine: EngineKind | null) => {
    try {
      await api.providers.setModelEngine(m.providerId, m.id, engine);
    } catch (e) {
      toast.error(t('common.actionFailed'), { description: errorMessage(e) });
    }
    await useApp.getState().refreshProviders();
  };

  const resetCaps = async (m: ModelRecord) => {
    const caps = m.capabilityOverrides ?? null;
    const engine = m.engine ?? null;
    const apply = async (c: ModelCapabilityOverrides | null, e: EngineKind | null) => {
      if (caps) await saveOverrides(m, c);
      if (engine) await setEngine(m, e);
    };
    await apply(null, null);
    toastUndo(t('models.capsReset', { name: m.displayName || m.id }), () => void apply(caps, engine));
  };

  const add = async () => {
    const id = newId.trim();
    if (!id) return;
    if (models.some((m) => m.id === id)) {
      toast.info(t('models.modelExists', { id }));
      return;
    }
    setAdding(true);
    try {
      await api.providers.addModel(provider.id, id);
      await useApp.getState().refreshProviders();
      setNewId('');
    } catch (e) {
      toast.error(t('common.addFailed'), { description: errorMessage(e) });
    } finally {
      setAdding(false);
    }
  };

  const remove = (m: ModelRecord) => {
    deleteWithUndo(`model:${provider.id}:${m.id}`, t('models.modelRemoved', { name: m.displayName || m.id }), async () => {
      try {
        await api.providers.deleteModel(provider.id, m.id);
      } catch (e) {
        toast.error(t('common.deleteFailed'), { description: errorMessage(e) });
      }
      await useApp.getState().refreshProviders();
    });
  };

  const openCatalog = () => setCatalog({ key: Date.now(), refresh: true, preselect: false });

  const onAdded = async () => {
    setCatalog(null);
    await ensureDefaultModel(provider.id);
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border bg-app/60 px-4 py-3">
      <div className="flex items-center gap-2">
        <h4 className="flex-1 text-xs font-medium text-secondary">
          {t('models.models')}
          {models.length ? <span className="ml-1.5 font-normal tabular-nums text-tertiary">{models.length}</span> : null}
        </h4>
        {models.length > 8 ? (
          <Input
            size="sm"
            className="w-40"
            aria-label={t('models.filter.label')}
            placeholder={t('models.filter')}
            leading={<Search />}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        ) : null}
        <Button size="sm" icon={<ListPlus />} onClick={openCatalog}>
          {t('models.fetchCatalog')}
        </Button>
      </div>

      {catalog ? (
        <ModelCatalogPanel
          key={catalog.key}
          provider={provider}
          refresh={catalog.refresh}
          preselectRecommended={catalog.preselect}
          onClose={() => setCatalog(null)}
          onAdded={() => void onAdded()}
        />
      ) : null}

      {models.length ? (
        <div className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface">
          {shown.map((m) => (
            <div key={m.id} className="group flex min-h-9 items-center gap-2 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 truncate text-sm text-primary" title={m.displayName || m.id}>
                    {m.displayName || m.id}
                  </span>
                  {/* 只放在提示里用户容易错过，开启后常驻 */}
                  {cliCapable && usesCli(m) && !isClaudeModel(m.id) ? (
                    <Badge title={t('models.cli.unsupportedHint')}>{t('models.cli.unsupported')}</Badge>
                  ) : null}
                </div>
                {m.displayName && m.displayName !== m.id ? (
                  <div className="truncate font-mono text-xs text-tertiary" title={m.id}>
                    {m.id}
                  </div>
                ) : null}
              </div>
              <ModelLimitsButton model={m} />
              <div className="flex shrink-0 items-center gap-1">
                {(['vision', 'thinking'] as const).map((key) => {
                  const overridden = m.capabilityOverrides?.[key] !== undefined;
                  const label = t(key === 'vision' ? 'models.cap.vision' : 'models.cap.thinking');
                  return (
                    <ToggleChip
                      key={key}
                      pressed={m.capabilities[key]}
                      marked={overridden}
                      aria-label={t('models.cap.toggle', { cap: label, name: m.displayName || m.id })}
                      title={overridden ? t('models.cap.overridden') : t('models.cap.auto')}
                      onPressedChange={(v) => toggleCap(m, key, v)}
                    >
                      {label}
                    </ToggleChip>
                  );
                })}
                {cliCapable ? (
                  <ToggleChip
                    pressed={usesCli(m)}
                    marked={m.engine !== undefined}
                    aria-label={t('models.cli.toggle', { name: m.displayName || m.id })}
                    title={t(isClaudeModel(m.id) ? 'models.cli.claudeHint' : 'models.cli.unsupportedHint')}
                    onPressedChange={(on) => void setEngine(m, on ? 'cli' : 'builtin')}
                  >
                    Claude CLI
                  </ToggleChip>
                ) : null}
                {/* 始终占位：有的模型有「工具」有的没有，条件渲染会让同一列表里的按钮左右错位 */}
                <Badge className={cn(!m.capabilities.tools && 'invisible')}>{t('models.cap.tools')}</Badge>
              </div>
              {/* 固定槽位：没有修正时隐藏但仍占位，切换识图 / 思考时删除按钮不会被挤动 */}
              <IconButton
                size="xs"
                label={t('models.capsResetAction')}
                icon={<RotateCcw />}
                className={cn(!m.capabilityOverrides && !m.engine && 'invisible')}
                disabled={!m.capabilityOverrides && !m.engine}
                onClick={() => void resetCaps(m)}
              />
              <IconButton
                size="xs"
                label={t('models.removeModel')}
                icon={<Trash2 />}
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => remove(m)}
              />
            </div>
          ))}
          {shown.length === 0 ? <p className="px-3 py-3 text-center text-xs text-tertiary">{t('models.noMatch')}</p> : null}
        </div>
      ) : (
        <p className="rounded-md bg-surface px-3 py-3 text-center text-xs text-tertiary">
          {t('models.emptyList')}
        </p>
      )}

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Input
          size="sm"
          className="flex-1 font-mono"
          aria-label={t('models.customId')}
          spellCheck={false}
          placeholder={t('models.customId.placeholder')}
          value={newId}
          onChange={(e) => setNewId(e.target.value)}
        />
        <Button type="submit" size="sm" icon={<Plus />} loading={adding} disabled={!newId.trim()}>
          {t('common.add')}
        </Button>
      </form>
    </div>
  );
}
