import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { CodeBlock, DiffView, Skeleton } from '@huaye/ui';
import type { ApprovalRequest, ToolCallBlock } from '@huaye/shared';
import { api } from '../../lib/api';
import { approvalPreview, writeTarget, type ApprovalPreview as Preview, type ExistingFile } from '../../lib/approval-preview';
import { useApp } from '../../stores/app';
import { isToolResultMessage, useChat } from '../../stores/chat';

/** 请求对应的工具调用。子代理发起的、或刷新窗口后还没载入的，会找不到 */
export function useRequestCall({ conversationId, callId }: ApprovalRequest): ToolCallBlock | undefined {
  return useChat((s) => {
    const live = s.runs[conversationId]?.live?.toolCalls.find((c) => c.id === callId);
    if (live) return live;
    const messages = s.messages[conversationId] ?? [];
    // 正在等批准的调用一定在当前这一轮里，不必翻完整段历史
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role === 'user' && !isToolResultMessage(m)) return undefined;
      for (const b of m.content) if (b.type === 'tool_call' && b.id === callId) return b;
    }
    return undefined;
  });
}

async function readExisting(projectId: string, path: string): Promise<ExistingFile> {
  try {
    const f = await api.files.read(projectId, path);
    return f.binary ? { kind: 'unknown' } : { kind: 'text', content: f.content };
  } catch (e) {
    return { kind: e instanceof Error && e.message.includes('ENOENT') ? 'missing' : 'unknown' };
  }
}

/** 'loading' 只在写文件、还没读到磁盘上的旧内容时出现 */
export function useApprovalPreview(request: ApprovalRequest, call: ToolCallBlock | undefined): Preview | 'loading' | null {
  const projectId = useApp((s) => s.conversations.find((c) => c.id === request.conversationId)?.projectId);
  const target = writeTarget(call);
  const [existing, setExisting] = useState<ExistingFile | null>(null);

  useEffect(() => {
    if (!target) return;
    if (!projectId) {
      setExisting({ kind: 'unknown' });
      return;
    }
    let alive = true;
    void readExisting(projectId, target).then((r) => alive && setExisting(r));
    return () => {
      alive = false;
    };
  }, [projectId, target]);

  return useMemo(() => {
    if (target && !existing) return 'loading';
    return approvalPreview(call, existing ?? { kind: 'unknown' });
  }, [call, target, existing]);
}

export function ApprovalPreview({ preview }: { preview: Preview | 'loading' }): ReactElement {
  if (preview === 'loading') return <Skeleton shape="block" className="mt-2 h-16 w-full" />;
  if (preview.kind === 'code') {
    return (
      <div className="selectable mt-2 max-h-60 overflow-auto rounded-lg">
        <CodeBlock code={preview.code} lang={preview.lang} collapsible={false} className="my-0!" />
      </div>
    );
  }
  return (
    <div className="selectable mt-2 max-h-60 divide-y divide-border overflow-auto rounded-md border border-border">
      {preview.segments.map((s, i) => (
        <DiffView key={i} original={s.before} modified={s.after} language={preview.path} />
      ))}
    </div>
  );
}
