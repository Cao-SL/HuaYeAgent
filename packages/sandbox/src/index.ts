export { createGuardedFs, DEFAULT_GLOB_IGNORES, type GuardedFsOptions } from './guarded-fs';
export { HostRestrictedExecutor, type HostRestrictedExecutorOptions } from './host-executor';
export {
  DockerExecutor,
  detectDocker,
  DEFAULT_DOCKER_IMAGE,
  CONTAINER_WORKSPACE,
  containerExtraPath,
  type DockerExecutorOptions,
  type DetectDockerOptions,
} from './docker-executor';
export { createExecutor, type CreateExecutorOptions } from './factory';
export { detectShell, shellArgs, type ShellInfo, type ShellKind, type DetectShellOptions } from './shell';
export { sanitizeEnv, SECRET_ENV_PATTERN, FIXED_ENV, type SanitizeEnvOptions } from './env';
export { killProcessTree, runProcess, DEFAULT_MAX_OUTPUT_BYTES, type SpawnFn, type RunProcessOptions } from './process-runner';
export { realpathNearest, isWithin, isForeignNetworkPath, touchesForeignHost, defaultSensitivePaths } from './path-guard';
export * from './remote';
