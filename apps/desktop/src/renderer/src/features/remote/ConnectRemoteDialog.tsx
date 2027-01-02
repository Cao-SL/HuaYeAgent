import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement, type RefObject } from 'react';
import { Button, Dialog, DialogContent, DialogFooter, Input, SegmentedControl, Select } from '@huaye/ui';
import { useT } from '../../i18n';
import { api, isWin } from '../../lib/api';
import { useApp } from '../../stores/app';
import { focusComposer } from '../command/use-shortcuts';
import { Disclosure, Field, InlineStatus } from '../settings/parts';
import { EMPTY_CONNECT_DRAFT, checkConnect, type ConnectDraft, type ConnectField } from './connect-draft';

/** 在界面上从上到下的顺序：提交时有几处不对，焦点放到第一处 */
const FIELDS: readonly ConnectField[] = ['host', 'port', 'distro', 'path'];

interface Failure {
  message: string;
  /** ssh / wsl.exe 的原话；message 里已经有了就不再给 */
  detail?: string;
}

/** 添加 SSH 主机或 WSL 里的文件夹。先连上、确认文件夹存在才会添加 */
export function ConnectRemoteDialog(): ReactElement {
  const open = useApp((s) => s.connectRemoteOpen);
  const first = useRef<HTMLInputElement>(null);
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={(o) => useApp.getState().setConnectRemoteOpen(o)}>
      <DialogContent
        title={t('remote.connect')}
        size="md"
        onOpenAutoFocus={(e) => {
          // 默认会落在「连接方式」上，而要填的第一项是主机
          if (!first.current) return;
          e.preventDefault();
          first.current.focus();
        }}
        onCloseAutoFocus={(e) => {
          // 从菜单、命令面板打开时，原来有焦点的元素已经不在了；添加成功后也正要开始打字
          e.preventDefault();
          focusComposer();
        }}
        // 填到一半误点到外面，内容不该丢；Esc、取消和关闭按钮照常
        onInteractOutside={(e) => e.preventDefault()}
      >
        {/* 关闭后表单随内容一起卸载，下次打开是空的 */}
        <ConnectForm first={first} />
      </DialogContent>
    </Dialog>
  );
}

/** 本机的 WSL 发行版；null 表示还没查到。不是 Windows 时不查 */
function useDistros(): string[] | null {
  const [distros, setDistros] = useState<string[] | null>(null);
  useEffect(() => {
    if (!isWin) return;
    let alive = true;
    void api.remote
      .wslDistros()
      .then((list) => alive && setDistros(list))
      .catch(() => alive && setDistros([]));
    return () => {
      alive = false;
    };
  }, []);
  return distros;
}

function ConnectForm({ first }: { first: RefObject<HTMLInputElement | null> }): ReactElement {
  const t = useT();
  const uid = useId();
  const idOf = (f: ConnectField): string => `${uid}-${f}`;
  const form = useRef<HTMLFormElement>(null);
  const [edited, setDraft] = useState<ConnectDraft>(EMPTY_CONNECT_DRAFT);
  const [touched, setTouched] = useState<ReadonlySet<ConnectField>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const distros = useDistros();

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // 没选过时就是第一个：多数人只装了一个发行版
  const draft: ConnectDraft = { ...edited, distro: edited.distro || (distros?.[0] ?? '') };
  const checked = checkConnect(draft);
  const problems = 'errors' in checked ? checked.errors : {};
  const noDistro = draft.kind === 'wsl' && !distros?.length;

  const patch = (p: Partial<ConnectDraft>): void => {
    setDraft((d) => ({ ...d, ...p }));
    setFailure(null);
  };
  /** 离开输入框或提交之后才标红，免得刚打第一个字就报错；没填的只在提交后提示 */
  const errorOf = (f: ConnectField): string | undefined => {
    const key = problems[f];
    return key && (submitted || (touched.has(f) && draft[f].trim() !== '')) ? t(key) : undefined;
  };
  const focusField = (f: ConnectField): void => form.current?.querySelector<HTMLElement>(`#${CSS.escape(idOf(f))}`)?.focus();

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (connecting || noDistro) return;
    setSubmitted(true);
    if ('errors' in checked) {
      const bad = FIELDS.find((f) => checked.errors[f]);
      if (bad) focusField(bad);
      return;
    }
    setFailure(null);
    setConnecting(true);
    const failed = (next: Failure, field: ConnectField): void => {
      if (!alive.current) return;
      setConnecting(false);
      setFailure(next);
      // 连接期间输入框是禁用的，焦点已经丢了；等它恢复可用再放回最可能要改的那一项
      requestAnimationFrame(() => focusField(field));
    };
    const main: ConnectField = draft.kind === 'ssh' ? 'host' : 'path';
    try {
      const r = await api.remote.addProject(checked.input);
      if (!r.ok) {
        const { message, detail, problem } = r;
        return failed({ message, detail: detail.trim() && !message.includes(detail.trim()) ? detail.trim() : undefined }, problem === 'no-folder' || problem === 'not-folder' ? 'path' : main);
      }
      await useApp.getState().refreshProjects();
      // 等待期间关掉了对话框：项目已经添加，但不把用户从正在看的会话里拉走
      if (!alive.current) return;
      useApp.getState().newConversation(r.project.id);
      useApp.getState().setConnectRemoteOpen(false);
    } catch (err) {
      failed({ message: err instanceof Error ? err.message : String(err) }, main);
    }
  };

  const input = (f: Exclude<ConnectField, 'distro'>) => ({
    id: idOf(f),
    value: draft[f],
    invalid: !!errorOf(f),
    disabled: connecting,
    autoComplete: 'off',
    spellCheck: false,
    onChange: (e: { target: { value: string } }) => patch({ [f]: e.target.value }),
    onBlur: () => setTouched((s) => new Set(s).add(f)),
  });

  return (
    <form ref={form} noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      {isWin && (
        <SegmentedControl
          aria-label={t('remote.kind')}
          fullWidth
          value={draft.kind}
          disabled={connecting}
          onValueChange={(kind) => {
            patch({ kind });
            setSubmitted(false);
          }}
          options={[
            { value: 'ssh', label: 'SSH' },
            { value: 'wsl', label: 'WSL' },
          ]}
        />
      )}

      {draft.kind === 'ssh' ? (
        <div className="flex items-start gap-3">
          <Field label={t('remote.host')} htmlFor={idOf('host')} hint={t('remote.host.hint')} error={errorOf('host')} className="min-w-0 flex-1">
            <Input ref={first} {...input('host')} maxLength={255} placeholder="user@host" aria-describedby={`${idOf('host')}-message`} />
          </Field>
          <Field label={t('remote.port')} htmlFor={idOf('port')} error={errorOf('port')} className="w-32 shrink-0">
            <Input
              {...input('port')}
              inputMode="numeric"
              maxLength={5}
              placeholder={t('remote.port.placeholder')}
              aria-describedby={errorOf('port') ? `${idOf('port')}-message` : undefined}
            />
          </Field>
        </div>
      ) : (
        <Field label={t('remote.distro')} htmlFor={idOf('distro')} error={distros?.length === 0 ? t('remote.distro.none') : errorOf('distro')}>
          <Select
            id={idOf('distro')}
            className="w-full"
            value={draft.distro}
            disabled={connecting || noDistro}
            placeholder={t(distros === null ? 'remote.distro.loading' : 'remote.distro.none')}
            onValueChange={(distro) => patch({ distro })}
            options={(distros ?? []).map((d) => ({ value: d, label: d }))}
          />
        </Field>
      )}

      <Field label={t('remote.folder')} htmlFor={idOf('path')} hint={t('remote.folder.hint')} error={errorOf('path')}>
        <Input {...input('path')} maxLength={4096} aria-describedby={`${idOf('path')}-message`} />
      </Field>

      <p className="text-xs leading-relaxed text-secondary">{t(draft.kind === 'ssh' ? 'remote.note.ssh' : 'remote.note.wsl')}</p>

      {connecting && <InlineStatus tone="neutral">{t('remote.connect.waiting')}</InlineStatus>}
      {failure && (
        <div role="alert" className="flex flex-col gap-2">
          <InlineStatus tone="danger">{failure.message}</InlineStatus>
          {failure.detail && (
            <Disclosure label={t('remote.failure.detail')}>
              <pre className="selectable max-h-32 overflow-auto rounded-md bg-subtle px-2.5 py-1.5 font-mono text-xs break-words whitespace-pre-wrap text-secondary">
                {failure.detail}
              </pre>
            </Disclosure>
          )}
        </div>
      )}

      <DialogFooter className="mt-2!">
        <Button onClick={() => useApp.getState().setConnectRemoteOpen(false)}>{t('common.cancel')}</Button>
        <Button type="submit" variant="primary" loading={connecting} disabled={noDistro}>
          {t('remote.connect.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
