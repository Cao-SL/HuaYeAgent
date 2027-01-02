import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { Check, Code, Copy } from 'lucide-react';
import type { WidgetBlock } from '@huaye/shared';
import { Button, CodeBlock, cn, copyText, toast } from '@huaye/ui';
import { useT } from '../../i18n';
import { useScopedConversationId } from '../../stores/app';
import { appendToComposer } from './composer/append-text';
import { useExpanded } from './expanded';
import { WIDGET_DEFAULT_HEIGHT, buildWidgetDoc, parseWidgetMessage, widgetThemeCss } from './widget-doc';

function readThemeCss(): string {
  const style = getComputedStyle(document.documentElement);
  return widgetThemeCss((property) => style.getPropertyValue(property));
}

/** useResolvedTheme 只分明暗；这里还要跟着主色变，所以自己订阅 */
function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    media.removeEventListener('change', onChange);
  };
}

/** AI 写的一小块页面，在隔离的框里显示。框里的脚本拿不到应用的任何东西，只能报告高度、把一句话放进输入框 */
export const WidgetFrame = memo(function WidgetFrame({ callId, block }: { callId: string; block: WidgetBlock }): ReactElement {
  const t = useT();
  const conversationId = useScopedConversationId();
  const frame = useRef<HTMLIFrameElement>(null);
  const [id] = useState(() => crypto.randomUUID());
  const [height, setHeight] = useState(WIDGET_DEFAULT_HEIGHT);
  const [codeOpen, toggleCode] = useExpanded(`widget-code:${callId}`);
  const themeCss = useSyncExternalStore(subscribeTheme, readThemeCss, () => '');
  const { kind, code, title } = block;
  const srcDoc = useMemo(() => buildWidgetDoc({ kind, code, id, themeCss }), [kind, code, id, themeCss]);

  // 用 layout effect：框一插入页面就开始加载，监听晚了会漏掉它报告的第一次高度
  useLayoutEffect(() => {
    const onMessage = (e: MessageEvent<unknown>): void => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const message = parseWidgetMessage(e.data, id);
      if (message?.kind === 'height') setHeight(message.height);
      if (message?.kind === 'prompt') appendToComposer(conversationId, message.text);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [id, conversationId]);

  return (
    <div className="group/widget msg-in my-2">
      <iframe
        ref={frame}
        title={title}
        // 不给 allow-same-origin：给了的话脚本就能读到应用的页面和 window.huaye
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        style={{ height }}
        className="block w-full border-0"
      />
      {/* 放在框的下面而不是盖在上面：框里的右上角可能正好有按钮 */}
      <div
        className={cn(
          'mt-1 flex h-6 items-center justify-end gap-0.5 transition-opacity duration-fast group-hover/widget:opacity-100 focus-within:opacity-100',
          !codeOpen && 'opacity-0',
        )}
      >
        <Button size="sm" variant="ghost" icon={<Code />} aria-expanded={codeOpen} onClick={toggleCode}>
          {t(codeOpen ? 'visuals.hideCode' : 'visuals.viewCode')}
        </Button>
        <CopyCode code={code} />
      </div>
      {/* 语言写 xml 而不是 html / svg：那两种会带「预览」，而那里的预览框允许联网 */}
      {codeOpen && <CodeBlock code={code} lang="xml" className="mt-1 mb-0" />}
    </div>
  );
});

function CopyCode({ code }: { code: string }): ReactElement {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={copied ? <Check /> : <Copy />}
      onClick={() => void copyText(code).then((ok) => (ok ? setCopied(true) : toast.error(t('common.copyFailed'))))}
    >
      {t(copied ? 'common.copied' : 'ui.copyCode')}
    </Button>
  );
}
