import type { ReactElement } from 'react';
import { Check, ChevronRight, ExternalLink, ShieldCheck, ShieldX, X } from 'lucide-react';
import { Badge, CodeBlock, DiffView, Markdown, Spinner, Tooltip, cn } from '@huaye/ui';
import { COMPUTER_ACCESS_TOOL, COMPUTER_ACTION_TOOL, COMPUTER_SCREENSHOT_TOOL, type HookNote, type ToolCallBlock, type ToolResultBlock } from '@huaye/shared';
import { formatDuration } from '../../lib/format';
import { panelFilePath } from '../../lib/project-place';
import { useApp, useCurrentProject } from '../../stores/app';
import type { CallReview } from '../../stores/call-reviews';
import { asInput, documentSource, editSegments, str, toolId, toolPath } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';
import { toolMeta } from './tool-meta';
import { DisplayBlocks } from './DisplayBlocks';
import { HookMarks, HookOutputs } from './HookNotes';
import { hookHeadline } from './tool-status';
import { useExpanded } from './expanded';
import { useT } from '../../i18n';

interface Props {
  call: ToolCallBlock;
  result?: ToolResultBlock;
  status: ToolStatus;
  /** 自动模式的审核状态 */
  review?: CallReview;
  /** 工具调用前后钩子的结果 */
  hooks?: readonly HookNote[];
  progress?: string;
  durationMs?: number;
  /** 产物由外层统一显示 */
  hideDisplay?: boolean;
}

function resultText(r: ToolResultBlock | undefined): string {
  if (!r) return '';
  return r.content
    .filter((b) => b.type === 'text')
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('\n');
}

function Detail({ call, result, progress, hooks, blocked }: Pick<Props, 'call' | 'result' | 'progress'> & { hooks: readonly HookNote[]; blocked: boolean }): ReactElement {
  const input = asInput(call.input);
  const text = resultText(result);
  const t = useT();
  const id = toolId(call.name);
  // 钩子拦下时，结果里就是同一段输出
  const hookBlocked = hooks.some((n) => n.outcome === 'blocked');
  const path = toolPath(input);
  const project = useCurrentProject();
  const filePath = path ? panelFilePath(project, path) : undefined;
  const openFile = filePath
    ? () => useApp.getState().openPanel('files', { filePath })
    : undefined;

  let body: ReactElement;
  switch (id) {
    case 'edit_file':
    case 'multi_edit':
      body = (
        <div className="space-y-2">
          {editSegments(call).map((s, i) => (
            <DiffView
              key={i}
              original={s.before}
              modified={s.after}
              language={path}
              className="max-h-80 overflow-auto rounded-md border border-border"
            />
          ))}
        </div>
      );
      break;
    case 'write_file':
      body = <CodeBlock code={str(input.content)} lang={path.split('.').pop()} collapseAfter={16} />;
      break;
    case 'write_document': {
      const source = documentSource(input);
      body = source ? <CodeBlock {...source} collapseAfter={16} /> : <CodeBlock code={JSON.stringify(call.input, null, 2)} lang="json" collapseAfter={12} />;
      break;
    }
    case 'shell':
    case 'shell_background':
      body = <CodeBlock code={`$ ${str(input.command)}\n${text || progress || ''}`} lang="shell" collapseAfter={20} />;
      break;
    case 'apply_patch':
      body = <CodeBlock code={str(input.patch)} lang="diff" collapseAfter={24} />;
      break;
    case 'task':
      body = (
        <div className="space-y-2">
          <div className="rounded-md bg-subtle px-3 py-2 text-xs break-words whitespace-pre-wrap text-secondary">{str(input.prompt)}</div>
          {text ? (
            <div className="rounded-md border border-border px-3 py-2 text-sm">
              <Markdown content={text} />
            </div>
          ) : (
            progress && <div className="font-mono text-xs break-words text-tertiary">{progress}</div>
          )}
        </div>
      );
      break;
    case 'todo_write':
    case 'tool_search':
    case 'skill':
    case 'orchestrate':
      // 前三个是 harness 内部动作，结果对用户没有阅读价值；编排的结论在下面的进度块里逐个看。展开都只看参数
      body = <CodeBlock code={JSON.stringify(call.input, null, 2)} lang="json" collapseAfter={12} />;
      break;
    case COMPUTER_ACCESS_TOOL:
    case COMPUTER_SCREENSHOT_TOOL:
    case COMPUTER_ACTION_TOOL: {
      // 要看哪个程序已经写在这一行上，不再列参数；出错的原因在下面显示
      const reason = str(input.reason);
      // 这一行上的文字会截断，输入的内容在这里给全
      const typed = input.action === 'type' ? str(input.text) : '';
      const output = result?.isError ? '' : text || progress;
      // AI 看到了什么，用户也要能看到：截到的画面在这里原样显示
      const shot = result?.isError ? undefined : result?.content.find((b) => b.type === 'image' && b.source.kind === 'base64');
      body = (
        <div className="space-y-2">
          {reason && <div className="rounded-md bg-subtle px-3 py-2 text-xs wrap-anywhere text-secondary">{reason}</div>}
          {typed && <CodeBlock code={typed} lang="text" collapseAfter={16} />}
          {output && <CodeBlock code={output} lang="text" collapseAfter={16} />}
          {shot?.type === 'image' && shot.source.kind === 'base64' && (
            <img
              src={`data:${shot.mimeType};base64,${shot.source.data}`}
              alt={t('computer.shot.alt')}
              className="max-h-80 max-w-full rounded-md border border-border object-contain"
            />
          )}
          {!reason && !typed && !output && !result?.isError && <div className="text-xs text-tertiary">{t('computer.noOutput')}</div>}
        </div>
      );
      break;
    }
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
      {id !== 'shell' && id !== 'read_file' && id !== 'read_document' && result?.isError && text && !hookBlocked && (
        <div className={cn('rounded-md px-3 py-2 text-sm break-words', blocked ? 'bg-warning-soft text-warning' : 'bg-danger-soft text-danger')}>{text}</div>
      )}
      {hooks.length > 0 && <HookOutputs notes={hooks} />}
      {openFile && (
        <button type="button" onClick={openFile} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
          <ExternalLink className="size-3" strokeWidth={1.75} />
          {t('tool.openInEditor')}
        </button>
      )}
    </div>
  );
}

/** 放在展开按钮外面：原因在提示气泡里，键盘要能停在它上面，而按钮里不能再套一个可聚焦的元素 */
function AllowedMark({ reason }: { reason: string }): ReactElement {
  const t = useT();
  return (
    <Tooltip disabled={!reason} content={t('autoMode.reason', { reason })}>
      <span
        role="note"
        tabIndex={reason ? 0 : undefined}
        className="flex shrink-0 items-center gap-1 rounded-sm px-1 text-xs text-tertiary outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <ShieldCheck className="size-3" strokeWidth={1.75} aria-hidden />
        {t('autoMode.allowed')}
      </span>
    </Tooltip>
  );
}

const NO_HOOKS: readonly HookNote[] = [];

/** 紧凑的单行工具调用条目（DESIGN 4.3），点击展开参数与结果 */
export function ToolCallItem({ call, result, status, review, hooks = NO_HOOKS, progress, durationMs, hideDisplay }: Props): ReactElement {
  const [open, toggle] = useExpanded(call.id);
  // toolMeta 内部用模块级 t()，这里订阅语言让切换后重新计算
  const t = useT();
  const meta = toolMeta(call.name);
  const input = asInput(call.input);
  const active = status === 'running' || status === 'pending' || status === 'waiting';
  const verb = active ? meta.verb[0] : meta.verb[1];
  const target = meta.target(input);
  const lastLine = progress?.trim().split('\n').pop();
  const reviewing = review?.phase === 'reviewing';
  const hookBlock = hooks.find((n) => n.outcome === 'blocked');
  const blocked = !!hookBlock || review?.phase === 'block';

  return (
    <div className="msg-in">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="group flex min-w-0 items-center gap-2 rounded-md py-1 pr-2 text-left text-sm text-secondary outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-md',
              blocked
                ? 'bg-warning-soft text-warning'
                : status === 'error'
                  ? 'bg-danger-soft text-danger'
                  : 'bg-subtle text-secondary group-hover:text-primary',
            )}
          >
            {meta.icon}
          </span>
          <span className="shrink-0">{verb}</span>
          {target && <span className="min-w-0 truncate font-mono text-xs text-tertiary group-hover:text-secondary" title={target}>{target}</span>}
          <span className="ml-1 flex shrink-0 items-center gap-1 text-xs text-tertiary">
            {(status === 'running' || reviewing) && <Spinner size="xs" aria-hidden={reviewing || undefined} />}
            {reviewing && t('autoMode.reviewing')}
            {status === 'waiting' && <span className="text-warning">{t('tool.waiting')}</span>}
            {status === 'done' && <Check className="size-3 text-success" strokeWidth={2} />}
            {blocked && (
              <Badge tone="warning">
                <ShieldX aria-hidden />
                {t(hookBlock ? 'hooks.blocked' : 'autoMode.blocked')}
              </Badge>
            )}
            {status === 'error' && !blocked && <X className="size-3 text-danger" strokeWidth={2} />}
            {/* 拦下的没有执行，那段时间是审核或钩子花的 */}
            {durationMs !== undefined && !active && !blocked && formatDuration(durationMs)}
          </span>
          <ChevronRight
            className={cn('size-3.5 shrink-0 text-tertiary opacity-0 transition-all duration-fast group-hover:opacity-100', open && 'rotate-90 opacity-100')}
            strokeWidth={1.75}
          />
        </button>
        {review?.phase === 'allow' && <AllowedMark reason={review.reason} />}
        <HookMarks notes={hooks} />
      </div>
      {hookBlock && (
        <p className="line-clamp-2 pl-7 text-xs wrap-anywhere text-secondary">{t('hooks.output', { text: hookHeadline(hookBlock) })}</p>
      )}
      {review?.phase === 'block' && review.reason && <p className="pl-7 text-xs break-words text-secondary">{t('autoMode.reason', { reason: review.reason })}</p>}
      {status === 'running' && lastLine && !open && (
        <div className="truncate pl-7 font-mono text-xs text-tertiary">{lastLine}</div>
      )}
      {open && <Detail call={call} result={result} progress={progress} hooks={hooks} blocked={blocked} />}
      {!hideDisplay && result?.display && result.display.length > 0 && <DisplayBlocks blocks={result.display} />}
    </div>
  );
}
