import './pdf-viewer.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type RefObject } from 'react';
import { ChevronDown, ChevronUp, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
// 用 legacy 构建：标准构建依赖 Map.getOrInsertComputed 等新 API，Electron 38（Chromium 140）还没有；
// legacy 构建带 core-js 补丁，只补标准方法，不改变已有行为
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
// 内联成 blob worker：打包后页面是 file://，从文件 URL 起 module worker 不可靠；worker-src 已放行 blob:
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&inline';
import { Button, EmptyState, IconButton, Input, Skeleton } from '@huaye/ui';
import { api } from '../../lib/api';
import { useIsRemoteProject } from '../../stores/app';
import { useT } from '../../i18n';
import { BundledDataFactory } from './pdf-assets';
import { FileIcon, Toolbar, errMsg } from './shared';

let worker: Worker | null = null;
function ensureWorker(): void {
  if (worker) return;
  worker = new PdfWorker();
  GlobalWorkerOptions.workerPort = worker;
}

/** 页与页之间、页与边缘的间距（px）。canvas 尺寸按页面计算，无法用 CSS 类，这里集中定义 */
const GAP = 12;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const ZOOM_STEP = 1.25;

type Zoom = 'fit' | number;

type DocState =
  | { status: 'loading' }
  | { status: 'error'; message: string; encrypted: boolean }
  | { status: 'ready'; doc: PDFDocumentProxy; pages: PDFPageProxy[]; sizes: Array<{ w: number; h: number }> };

export default function PdfViewer({ projectId, path, version }: { projectId: string; path: string; version: number }): ReactElement {
  const t = useT();
  const remote = useIsRemoteProject(projectId);
  const [state, setState] = useState<DocState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    // 刷新（version 变化）时保留旧文档直到新的就绪，避免整块闪成骨架屏
    void (async () => {
      try {
        const data = await api.files.readPdf(projectId, path);
        if (cancelled) return;
        ensureWorker();
        // BinaryDataFactory 的类型声明是 Object，传自定义类合法。pdf.js 5 已不再用 eval 编译字体，无需额外开关
        const task = getDocument({ data, BinaryDataFactory: BundledDataFactory, enableXfa: false });
        doc = await task.promise;
        if (cancelled) {
          void doc.destroy();
          return;
        }
        const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc!.getPage(i + 1)));
        if (cancelled) return;
        const sizes = pages.map((p) => {
          const v = p.getViewport({ scale: 1 });
          return { w: v.width, h: v.height };
        });
        setState({ status: 'ready', doc, pages, sizes });
      } catch (e) {
        if (cancelled) return;
        const encrypted = e instanceof Error && e.name === 'PasswordException';
        setState({ status: 'error', message: errMsg(e), encrypted });
      }
    })();
    return () => {
      cancelled = true;
      if (doc) void doc.destroy();
    };
  }, [projectId, path, version]);

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center gap-3 bg-subtle p-3">
        <Skeleton className="aspect-[1/1.414] w-full max-w-md" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState
        className="flex-1"
        icon={<FileIcon name={path} />}
        title={t('pdf.loadFailed')}
        description={state.encrypted ? t('pdf.encrypted') : state.message}
        action={remote ? undefined : <Button onClick={() => void api.files.open(projectId, path)}>{t('preview.openDefault')}</Button>}
      />
    );
  }
  return <PdfDocument key={`${path}\n${version}`} pages={state.pages} sizes={state.sizes} />;
}

function PdfDocument({ pages, sizes }: { pages: PDFPageProxy[]; sizes: Array<{ w: number; h: number }> }): ReactElement {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [current, setCurrent] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const total = pages.length;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const maxW = useMemo(() => Math.max(...sizes.map((s) => s.w)), [sizes]);
  const fitScale = width > 0 ? Math.max(MIN_SCALE, (width - GAP * 2) / maxW) : 1;
  const scale = zoom === 'fit' ? fitScale : zoom;

  /** 每页顶部相对滚动容器内容的位置 */
  const tops = useMemo(() => {
    const out: number[] = [];
    let y = GAP;
    for (const s of sizes) {
      out.push(y);
      y += Math.floor(s.h * scale) + GAP;
    }
    return out;
  }, [sizes, scale]);

  // 缩放后保持当前阅读位置：按比例换算滚动距离（间距不随缩放变化，误差可忽略）
  const prevScale = useRef(scale);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && prevScale.current !== scale) el.scrollTop = el.scrollTop * (scale / prevScale.current);
    prevScale.current = scale;
  }, [scale]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    // 视口上部 1/3 处落在哪一页就算当前页，比"顶部那一页"更符合阅读直觉
    const probe = el.scrollTop + el.clientHeight / 3;
    let lo = 0;
    let hi = tops.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tops[mid]! <= probe) lo = mid;
      else hi = mid - 1;
    }
    setCurrent(lo + 1);
  }, [tops]);

  useEffect(() => setPageInput(String(current)), [current]);

  const goTo = (n: number): void => {
    const page = Math.min(total, Math.max(1, Math.round(n)));
    const el = scroller.current;
    if (el) el.scrollTop = (tops[page - 1] ?? 0) - GAP;
    setCurrent(page);
  };

  const zoomBy = (factor: number): void =>
    setZoom(Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(scale * factor * 100) / 100)));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar className="gap-0.5">
        <IconButton label={t('pdf.prev')} size="sm" icon={<ChevronUp />} disabled={current <= 1} onClick={() => goTo(current - 1)} />
        <IconButton label={t('pdf.next')} size="sm" icon={<ChevronDown />} disabled={current >= total} onClick={() => goTo(current + 1)} />
        {/* Input 自带 w-full 且 cn 不合并冲突类，宽度由外层固定 */}
        <div className="ml-1 w-11 shrink-0">
        <Input
          size="sm"
          aria-label={t('pdf.pageInput')}
          className="px-1 text-center tabular-nums"
          value={pageInput}
          inputMode="numeric"
          onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') goTo(Number(pageInput) || current);
            if (e.key === 'Escape') setPageInput(String(current));
          }}
          onBlur={() => setPageInput(String(current))}
        />
        </div>
        <span className="ml-1 shrink-0 text-xs text-tertiary tabular-nums">{t('pdf.total', { total })}</span>
        <div className="flex-1" />
        <IconButton label={t('pdf.zoomOut')} size="sm" icon={<ZoomOut />} disabled={scale <= MIN_SCALE} onClick={() => zoomBy(1 / ZOOM_STEP)} />
        <span className="w-10 shrink-0 text-center text-xs text-secondary tabular-nums">{Math.round(scale * 100)}%</span>
        <IconButton label={t('pdf.zoomIn')} size="sm" icon={<ZoomIn />} disabled={scale >= MAX_SCALE} onClick={() => zoomBy(ZOOM_STEP)} />
        <IconButton label={t('pdf.fitWidth')} size="sm" icon={<MoveHorizontal />} active={zoom === 'fit'} onClick={() => setZoom('fit')} />
      </Toolbar>
      <div
        ref={scroller}
        // 可聚焦后 PageUp / PageDown / Home / End 直接由浏览器滚动处理
        tabIndex={0}
        onScroll={onScroll}
        className="selectable min-h-0 flex-1 overflow-auto bg-subtle outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
      >
        <div className="flex w-max min-w-full flex-col items-center" style={{ gap: GAP, padding: GAP }}>
          {pages.map((p, i) => (
            <PdfPage key={i} page={p} scale={scale} size={sizes[i]!} root={scroller} />
          ))}
        </div>
      </div>
    </div>
  );
}

function PdfPage({
  page,
  scale,
  size,
  root,
}: {
  page: PDFPageProxy;
  scale: number;
  size: { w: number; h: number };
  root: RefObject<HTMLDivElement | null>;
}): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  // 只渲染视口附近的页：几百页的 PDF 全部画出来会占用数 GB 显存
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false), {
      root: root.current,
      rootMargin: '100% 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!visible) {
      el.replaceChildren();
      return;
    }
    const viewport = page.getViewport({ scale });
    const dpr = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    const textDiv = document.createElement('div');
    textDiv.className = 'textLayer';
    let task: ReturnType<PDFPageProxy['render']>;
    try {
      task = page.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
    } catch {
      // 在 effect 里同步抛错会卸载整个应用；单页画不出来就留空白页
      return;
    }
    let text: TextLayer | null = null;
    let cancelled = false;
    // 画完再替换旧 canvas：缩放时不会先闪白
    task.promise
      .then(() => {
        if (cancelled) return;
        el.replaceChildren(canvas, textDiv);
        text = new TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport });
        return text.render();
      })
      .catch(() => {
        // 取消渲染会以 RenderingCancelledException 拒绝，属于正常流程
      });
    return () => {
      cancelled = true;
      task.cancel();
      text?.cancel();
    };
  }, [page, scale, visible]);

  const style = {
    width: Math.floor(size.w * scale),
    height: Math.floor(size.h * scale),
    '--total-scale-factor': scale,
  } as CSSProperties;
  return <div ref={box} className="huaye-pdf-page relative shrink-0 bg-surface shadow-control" style={style} />;
}
