import { z } from 'zod';
import type { WidgetBlock } from '@huaye/shared';

// ───────────────────────────── 文档 ─────────────────────────────

/** 只放行内联的脚本、样式和 data: / blob: 资源：小页面不能联网，也不能提交表单 */
export const WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

/**
 * 小页面里能用的样式变量，以及它们取自应用的哪个 token。
 * 左边的名字写在工具说明里，历史记录中的页面也在用，不能随应用内部的 token 改名。
 */
export const WIDGET_VARS: ReadonlyArray<readonly [name: string, token: string]> = [
  ['--color-text', '--text-primary'],
  ['--color-text-secondary', '--text-secondary'],
  ['--color-text-tertiary', '--text-tertiary'],
  // 对话区直接铺在窗口底色上，不是 --bg-surface
  ['--color-bg', '--bg-app'],
  ['--color-surface', '--bg-surface'],
  ['--color-border', '--border'],
  ['--color-accent', '--accent'],
  ['--color-success', '--success'],
  ['--color-warning', '--warning'],
  ['--color-danger', '--danger'],
  ['--chart-1', '--chart-1'],
  ['--chart-2', '--chart-2'],
  ['--chart-3', '--chart-3'],
  ['--chart-4', '--chart-4'],
  ['--chart-5', '--chart-5'],
  ['--chart-6', '--chart-6'],
  ['--font-sans', '--font-ui'],
  ['--font-mono', '--font-code'],
  ['--radius', '--radius-button'],
];

/** @param read 读应用根元素上某个样式属性的当前值，没有时为空串 */
export function widgetThemeCss(read: (property: string) => string): string {
  const vars = WIDGET_VARS.map(([name, token]) => [name, read(token).trim()] as const).filter(([, value]) => value);
  const declare = (property: string, value: string): string => (value ? `${property}:${value};` : '');
  return (
    // 与外面的 color-scheme 不一致时，浏览器会给 iframe 铺一层不透明的底色，背景就透不过来了
    `:root{${declare('color-scheme', read('color-scheme').trim())}${vars.map(([name, value]) => declare(name, value)).join('')}accent-color:var(--color-accent)}` +
    `body{${declare('font-size', read('--text-base').trim())}}`
  );
}

const BASE_CSS =
  '*,::before,::after{box-sizing:border-box}' +
  // 框的高度跟着内容走，页面再按框的高度撑开（height:100%、min-height:100vh）就会互相追着长
  'html,body{height:auto!important;min-height:0!important}' +
  // fill 会继承：SVG 里没写颜色的文字和图形默认是黑色，暗色主题下看不见
  'body{margin:0;background:transparent;color:var(--color-text);fill:currentColor;font-family:var(--font-sans);line-height:1.5}' +
  'button,input,select,textarea{font:inherit}';

const SVG_CSS = 'body>svg{display:block;max-width:100%;height:auto;margin:0 auto}';

export interface WidgetDocOptions extends Pick<WidgetBlock, 'kind' | 'code'> {
  /** 这个框的随机标识，页面发出的消息都带着它 */
  id: string;
  /** widgetThemeCss 的结果 */
  themeCss: string;
}

/**
 * 拼出小页面的完整文档：策略、样式、脚本，最后才是模型写的内容。
 *
 * 不在模型的内容里找 <head> 再插进去：<head> 可能出现在注释或脚本字符串里，也可能前面已经有别的标签，插错位置策略就不生效。
 * 直接放在最前面，内容自带的 doctype、<html>、<head> 由 HTML 解析器按规则忽略或合并（<html>、<body> 上的属性仍然保留）。
 */
export function buildWidgetDoc({ kind, code, id, themeCss }: WidgetDocOptions): string {
  return (
    '<!doctype html><html><head>' +
    `<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">` +
    '<meta charset="utf-8">' +
    `<style>${themeCss}${BASE_CSS}${kind === 'svg' ? SVG_CSS : ''}</style>` +
    `<script>${widgetScript(id)}</script>` +
    code
  );
}

// ───────────────────────────── 与小页面之间的消息 ─────────────────────────────

const HEIGHT_MESSAGE = 'huaye:widget-height';
const PROMPT_MESSAGE = 'huaye:widget-prompt';
export const WIDGET_PROMPT_MAX = 2000;

export const WIDGET_MIN_HEIGHT = 40;
export const WIDGET_MAX_HEIGHT = 800;
/** 页面还没报告高度时用 */
export const WIDGET_DEFAULT_HEIGHT = 160;

export const clampWidgetHeight = (height: number): number => Math.min(WIDGET_MAX_HEIGHT, Math.max(WIDGET_MIN_HEIGHT, Math.ceil(height)));

const WidgetMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal(HEIGHT_MESSAGE), id: z.string(), height: z.number() }),
  z.object({ type: z.literal(PROMPT_MESSAGE), id: z.string(), text: z.string().trim().min(1).max(WIDGET_PROMPT_MAX) }),
]);

export type WidgetMessage = { kind: 'height'; height: number } | { kind: 'prompt'; text: string };

/** 不是这个框发的、或内容不合格的消息一律返回 null */
export function parseWidgetMessage(data: unknown, id: string): WidgetMessage | null {
  const m = WidgetMessageSchema.safeParse(data).data;
  if (!m || m.id !== id) return null;
  return m.type === HEIGHT_MESSAGE ? { kind: 'height', height: clampWidgetHeight(m.height) } : { kind: 'prompt', text: m.text };
}

/**
 * 注入到小页面里的脚本：报告内容高度，提供 sendPrompt(文字)。
 * host 先存下来：页面里写一句 var parent 就会盖掉全局的 parent。
 */
export function widgetScript(id: string): string {
  return `(function(){
var id=${JSON.stringify(id)},host=parent,root=document.documentElement,lastHeight=0,lastInner=0,chasing=0;
function measure(){
  var body=document.body;
  if(!body)return 0;
  var box=root.getBoundingClientRect(),content=body.getBoundingClientRect().top-box.top+body.scrollHeight;
  // 加上横向滚动条占的高度，否则它会挤出一条竖的
  return Math.ceil(Math.max(box.height,content)+innerHeight-root.clientHeight);
}
function report(){
  var height=measure(),inner=innerHeight,room=inner-lastInner,grown=height-lastHeight,first=!lastHeight;
  lastInner=inner;
  if(!height||height===lastHeight)return;
  lastHeight=height;
  // 框长多少内容就长多少，连着几次都这样，说明里面用了 vh：不再报告，否则会一直长到上限
  chasing=!first&&room>0&&grown>=room?chasing+1:0;
  if(chasing>2)return;
  host.postMessage({type:${JSON.stringify(HEIGHT_MESSAGE)},id:id,height:height},'*');
}
var observer=new ResizeObserver(report);
observer.observe(root);
addEventListener('DOMContentLoaded',function(){if(document.body)observer.observe(document.body);report()});
addEventListener('load',report);
addEventListener('resize',report);
window.sendPrompt=function(text){
  // 只在用户刚操作过这个页面时才发：否则页面一打开就会往输入框里写字，每次翻看历史都写一遍
  if(navigator.userActivation&&!navigator.userActivation.isActive)return;
  host.postMessage({type:${JSON.stringify(PROMPT_MESSAGE)},id:id,text:String(text)},'*');
};
})();`;
}
