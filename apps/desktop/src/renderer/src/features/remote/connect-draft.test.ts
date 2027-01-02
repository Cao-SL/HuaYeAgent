import { describe, expect, it } from 'vitest';
import { EMPTY_CONNECT_DRAFT, checkConnect, type ConnectDraft } from './connect-draft';

const ssh = (patch: Partial<ConnectDraft> = {}) => checkConnect({ ...EMPTY_CONNECT_DRAFT, host: 'devbox', ...patch });
const wsl = (patch: Partial<ConnectDraft> = {}) => checkConnect({ ...EMPTY_CONNECT_DRAFT, kind: 'wsl', distro: 'Ubuntu', ...patch });

describe('checkConnect', () => {
  it('SSH：去掉两头空格；端口空着就不带', () => {
    expect(ssh({ host: ' me@devbox ', path: ' /srv/app ' })).toEqual({ input: { kind: 'ssh', host: 'me@devbox', path: '/srv/app' } });
    expect(ssh({ port: '2222' })).toEqual({ input: { kind: 'ssh', host: 'devbox', port: 2222, path: '~' } });
  });

  it('主机没填和填错是两种说明', () => {
    expect(ssh({ host: '  ' })).toEqual({ errors: { host: 'remote.error.hostRequired' } });
    for (const host of ['-oProxyCommand=x', 'ssh devbox', 'devbox:22', 'a;b']) expect(ssh({ host })).toEqual({ errors: { host: 'remote.error.host' } });
  });

  it.each(['0', '65536', '-1', '22a', '2.5', '1e3', '0x16'])('端口不合规：%s', (port) => {
    expect(ssh({ port })).toEqual({ errors: { port: 'remote.error.port' } });
  });

  it.each(['~', '~/app', '/', '/srv/my app'])('文件夹合规：%s', (path) => {
    expect(ssh({ path })).toHaveProperty('input.path', path);
  });

  it.each(['', 'app', './app', 'C:\\app', '~other/app'])('文件夹不合规：%s', (path) => {
    expect(ssh({ path })).toEqual({ errors: { path: 'remote.error.path' } });
  });

  it('WSL：只看发行版和文件夹，SSH 那边没填完的不算', () => {
    expect(wsl({ host: '??', port: 'x', path: '~/app' })).toEqual({ input: { kind: 'wsl', distro: 'Ubuntu', path: '~/app' } });
    expect(wsl({ distro: '' })).toEqual({ errors: { distro: 'remote.error.distro' } });
  });

  it('几处都不对时一次说全', () => {
    expect(ssh({ host: '', port: '0', path: '' })).toEqual({
      errors: { host: 'remote.error.hostRequired', port: 'remote.error.port', path: 'remote.error.path' },
    });
  });
});
