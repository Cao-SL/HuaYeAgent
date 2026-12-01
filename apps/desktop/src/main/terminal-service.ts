import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import { newId } from '@huaye/shared';
import { mt } from './i18n';

interface PtyLike {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    opts: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv },
  ): PtyLike & { onData(cb: (d: string) => void): void; onExit(cb: (e: { exitCode: number }) => void): void };
}

/**
 * 内置终端。优先使用 node-pty（真正的伪终端，支持交互程序）；
 * 未安装或原生模块加载失败时退化为管道模式，仍可执行普通命令。
 */
export class TerminalService {
  private readonly terms = new Map<string, PtyLike>();
  private pty: NodePtyModule | null | undefined;

  constructor(
    private readonly onData: (id: string, data: string) => void,
    private readonly onExit: (id: string, code: number | null) => void,
  ) {}

  private loadPty(): NodePtyModule | null {
    if (this.pty !== undefined) return this.pty;
    try {
      const req = createRequire(__filename);
      this.pty = req('node-pty') as NodePtyModule;
    } catch (e) {
      // 打包后 node-pty 缺失或 ABI 不匹配只会静默退化，留一行日志便于排查
      console.warn('[terminal] node-pty 加载失败，使用管道模式：', e instanceof Error ? e.message : e);
      this.pty = null;
    }
    return this.pty;
  }

  private shell(): { file: string; args: string[] } {
    if (process.platform === 'win32') {
      return { file: 'powershell.exe', args: ['-NoLogo'] };
    }
    return { file: process.env.SHELL || '/bin/bash', args: ['-i'] };
  }

  create(cwd: string): string {
    const id = newId('term');
    const { file, args } = this.shell();
    const env = { ...process.env, TERM: 'xterm-256color' } as NodeJS.ProcessEnv;
    const pty = this.loadPty();
    if (pty) {
      const p = pty.spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd, env });
      p.onData((d) => this.onData(id, d));
      p.onExit((e) => {
        this.terms.delete(id);
        this.onExit(id, e.exitCode);
      });
      this.terms.set(id, p);
      return id;
    }

    // 管道模式：没有回显，由这里补上，让体验接近终端
    const child: ChildProcessWithoutNullStreams = spawn(file, process.platform === 'win32' ? ['-NoLogo', '-NoExit', '-Command', '-'] : args, {
      cwd,
      env,
      windowsHide: true,
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => this.onData(id, d.replace(/\r?\n/g, '\r\n')));
    child.stderr.on('data', (d: string) => this.onData(id, d.replace(/\r?\n/g, '\r\n')));
    child.on('exit', (code) => {
      this.terms.delete(id);
      this.onExit(id, code);
    });
    let line = '';
    this.terms.set(id, {
      write: (data) => {
        for (const ch of data) {
          if (ch === '\r') {
            this.onData(id, '\r\n');
            child.stdin.write(line + '\n');
            line = '';
          } else if (ch === '\x7f' || ch === '\b') {
            if (line.length) {
              line = line.slice(0, -1);
              this.onData(id, '\b \b');
            }
          } else if (ch === '\x03') {
            line = '';
            this.onData(id, '^C\r\n');
          } else if (ch >= ' ' || ch === '\t') {
            line += ch;
            this.onData(id, ch);
          }
        }
      },
      resize: () => undefined,
      kill: () => child.kill(),
    });
    this.onData(id, `\x1b[2m${mt('terminal.pipeMode')}\x1b[0m\r\n`);
    return id;
  }

  write(id: string, data: string): void {
    this.terms.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    try {
      this.terms.get(id)?.resize(cols, rows);
    } catch {
      // 进程已退出时 resize 会抛错，忽略
    }
  }

  kill(id: string): void {
    this.terms.get(id)?.kill();
    this.terms.delete(id);
  }

  killAll(): void {
    for (const id of [...this.terms.keys()]) this.kill(id);
  }
}
