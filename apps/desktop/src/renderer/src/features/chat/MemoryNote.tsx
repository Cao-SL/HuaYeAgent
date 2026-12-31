import { useEffect, useRef, type ReactElement } from 'react';
import { ChevronRight, NotebookPen, Trash2 } from 'lucide-react';
import { MEMORY_DELETE_TOOL, type MemoryNoteBlock } from '@huaye/shared';
import { Badge, Button, Spinner, cn } from '@huaye/ui';
import { useT } from '../../i18n';
import { MEMORY_TYPE_LABELS } from '../../lib/memory-labels';
import { toolId } from '../../lib/tool-call';
import { useApp } from '../../stores/app';
import { useMemory } from '../../stores/memory';
import { useExpanded } from './expanded';
import { NOTE_LABELS } from './memory-note';

/** AI 存、改、删了一条记忆：对话里单独一行，点开看当时记了什么 */
export function MemoryNote({ callId, note }: { callId: string; note: MemoryNoteBlock }): ReactElement {
  const t = useT();
  const [open, toggle] = useExpanded(callId);
  const button = useRef<HTMLButtonElement>(null);
  const label = t(NOTE_LABELS[note.action], { title: note.title });

  return (
    <div className="msg-in">
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-sm text-secondary outline-none transition-colors duration-fast hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
      >
        <NoteIcon />
        <span className="min-w-0 truncate" title={label}>
          {label}
        </span>
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-tertiary opacity-0 transition-all duration-fast group-hover:opacity-100 group-focus-visible:opacity-100',
            open && 'rotate-90 opacity-100',
          )}
          strokeWidth={1.75}
        />
      </button>
      {/* 删除按钮会随记忆一起消失，焦点先还给这一行，键盘操作才接得上 */}
      {open && <NoteDetail note={note} onDelete={() => button.current?.focus()} />}
    </div>
  );
}

function NoteDetail({ note, onDelete }: { note: MemoryNoteBlock; onDelete(): void }): ReactElement {
  const t = useT();
  const { records, loadFailed, load, remove } = useMemory();
  // 点开了才需要知道它还在不在，对话里有很多条时不必都去读
  useEffect(() => {
    if (!useMemory.getState().records) void load();
  }, [load]);
  const current = records?.find((m) => m.id === note.memoryId);

  return (
    <div className="mb-1 pl-7">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-tertiary">
        <Badge>{t(MEMORY_TYPE_LABELS[note.memoryType])}</Badge>
        {t(note.scope === 'global' ? 'memory.scope.global' : 'memory.scope.project')}
      </div>
      {note.content && <p className="selectable mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-secondary">{note.content}</p>}
      <div className="mt-1 -ml-2 flex flex-wrap items-center gap-1">
        {!records && loadFailed ? (
          <>
            <span className="px-2 text-xs text-tertiary">{t('memory.loadFailed')}</span>
            <Button size="sm" variant="ghost" onClick={() => void load()}>
              {t('common.retry')}
            </Button>
          </>
        ) : records && !current ? (
          <span className="px-2 text-xs text-tertiary">{t('memory.gone')}</span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 />}
            disabled={!current}
            aria-label={t('memory.delete', { title: current?.title ?? note.title })}
            onClick={() => {
              onDelete();
              void remove(note.memoryId);
            }}
          >
            {t('common.delete')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => useApp.getState().openSettings('memory')}>
          {t('memory.viewInSettings')}
        </Button>
      </div>
    </div>
  );
}

/** 正在存或删 */
export function MemoryWorking({ name }: { name: string }): ReactElement {
  const t = useT();
  return (
    <div className="msg-in flex items-center gap-2 py-1 text-sm text-tertiary">
      <NoteIcon />
      {t(toolId(name) === MEMORY_DELETE_TOOL ? 'memory.note.deleting' : 'memory.note.saving')}
      <Spinner size="xs" />
    </div>
  );
}

function NoteIcon(): ReactElement {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-subtle text-secondary">
      <NotebookPen className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}
