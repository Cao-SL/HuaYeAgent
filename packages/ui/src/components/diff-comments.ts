import { getChunks, getOriginalDoc, uncollapseUnchanged } from '@codemirror/merge';
import {
  BlockType,
  Decoration,
  EditorView,
  Facet,
  GutterMarker,
  StateEffect,
  StateField,
  ViewPlugin,
  WidgetType,
  gutter,
  type BlockInfo,
  type DecorationSet,
  type EditorState,
  type Extension,
  type ViewUpdate,
} from '@uiw/react-codemirror';
import { cn } from '../lib/cn';
import { formatShortcut } from '../lib/platform';
import type { UiStrings } from '../lib/ui-strings';
import { buttonBase, buttonVariants, type ButtonVariant } from './button';
import { fieldBase } from './input';

export type DiffSide = 'original' | 'modified';

export interface DiffComment {
  id: string;
  side: DiffSide;
  /** 从 1 开始，指 side 那一侧文件里的行号 */
  line: number;
  text: string;
}

export interface DiffCommentHandlers {
  onAdd?(c: { side: DiffSide; line: number; lineText: string; text: string }): void;
  onEdit?(id: string, text: string): void;
  onDelete?(id: string): void;
}

/** 这个编辑器显示的是哪一侧；unified 是单栏视图：文档是新内容，删除的行以 widget 插在中间 */
export type DiffCommentLayout = DiffSide | 'unified';

interface Options {
  layout: DiffCommentLayout;
  canAdd: boolean;
  strings: UiStrings;
  /** 回调经 ref 读取：父组件每次渲染都会换新函数，不该因此重建扩展 */
  handlers: { readonly current: DiffCommentHandlers };
}

interface Target {
  side: DiffSide;
  line: number;
}

/** 正在写的评论。text 直接改在对象上：输入框滚出屏幕会被编辑器销毁，再滚回来时据此恢复 */
interface Draft extends Target {
  key: number;
  text: string;
  /** 编辑已有评论时是它的 id */
  id?: string;
}

const optionsFacet = Facet.define<Options, Options | null>({ combine: (v) => v[0] ?? null });

const setComments = StateEffect.define<readonly DiffComment[]>();
const addDraft = StateEffect.define<Draft>();
const removeDraft = StateEffect.define<number>();
const setHover = StateEffect.define<Target | null>();

// ───────────────────────────── 定位 ─────────────────────────────

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** 评论块挂在哪：side 1 在这一行下面；side 0 用于单栏视图里删除的行，排在那一整块删除内容之后 */
export function commentAnchor(state: EditorState, layout: DiffCommentLayout, at: Target): { pos: number; side: 0 | 1 } {
  const { doc } = state;
  if (layout === 'unified' && at.side === 'original') {
    const orig = getOriginalDoc(state);
    const pos = orig.line(clamp(at.line, 1, orig.lines)).from;
    let endA = 0;
    let endB = 0;
    for (const c of getChunks(state)?.chunks ?? []) {
      if (pos < c.fromA) break;
      if (pos < c.toA) return { pos: Math.min(c.fromB, doc.length), side: 0 };
      endA = c.toA;
      endB = c.toB;
    }
    // 旧文件里没有改动的行：在新内容里有对应的一行
    return { pos: doc.lineAt(clamp(endB + pos - endA, 0, doc.length)).to, side: 1 };
  }
  return { pos: doc.line(clamp(at.line, 1, doc.lines)).to, side: 1 };
}

/** 单栏视图里从 pos 开始的那块删除内容对应旧文件的哪几行 */
export function deletedLinesAt(state: EditorState, pos: number): { first: number; count: number } | null {
  const chunk = getChunks(state)?.chunks.find((c) => c.fromB === pos && c.fromA < c.toA);
  if (!chunk) return null;
  const orig = getOriginalDoc(state);
  const first = orig.lineAt(chunk.fromA).number;
  return { first, count: orig.lineAt(chunk.endA).number - first + 1 };
}

/** @codemirror/merge 对超过这个行数的删除块只显示头尾，行号对不上，不提供逐行评论 */
const MAX_DELETED_LINES = 2000;

function lineText(state: EditorState, layout: DiffCommentLayout, at: Target): string {
  const doc = layout === 'unified' && at.side === 'original' ? getOriginalDoc(state) : state.doc;
  return doc.line(clamp(at.line, 1, doc.lines)).text;
}

/** 当前折叠着的未改动区域 */
export function collapsedRanges(state: EditorState): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === 'function') continue;
    set.between(0, state.doc.length, (from, to, deco) => {
      // 折叠是差异视图里唯一的整块替换；merge 没有导出它的状态，只能这样认
      if (to > from && deco.spec.block) out.push({ from, to });
    });
  }
  return out;
}

// ───────────────────────────── 状态 ─────────────────────────────

interface CommentState {
  comments: readonly DiffComment[];
  drafts: readonly Draft[];
  hover: Target | null;
  decorations: DecorationSet;
}

function decorate(state: EditorState, comments: readonly DiffComment[], drafts: readonly Draft[]): DecorationSet {
  const options = state.facet(optionsFacet);
  if (!options || (!comments.length && !drafts.length)) return Decoration.none;
  const editing = new Map(drafts.flatMap((d) => (d.id ? [[d.id, d] as const] : [])));
  const place = (at: Target, widget: WidgetType) => {
    const { pos, side } = commentAnchor(state, options.layout, at);
    return Decoration.widget({ widget, block: true, side }).range(pos);
  };
  return Decoration.set(
    [
      // 同一处有多条（删除的多行共用一个位置）时按行号排，再按添加的先后
      ...[...comments]
        .sort((a, b) => a.line - b.line)
        .map((c) => {
          const draft = editing.get(c.id);
          return place(c, draft ? new DraftWidget(draft, options) : new CommentWidget(c, options));
        }),
      ...drafts.filter((d) => !d.id).map((d) => place(d, new DraftWidget(d, options))),
    ],
    true,
  );
}

export const commentField = StateField.define<CommentState>({
  create: () => ({ comments: [], drafts: [], hover: null, decorations: Decoration.none }),
  update(value, tr) {
    let { comments, drafts, hover } = value;
    for (const e of tr.effects) {
      if (e.is(setComments)) {
        comments = e.value;
        const ids = new Set(comments.map((c) => c.id));
        // 正在编辑的评论在别处被删掉了，编辑框也没有意义了
        if (drafts.some((d) => d.id && !ids.has(d.id))) drafts = drafts.filter((d) => !d.id || ids.has(d.id));
      } else if (e.is(addDraft)) drafts = [...drafts, e.value];
      else if (e.is(removeDraft)) drafts = drafts.filter((d) => d.key !== e.value);
      else if (e.is(setHover)) hover = e.value;
    }
    if (tr.docChanged || tr.reconfigured) hover = null;
    const moved = tr.docChanged || tr.reconfigured || comments !== value.comments || drafts !== value.drafts;
    if (!moved && hover === value.hover) return value;
    return { comments, drafts, hover, decorations: moved ? decorate(tr.state, comments, drafts) : value.decorations };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

let draftKey = 0;

function openDraft(view: EditorView, at: Target & { id?: string; text?: string }): void {
  const { drafts } = view.state.field(commentField);
  const existing = drafts.find((d) => (at.id ? d.id === at.id : !d.id && d.side === at.side && d.line === at.line));
  const key = existing?.key ?? ++draftKey;
  if (!existing) {
    const { doc, selection } = view.state;
    const ownLine = at.side === docSide(view.state.facet(optionsFacet)?.layout ?? 'unified');
    view.dispatch({
      effects: addDraft.of({ key, side: at.side, line: at.line, text: at.text ?? '', ...(at.id ? { id: at.id } : {}) }),
      // 写完后焦点回到编辑器，光标跟到这一行，键盘可以从这里接着往下看；选中了代码时不动它
      ...(ownLine && selection.main.empty ? { selection: { anchor: doc.line(clamp(at.line, 1, doc.lines)).from } } : {}),
    });
  }
  const field = view.dom.querySelector<HTMLTextAreaElement>(`[data-diff-draft="${key}"] textarea`);
  field?.focus();
  field?.setSelectionRange(field.value.length, field.value.length);
}

// ───────────────────────────── 评论块的 DOM ─────────────────────────────
// 编辑器的 widget 不在 React 树里，这里直接建元素；类名与组件库的按钮、输入框同源，外观一致

const CARD = 'rounded-md border border-border bg-surface font-sans text-sm text-primary whitespace-normal';

function button(label: string, variant: ButtonVariant, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = cn(buttonBase, buttonVariants[variant], 'h-6 gap-1 rounded-sm px-2 text-xs');
  el.textContent = label;
  el.addEventListener('click', onClick);
  return el;
}

function card(className: string, label: string): { root: HTMLElement; body: HTMLElement } {
  const root = document.createElement('div');
  // 上下间距用内边距：编辑器量 widget 高度时不含外边距，用外边距会让行号和代码错开
  root.className = 'py-1';
  // 外层撑满代码宽度，内层钉在可见区域左侧：横向滚动长代码行时评论不会跟着滚走
  const body = root.appendChild(document.createElement('div'));
  body.className = cn(CARD, className);
  body.style.cssText = 'position: sticky; left: var(--diff-card-left, 0); width: var(--diff-card-width, 100%);';
  body.setAttribute('role', 'group');
  body.setAttribute('aria-label', label);
  return { root, body };
}

const labelOf = (s: UiStrings, at: Target): string =>
  at.side === 'original' ? s.diffCommentOnOriginal(at.line) : s.diffCommentOnLine(at.line);

/** 评论块（已添加的和正在写的） */
abstract class CardWidget extends WidgetType {}

class CommentWidget extends CardWidget {
  constructor(
    readonly comment: DiffComment,
    readonly options: Options,
  ) {
    super();
  }
  override eq(o: CommentWidget): boolean {
    const [a, b] = [this.comment, o.comment];
    return a.id === b.id && a.text === b.text && a.line === b.line && a.side === b.side && this.options.strings === o.options.strings;
  }
  override get estimatedHeight(): number {
    return 64;
  }
  override toDOM(view: EditorView): HTMLElement {
    const { comment, options } = this;
    const { strings, handlers, layout } = options;
    const label = labelOf(strings, comment);
    const { root, body } = card('flex items-start gap-2 py-1.5 pr-1.5 pl-3', label);
    const main = body.appendChild(document.createElement('div'));
    main.className = 'min-w-0 flex-1 py-0.5 select-text';
    // 单栏视图里删除的多行共用一个位置，要写明评论的是哪一行
    if (layout === 'unified' && comment.side === 'original') {
      const where = main.appendChild(document.createElement('div'));
      where.className = 'text-xs text-tertiary';
      where.textContent = label;
    }
    const text = main.appendChild(document.createElement('div'));
    text.className = 'whitespace-pre-wrap wrap-anywhere';
    text.textContent = comment.text;
    const actions = body.appendChild(document.createElement('div'));
    actions.className = 'flex shrink-0 items-center';
    if (handlers.current.onEdit) actions.appendChild(button(strings.diffCommentEdit, 'ghost', () => openDraft(view, comment)));
    if (handlers.current.onDelete) {
      actions.appendChild(
        button(strings.diffCommentDelete, 'ghost', () => {
          handlers.current.onDelete?.(comment.id);
          // 按钮随评论一起消失，焦点要有去处，否则键盘操作从头开始
          view.focus();
        }),
      );
    }
    return root;
  }
}

const MAX_FIELD_HEIGHT = 200;

class DraftWidget extends CardWidget {
  constructor(
    readonly draft: Draft,
    readonly options: Options,
  ) {
    super();
  }
  override eq(o: DraftWidget): boolean {
    return this.draft.key === o.draft.key && this.options.strings === o.options.strings;
  }
  override get estimatedHeight(): number {
    return 84;
  }
  override toDOM(view: EditorView): HTMLElement {
    const { draft, options } = this;
    const { strings, handlers } = options;
    const label = labelOf(strings, draft);
    const { root, body } = card('p-2', label);
    root.dataset.diffDraft = String(draft.key);

    const field = body.appendChild(document.createElement('textarea'));
    field.className = cn(fieldBase, 'block resize-none px-2.5 py-1.5 leading-relaxed');
    field.rows = 1;
    field.placeholder = strings.diffCommentPlaceholder;
    field.setAttribute('aria-label', label);
    field.value = draft.text;

    const close = (): void => {
      view.dispatch({ effects: removeDraft.of(draft.key) });
      view.focus();
    };
    const submit = (): void => {
      const text = field.value.trim();
      if (!text) return;
      if (draft.id) handlers.current.onEdit?.(draft.id, text);
      else handlers.current.onAdd?.({ side: draft.side, line: draft.line, lineText: lineText(view.state, options.layout, draft), text });
      close();
    };

    const actions = body.appendChild(document.createElement('div'));
    actions.className = 'mt-2 flex items-center justify-end gap-1.5';
    actions.appendChild(button(strings.diffCommentCancel, 'ghost', close));
    const ok = actions.appendChild(button(draft.id ? strings.diffCommentSave : strings.diffAddComment, 'primary', submit));

    const sync = (): void => {
      draft.text = field.value;
      ok.disabled = !field.value.trim();
      field.style.height = 'auto';
      // 还没挂到页面上时量不到高度，保持一行，由下面的 rAF 再量一次
      if (field.scrollHeight) field.style.height = `${Math.min(field.scrollHeight + 2, MAX_FIELD_HEIGHT)}px`;
      view.requestMeasure();
    };
    field.addEventListener('input', sync);
    field.addEventListener('keydown', (e) => {
      // 输入法选词时的回车和 Esc 属于输入法；keyCode 229 兜住 isComposing 已先变成 false 的情况
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // 全局的 Esc 是停止生成，取消评论不该触发它
        e.stopPropagation();
        close();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        // Ctrl/⌘+Enter 也先把这条加上，再继续冒泡给外层去提交全部评论
        if (!e.ctrlKey && !e.metaKey) e.preventDefault();
        submit();
      }
    });
    sync();
    requestAnimationFrame(() => field.isConnected && sync());
    return root;
  }
}

// ───────────────────────────── 行首的「+」 ─────────────────────────────

function plusIcon(): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'aria-hidden': 'true', class: 'size-3' })) {
    svg.setAttribute(k, v);
  }
  const path = svg.appendChild(document.createElementNS(ns, 'path'));
  path.setAttribute('d', 'M5 12h14M12 5v14');
  return svg;
}

class AddMarker extends GutterMarker {
  constructor(
    readonly at: Target,
    readonly label: string,
    /** 距这一格顶部几行：一整块删除的内容在行号栏里只占一格 */
    readonly offset = 0,
  ) {
    super();
  }
  override eq(o: AddMarker): boolean {
    return this.at.side === o.at.side && this.at.line === o.at.line && this.offset === o.offset && this.label === o.label;
  }
  override toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('button');
    el.type = 'button';
    // 行号栏对读屏是隐藏的，里面不放可聚焦元素；键盘用 Alt+C
    el.tabIndex = -1;
    // 提示按平台的写法显示（macOS 是 ⌥C）；aria-keyshortcuts 是给辅助技术的规范写法，保持 Alt+C
    el.title = `${this.label} (${formatShortcut('Alt+C')})`;
    el.className = 'flex size-4 cursor-pointer items-center justify-center rounded-sm bg-accent text-on-accent shadow-control hover:bg-accent-hover';
    const lh = view.defaultLineHeight;
    el.style.marginTop = `${this.offset * lh + Math.max(0, (lh - 16) / 2)}px`;
    el.appendChild(plusIcon());
    // 按下时不抢焦点，否则先选中一段代码再点「+」会丢掉选区
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('click', () => openDraft(view, this.at));
    return el;
  }
}

const docSide = (layout: DiffCommentLayout): DiffSide => (layout === 'original' ? 'original' : 'modified');

/** 鼠标所在高度对应哪一行；落在评论块、折叠条、文末空白上时没有 */
function targetAt(view: EditorView, clientY: number): Target | null {
  const options = view.state.facet(optionsFacet);
  const y = clientY - view.documentTop;
  if (!options || y < 0 || y > view.contentHeight) return null;
  const block = view.elementAtHeight(y);
  if (y < block.top || y > block.bottom) return null;
  if (block.type === BlockType.Text) return { side: docSide(options.layout), line: view.state.doc.lineAt(block.from).number };
  const del = deletedBlock(view.state, options, block);
  if (!del) return null;
  return { side: 'original', line: del.first + clamp(Math.floor(((y - block.top) / block.height) * del.count), 0, del.count - 1) };
}

function deletedBlock(state: EditorState, options: Options, block: BlockInfo): { first: number; count: number } | null {
  if (options.layout !== 'unified' || block.length > 0 || block.widget instanceof CardWidget) return null;
  const del = deletedLinesAt(state, block.from);
  return del && del.count <= MAX_DELETED_LINES ? del : null;
}

const hoverPlugin = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      view.scrollDOM.addEventListener('mousemove', this.move);
      view.scrollDOM.addEventListener('mouseleave', this.leave);
      this.measureCards();
    }
    update(u: ViewUpdate): void {
      if (u.geometryChanged) this.measureCards();
    }
    destroy(): void {
      this.view.scrollDOM.removeEventListener('mousemove', this.move);
      this.view.scrollDOM.removeEventListener('mouseleave', this.leave);
    }
    private readonly move = (e: MouseEvent): void => {
      // 拖选代码时不跟着闪
      if (e.buttons === 0) this.hover(targetAt(this.view, e.clientY));
    };
    private readonly leave = (): void => this.hover(null);
    private hover(next: Target | null): void {
      const cur = this.view.state.field(commentField).hover;
      if (cur?.side === next?.side && cur?.line === next?.line) return;
      this.view.dispatch({ effects: setHover.of(next) });
    }
    /** 评论块按可见宽度排版，而不是按最长那行代码的宽度 */
    private measureCards(): void {
      this.view.requestMeasure({
        key: this,
        read: (v) => ({ total: v.scrollDOM.clientWidth, left: v.scrollDOM.querySelector<HTMLElement>('.cm-gutters')?.offsetWidth ?? 0 }),
        write: ({ total, left }, v) => {
          v.dom.style.setProperty('--diff-card-left', `calc(${left}px + var(--spacing) * 2)`);
          v.dom.style.setProperty('--diff-card-width', `min(calc(${total - left}px - var(--spacing) * 4), 560px)`);
        },
      });
    }
  },
);

function addGutter(options: Options): Extension {
  const { layout, strings } = options;
  const side = docSide(layout);
  return gutter({
    class: 'cm-commentGutter',
    lineMarker(view, block) {
      const { doc, selection } = view.state;
      const { hover } = view.state.field(commentField);
      const line = doc.lineAt(block.from).number;
      const hovered = hover?.side === side && hover.line === line;
      // 键盘移动光标时也显示，让人看见 Alt+C 会加在哪一行；鼠标点出来的焦点不算，那时已有悬停的「+」
      const current = view.contentDOM.matches(':focus-visible') && doc.lineAt(selection.main.head).number === line;
      return hovered || current ? new AddMarker({ side, line }, strings.diffAddComment) : null;
    },
    widgetMarker(view, _widget, block) {
      const { hover } = view.state.field(commentField);
      if (hover?.side !== 'original') return null;
      const del = deletedBlock(view.state, options, block);
      const offset = del ? hover.line - del.first : -1;
      return del && offset >= 0 && offset < del.count ? new AddMarker(hover, strings.diffAddComment, offset) : null;
    },
    lineMarkerChange: (u) => u.focusChanged || u.selectionSet || u.startState.field(commentField).hover !== u.state.field(commentField).hover,
  });
}

/** 差异编辑器的评论扩展。评论内容由 syncDiffComments 送进来 */
export function diffComments(options: Options): Extension {
  return [
    optionsFacet.of(options),
    commentField,
    hoverPlugin,
    EditorView.theme({
      '.cm-commentGutter': { width: '20px' },
      '.cm-commentGutter .cm-gutterElement': { padding: '0 2px' },
    }),
    options.canAdd
      ? [
          addGutter(options),
          // 只读编辑器默认不能聚焦，键盘就到不了任何一行
          EditorView.contentAttributes.of({ tabindex: '0', 'aria-keyshortcuts': 'Alt+C' }),
          EditorView.domEventHandlers({
            keydown(e, view) {
              // 看 code 而不是 key：macOS 上 ⌥C 打出来的是 ç
              if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyC') return false;
              e.preventDefault();
              openDraft(view, { side: docSide(options.layout), line: view.state.doc.lineAt(view.state.selection.main.head).number });
              return true;
            },
          }),
        ]
      : [],
  ];
}

/**
 * 更新评论，并展开被评论的行所在的折叠区域（整段展开：merge 不支持只展开其中一部分）。
 * 并排视图传入左右两个编辑器：折叠是成对的，要一起展开，否则两边对不齐。
 */
export function syncDiffComments(views: readonly EditorView[], comments: readonly DiffComment[]): void {
  const ranges = views.map((v) => collapsedRanges(v.state));
  const open = new Set<number>();
  views.forEach((view, i) => {
    const layout = view.state.facet(optionsFacet)?.layout;
    if (!layout) return;
    const own = layout === 'unified' ? comments : comments.filter((c) => c.side === layout);
    view.dispatch({ effects: setComments.of(own) });
    for (const c of own) {
      const { pos } = commentAnchor(view.state, layout, c);
      const at = ranges[i]!.findIndex((r) => r.from <= pos && pos <= r.to);
      if (at >= 0) open.add(at);
    }
  });
  if (!open.size) return;
  views.forEach((view, i) => {
    const effects = [...open].flatMap((at) => ranges[i]![at] ?? []).map((r) => uncollapseUnchanged.of(r.from));
    view.dispatch({ effects });
  });
}
