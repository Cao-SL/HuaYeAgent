import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { WIDGET_CSP, WIDGET_MAX_HEIGHT, WIDGET_MIN_HEIGHT, WIDGET_PROMPT_MAX, WIDGET_VARS, buildWidgetDoc, parseWidgetMessage, widgetScript, widgetThemeCss } from './widget-doc';

const POLICY = `<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">`;
const doc = (code: string, kind: 'svg' | 'html' = 'html'): string => buildWidgetDoc({ kind, code, id: 'ID', themeCss: ':root{--color-text:red}' });

describe('小页面的文档', () => {
  it.each([
    ['片段', '<p>hi</p>'],
    ['完整文档', '<!doctype html><html lang="zh"><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>hi</body></html>'],
    ['没有 head', '<html><body>hi</body></html>'],
    ['只有 doctype', '<!DOCTYPE html>\n<p>hi</p>'],
    ['head 之前已有别的标签', '<meta http-equiv="refresh" content="0"><script>1</script><html><head></head></html>'],
    ['注释里的假 head', '<!-- <head> --><p>hi</p>'],
    ['svg 开头', '<svg></svg>'],
  ])('%s：策略排在最前，内容原样放在最后', (_, code) => {
    const out = doc(code);
    expect(out.startsWith(`<!doctype html><html><head>${POLICY}`)).toBe(true);
    expect(out.endsWith(code)).toBe(true);
    // 注入的样式和脚本都在内容之前收尾，不受内容影响
    const own = out.slice(0, out.length - code.length);
    expect(own.match(/<style>/g)).toHaveLength(1);
    expect(own.match(/<\/style>/g)).toHaveLength(1);
    expect(own.match(/<script>/g)).toHaveLength(1);
    expect(own.endsWith('</script>')).toBe(true);
  });

  it('策略不允许联网和提交表单', () => {
    expect(WIDGET_CSP).toContain("default-src 'none'");
    expect(WIDGET_CSP).toContain("form-action 'none'");
    expect(WIDGET_CSP).toContain("base-uri 'none'");
    expect(WIDGET_CSP).not.toMatch(/https?:|\*|'self'/);
  });

  it('SVG 居中且不超出宽度；HTML 不加这条', () => {
    expect(doc('<svg/>', 'svg')).toMatch(/body>svg\{[^}]*max-width:100%[^}]*margin:0 auto/);
    expect(doc('<p/>')).not.toContain('body>svg');
  });
});

describe('样式变量', () => {
  it('取应用 token 的当前值，名字换成给模型用的', () => {
    const css = widgetThemeCss((p) => (p === 'color-scheme' ? 'dark' : ` v(${p})`));
    expect(css).toContain('color-scheme:dark;');
    expect(css).toContain('--color-text:v(--text-primary);');
    expect(css).toContain('--color-bg:v(--bg-app);');
    for (const [name] of WIDGET_VARS) expect(css).toContain(`${name}:`);
  });

  it('读不到的不写，免得留下空声明', () => {
    const css = widgetThemeCss((p) => (p === '--accent' ? 'red' : ''));
    expect(css).toContain('--color-accent:red;');
    expect(css).not.toContain('--color-text:');
    expect(css).not.toContain('color-scheme:');
  });
});

describe('小页面发来的消息', () => {
  const height = (h: unknown, id = 'ID') => parseWidgetMessage({ type: 'huaye:widget-height', id, height: h }, 'ID');
  const prompt = (text: unknown, id = 'ID') => parseWidgetMessage({ type: 'huaye:widget-prompt', id, text }, 'ID');

  it('高度取整并限制在范围内', () => {
    expect(height(300.2)).toEqual({ kind: 'height', height: 301 });
    expect(height(-5)).toEqual({ kind: 'height', height: WIDGET_MIN_HEIGHT });
    expect(height(1e9)).toEqual({ kind: 'height', height: WIDGET_MAX_HEIGHT });
  });

  it('高度不是有限数字的不认', () => {
    for (const h of [NaN, Infinity, '300', null, undefined]) expect(height(h)).toBeNull();
  });

  it('文字去掉首尾空白，空的、过长的、不是文字的不认', () => {
    expect(prompt('  再细说第二步 \n')).toEqual({ kind: 'prompt', text: '再细说第二步' });
    expect(prompt('x'.repeat(WIDGET_PROMPT_MAX))).not.toBeNull();
    for (const x of ['', '  ', 'x'.repeat(WIDGET_PROMPT_MAX + 1), 1, {}, null]) expect(prompt(x)).toBeNull();
  });

  it('标识不对、类型不认识、不是对象的一律忽略', () => {
    expect(height(300, 'other')).toBeNull();
    expect(prompt('hi', 'other')).toBeNull();
    for (const x of [null, 'hi', 3, [], {}, { type: 'other', id: 'ID' }, { type: 'huaye:widget-height', height: 3 }]) expect(parseWidgetMessage(x, 'ID')).toBeNull();
  });
});

describe('注入的脚本', () => {
  /** @param content 框高为 inner 时内容有多高 */
  function run(content: (inner: number) => number, active = true) {
    const sent: unknown[] = [];
    const listeners: Record<string, () => void> = {};
    const box = () => ({ top: 0, height: content(page.innerHeight) });
    const page = {
      innerHeight: 160,
      parent: { postMessage: (m: object) => sent.push(JSON.parse(JSON.stringify(m))) },
      navigator: { userActivation: { isActive: active } },
      ResizeObserver: class {
        observe(): void {}
      },
      document: {
        documentElement: { getBoundingClientRect: box, get clientHeight() { return page.innerHeight; } },
        body: { getBoundingClientRect: box, get scrollHeight() { return content(page.innerHeight); } },
      },
      addEventListener: (type: string, fn: () => void) => (listeners[type] = fn),
      sendPrompt: undefined as undefined | ((text: unknown) => void),
      window: {} as unknown,
    };
    page.window = page;
    runInNewContext(widgetScript('ID'), page);
    return { page, sent, fire: (type: string) => listeners[type]!() };
  }

  it('报告内容高度，发出的消息能通过外面的校验；没变就不重复发', () => {
    const { sent, fire } = run(() => 320.4);
    fire('DOMContentLoaded');
    fire('load');
    expect(sent.map((m) => parseWidgetMessage(m, 'ID'))).toEqual([{ kind: 'height', height: 321 }]);
  });

  it('内容总比框高一截（用了 vh）：几次之后不再追', () => {
    const { page, sent, fire } = run((inner) => inner + 40);
    fire('load');
    for (let i = 0; i < 20; i++) {
      page.innerHeight = (sent.at(-1) as { height: number }).height;
      fire('resize');
    }
    expect(sent.length).toBeLessThan(5);
  });

  it('框刚调整好内容又变高：照常报告', () => {
    let height = 200;
    const { page, sent, fire } = run(() => height);
    fire('load');
    page.innerHeight = 200;
    height = 400;
    fire('resize');
    expect(sent.at(-1)).toMatchObject({ height: 400 });
  });

  it('sendPrompt 只在用户刚操作过时发出', () => {
    const on = run(() => 100);
    on.page.sendPrompt!('再细说');
    expect(on.sent.map((m) => parseWidgetMessage(m, 'ID'))).toEqual([{ kind: 'prompt', text: '再细说' }]);
    const off = run(() => 100, false);
    off.page.sendPrompt!('再细说');
    expect(off.sent).toEqual([]);
  });
});
