import { z } from 'zod';
import { detectClaudeCli, MIN_CLI_VERSION, type CliCommand, type CliDetection } from '@huaye/claude-cli';
import type { CliAvailability } from '@huaye/shared';
import type { CliStatus } from '../shared/api';

const CommandSchema = z.object({ path: z.string().min(1), prefixArgs: z.array(z.string()).optional() });

/** 测试用：指定启动命令（JSON），不依赖本机是否安装。格式不对时当作没设置 */
export function commandOverride(raw: string | undefined): CliCommand | undefined {
  if (!raw) return undefined;
  try {
    return CommandSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

/** 检测本机的 Claude CLI 并缓存结果：每轮对话都要用到，而启动一次进程要几百毫秒。 */
export class ClaudeCliService {
  private cached: Promise<CliDetection> | null = null;

  constructor(private readonly detectFn: () => Promise<CliDetection> = () => detectClaudeCli(process.env, commandOverride(process.env.HUAYE_CLAUDE_CLI))) {}

  detect(refresh = false): Promise<CliDetection> {
    if (refresh || !this.cached) this.cached = this.detectFn();
    return this.cached;
  }

  /** CLI 可能在应用运行期间被卸载或升级，运行出错后下一轮重新检测 */
  invalidate(): void {
    this.cached = null;
  }

  async status(refresh = false): Promise<CliStatus> {
    const d = await this.detect(refresh);
    const state: CliAvailability = d.ok ? 'ok' : d.reason;
    return {
      state,
      minVersion: MIN_CLI_VERSION,
      ...('version' in d ? { version: d.version } : {}),
      ...('detail' in d ? { detail: d.detail } : {}),
    };
  }
}
