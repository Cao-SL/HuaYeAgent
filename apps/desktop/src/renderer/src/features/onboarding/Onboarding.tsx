import { ArrowLeft, ArrowRight, CircleCheck, Code2, Eye, EyeOff, Image as ImageIcon, MessageSquare, Presentation } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import type { Protocol, ProviderRecord } from '@huaye/shared';
import type { CatalogModel } from '../../../../shared/api';
import { Badge, Button, cn, IconButton, Input, SegmentedControl, Select } from '@huaye/ui';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { AppMark } from '../settings/AppMark';
import { describeProviderError, protocolDefaultName, protocolLabel } from '../settings/constants';
import { Disclosure, errorMessage, Field, InlineStatus } from '../settings/parts';
import { LANGUAGES, useT, type MessageKey } from '../../i18n';

type Step = 'welcome' | 'key' | 'done';
const STEPS: Step[] = ['welcome', 'key', 'done'];

/** models 是远端清单（尚未添加）；recommended 为预选项 */
type Connected = { provider: ProviderRecord; models: CatalogModel[]; recommended?: string };

/**
 * 首次启动向导（DESIGN 4.1，≤ 3 步）：欢迎 → 粘贴 API Key → 选默认模型。
 * 注意：App 在「已有服务」时就会卸载本组件，所以向导结束前不能调用 refreshProviders。
 */
export function Onboarding(): ReactElement {
  const [step, setStep] = useState<Step>('welcome');
  const [connected, setConnected] = useState<Connected | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const t = useT();

  const finishConnect = async (provider: ProviderRecord) => {
    // 刚测试过，主进程有清单缓存，这里不会再请求一次
    const c = await api.providers.catalog(provider.id);
    const models = c.ok ? c.models : [];
    setConnected({ provider, models, recommended: c.ok ? (c.recommended ?? models[0]?.id) : undefined });
    setStep('done');
  };

  const startDemo = async () => {
    setDemoLoading(true);
    setDemoError(null);
    try {
      const rec = await api.providers.upsert({ name: protocolDefaultName('mock'), protocol: 'mock', apiKey: '', enabled: true });
      await api.providers.test(rec.id);
      await finishConnect(rec);
    } catch (e) {
      setDemoError(errorMessage(e));
    } finally {
      setDemoLoading(false);
    }
  };

  const skip = () => void useApp.getState().updateSettings({ onboarded: true });

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center overflow-hidden bg-app">
      {/* 可拖拽的标题栏区域：向导盖住了整个窗口，必须保留移动窗口的能力 */}
      <div className="drag absolute inset-x-0 top-0 h-10" />
      {/* 背景的柔和主色光晕，只用 accent-soft，随强调色变化 */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -top-32 -left-24 size-96 rounded-full bg-accent-soft blur-3xl" />
        <div className="absolute -right-24 -bottom-40 size-112 rounded-full bg-accent-soft blur-3xl" />
      </div>

      <div className="relative flex w-full max-w-md flex-col items-center gap-5 px-4">
        <div className="glass w-full rounded-xl border border-border shadow-lg">
          <div key={step} className="animate-rise-in px-8 pt-8 pb-6">
            {step === 'welcome' ? (
              <Welcome onStart={() => setStep('key')} />
            ) : step === 'key' ? (
              <KeyStep onBack={() => setStep('welcome')} onConnected={finishConnect} />
            ) : connected ? (
              <DoneStep connected={connected} />
            ) : null}
          </div>
        </div>

        <StepDots step={step} />

        {step !== 'done' ? (
          <div className="flex flex-col items-center gap-2">
            <div className="flex items-center gap-4 text-sm">
              <LinkButton onClick={() => void startDemo()} disabled={demoLoading}>
                {demoLoading ? t('onboarding.demoLoading') : t('onboarding.demo')}
              </LinkButton>
              <span className="text-tertiary">·</span>
              <LinkButton onClick={skip} muted>
                {t('onboarding.skip')}
              </LinkButton>
              <span className="text-tertiary">·</span>
              {/* 首次启动按系统语言选了默认语言，这里给一个随时切回的入口；语言名用各自母语书写 */}
              {LANGUAGES.filter((l) => l.id !== t.lang).map((l) => (
                <LinkButton key={l.id} onClick={() => void useApp.getState().setLanguage(l.id)} muted>
                  {l.label}
                </LinkButton>
              ))}
            </div>
            {demoError ? <p className="text-xs text-danger">{demoError}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LinkButton({
  children,
  onClick,
  disabled,
  muted,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  muted?: boolean;
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'rounded-sm outline-none transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-progress disabled:opacity-60',
        muted ? 'text-tertiary hover:text-secondary' : 'text-accent hover:text-accent-hover',
      )}
    >
      {children}
    </button>
  );
}

function StepDots({ step }: { step: Step }): ReactElement {
  const index = STEPS.indexOf(step);
  const t = useT();
  return (
    <div className="flex items-center gap-1.5" aria-label={t('onboarding.step', { index: index + 1, total: STEPS.length })}>
      {STEPS.map((s, i) => (
        <span
          key={s}
          className={cn(
            'h-1.5 rounded-full transition-all duration-slow ease-standard',
            i === index ? 'w-5 bg-accent' : 'w-1.5 bg-border-strong',
          )}
        />
      ))}
    </div>
  );
}

const FEATURES: Array<{ icon: ReactNode; label: MessageKey }> = [
  { icon: <MessageSquare />, label: 'onboarding.feature.chat' },
  { icon: <Code2 />, label: 'onboarding.feature.agent' },
  { icon: <ImageIcon />, label: 'onboarding.feature.media' },
  { icon: <Presentation />, label: 'onboarding.feature.deck' },
];

function Welcome({ onStart }: { onStart: () => void }): ReactElement {
  const startRef = useRef<HTMLButtonElement>(null);
  const t = useT();
  useEffect(() => startRef.current?.focus(), []);
  return (
    <div className="flex flex-col items-center text-center">
      <AppMark size="xl" />
      <h1 className="mt-5 text-2xl font-semibold text-primary">{t('onboarding.welcome')}</h1>
      <p className="mt-2 text-base text-secondary">{t('onboarding.intro')}</p>
      <div className="mt-6 grid w-full grid-cols-2 gap-2">
        {FEATURES.map((f) => (
          <div
            key={f.label}
            className="flex items-center gap-2 rounded-md bg-subtle px-3 py-2 text-sm text-primary [&_svg]:size-4 [&_svg]:text-accent [&_svg]:[stroke-width:1.75]"
          >
            {f.icon}
            {t(f.label)}
          </div>
        ))}
      </div>
      <Button ref={startRef} variant="primary" className="mt-7 h-9 w-full text-base" iconRight={<ArrowRight />} onClick={onStart}>
        {t('onboarding.start')}
      </Button>
    </div>
  );
}

const MANUAL_PROTOCOLS: Array<Exclude<Protocol, 'mock'>> = ['openai', 'anthropic', 'gemini'];

function KeyStep({
  onBack,
  onConnected,
}: {
  onBack: () => void;
  onConnected: (p: ProviderRecord) => Promise<void>;
}): ReactElement {
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [guessed, setGuessed] = useState<Protocol | null>(null);
  const [manual, setManual] = useState<Protocol | null>(null);
  const [guessing, setGuessing] = useState(false);
  const [baseURL, setBaseURL] = useState('');
  const [busy, setBusy] = useState<'testing' | 'saving' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useT();

  useEffect(() => {
    const key = apiKey.trim();
    if (!key) {
      setGuessed(null);
      return;
    }
    let alive = true;
    setGuessing(true);
    const timer = setTimeout(() => {
      void api.providers
        .guessProtocol(key)
        .then((p) => alive && setGuessed(p))
        .finally(() => alive && setGuessing(false));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [apiKey]);

  const key = apiKey.trim();
  // 识别失败才让用户手选（DESIGN 4.1）；识别成功也允许改，避免中转服务被误判时卡住
  const needsChoice = key !== '' && !guessing && guessed === null;
  // 识别不了时预选 OpenAI 兼容：绝大多数第三方中转都走这个协议，用户确认即可
  const protocol: Protocol | null = manual ?? guessed ?? (needsChoice ? 'openai' : null);

  const connect = async () => {
    if (!key) {
      setError(t('onboarding.error.noKey'));
      return;
    }
    if (!protocol) {
      setError(t('onboarding.error.noProvider'));
      return;
    }
    setError(null);
    const input = {
      name: protocolDefaultName(protocol),
      protocol,
      apiKey: key,
      baseURL: baseURL.trim() || undefined,
      enabled: true,
    };
    try {
      setBusy('testing');
      const r = await api.providers.testDraft(input);
      if (!r.ok) {
        setError(describeProviderError(r.error));
        return;
      }
      setBusy('saving');
      const rec = await api.providers.upsert(input);
      // 保存后再测一次：主进程借此缓存模型清单，下一步从中选默认模型
      const r2 = await api.providers.test(rec.id);
      if (!r2.ok) {
        setError(describeProviderError(r2.error));
        return;
      }
      await onConnected(rec);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void connect();
      }}
    >
      <div>
        <h1 className="text-xl font-semibold text-primary">{t('onboarding.connect')}</h1>
        <p className="mt-1.5 text-sm text-secondary">{t('onboarding.connectIntro')}</p>
      </div>

      <Field
        label="API Key"
        htmlFor="onb-key"
        hint={
          protocol && !needsChoice ? (
            <span className="inline-flex items-center gap-1.5">
              {manual ? t('onboarding.selected') : t('onboarding.detected')}
              <Badge tone="accent">{protocolLabel(protocol)}</Badge>
            </span>
          ) : (
            t('onboarding.keyHint')
          )
        }
      >
        <Input
          id="onb-key"
          type={showKey ? 'text' : 'password'}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          placeholder="sk-…"
          value={apiKey}
          invalid={Boolean(error) && !key}
          onChange={(e) => {
            setApiKey(e.target.value);
            setError(null);
          }}
          trailing={
            <IconButton size="xs" label={showKey ? t('common.hide') : t('common.show')} icon={showKey ? <EyeOff /> : <Eye />} onClick={() => setShowKey(!showKey)} />
          }
        />
      </Field>

      {protocol && (needsChoice || manual) ? (
        <Field label={needsChoice && !manual ? t('onboarding.confirmProvider') : t('onboarding.provider')}>
          <SegmentedControl<Protocol>
            aria-label={t('onboarding.provider')}
            fullWidth
            value={protocol}
            onValueChange={(p) => {
              setManual(p);
              setError(null);
            }}
            options={MANUAL_PROTOCOLS.map((p) => ({ value: p, label: p === 'gemini' ? 'Gemini' : protocolLabel(p) }))}
          />
        </Field>
      ) : null}

      <Disclosure label={t('common.advanced')}>
        <Field label="Base URL" htmlFor="onb-base" hint={t('onboarding.baseUrlHint')}>
          <Input
            id="onb-base"
            className="font-mono"
            spellCheck={false}
            placeholder="https://api.example.com/v1"
            value={baseURL}
            onChange={(e) => setBaseURL(e.target.value)}
          />
        </Field>
        {!needsChoice && !manual && guessed ? (
          <button
            type="button"
            className="w-fit rounded-sm text-xs text-accent outline-none hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => setManual(guessed)}
          >
            {t('onboarding.wrongProvider')}
          </button>
        ) : null}
      </Disclosure>

      {error ? <InlineStatus tone="danger">{error}</InlineStatus> : null}

      <div className="flex items-center gap-2">
        <Button variant="ghost" icon={<ArrowLeft />} onClick={onBack} disabled={busy !== null}>
          {t('common.back')}
        </Button>
        <div className="flex-1" />
        <Button type="submit" variant="primary" className="h-8 px-4" loading={busy !== null} disabled={!key}>
          {busy === 'testing' ? t('onboarding.testing') : busy === 'saving' ? t('onboarding.fetchingModels') : t('onboarding.connectButton')}
        </Button>
      </div>
    </form>
  );
}

function DoneStep({ connected }: { connected: Connected }): ReactElement {
  const { provider, models } = connected;
  const [model, setModel] = useState<string | undefined>(connected.recommended);
  const [finishing, setFinishing] = useState(false);
  const startRef = useRef<HTMLButtonElement>(null);
  const t = useT();
  useEffect(() => startRef.current?.focus(), []);

  const finish = async () => {
    setFinishing(true);
    const { updateSettings, refreshProviders } = useApp.getState();
    try {
      // 只把选中的模型加进列表，不把整份清单塞进来；其余的以后在设置里按需添加
      if (model && !models.some((m) => m.id === model && m.added)) await api.providers.addModels(provider.id, [model]);
      await updateSettings({ onboarded: true, defaultProviderId: provider.id, defaultModel: model });
      // 这一步之后 App 会卸载向导，进入新对话
      await refreshProviders();
    } catch {
      setFinishing(false);
    }
  };

  return (
    <div className="flex flex-col items-center text-center">
      <div className="flex size-14 items-center justify-center rounded-full bg-success-soft text-success">
        <CircleCheck className="size-7" strokeWidth={1.75} />
      </div>
      <h1 className="mt-4 text-xl font-semibold text-primary">{t('onboarding.ready')}</h1>
      <p className="mt-1.5 text-sm text-secondary">
        {models.length
          ? t('onboarding.connectedWithModels', { name: provider.name, count: models.length })
          : t('onboarding.connected', { name: provider.name })}
      </p>

      <div className="mt-6 w-full text-left">
        {models.length ? (
          <Field label={t('settings.defaultModel')} hint={t('onboarding.defaultModelHint')}>
            <Select
              aria-label={t('settings.defaultModel')}
              className="w-full"
              options={models.map((m) => ({ value: m.id, label: m.displayName || m.id, description: m.displayName !== m.id ? m.id : undefined }))}
              value={model}
              onValueChange={setModel}
            />
          </Field>
        ) : (
          <InlineStatus tone="neutral">{t('onboarding.noModels')}</InlineStatus>
        )}
      </div>

      <Button
        ref={startRef}
        variant="primary"
        className="mt-7 h-9 w-full text-base"
        iconRight={<ArrowRight />}
        loading={finishing}
        onClick={() => void finish()}
      >
        {t('onboarding.startChat')}
      </Button>
    </div>
  );
}
