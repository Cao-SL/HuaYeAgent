import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { CLI_INSTALL_COMMAND, cliUpdateCommand, detectClaudeCli, MIN_CLI_VERSION, type CliCommand, type CliDetection } from '@huaye/claude-cli';
import { killProcessTree } from '@huaye/sandbox';
import type { CliInfo, CliInstallMethod, CliLatest, CliStatus, CliUpdateState } from '../shared/api';
import { mt } from './i18n';
import { resolveBin } from './resolve-bin';

const CommandSchema = z.object({
  path: z.string().min(1),
  prefixArgs: z.array(z.string()).optional(),
  installMethod: z.enum(['npm', 'native', 'homebrew', 'winget', 'unknown']).optional() satisfies z.ZodType<CliInstallMethod | undefined>,
});

/** 测试用：指定启动命令（JSON），不依赖本机是否安装。格式不对时当作没设置 */
export function commandOverride(raw: string | undefined): (CliCommand & { installMethod?: CliInstallMethod }) | undefined {
  if (!raw) return undefined;
  try {
    return CommandSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

async function detectInstalled(): Promise<CliDetection> {
  const override = commandOverride(process.env.HUAYE_CLAUDE_CLI);
  if (!override) return detectClaudeCli(process.env);
  const { installMethod, ...command } = override;
  // 之后会以项目目录为工作目录启动，只写了名字时不能留给系统去找
  if (!isAbsolute(command.path)) {
    try {
      command.path = resolveBin(command.path);
    } catch {
      return { ok: false, reason: 'not_found' };
    }
  }
  const d = await detectClaudeCli(process.env, command);
  return installMethod && 'command' in d ? { ...d, installMethod } : d;
}

/** npm 包和官方安装是同一个程序、同一个版本号，所以各种安装方式都以它为准 */
const LATEST_URL = 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest';
const LATEST_TIMEOUT_MS = 8_000;
const LATEST_TTL_MS = 6 * 60 * 60 * 1000;
const LatestSchema = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) });
const UrlSchema = z.url({ protocol: /^https?$/ });

/** null 表示不查：模拟模式（e2e）不能访问真实网络 */
function latestUrl(): string | null {
  const custom = UrlSchema.safeParse(process.env.HUAYE_CLI_LATEST_URL).data;
  return custom ?? (process.env.HUAYE_MOCK === '1' ? null : LATEST_URL);
}

const UPDATE_TIMEOUT_MIN = 5;
const UPDATE_MAX_OUTPUT = 1024 * 1024;
const OUTPUT_TAIL_LINES = 20;
/** 设置了任何一个，claude update 都可能什么也不做；应用自己可能是从带着它们的环境里启动的 */
const UPDATE_BLOCKERS = new Set(['DISABLE_AUTOUPDATER', 'DISABLE_UPDATES', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']);
/** claude update 对它们不做升级，要用各自的包管理器 */
const PACKAGE_MANAGED = new Set<CliInstallMethod | undefined>(['homebrew', 'winget']);

export interface UpdateExecOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export interface UpdateExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** 进程没能启动 */
  launchError?: string;
}

export function execUpdate(file: string, args: string[], o: UpdateExecOptions): Promise<UpdateExecResult> {
  return new Promise((resolve) => {
    let timedOut = false;
    const child = execFile(file, args, { cwd: o.cwd, env: o.env, maxBuffer: UPDATE_MAX_OUTPUT, windowsHide: true }, (err, stdout, stderr) => {
      clearTimeout(timer);
      resolve({
        code: !err ? 0 : typeof err.code === 'number' ? err.code : null,
        stdout,
        stderr,
        timedOut,
        ...(err && 'syscall' in err ? { launchError: err.message } : {}),
      });
    });
    // 不用 execFile 自带的超时：它只结束 claude 自己，它启动的 npm 会继续改文件
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, o.timeoutMs);
    // 万一有提问，读到文件结尾会直接结束，而不是一直等到超时
    child.stdin?.on('error', () => undefined);
    child.stdin?.end();
  });
}

function outputTail(r: Pick<UpdateExecResult, 'stdout' | 'stderr'>): string {
  // 进度条用单独的回车覆盖同一行
  const lines = stripVTControlCharacters(`${r.stdout}\n${r.stderr}`).split(/\r\n|\n|\r/).map((l) => l.trimEnd());
  return lines.filter(Boolean).slice(-OUTPUT_TAIL_LINES).join('\n');
}

export interface ClaudeCliOptions {
  /** 查最新版本用。不给就不查 */
  fetch?(url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<Pick<Response, 'ok' | 'text'>>;
  exec?: typeof execUpdate;
  /** CliInfo 变了；内容没变时不会调用 */
  emit?(info: CliInfo): void;
}

/** 检测本机的 Claude CLI 并缓存结果（每轮对话都要用到，而启动一次进程要几百毫秒），以及查看新版本、更新。 */
export class ClaudeCliService {
  private cached: Promise<CliDetection> | null = null;
  /** 最近一次完成的检测 */
  private last: CliDetection | null = null;
  private latest: CliLatest = { state: 'unknown' };
  private checking: Promise<void> | null = null;
  private updateState: CliUpdateState = { state: 'idle' };
  private updating = false;
  /** 更新进行期间有值，结束时兑现；要启动 CLI 的一方据此等待 */
  private updateDone: Promise<void> | null = null;
  /** 正在由 CLI 运行的对话数 */
  private runs = 0;
  private emitted = '';

  constructor(
    private readonly detectFn: () => Promise<CliDetection> = detectInstalled,
    private readonly o: ClaudeCliOptions = {},
  ) {}

  detect(refresh = false): Promise<CliDetection> {
    // 更新途中程序文件可能正被替换，这时检测会误报不可用；结束后本来就会重新检测
    if ((refresh && !this.updating) || !this.cached) {
      const p = this.detectFn();
      this.cached = p;
      p.then(
        (d) => {
          if (this.cached !== p) return;
          this.last = d;
          this.changed();
        },
        () => undefined,
      );
    }
    return this.cached;
  }

  /** CLI 可能在应用运行期间被卸载或升级，运行出错后下一轮重新检测 */
  invalidate(): void {
    this.cached = null;
  }

  async status(refresh = false): Promise<CliStatus> {
    return toStatus(await this.detect(refresh));
  }

  async info(refresh = false): Promise<CliInfo> {
    return this.snapshot(await this.detect(refresh));
  }

  /**
   * 登记一轮由 CLI 运行的对话，直到它结束（包括出错和取消）。
   * 先登记、再等正在进行的更新、最后才启动：登记之后 update() 不会再开始；
   * 已经开始的更新正在替换可执行文件，这时启动 CLI 可能起不来，Windows 上还会锁住文件把更新弄坏。
   */
  async track<T>(start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    this.runs++;
    this.changed();
    try {
      const updating = this.updateDone;
      // 用户按了停止就不再等；start 仍然要调，由它按已取消收尾
      if (updating && !signal?.aborted) {
        await new Promise<void>((resolve) => {
          const stop = (): void => resolve();
          signal?.addEventListener('abort', stop, { once: true });
          void updating.then(() => {
            signal?.removeEventListener('abort', stop);
            resolve();
          });
        });
      }
      return await start();
    } finally {
      this.runs--;
      this.changed();
    }
  }

  async checkLatest(force = false): Promise<CliInfo> {
    const url = latestUrl();
    // 查询失败不算数：下次打开页面时网络可能已经好了
    const fresh = this.latest.state === 'ok' && Date.now() - this.latest.checkedAt < LATEST_TTL_MS;
    if (url && this.o.fetch && (force || !fresh)) {
      this.checking ??= this.fetchLatest(url, this.o.fetch).finally(() => (this.checking = null));
      await this.checking;
    }
    return this.info();
  }

  async update(): Promise<CliInfo> {
    if (this.updating) return this.info();
    this.updating = true;
    let release = (): void => undefined;
    this.updateDone = new Promise<void>((resolve) => (release = resolve));
    try {
      const before = await this.detect();
      if (!('command' in before) || PACKAGE_MANAGED.has(before.installMethod) || this.runs) return this.snapshot(before);
      this.setUpdate({ state: 'running', startedAt: Date.now() });

      const result = await this.runUpdate(before.command);
      this.invalidate();
      const after = await this.detect();
      if (result.message !== undefined || !('version' in after)) {
        this.setUpdate({ state: 'failed', message: result.message ?? mt('cli.update.broken'), output: result.output, finishedAt: Date.now() });
      } else {
        const changed = after.version !== before.version;
        this.setUpdate({ state: 'done', from: before.version, to: after.version, changed, finishedAt: Date.now() });
        // 之前查到的可能比刚装上的还旧。不等它：更新已经结束，查询慢不该拖住界面
        if (changed) void this.checkLatest(true);
      }
      return this.snapshot(after);
    } finally {
      this.updating = false;
      this.updateDone = null;
      release();
    }
  }

  /** message 有值表示失败 */
  private async runUpdate(command: CliCommand): Promise<{ message?: string; output: string }> {
    // 工作目录换成了主目录，相对路径会指向别的文件
    if (!isAbsolute(command.path)) return { message: mt('cli.update.launch', { reason: command.path }), output: '' };
    try {
      const r = await (this.o.exec ?? execUpdate)(command.path, [...(command.prefixArgs ?? []), 'update'], {
        // 不用当前目录：从项目文件夹启动应用时那就是项目，更新过程中按名字启动的 npm 会先在那里找
        cwd: homedir(),
        env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !UPDATE_BLOCKERS.has(k.toUpperCase()))),
        timeoutMs: UPDATE_TIMEOUT_MIN * 60_000,
      });
      const output = outputTail(r);
      if (r.timedOut) return { message: mt('cli.update.timeout', { minutes: UPDATE_TIMEOUT_MIN }), output };
      if (r.launchError !== undefined) return { message: mt('cli.update.launch', { reason: r.launchError }), output };
      return r.code === 0 ? { output } : { message: mt('cli.update.failed'), output };
    } catch (e) {
      return { message: mt('cli.update.launch', { reason: e instanceof Error ? e.message : String(e) }), output: '' };
    }
  }

  private async fetchLatest(url: string, fetch: NonNullable<ClaudeCliOptions['fetch']>): Promise<void> {
    const ctrl = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout');
        ctrl.abort();
      }, LATEST_TIMEOUT_MS);
    });
    const read = async () => {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: ctrl.signal });
      return res.ok ? await res.text() : '';
    };
    const fail = (message: string): CliLatest => ({ state: 'error', message, checkedAt: Date.now() });
    try {
      // 超时要连同读取内容一起算，也不能指望对方理会取消信号
      const body = await Promise.race([read(), timeout]);
      const version = body === 'timeout' ? undefined : parseLatest(body);
      if (body === 'timeout') this.latest = fail(mt('cli.latest.timeout'));
      else this.latest = version ? { state: 'ok', version, checkedAt: Date.now() } : fail(mt('cli.latest.invalid'));
    } catch {
      this.latest = fail(mt('cli.latest.network'));
    } finally {
      clearTimeout(timer);
    }
    this.changed();
  }

  private setUpdate(s: CliUpdateState): void {
    this.updateState = s;
    this.changed();
  }

  private snapshot(d: CliDetection): CliInfo {
    return {
      ...toStatus(d),
      latest: this.latest,
      update: this.updateState,
      busy: this.runs > 0,
      manualCommand: 'command' in d ? cliUpdateCommand(d.installMethod ?? 'unknown') : CLI_INSTALL_COMMAND,
    };
  }

  private changed(): void {
    // 还没检测完时界面也还没有拿到过信息，检测完成后会补发
    if (!this.last) return;
    const info = this.snapshot(this.last);
    const key = JSON.stringify(info);
    if (key === this.emitted) return;
    this.emitted = key;
    this.o.emit?.(info);
  }
}

function toStatus(d: CliDetection): CliStatus {
  return {
    state: d.ok ? 'ok' : d.reason,
    minVersion: MIN_CLI_VERSION,
    ...('command' in d ? { version: d.version, path: d.realPath ?? d.command.path, installMethod: d.installMethod ?? 'unknown' } : {}),
    ...('detail' in d ? { detail: d.detail } : {}),
  };
}

function parseLatest(body: string): string | undefined {
  try {
    return LatestSchema.safeParse(JSON.parse(body)).data?.version;
  } catch {
    return undefined;
  }
}
