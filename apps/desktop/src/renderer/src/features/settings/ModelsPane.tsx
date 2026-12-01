import { ChevronRight, Eye, EyeOff, KeyRound, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type { ModelRecord, Protocol, ProviderRecord } from '@huaye/shared';
import { Badge, Button, cn, EmptyState, IconButton, Input, SegmentedControl, Select, Switch, toast, type SelectOption } from '@huaye/ui';
import type { ProviderInput, TestResult } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { describeProviderError, PROTOCOL_DEFAULT_NAMES, PROTOCOL_LABELS, PROTOCOL_OPTIONS } from './constants';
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
  const visible = providers.filter((p) => !pendingDeletes.has(`provider:${p.id}`));

  return (
    <SettingsPage
      title="模型服务"
      description="填入 API Key 即可使用，支持 OpenAI 兼容、Anthropic、Gemini 三种协议。"
      actions={
        <Button size="md" icon={<Plus />} onClick={() => setExpanded(NEW)} disabled={expanded === NEW}>
          添加服务
        </Button>
      }
    >
      {expanded === NEW ? (
        <ProviderCard
          expanded
          onToggle={() => setExpanded(null)}
          onSaved={(rec) => setExpanded(rec.id)}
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
        />
      ))}
      {visible.length === 0 && expanded !== NEW ? (
        <EmptyState
          icon={<KeyRound />}
          title="还没有模型服务"
          description="添加一个 API Key，就能开始对话、编程和生成内容。"
          action={
            <Button variant="primary" icon={<Plus />} onClick={() => setExpanded(NEW)}>
              添加服务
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
}: {
  provider?: ProviderRecord;
  expanded: boolean;
  onToggle: () => void;
  onSaved: (rec: ProviderRecord) => void;
  onCancel: () => void;
}): ReactElement {
  const models = useApp((s) => s.models);
  const count = provider ? models.filter((m) => m.providerId === provider.id).length : 0;
  const enabledCount = provider ? models.filter((m) => m.providerId === provider.id && m.enabled).length : 0;

  const toggleEnabled = async (enabled: boolean) => {
    if (!provider) return;
    try {
      await api.providers.upsert(providerPayload(provider, { enabled }));
      await useApp.getState().refreshProviders();
    } catch (e) {
      toast.error('操作失败', { description: errorMessage(e) });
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
          <span className="truncate text-sm font-medium text-primary" title={provider?.name}>
            {provider ? provider.name : '新的模型服务'}
          </span>
          {provider ? (
            <>
              <Badge tone="neutral">{PROTOCOL_LABELS[provider.protocol]}</Badge>
              {provider.protocol === 'mock' ? null : provider.hasKey ? (
                <span className="shrink-0 font-mono text-xs text-tertiary">••••{provider.keyHint ?? ''}</span>
              ) : (
                <Badge tone="warning">未填写 Key</Badge>
              )}
              <span className="ml-auto shrink-0 pl-2 text-xs text-tertiary">
                {count ? `${enabledCount}/${count} 个模型` : '暂无模型'}
              </span>
            </>
          ) : null}
        </button>
        {provider ? (
          <Switch
            aria-label={`启用 ${provider.name}`}
            checked={provider.enabled}
            onCheckedChange={(v) => void toggleEnabled(v)}
          />
        ) : null}
      </div>
      {expanded ? (
        <div className="animate-rise-in border-t border-border">
          <ProviderEditor provider={provider} onSaved={onSaved} onCancel={onCancel} />
          {provider ? <ModelList provider={provider} /> : null}
        </div>
      ) : null}
    </div>
  );
}

type Status = { tone: 'success' | 'danger' | 'neutral'; text: string } | null;

function resultStatus(r: TestResult): Status {
  return r.ok
    ? { tone: 'success', text: `连接成功，获取到 ${r.models} 个模型` }
    : { tone: 'danger', text: describeProviderError(r.error) };
}

function ProviderEditor({
  provider,
  onSaved,
  onCancel,
}: {
  provider?: ProviderRecord;
  onSaved: (rec: ProviderRecord) => void;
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

  useEffect(() => {
    const key = apiKey.trim();
    if (!key || protocolTouched.current) return;
    let alive = true;
    const t = setTimeout(() => {
      void api.providers.guessProtocol(key).then((p) => {
        if (!alive || !p || protocolTouched.current) return;
        setProtocol(p);
        if (!nameTouched.current) setName(PROTOCOL_DEFAULT_NAMES[p]);
      });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [apiKey]);

  const isMock = protocol === 'mock';
  const protocolOptions: SelectOption<Protocol>[] = isMock
    ? [...PROTOCOL_OPTIONS, { value: 'mock', label: PROTOCOL_LABELS.mock }]
    : PROTOCOL_OPTIONS;

  const input = (): ProviderInput => ({
    id: provider?.id,
    name: name.trim() || PROTOCOL_DEFAULT_NAMES[protocol],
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
      setStatus({ tone: 'danger', text: '请先填写 API Key' });
      return;
    }
    setTesting(true);
    setStatus(null);
    try {
      if (provider && !dirty) {
        // 已保存的服务直接测试，主进程会顺带刷新模型列表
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
      setNameError('请填写名称');
      return;
    }
    if (needsKey) {
      setStatus({ tone: 'danger', text: '请先填写 API Key' });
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
        setStatus(result ? resultStatus(result) : { tone: 'success', text: '已保存' });
      } else if (result && !result.ok) {
        toast.warning(`已添加「${rec.name}」，但连接失败`, { description: describeProviderError(result.error) });
      } else {
        toast.success(`已添加「${rec.name}」`, { description: result?.ok ? `获取到 ${result.models} 个模型` : undefined });
      }
      onSaved(rec);
    } catch (e) {
      setStatus({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    if (!provider) return;
    onCancel();
    deleteWithUndo(`provider:${provider.id}`, `已删除「${provider.name}」`, async () => {
      try {
        await api.providers.delete(provider.id);
      } catch (e) {
        toast.error('删除失败', { description: errorMessage(e) });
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
          hint={provider ? '留空则保持原 Key 不变' : '粘贴后自动识别服务商；Key 加密保存在本机'}
        >
          <Input
            id={`${idp}-key`}
            type={showKey ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            autoFocus={!provider}
            placeholder={provider?.hasKey ? `已保存 ••••${provider.keyHint ?? ''}` : 'sk-…'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            trailing={
              <IconButton
                size="xs"
                label={showKey ? '隐藏' : '显示'}
                icon={showKey ? <EyeOff /> : <Eye />}
                onClick={() => setShowKey(!showKey)}
              />
            }
          />
        </Field>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Field label="名称" htmlFor={`${idp}-name`} error={nameError}>
          <Input
            id={`${idp}-name`}
            value={name}
            maxLength={100}
            placeholder={PROTOCOL_DEFAULT_NAMES[protocol]}
            invalid={Boolean(nameError)}
            onChange={(e) => {
              nameTouched.current = true;
              setNameError(null);
              setName(e.target.value);
            }}
          />
        </Field>
        <Field label="协议" htmlFor={`${idp}-protocol`}>
          <Select<Protocol>
            id={`${idp}-protocol`}
            aria-label="协议"
            className="w-full"
            options={protocolOptions}
            value={protocol}
            disabled={isMock}
            onValueChange={(p) => {
              protocolTouched.current = true;
              setProtocol(p);
              if (!nameTouched.current) setName(PROTOCOL_DEFAULT_NAMES[p]);
            }}
          />
        </Field>
      </div>

      {protocol === 'openai' ? (
        <Field label="接口类型" hint="Chat Completions 兼容性最好；Responses 支持 OpenAI 官方的新特性">
          <SegmentedControl<'chat' | 'responses'>
            aria-label="接口类型"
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
        <Disclosure label="高级" defaultOpen={Boolean(provider?.baseURL)}>
          <Field
            label="Base URL"
            htmlFor={`${idp}-base`}
            hint="留空使用官方地址；使用中转或兼容服务（如 DeepSeek、Ollama）时填写其地址"
          >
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
            删除服务
          </Button>
        ) : null}
        <div className="flex-1" />
        {!provider ? (
          <Button variant="ghost" onClick={onCancel}>
            取消
          </Button>
        ) : null}
        <Button onClick={() => void test()} loading={testing} disabled={saving}>
          测试连接
        </Button>
        <Button type="submit" variant="primary" loading={saving} disabled={testing || (Boolean(provider) && !dirty)}>
          {provider ? '保存' : '添加'}
        </Button>
      </div>
    </form>
  );
}

/** 还没有默认模型时，用刚配好的服务的第一个模型兜底，让用户保存后就能直接对话 */
async function ensureDefaultModel(providerId: string): Promise<void> {
  const { settings, models, updateSettings } = useApp.getState();
  if (settings.defaultProviderId && settings.defaultModel) return;
  const first = models.find((m) => m.providerId === providerId && m.enabled);
  if (first) await updateSettings({ defaultProviderId: providerId, defaultModel: first.id });
}

function ModelList({ provider }: { provider: ProviderRecord }): ReactElement {
  const allModels = useApp((s) => s.models);
  const pendingDeletes = usePendingDeletes();
  const [filter, setFilter] = useState('');
  const [newId, setNewId] = useState('');
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const models = useMemo(
    () => allModels.filter((m) => m.providerId === provider.id && !pendingDeletes.has(`model:${provider.id}:${m.id}`)),
    [allModels, provider.id, pendingDeletes],
  );
  const q = filter.trim().toLowerCase();
  const shown = q ? models.filter((m) => m.id.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q)) : models;

  const setEnabled = async (m: ModelRecord, enabled: boolean) => {
    // 乐观更新：开关要即时响应，失败再以服务端为准
    useApp.setState((s) => ({
      models: s.models.map((x) => (x.providerId === m.providerId && x.id === m.id ? { ...x, enabled } : x)),
    }));
    try {
      await api.providers.setModelEnabled(m.providerId, m.id, enabled);
    } catch (e) {
      toast.error('操作失败', { description: errorMessage(e) });
    }
    await useApp.getState().refreshProviders();
  };

  const add = async () => {
    const id = newId.trim();
    if (!id) return;
    if (models.some((m) => m.id === id)) {
      toast.info(`模型「${id}」已在列表中`);
      return;
    }
    setAdding(true);
    try {
      await api.providers.addModel(provider.id, id);
      await useApp.getState().refreshProviders();
      setNewId('');
    } catch (e) {
      toast.error('添加失败', { description: errorMessage(e) });
    } finally {
      setAdding(false);
    }
  };

  const remove = (m: ModelRecord) => {
    deleteWithUndo(`model:${provider.id}:${m.id}`, `已移除模型「${m.displayName || m.id}」`, async () => {
      try {
        await api.providers.deleteModel(provider.id, m.id);
      } catch (e) {
        toast.error('删除失败', { description: errorMessage(e) });
      }
      await useApp.getState().refreshProviders();
    });
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await api.providers.test(provider.id);
      if (r.ok) toast.success(`已刷新，获取到 ${r.models} 个模型`);
      else toast.error('刷新失败', { description: describeProviderError(r.error) });
      await useApp.getState().refreshProviders();
    } catch (e) {
      toast.error('刷新失败', { description: errorMessage(e) });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border bg-app/60 px-4 py-3">
      <div className="flex items-center gap-2">
        <h4 className="flex-1 text-xs font-medium text-secondary">
          模型
          {models.length ? (
            <span className="ml-1.5 font-normal text-tertiary">
              {models.filter((m) => m.enabled).length}/{models.length} 已启用
            </span>
          ) : null}
        </h4>
        {models.length > 8 ? (
          <Input
            size="sm"
            className="w-40"
            aria-label="筛选模型"
            placeholder="筛选"
            leading={<Search />}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        ) : null}
        <IconButton size="sm" label="重新获取模型列表" icon={<RefreshCw />} loading={refreshing} onClick={() => void refresh()} />
      </div>

      {models.length ? (
        <div className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface">
          {shown.map((m) => (
            <div key={m.id} className="group flex min-h-9 items-center gap-2 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-primary" title={m.displayName || m.id}>
                  {m.displayName || m.id}
                </div>
                {m.displayName && m.displayName !== m.id ? (
                  <div className="truncate font-mono text-xs text-tertiary" title={m.id}>
                    {m.id}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {m.capabilities.vision ? <Badge>识图</Badge> : null}
                {m.capabilities.tools ? <Badge>工具</Badge> : null}
                {m.capabilities.thinking ? <Badge>思考</Badge> : null}
              </div>
              <IconButton
                size="xs"
                label="移除模型"
                icon={<Trash2 />}
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => remove(m)}
              />
              <Switch
                size="sm"
                aria-label={`启用 ${m.displayName || m.id}`}
                checked={m.enabled}
                onCheckedChange={(v) => void setEnabled(m, v)}
              />
            </div>
          ))}
          {shown.length === 0 ? <p className="px-3 py-3 text-center text-xs text-tertiary">没有匹配的模型</p> : null}
        </div>
      ) : (
        <p className="rounded-md bg-surface px-3 py-3 text-center text-xs text-tertiary">
          暂无模型。点击右上角刷新，或在下方手动添加模型 ID。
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
          aria-label="自定义模型 ID"
          spellCheck={false}
          placeholder="添加自定义模型 ID，例如 deepseek-chat"
          value={newId}
          onChange={(e) => setNewId(e.target.value)}
        />
        <Button type="submit" size="sm" icon={<Plus />} loading={adding} disabled={!newId.trim()}>
          添加
        </Button>
      </form>
    </div>
  );
}
