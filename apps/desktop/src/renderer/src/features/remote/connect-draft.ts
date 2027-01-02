import { isValidPort, isValidSshHost, isValidWslDistro } from '@huaye/shared';
import type { RemoteTargetInput } from '../../../../shared/api';
import type { MessageKey } from '../../i18n/core';

export interface ConnectDraft {
  kind: 'ssh' | 'wsl';
  host: string;
  /** 输入框里的原文；空着表示按 ssh 自己的配置 */
  port: string;
  distro: string;
  path: string;
}

export type ConnectField = 'host' | 'port' | 'distro' | 'path';

export const EMPTY_CONNECT_DRAFT: ConnectDraft = { kind: 'ssh', host: '', port: '', distro: '', path: '~' };

export type ConnectCheck = { input: RemoteTargetInput & { path: string } } | { errors: Partial<Record<ConnectField, MessageKey>> };

/** 远程只展开 ~ 和 ~/…，「~别人」不会被展开，所以不放过去 */
const ABSOLUTE = /^(?:\/|~(?:\/|$))/;

/** 只检查当前类型用得到的几项：切到 WSL 后，SSH 那边没填完的内容不该拦住提交 */
export function checkConnect(draft: ConnectDraft): ConnectCheck {
  const errors: Partial<Record<ConnectField, MessageKey>> = {};
  const host = draft.host.trim();
  const portText = draft.port.trim();
  const port = portText ? (/^\d+$/.test(portText) ? Number(portText) : NaN) : undefined;
  const path = draft.path.trim();

  if (draft.kind === 'ssh') {
    if (!host) errors.host = 'remote.error.hostRequired';
    else if (!isValidSshHost(host)) errors.host = 'remote.error.host';
    if (port !== undefined && !isValidPort(port)) errors.port = 'remote.error.port';
  } else if (!isValidWslDistro(draft.distro)) {
    errors.distro = 'remote.error.distro';
  }
  if (!ABSOLUTE.test(path)) errors.path = 'remote.error.path';

  if (Object.keys(errors).length > 0) return { errors };
  return { input: draft.kind === 'ssh' ? { kind: 'ssh', host, ...(port === undefined ? {} : { port }), path } : { kind: 'wsl', distro: draft.distro, path } };
}
