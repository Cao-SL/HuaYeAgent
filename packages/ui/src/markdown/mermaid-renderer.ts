import type { ResolvedTheme } from '../lib/use-theme';

type MermaidApi = (typeof import('mermaid'))['default'];

let mermaidPromise: Promise<MermaidApi> | null = null;
let initializedTheme: ResolvedTheme | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid').then((m) => m.default);
  return mermaidPromise;
}

function uiFontFamily(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const value = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim();
  return value || undefined;
}

/**
 * 渲染 Mermaid 为 SVG 字符串。
 * mermaid 的配置是全局的，且 render 期间会往 body 插临时节点，所以所有渲染串行执行，
 * 主题变化时才重新 initialize。
 */
export function renderMermaid(code: string, theme: ResolvedTheme): Promise<string> {
  const job = queue.then(async () => {
    const mermaid = await loadMermaid();
    if (initializedTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme === 'dark' ? 'dark' : 'default',
        fontFamily: uiFontFamily(),
      });
      initializedTheme = theme;
    }
    const id = `huaye-mermaid-${++counter}`;
    try {
      await mermaid.parse(code);
      const { svg } = await mermaid.render(id, code);
      return svg;
    } finally {
      // 解析失败时 mermaid 会把错误图残留在 body 里
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  });
  queue = job.catch(() => undefined);
  return job;
}
