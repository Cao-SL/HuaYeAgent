import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { newId } from '@huaye/shared';
import { mt } from './i18n';
import { systemBin } from './resolve-bin';

interface PtyLike {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    opts: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv },
  ): PtyLike & { onData(cb: (d: string) => void): void; onExit(cb: (e: { exitCode: number }) => void): void };
}

/**
 * spawn-helper 缺少可执行位时 node-pty 报 posix_spawnp failed。打包时 afterPack 已修正，
 * 这里兜底开发环境（例如从 Windows 拷来的 node_modules）；asar 内的文件实际位于 app.asar.unpacked。
 */
export function ensureSpawnHelperExecutable(
  entry: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string[] {
  const root = join(dirname(entry), '..').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const fixed: string[] = [];
  for (const p of [
    join(root, 'prebuilds', `${platform}-${arch}`, 'spawn-helper'),
    join(root, 'build', 'Release', 'spawn-helper'),
  ]) {
    try {
      if (!existsSync(p)) continue;
      try {
        accessSync(p, constants.X_OK);
      } catch {
        chmodSync(p, 0o755);
        fixed.push(p);
      }
    } catch {
      // 只读位置（例如签名后的系统目录）改不了就算了，让 node-pty 自己报错
    }
  }
  return fixed;
}

/** Windows 上必须是绝对路径：终端的工作目录就是项目，只给名字会先运行项目里的 powershell.exe */
export function terminalShell(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists?: (p: string) => boolean,
): { file: string; args: string[] } {
  if (platform === 'win32') {
    try {
      return { file: systemBin('WindowsPowerShell\\v1.0\\powershell.exe', env, exists), args: ['-NoLogo'] };
    } catch {
      throw new Error(mt('terminal.noShell'));
    }
  }
  // macOS 的终端应用惯例是登录 shell（读 .zprofile，Homebrew 的 PATH 就写在那里）；默认 shell 自 Catalina 起是 zsh
  if (platform === 'darwin') return { file: env.SHELL || '/bin/zsh', args: ['-l'] };
  return { file: env.SHELL || '/bin/bash', args: ['-i'] };
}

/**
 * 内置终端。优先使用 node-pty（真正的伪终端，支持交互程序）；
 * 未安装或原生模块加载失败时退化为管道模式，仍可执行普通命令。
 */
export class TerminalService {
  private readonly terms = new Map<string, PtyLike>();

  constructor(
    private readonly onData: (id: string, data: string) => void,
    private readonly onExit: (id: string, code: number | null) => void,
    /** 测试注入；null 表示用管道模式 */
    private pty?: NodePtyModule | null,
  ) {}

  private loadPty(): NodePtyModule | null {
    if (this.pty !== undefined) return this.pty;
    try {
      const req = createRequire(__filename);
      this.pty = req('node-pty') as NodePtyModule;
      if (process.platform !== 'win32') ensureSpawnHelperExecutable(req.resolve('node-pty'));
    } catch (e) {
      // 打包后 node-pty 缺失或 ABI 不匹配只会静默退化，留一行日志便于排查
      console.warn('[terminal] node-pty 加载失败，使用管道模式：', e instanceof Error ? e.message : e);
      this.pty = null;
    }
    return this.pty;
  }

  create(cwd: string): string {
    const id = newId('term');
    const { file, args } = terminalShell();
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
    const child: ChildProcessWithoutNullStreams = spawn(
      file,
      process.platform === 'win32' ? ['-NoLogo', '-NoExit', '-Command', '-'] : args,
      {
        cwd,
        env,
        windowsHide: true,
      },
    );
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
