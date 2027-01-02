import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Button, Dialog, DialogContent, Kbd, cn, formatShortcut, parseShortcut } from '@huaye/ui';
import type { KeyCommand } from '@huaye/shared';
import { api, isMac } from '../../lib/api';
import { useApp } from '../../stores/app';
import { problemText, recordKey, resetAllBindings, resetProblem, saveBinding, type KeyProblem } from './edit-bindings';
import { shortcutRows, type ShortcutDef, type ShortcutRow } from './use-shortcuts';
import { useT, type MessageKey } from '../../i18n';

const GROUPS: Array<[ShortcutDef['group'], MessageKey]> = [
  ['general', 'shortcuts.group.general'],
  ['chat', 'shortcuts.group.chat'],
  ['view', 'command.group.view'],
];

const ROW_ATTR = 'data-key-row';
const COMMAND_ATTR = 'data-key-command';
const ACTIONS_ATTR = 'data-key-actions';

type EditableRow = ShortcutRow & { command: KeyCommand };
const editable = (row: ShortcutRow): row is EditableRow => row.command !== undefined;

/** 用默认键位认行：改了之后行还在原处，焦点和录制状态不会跑到别的行上 */
const rowId = (row: ShortcutRow): string => `${row.keys} ${row.label}`;
const rowOf = (target: EventTarget | null): string | null =>
  target instanceof Element ? (target.closest(`[${ROW_ATTR}]`)?.getAttribute(ROW_ATTR) ?? null) : null;

/** 录制随按键结束后键可能还没松开，接着来的连发会执行刚绑上的命令，或（Esc）关掉整个对话框 */
function swallowRepeats(): void {
  const stop = (): void => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKeyUp, true);
  };
  // 先松开的常常是修饰键，主键还在连发，不能算结束
  const onKeyUp = (e: KeyboardEvent): void => {
    if (!['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) stop();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!e.repeat) return stop();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);
}

interface RowProps {
  row: ShortcutRow;
  recording: boolean;
  problem?: KeyProblem;
  onRecord(): void;
  /** 清除（''）或恢复默认（null） */
  onSet(combo: '' | null): void;
}

export function ShortcutRowView({ row, recording, problem, onRecord, onSet }: RowProps): ReactElement {
  const t = useT();
  const name = t(row.label);
  if (!editable(row)) {
    return (
      <div className="flex h-9 items-center justify-between gap-3 px-3">
        <span className="min-w-0 truncate text-sm text-primary">{name}</span>
        <Kbd keys={parseShortcut(row.keys)} size="sm" className="shrink-0" />
      </div>
    );
  }
  const keys = row.current ? formatShortcut(row.current) : t('keybindings.unset');
  return (
    <div {...{ [ROW_ATTR]: rowId(row) }} className="group/row px-3">
      <div className="flex h-9 items-center gap-3">
        <span className="min-w-0 truncate text-sm text-primary">{name}</span>
        {row.custom && <span className="shrink-0 text-2xs text-tertiary">{t('keybindings.custom')}</span>}
        <button
          type="button"
          {...{ [COMMAND_ATTR]: row.command }}
          aria-label={recording ? t('keybindings.record') : t('keybindings.edit', { name, keys })}
          onClick={onRecord}
          className={cn(
            // 负边距：键帽和不能改的行对齐，边框多出来的部分伸到外面
            '-mr-1.5 ml-auto flex h-7 shrink-0 items-center rounded-md border px-1.5 text-xs transition-colors duration-fast',
            'outline-none focus-visible:ring-2 focus-visible:ring-accent',
            recording ? 'border-accent bg-accent-soft text-accent' : 'border-transparent text-tertiary group-hover/row:border-border hover:bg-muted',
          )}
        >
          {recording ? t('keybindings.record') : row.current ? <Kbd keys={parseShortcut(row.current)} size="sm" /> : keys}
        </button>
      </div>
      {recording && (
        <div className="flex min-h-6 items-center gap-2 pb-2">
          {problem ? (
            <p role="alert" className="min-w-0 flex-1 text-xs text-danger">
              {problemText(problem, t)}
            </p>
          ) : (
            <p className="min-w-0 flex-1 text-xs text-tertiary">{t('keybindings.record.cancel', { key: formatShortcut('Esc') })}</p>
          )}
          <div {...{ [ACTIONS_ATTR]: '' }} className="-mr-1.5 flex shrink-0 items-center gap-1">
            {row.current !== null && (
              <Button size="sm" variant="ghost" onClick={() => onSet('')}>
                {t('keybindings.clear')}
              </Button>
            )}
            {row.custom && (
              <Button size="sm" variant="ghost" onClick={() => onSet(null)}>
                {t('keybindings.reset')}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface Recording {
  id: string;
  command: KeyCommand;
  current: string | null;
  problem?: KeyProblem;
}

export function ShortcutTable(): ReactElement {
  const overrides = useApp((s) => s.settings.keybindings);
  const rows = useMemo(() => shortcutRows(overrides), [overrides]);
  const [recording, setRecording] = useState<Recording | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef<{ id: string; command: KeyCommand } | null>(null);
  const t = useT();

  // 录制结束后焦点回到键位上。上一个 / 下一个会话改过后两行并成一行，原来那行没了就落到同一命令的另一行
  useEffect(() => {
    const to = refocus.current;
    if (!to) return;
    refocus.current = null;
    const buttons = [...(root.current?.querySelectorAll<HTMLElement>(`[${COMMAND_ATTR}="${to.command}"]`) ?? [])];
    (buttons.find((b) => rowOf(b) === to.id) ?? buttons[0])?.focus();
  });

  const finish = (at: Recording): void => {
    refocus.current = { id: at.id, command: at.command };
    setRecording(null);
  };

  useEffect(() => {
    if (!recording) return;
    const stillHere = (r: Recording | null): Recording | null => (r?.id === recording.id ? null : r);
    const onKey = (e: KeyboardEvent): void => {
      const onAction = e.target instanceof Element && e.target.closest(`[${ACTIONS_ATTR}]`) !== null;
      const result = recordKey(e, recording, useApp.getState().settings.keybindings, { onAction });
      if (result.type === 'pass') {
        // 等浏览器移完焦点再看：还在这一行（清除、恢复默认）就接着录，离开了就取消
        if (e.key === 'Tab') setTimeout(() => rowOf(document.activeElement) !== recording.id && setRecording(stillHere));
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (result.type === 'wait') return;
      if (result.type === 'reject') return setRecording({ ...recording, problem: result.problem });
      swallowRepeats();
      if (result.type === 'save') void saveBinding(recording.command, result.combo);
      finish(recording);
    };
    // 用 click 而不是 pointerdown：按下时就收起录制的那一行，下面的行会上移，这一下就点偏了
    const onClick = (e: MouseEvent): void => {
      if (rowOf(e.target) !== recording.id) setRecording(stillHere);
    };
    // window 的捕获阶段最先收到按键：赶在对话框处理 Esc（document 捕获）和全局快捷键（window 冒泡）之前
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('click', onClick, true);
    };
  }, [recording]);

  // macOS 的菜单加速键先于页面收到按键：录制时不关掉，按 ⌘K 会直接打开命令面板，也就没法告诉用户它被谁占着
  const isRecording = recording !== null;
  useEffect(() => {
    if (!isRecording || !isMac) return;
    void api.system.ignoreMenuShortcuts(true).catch(() => undefined);
    return () => void api.system.ignoreMenuShortcuts(false).catch(() => undefined);
  }, [isRecording]);

  // 最后一行展开时会伸到可见区域下面
  useEffect(() => {
    if (!recording) return;
    const row = [...(root.current?.querySelectorAll(`[${ROW_ATTR}]`) ?? [])].find((el) => rowOf(el) === recording.id);
    row?.scrollIntoView({ block: 'nearest' });
  }, [recording]);

  return (
    <div ref={root} className="grid grid-cols-1 gap-5">
      {GROUPS.map(([g, label]) => (
        <section key={g}>
          <h3 className="mb-1.5 px-1 text-xs font-medium text-tertiary">{t(label)}</h3>
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {rows
              .filter((r) => r.group === g)
              .map((row) => {
                const id = rowId(row);
                const active = recording?.id === id ? recording : null;
                return (
                  <ShortcutRowView
                    key={id}
                    row={row}
                    recording={active !== null}
                    problem={active?.problem}
                    onRecord={() => editable(row) && !active && setRecording({ id, command: row.command, current: row.current })}
                    onSet={(combo) => {
                      if (!active) return;
                      // 默认键已经给了别的命令：恢复了就是两个命令同一个键，留在这一行说明原因
                      const problem = combo === null ? resetProblem(active.command, useApp.getState().settings.keybindings) : undefined;
                      if (problem) return setRecording({ ...active, problem });
                      void saveBinding(active.command, combo);
                      finish(active);
                    }}
                  />
                );
              })}
          </div>
        </section>
      ))}
    </div>
  );
}

/** 标题下面的一行：说明能改，有改动时给出全部恢复。放在滚动区外面，滚到哪里都看得见 */
export function ShortcutsIntro(): ReactElement {
  const overrides = useApp((s) => s.settings.keybindings);
  const changed = useMemo(() => shortcutRows(overrides).some((r) => r.custom), [overrides]);
  const t = useT();
  return (
    <span className="flex min-h-6 items-center justify-between gap-3">
      {t('keybindings.hint')}
      {changed && (
        <Button size="sm" variant="ghost" onClick={() => void resetAllBindings()}>
          {t('keybindings.resetAll')}
        </Button>
      )}
    </span>
  );
}

export function ShortcutsDialog(): ReactElement {
  const open = useApp((s) => s.shortcutsOpen);
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={(o) => useApp.getState().setShortcutsOpen(o)}>
      <DialogContent
        title={t('shortcuts.title')}
        description={<ShortcutsIntro />}
        size="md"
        onOpenAutoFocus={(e) => {
          // 多半是来查键位的：焦点停在对话框上，不落到第一行的键位按钮，免得一按回车就开始录制
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
      >
        <ShortcutTable />
      </DialogContent>
    </Dialog>
  );
}
