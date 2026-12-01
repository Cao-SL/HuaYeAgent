import type { HighlighterGeneric } from 'shiki';

type Highlighter = HighlighterGeneric<string, string>;

const THEMES = { light: 'github-light', dark: 'github-dark' } as const;
/** 超过这个长度不做高亮：主线程分词会卡顿，而大段代码靠高亮获得的信息很有限 */
const MAX_HIGHLIGHT_LENGTH = 120_000;

let highlighterPromise: Promise<Highlighter> | null = null;
const languageLoads = new Map<string, Promise<boolean>>();

/**
 * Shiki 单例，首次使用时才加载（shiki 体积大，不进首屏）。
 * 使用 JavaScript 正则引擎而非 Oniguruma WASM：免去 wasm 加载与 CSP 的麻烦，桌面端性能足够。
 */
function getHighlighter(): Promise<Highlighter> {
  highlighterPromise ??= import('shiki').then(async ({ createHighlighter, createJavaScriptRegexEngine }) => {
    const hl = await createHighlighter({
      themes: [THEMES.light, THEMES.dark],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
    return hl as unknown as Highlighter;
  });
  return highlighterPromise;
}

const LANG_ALIASES: Record<string, string> = {
  'c++': 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'shellsession',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  yml: 'yaml',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  kt: 'kotlin',
  ts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  htm: 'html',
  vue: 'vue',
  golang: 'go',
  dockerfile: 'docker',
  tex: 'latex',
  plaintext: 'text',
  txt: 'text',
};

async function resolveLanguage(lang: string): Promise<string | null> {
  const raw = lang.trim().toLowerCase();
  if (!raw || raw === 'text' || raw === 'plain') return null;
  const { bundledLanguages } = await import('shiki');
  const id = LANG_ALIASES[raw] ?? raw;
  if (id === 'text') return null;
  return id in bundledLanguages ? id : null;
}

function ensureLanguage(hl: Highlighter, id: string): Promise<boolean> {
  let p = languageLoads.get(id);
  if (!p) {
    p = hl
      .loadLanguage(id as Parameters<Highlighter['loadLanguage']>[0])
      .then(() => true)
      .catch(() => false);
    languageLoads.set(id, p);
  }
  return p;
}

/**
 * 高亮为 HTML。输出同时包含亮暗两套颜色（--shiki-light / --shiki-dark），
 * 由 theme.css 按当前主题选择，切换主题无需重新高亮。
 * 语言未知或失败时返回 null，调用方显示纯文本。
 */
export async function highlightCode(code: string, lang: string | undefined): Promise<string | null> {
  if (!lang || code.length > MAX_HIGHLIGHT_LENGTH) return null;
  try {
    const id = await resolveLanguage(lang);
    if (!id) return null;
    const hl = await getHighlighter();
    if (!(await ensureLanguage(hl, id))) return null;
    return hl.codeToHtml(code, {
      lang: id,
      themes: { light: THEMES.light, dark: THEMES.dark },
      defaultColor: false,
    });
  } catch {
    return null;
  }
}

/** 预热：在空闲时提前加载 shiki，避免第一个代码块完成时才开始下载。 */
export function preloadHighlighter(): void {
  void getHighlighter().catch(() => undefined);
}
