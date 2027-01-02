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

/** 不启动本机的 shell，而是启动别的程序（远程项目：ssh / wsl.exe） */
export interface TerminalLaunch {
  file: string;
  args: string[];
  env?: Record<string, string>;
  /** 对方的 shell 就绪后先送进去的一行（进到项目目录） */
  firstLine?: string;
}

/** 输出停了这么久，就当对方在等输入了 */
const READY_QUIET_MS = 400;

/** ssh 在问密码、口令、验证码或要不要信任主机：这时送进去的字会被当成回答，得等用户自己答完 */
const ASKING = /password|passphrase|passcode|verification code|\(yes\/no|continue connecting/i;

/** 最后一行的文字，去掉颜色和光标控制 */
function lastLine(output: string): string {
  // eslint-disable-next-line no-control-regex -- 要去掉的就是终端控制序列
  const plain = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  return plain.slice(plain.lastIndexOf('\n') + 1);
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

  create(cwd: string, launch?: TerminalLaunch): string {
    const id = newId('term');
    const { file, args } = launch ?? terminalShell();
    const env = { ...process.env, ...(launch?.env ?? {}), TERM: 'xterm-256color' } as NodeJS.ProcessEnv;
    const pty = this.loadPty();
    if (pty) {
      const p = pty.spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd, env });
      const greet = launch?.firstLine ? this.sendWhenReady(id, p, launch.firstLine) : undefined;
      p.onData((d) => {
        greet?.saw(d);
        this.onData(id, d);
      });
      p.onExit((e) => {
        greet?.cancel();
        this.terms.delete(id);
        this.onExit(id, e.exitCode);
      });
      this.terms.set(id, p);
      return id;
    }
    // ssh 要有终端才能交互；管道模式下连上了也用不了
    if (launch) throw new Error(mt('terminal.remoteNeedsPty'));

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

  /**
   * 等对方的 shell 就绪再送一行。不能一启动就送：ssh 还在连接，正问密码或主机指纹时，这一行会被当成回答。
   * 判断办法是「有过输出、之后安静了一小会儿、最后一行不像在提问」——在提问就接着等，用户答完后会有新的输出。
   */
  private sendWhenReady(id: string, p: PtyLike, line: string): { saw(data: string): void; cancel(): void } {
    let tail = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    return {
      saw: (data) => {
        if (done) return;
        tail = (tail + data).slice(-400);
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (done || !this.terms.has(id) || ASKING.test(lastLine(tail))) return;
          done = true;
          p.write(`${line}\r`);
        }, READY_QUIET_MS);
      },
      cancel: () => {
        done = true;
        clearTimeout(timer);
      },
    };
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
