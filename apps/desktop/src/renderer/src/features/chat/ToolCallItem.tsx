import { useState, type ReactElement } from 'react';
import { Check, ChevronRight, ExternalLink, X } from 'lucide-react';
import { CodeBlock, DiffView, Markdown, Spinner, cn } from '@huaye/ui';
import type { ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import { formatDuration } from '../../lib/format';
import { useApp } from '../../stores/app';
import { asInput, toolMeta } from './tool-meta';
import { DisplayBlocks } from './DisplayBlocks';
import { useT } from '../../i18n';

export type ToolStatus = 'pending' | 'running' | 'done' | 'error' | 'waiting';

interface Props {
  call: ToolCallBlock;
  result?: ToolResultBlock;
  status: ToolStatus;
  progress?: string;
  durationMs?: number;
}

function resultText(r: ToolResultBlock | undefined): string {
  if (!r) return '';
  return r.content
    .filter((b) => b.type === 'text')
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('\n');
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function Detail({ call, result, progress }: Pick<Props, 'call' | 'result' | 'progress'>): ReactElement {
  const input = asInput(call.input);
  const text = resultText(result);
  const t = useT();
  const path = str(input.path);
  const openFile = path
    ? () => useApp.getState().openPanel('files', { filePath: path })
    : undefined;

  let body: ReactElement;
  switch (call.name) {
    case 'edit_file':
      body = (
        <DiffView
          original={str(input.old_string)}
          modified={str(input.new_string)}
          language={path}
          className="max-h-80 overflow-auto rounded-md border border-border"
        />
      );
      break;
    case 'write_file':
      body = <CodeBlock code={str(input.content)} lang={path.split('.').pop()} collapseAfter={16} />;
      break;
    case 'shell':
      body = <CodeBlock code={`$ ${str(input.command)}\n${text || progress || ''}`} lang="shell" collapseAfter={20} />;
      break;
    case 'apply_patch':
      body = <CodeBlock code={str(input.patch)} lang="diff" collapseAfter={24} />;
      break;
    case 'task':
      body = (
        <div className="space-y-2">
          <div className="rounded-md bg-subtle px-3 py-2 text-xs whitespace-pre-wrap text-secondary">{str(input.prompt)}</div>
          {text ? (
            <div className="rounded-md border border-border px-3 py-2 text-sm">
              <Markdown content={text} />
            </div>
          ) : (
            progress && <div className="font-mono text-xs text-tertiary">{progress}</div>
          )}
        </div>
      );
      break;
    case 'todo_write':
    case 'tool_search':
    case 'skill':
      // 这几个是 harness 内部动作，结果对用户没有阅读价值，展开只看参数
      body = <CodeBlock code={JSON.stringify(call.input, null, 2)} lang="json" collapseAfter={12} />;
      break;
    default:
      body = (
        <div className="space-y-2">
          <CodeBlock code={JSON.stringify(call.input, null, 2)} lang="json" collapseAfter={12} />
          {(text || progress) && <CodeBlock code={text || progress || ''} lang="text" collapseAfter={16} />}
        </div>
      );
  }

  return (
    <div className="selectable mt-1.5 mb-1 space-y-2 pl-6">
      {body}
      {call.name !== 'shell' && call.name !== 'read_file' && result?.isError && text && (
        <div className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{text}</div>
      )}
      {openFile && (
        <button type="button" onClick={openFile} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
          <ExternalLink className="size-3" strokeWidth={1.75} />
          {t('tool.openInEditor')}
        </button>
      )}
    </div>
  );
}

/** 紧凑的单行工具调用条目（DESIGN 4.3），点击展开参数与结果 */
export function ToolCallItem({ call, result, status, progress, durationMs }: Props): ReactElement {
  const [open, setOpen] = useState(false);
  // toolMeta 内部用模块级 t()，这里订阅语言让切换后重新计算
  const t = useT();
  const meta = toolMeta(call.name);
  const input = asInput(call.input);
  const active = status === 'running' || status === 'pending' || status === 'waiting';
  const verb = active ? meta.verb[0] : meta.verb[1];
  const target = meta.target(input);
  const lastLine = progress?.trim().split('\n').pop();

  return (
    <div className="msg-in">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-sm text-secondary transition-colors hover:text-primary"
      >
        <span
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded-md',
            status === 'error' ? 'bg-danger-soft text-danger' : 'bg-subtle text-secondary group-hover:text-primary',
          )}
        >
          {meta.icon}
        </span>
        <span className="shrink-0">{verb}</span>
        {target && <span className="min-w-0 truncate font-mono text-xs text-tertiary group-hover:text-secondary">{target}</span>}
        <span className="ml-1 flex shrink-0 items-center gap-1 text-xs text-tertiary">
          {status === 'running' && <Spinner size="xs" />}
          {status === 'waiting' && <span className="text-warning">{t('tool.waiting')}</span>}
          {status === 'done' && <Check className="size-3 text-success" strokeWidth={2} />}
          {status === 'error' && <X className="size-3 text-danger" strokeWidth={2} />}
          {durationMs !== undefined && !active && formatDuration(durationMs)}
        </span>
        <ChevronRight
          className={cn('size-3.5 shrink-0 text-tertiary opacity-0 transition-all duration-fast group-hover:opacity-100', open && 'rotate-90 opacity-100')}
          strokeWidth={1.75}
        />
      </button>
      {status === 'running' && lastLine && !open && (
        <div className="truncate pl-7 font-mono text-xs text-tertiary">{lastLine}</div>
      )}
      {open && <Detail call={call} result={result} progress={progress} />}
      {result?.display && result.display.length > 0 && <DisplayBlocks blocks={result.display} />}
    </div>
  );
}
