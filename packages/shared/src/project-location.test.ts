import { describe, expect, it } from 'vitest';
import { formatProjectLocation, isRemoteProjectPath, isValidSshHost, isValidWslDistro, parseProjectLocation, type ProjectLocation } from './project-location';

const roundTrip = (loc: ProjectLocation) => parseProjectLocation(formatProjectLocation(loc));

describe('项目位置', () => {
  it.each(['D:\\Project\\App', 'C:/work/app', '\\\\server\\share\\app', '\\\\wsl$\\Ubuntu\\home\\me', '/home/me/app', '/Users/我/应用 1', 'relative/dir', ''])('本机路径原样往返：%s', (p) => {
    expect(parseProjectLocation(p)).toEqual({ kind: 'local', root: p });
    expect(formatProjectLocation(parseProjectLocation(p))).toBe(p);
    expect(isRemoteProjectPath(p)).toBe(false);
  });

  it.each<[ProjectLocation, string]>([
    [{ kind: 'wsl', distro: 'Ubuntu-24.04', root: '/home/me/app' }, 'wsl://Ubuntu-24.04/home/me/app'],
    [{ kind: 'ssh', host: 'devbox', root: '/srv/app' }, 'ssh://devbox/srv/app'],
    [{ kind: 'ssh', host: 'me@10.0.0.5', root: '/srv/app' }, 'ssh://me@10.0.0.5/srv/app'],
    [{ kind: 'ssh', host: 'me@host.example', port: 2222, root: '/srv/app' }, 'ssh://me@host.example:2222/srv/app'],
    [{ kind: 'ssh', host: 'devbox', root: '/' }, 'ssh://devbox/'],
  ])('远程位置的写法：%j', (loc, text) => {
    expect(formatProjectLocation(loc)).toBe(text);
    expect(parseProjectLocation(text)).toEqual(loc);
    expect(isRemoteProjectPath(text)).toBe(true);
  });

  it.each(['/home/me/my app', '/home/我/项目', '/a#b?c=d&e', '/100%/x', '/a%20b', "/it's/`$HOME`", '/a\\b', '/a:b@c', '/emoji-🌸'])('路径里的特殊字符能往返：%s', (root) => {
    for (const loc of [
      { kind: 'wsl', distro: 'Debian', root },
      { kind: 'ssh', host: 'u@h', port: 22, root },
    ] as const) {
      expect(roundTrip(loc)).toEqual(loc);
      expect(formatProjectLocation(loc)).not.toMatch(/[ #?]/);
    }
  });

  it('同一个目录只有一种写法', () => {
    expect(formatProjectLocation({ kind: 'ssh', host: 'h', root: '/srv//app/./x/../' })).toBe('ssh://h/srv/app');
    expect(parseProjectLocation('ssh://h/srv/app/')).toEqual({ kind: 'ssh', host: 'h', root: '/srv/app' });
    expect(parseProjectLocation('ssh://h/../../etc')).toEqual({ kind: 'ssh', host: 'h', root: '/etc' });
  });

  it.each([
    'ssh://-oProxyCommand=calc/x',
    'ssh://-h/x',
    'ssh://me@-h/x',
    'ssh://h h/x',
    'ssh://h;id/x',
    'ssh://h:0/x',
    'ssh://h:70000/x',
    'ssh://h:/x',
    'ssh://[::1]/x',
    'ssh://host',
    'ssh:///x',
    'wsl://-d/x',
    'wsl://Ubuntu',
    'wsl://a b/x',
    'wsl://Ubuntu/%zz',
    'wsl://Ubuntu/a%0Ab',
    'wsl://Ubuntu/a%00b',
    'https://example.com/x',
  ])('认不出来或不合规的当本机：%s', (p) => {
    expect(parseProjectLocation(p)).toEqual({ kind: 'local', root: p });
  });

  it('生成时拒绝不合规的名字、端口和路径', () => {
    expect(() => formatProjectLocation({ kind: 'ssh', host: '-oProxyCommand=x', root: '/x' })).toThrow('主机名');
    expect(() => formatProjectLocation({ kind: 'ssh', host: 'h', port: 0, root: '/x' })).toThrow('端口');
    expect(() => formatProjectLocation({ kind: 'wsl', distro: '-e', root: '/x' })).toThrow('发行版');
    expect(() => formatProjectLocation({ kind: 'ssh', host: 'h', root: 'x' })).toThrow('绝对路径');
    expect(() => formatProjectLocation({ kind: 'ssh', host: 'h', root: '/a\nb' })).toThrow('换行');
  });

  it('名字末尾的换行不算合规', () => {
    expect(isValidSshHost('host\n')).toBe(false);
    expect(isValidWslDistro('Ubuntu\n')).toBe(false);
  });
});
