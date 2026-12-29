import 'katex/dist/katex.min.css';
import { Check } from 'lucide-react';
import { createContext, memo, useContext, useMemo, useRef, type MouseEvent } from 'react';
import ReactMarkdown, { type Components, type ExtraProps, type Options } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { ZoomableImage } from '../components/image-lightbox';
import { cn } from '../lib/cn';
import { CodeBlock } from './code-block';
import { closeOpenMarkdown, hasUnclosedFence, normalizeMathDelimiters, splitMarkdownBlocks } from './close-open-markdown';
import { markdownUrlTransform } from './url-transform';

export interface MarkdownProps {
  content: string;
  /** 内容仍在流式增长：临时补全未闭合语法，最后一个未完成的代码块不高亮 */
  streaming?: boolean;
  /** 链接点击回调（交给宿主用外部浏览器打开）；组件本身从不在应用内跳转 */
  onLinkClick?: (href: string) => void;
  /**
   * 把图片地址换成可加载的地址（如文件预览把相对路径转成 huaye-file:）。返回 undefined 则不显示。
   * 默认不处理：对话里的本地路径图片仍被拦下，避免渲染进程随意加载本地文件。
   */
  resolveImage?: (src: string) => string | undefined;
  className?: string;
}

type HastNode = NonNullable<ExtraProps['node']>;
type HastChild = HastNode['children'][number];

interface BlockContextValue {
  /** 当前块是否以未闭合的围栏结尾（即最后一个代码块仍在输出） */
  openFenceTail: boolean;
  sourceLength: number;
}

const BlockContext = createContext<BlockContextValue>({ openFenceTail: false, sourceLength: 0 });

function hastText(node: HastChild | HastNode): string {
  if (node.type === 'text') return node.value;
  if ('children' in node) return (node.children as HastChild[]).map(hastText).join('');
  return '';
}

function languageOf(node: HastNode | undefined): { lang: string | undefined; code: string } {
  const codeEl = node?.children.find((c): c is HastNode => c.type === 'element' && c.tagName === 'code');
  if (!codeEl) return { lang: undefined, code: node ? hastText(node) : '' };
  const cls = codeEl.properties?.className;
  const list: string[] = Array.isArray(cls) ? cls.map(String) : cls != null ? String(cls).split(' ') : [];
  const langClass = list.find((c) => c.startsWith('language-'));
  // 围栏内容末尾总带一个换行，去掉以免代码块底部多一行空白
  return { lang: langClass?.slice('language-'.length), code: hastText(codeEl).replace(/\n$/, '') };
}

function PreBlock({ node }: ExtraProps) {
  const ctx = useContext(BlockContext);
  const { lang, code } = languageOf(node);
  const end = node?.position?.end.offset;
  const streaming = ctx.openFenceTail && end !== undefined && end >= ctx.sourceLength - 1;
  return <CodeBlock code={code} lang={lang} streaming={streaming} />;
}

function TaskCheckbox({ checked }: { checked: boolean }) {
  return (
    <span
      role="checkbox"
      aria-checked={checked}
      aria-disabled
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-sm border',
        checked ? 'border-accent bg-accent text-on-accent' : 'border-border-strong bg-surface',
      )}
    >
      {checked ? <Check className="size-3" strokeWidth={2.5} /> : null}
    </span>
  );
}

function scrollToAnchor(href: string) {
  const id = decodeURIComponent(href.slice(1));
  // 脚本指定的平滑滚动不受 theme.css 里「减少动态效果」规则的约束，要自己判断
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById(id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
}

const remarkPlugins: Options['remarkPlugins'] = [remarkGfm, remarkMath];
const rehypePlugins: Options['rehypePlugins'] = [
  [rehypeKatex, { throwOnError: false, strict: false, errorColor: 'var(--danger)' }],
];

function useComponents(onLinkClick: MarkdownProps['onLinkClick'], resolveImage: MarkdownProps['resolveImage']): Components {
  // 回调放进 ref，components 对象保持稳定，换回调不会让所有块重渲染
  const linkRef = useRef(onLinkClick);
  linkRef.current = onLinkClick;
  const imageRef = useRef(resolveImage);
  imageRef.current = resolveImage;

  return useMemo<Components>(
    () => ({
      pre: PreBlock,
      a: ({ node: _node, href, children, ...rest }) => (
        <a
          {...rest}
          href={href}
          title={href}
          onClick={(e: MouseEvent<HTMLAnchorElement>) => {
            e.preventDefault();
            if (!href) return;
            if (href.startsWith('#')) return scrollToAnchor(href);
            if (linkRef.current) linkRef.current(href);
            // 无回调时交给宿主的 window.open 处理（Electron 侧由 setWindowOpenHandler 拦截到外部浏览器）
            else window.open(href, '_blank', 'noopener,noreferrer');
          }}
        >
          {children}
        </a>
      ),
      table: ({ node: _node, ...rest }) => (
        <div className="huaye-table-wrap">
          <table {...rest} />
        </div>
      ),
      img: ({ node: _node, src, alt, title }) => (
        <ZoomableImage
          src={typeof src === 'string' ? (imageRef.current ? imageRef.current(src) : src) : undefined}
          alt={alt}
          title={title}
        />
      ),
      input: ({ node: _node, type, checked, ...rest }) =>
        type === 'checkbox' ? <TaskCheckbox checked={Boolean(checked)} /> : <input type={type} checked={checked} {...rest} />,
    }),
    [],
  );
}

interface MarkdownBlockProps {
  source: string;
  components: Components;
  openFenceTail: boolean;
}

const MarkdownBlock = memo(function MarkdownBlock({ source, components, openFenceTail }: MarkdownBlockProps) {
  const ctx = useMemo(() => ({ openFenceTail, sourceLength: source.length }), [openFenceTail, source.length]);
  return (
    <div className="huaye-md-block">
      <BlockContext.Provider value={ctx}>
        <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={markdownUrlTransform}>
          {source}
        </ReactMarkdown>
      </BlockContext.Provider>
    </div>
  );
});

/**
 * 富文本 Markdown 渲染（GFM、KaTeX、Shiki、Mermaid、HTML/SVG 预览）。
 * 按顶层块拆分并逐块 memo：流式输出时只有最后一块重新解析与渲染。
 */
export const Markdown = memo(function Markdown({ content, streaming = false, onLinkClick, resolveImage, className }: MarkdownProps) {
  const components = useComponents(onLinkClick, resolveImage);
  const { blocks, tailOpen } = useMemo(() => {
    const normalized = normalizeMathDelimiters(content);
    const text = streaming ? closeOpenMarkdown(normalized) : normalized;
    return { blocks: splitMarkdownBlocks(text), tailOpen: streaming && hasUnclosedFence(normalized) };
  }, [content, streaming]);

  return (
    <div className={cn('huaye-prose', className)}>
      {blocks.map((block, i) => (
        <MarkdownBlock
          // 块按位置稳定：流式时前面的块文本不变，memo 命中
          key={i}
          source={block}
          components={components}
          openFenceTail={tailOpen && i === blocks.length - 1}
        />
      ))}
    </div>
  );
});
