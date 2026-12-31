import type { SandboxExecutor, SandboxLevel } from '@huaye/shared';
import { DockerExecutor, type DockerExecutorOptions } from './docker-executor';
import { HostRestrictedExecutor, type HostRestrictedExecutorOptions } from './host-executor';

export interface CreateExecutorOptions {
  /** 项目工作区：host 级别的默认允许根目录、docker 级别的挂载目录 */
  workspaceRoot: string;
  /** host 级别允许作为 cwd 的根目录，默认 [workspaceRoot] */
  allowedRoots?: string[];
  /** 工作区之外也可以在其中执行命令的目录：host 级别并入允许的根目录，docker 级别另外挂载 */
  extraRoots?: string[];
  host?: Omit<HostRestrictedExecutorOptions, 'allowedRoots'>;
  docker?: Omit<DockerExecutorOptions, 'workspaceRoot' | 'extraRoots'>;
}

export function createExecutor(level: SandboxLevel, opts: CreateExecutorOptions): SandboxExecutor {
  switch (level) {
    case 'host-restricted':
      return new HostRestrictedExecutor({
        ...opts.host,
        allowedRoots: [...(opts.allowedRoots ?? [opts.workspaceRoot]), ...(opts.extraRoots ?? [])],
      });
    case 'docker':
      return new DockerExecutor({ ...opts.docker, workspaceRoot: opts.workspaceRoot, extraRoots: opts.extraRoots });
  }
}
