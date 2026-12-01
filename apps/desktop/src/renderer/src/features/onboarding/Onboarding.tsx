import { ArrowLeft, ArrowRight, CircleCheck, Code2, Eye, EyeOff, Image as ImageIcon, MessageSquare, Presentation } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import type { ModelRecord, Protocol, ProviderRecord } from '@huaye/shared';
import { Badge, Button, cn, IconButton, Input, SegmentedControl, Select } from '@huaye/ui';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { AppMark } from '../settings/AppMark';
import { describeProviderError, PROTOCOL_DEFAULT_NAMES, PROTOCOL_LABELS } from '../settings/constants';
import { Disclosure, errorMessage, Field, InlineStatus } from '../settings/parts';

type Step = 'welcome' | 'key' | 'done';
const STEPS: Step[] = ['welcome', 'key', 'done'];

type Connected = { provider: ProviderRecord; models: ModelRecord[] };

/**
 * 首次启动向导（DESIGN 4.1，≤ 3 步）：欢迎 → 粘贴 API Key → 选默认模型。
 * 注意：App 在「已有服务」时就会卸载本组件，所以向导结束前不能调用 refreshProviders。
 */
export function Onboarding(): ReactElement {
  const [step, setStep] = useState<Step>('welcome');
  const [connected, setConnected] = useState<Connected | null>(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const finishConnect = async (provider: ProviderRecord) => {
    const models = (await api.providers.models(provider.id)).filter((m) => m.enabled);
    setConnected({ provider, models });
    setStep('done');
  };

  const startDemo = async () => {
    setDemoLoading(true);
    setDemoError(null);
    try {
      const rec = await api.providers.upsert({ name: '演示模型', protocol: 'mock', apiKey: '', enabled: true });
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
                {demoLoading ? '正在准备演示…' : '先体验一下（演示模式）'}
              </LinkButton>
              <span className="text-tertiary">·</span>
              <LinkButton onClick={skip} muted>
                跳过
              </LinkButton>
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
  return (
    <div className="flex items-center gap-1.5" aria-label={`第 ${index + 1} 步，共 ${STEPS.length} 步`}>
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

const FEATURES: Array<{ icon: ReactNode; label: string }> = [
  { icon: <MessageSquare />, label: '多模型对话' },
  { icon: <Code2 />, label: '编程 Agent' },
  { icon: <ImageIcon />, label: '图片与视频' },
  { icon: <Presentation />, label: '一键生成 PPT' },
];

function Welcome({ onStart }: { onStart: () => void }): ReactElement {
  const startRef = useRef<HTMLButtonElement>(null);
  useEffect(() => startRef.current?.focus(), []);
  return (
    <div className="flex flex-col items-center text-center">
      <AppMark size="xl" />
      <h1 className="mt-5 text-2xl font-semibold text-primary">欢迎使用 HuaYe Agent</h1>
      <p className="mt-2 text-base text-secondary">一个桌面工作台，接入你喜欢的大模型，帮你对话、写代码、做图和做 PPT。</p>
      <div className="mt-6 grid w-full grid-cols-2 gap-2">
        {FEATURES.map((f) => (
          <div
            key={f.label}
            className="flex items-center gap-2 rounded-md bg-subtle px-3 py-2 text-sm text-primary [&_svg]:size-4 [&_svg]:text-accent [&_svg]:[stroke-width:1.75]"
          >
            {f.icon}
            {f.label}
          </div>
        ))}
      </div>
      <Button ref={startRef} variant="primary" className="mt-7 h-9 w-full text-base" iconRight={<ArrowRight />} onClick={onStart}>
        开始
      </Button>
    </div>
  );
}

const MANUAL_PROTOCOLS: Array<{ value: Exclude<Protocol, 'mock'>; label: string }> = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'gemini', label: 'Gemini' },
];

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

  useEffect(() => {
    const key = apiKey.trim();
    if (!key) {
      setGuessed(null);
      return;
    }
    let alive = true;
    setGuessing(true);
    const t = setTimeout(() => {
      void api.providers
        .guessProtocol(key)
        .then((p) => alive && setGuessed(p))
        .finally(() => alive && setGuessing(false));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [apiKey]);

  const key = apiKey.trim();
  // 识别失败才让用户手选（DESIGN 4.1）；识别成功也允许改，避免中转服务被误判时卡住
  const needsChoice = key !== '' && !guessing && guessed === null;
  // 识别不了时预选 OpenAI 兼容：绝大多数第三方中转都走这个协议，用户确认即可
  const protocol: Protocol | null = manual ?? guessed ?? (needsChoice ? 'openai' : null);

  const connect = async () => {
    if (!key) {
      setError('请粘贴 API Key');
      return;
    }
    if (!protocol) {
      setError('请选择服务商');
      return;
    }
    setError(null);
    const input = {
      name: PROTOCOL_DEFAULT_NAMES[protocol],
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
      // 保存后再测一次：主进程借此把模型列表写入数据库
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
        <h1 className="text-xl font-semibold text-primary">连接模型服务</h1>
        <p className="mt-1.5 text-sm text-secondary">粘贴任意一家的 API Key，会自动识别服务商并拉取模型列表。Key 只加密保存在本机。</p>
      </div>

      <Field
        label="API Key"
        htmlFor="onb-key"
        hint={
          protocol && !needsChoice ? (
            <span className="inline-flex items-center gap-1.5">
              {manual ? '已选择' : '已识别'}
              <Badge tone="accent">{PROTOCOL_LABELS[protocol]}</Badge>
            </span>
          ) : (
            'sk-ant- 开头为 Anthropic，AIza 开头为 Gemini，sk- 开头为 OpenAI'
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
            <IconButton size="xs" label={showKey ? '隐藏' : '显示'} icon={showKey ? <EyeOff /> : <Eye />} onClick={() => setShowKey(!showKey)} />
          }
        />
      </Field>

      {protocol && (needsChoice || manual) ? (
        <Field label={needsChoice && !manual ? '没能自动识别，请确认服务商' : '服务商'}>
          <SegmentedControl<Protocol>
            aria-label="服务商"
            fullWidth
            value={protocol}
            onValueChange={(p) => {
              setManual(p);
              setError(null);
            }}
            options={MANUAL_PROTOCOLS}
          />
        </Field>
      ) : null}

      <Disclosure label="高级">
        <Field label="Base URL" htmlFor="onb-base" hint="使用中转或兼容服务（如 DeepSeek、Ollama）时填写，留空使用官方地址">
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
            识别有误？手动选择服务商
          </button>
        ) : null}
      </Disclosure>

      {error ? <InlineStatus tone="danger">{error}</InlineStatus> : null}

      <div className="flex items-center gap-2">
        <Button variant="ghost" icon={<ArrowLeft />} onClick={onBack} disabled={busy !== null}>
          返回
        </Button>
        <div className="flex-1" />
        <Button type="submit" variant="primary" className="h-8 px-4" loading={busy !== null} disabled={!key}>
          {busy === 'testing' ? '正在测试连接…' : busy === 'saving' ? '正在获取模型…' : '连接'}
        </Button>
      </div>
    </form>
  );
}

function DoneStep({ connected }: { connected: Connected }): ReactElement {
  const { provider, models } = connected;
  const [model, setModel] = useState<string | undefined>(models[0]?.id);
  const [finishing, setFinishing] = useState(false);
  const startRef = useRef<HTMLButtonElement>(null);
  useEffect(() => startRef.current?.focus(), []);

  const finish = async () => {
    setFinishing(true);
    const { updateSettings, refreshProviders } = useApp.getState();
    try {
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
      <h1 className="mt-4 text-xl font-semibold text-primary">一切就绪</h1>
      <p className="mt-1.5 text-sm text-secondary">
        已连接「{provider.name}」
        {models.length ? `，获取到 ${models.length} 个模型` : ''}
      </p>

      <div className="mt-6 w-full text-left">
        {models.length ? (
          <Field label="默认模型" hint="随时可以在输入框底栏切换">
            <Select
              aria-label="默认模型"
              className="w-full"
              options={models.map((m) => ({ value: m.id, label: m.displayName || m.id, description: m.displayName !== m.id ? m.id : undefined }))}
              value={model}
              onValueChange={setModel}
            />
          </Field>
        ) : (
          <InlineStatus tone="neutral">没有获取到模型列表，可以稍后在「设置 › 模型服务」中手动添加模型 ID。</InlineStatus>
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
        开始对话
      </Button>
    </div>
  );
}
