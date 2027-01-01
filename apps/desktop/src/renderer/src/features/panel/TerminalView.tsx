import { useEffect, useRef, useState, type ReactElement } from 'react';
import { isTerminalPassthrough } from '../command/use-shortcuts';
import { Eraser, RotateCcw } from 'lucide-react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { IconButton, useResolvedTheme } from '@huaye/ui';
import { api, isMac, onEvent } from '../../lib/api';
import { t } from '../../i18n/core';
import { useT } from '../../i18n';

interface Session {
  id: string | null;
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  exited: boolean;
  /** 正在启动：这时再点「重新启动」会开出两个终端，前一个没人管 */
  starting: boolean;
  offs: Array<() => void>;
}

/** 每个项目一个常驻终端：切换面板标签或收起面板时不丢失会话 */
const sessions = new Map<string, Session>();

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** xterm 需要具体色值，从设计 token 运行时读取以跟随明暗主题 */
function themeFromTokens(): ITheme {
  return {
    background: cssVar('--bg-surface'),
    foreground: cssVar('--text-primary'),
    cursor: cssVar('--accent'),
    cursorAccent: cssVar('--bg-surface'),
    selectionBackground: cssVar('--accent-soft'),
  };
}

async function start(projectId: string, s: Session): Promise<void> {
  if (s.starting) return;
  s.starting = true;
  s.exited = false;
  s.offs.forEach((off) => off());
  let id: string;
  try {
    id = await api.terminal.create(projectId);
  } catch (e) {
    // 找不到 shell 这类失败要写在终端里：否则只是一块空白，看不出发生了什么
    s.id = null;
    s.exited = true;
    s.offs = [];
    const reason = e instanceof Error ? e.message : String(e);
    s.term.write(`\x1b[31m${t('terminal.startFailed', { reason })}\x1b[0m\r\n`);
    return;
  } finally {
    s.starting = false;
  }
  s.id = id;
  s.offs = [
    onEvent('terminal:data', (e) => e.id === id && s.term.write(e.data)),
    onEvent('terminal:exit', (e) => {
      if (e.id !== id) return;
      s.exited = true;
      const msg = e.code !== null ? t('terminal.exitedWithCode', { code: e.code }) : t('terminal.exited');
      s.term.write(`\r\n\x1b[2m[${msg}]\x1b[0m\r\n`);
    }),
  ];
  void api.terminal.resize(id, s.term.cols, s.term.rows);
}

function getSession(projectId: string): Session {
  const existing = sessions.get(projectId);
  if (existing) return existing;
  const el = document.createElement('div');
  el.style.width = '100%';
  el.style.height = '100%';
  const term = new Terminal({
    fontFamily: cssVar('--font-code') || 'monospace',
    fontSize: 12,
    lineHeight: 1.25,
    cursorBlink: true,
    allowProposedApi: false,
    scrollback: 5000,
    theme: themeFromTokens(),
    // 没有给 16 个 ANSI 色各配一套亮色 / 暗色的值：默认色是按深色背景调的，亮色主题下彩色提示符（亮绿、浅蓝）在白底上几乎看不清。
    // 让 xterm 自己把对比度不够的前景色压暗或提亮，256 色和真彩色的输出也一并受益
    minimumContrastRatio: 4.5,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  const s: Session = { id: null, term, fit, el, exited: false, starting: false, offs: [] };
  term.onData((data) => {
    if (s.exited) {
      if (data === '\r') void start(projectId, s);
      return;
    }
    if (s.id) void api.terminal.write(s.id, data);
  });
  term.onResize(({ cols, rows }) => s.id && void api.terminal.resize(s.id, cols, rows));
  // 有选区时复制，否则交给 shell 作为中断信号。macOS 上复制是 ⌘C，Ctrl+C 永远是中断
  term.attachCustomKeyEventHandler((e) => {
    // 面板和会话的快捷键在终端里也要能用：返回 false 让 xterm 不处理，事件继续冒泡给全局快捷键
    if (isTerminalPassthrough(e)) return false;
    if (e.type === 'keydown' && (isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'c' && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    return true;
  });
  sessions.set(projectId, s);
  void start(projectId, s);
  return s;
}

export function TerminalView({ projectId }: { projectId: string }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const theme = useResolvedTheme();
  const tr = useT();
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const s = getSession(projectId);
    el.appendChild(s.el);
    setSession(s);
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) s.fit.fit();
    });
    ro.observe(el);
    requestAnimationFrame(() => {
      s.fit.fit();
      s.term.focus();
    });
    return () => {
      ro.disconnect();
      s.el.remove();
    };
  }, [projectId]);

  useEffect(() => {
    if (session) session.term.options.theme = themeFromTokens();
  }, [theme, session]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex h-8 shrink-0 items-center justify-end gap-0.5 border-b border-border px-2">
        <IconButton size="xs" label={tr('terminal.clear')} icon={<Eraser />} onClick={() => session?.term.clear()} />
        <IconButton
          size="xs"
          label={tr('terminal.restart')}
          icon={<RotateCcw />}
          onClick={() => {
            if (!session || session.starting) return;
            if (session.id) void api.terminal.kill(session.id);
            session.term.reset();
            void start(projectId, session);
          }}
        />
      </div>
      <div ref={host} className="min-h-0 flex-1 px-2 py-1.5" />
    </div>
  );
}
