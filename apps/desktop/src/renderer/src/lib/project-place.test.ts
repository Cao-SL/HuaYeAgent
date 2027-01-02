import { describe, expect, it } from 'vitest';
import { isRemoteProject, panelFilePath, projectPlace, remotePlace } from './project-place';

describe('projectPlace', () => {
  it.each(['D:\\Project\\App', '/home/me/app', '\\\\wsl$\\Ubuntu\\home\\me'])('本机项目原样显示：%s', (path) => {
    expect(projectPlace({ path })).toEqual({ kind: 'local', text: path });
    expect(remotePlace({ path })).toBeUndefined();
    expect(isRemoteProject({ path })).toBe(false);
  });

  it('SSH：显示主机和路径，有端口时带上端口', () => {
    expect(projectPlace({ path: 'ssh://me@devbox/srv/app' })).toEqual({ kind: 'ssh', label: 'SSH · me@devbox', text: 'me@devbox:/srv/app', root: '/srv/app' });
    expect(projectPlace({ path: 'ssh://devbox:2222/srv/app' })).toMatchObject({ label: 'SSH · devbox:2222', text: 'devbox:2222:/srv/app' });
  });

  it('WSL：显示发行版和路径', () => {
    expect(projectPlace({ path: 'wsl://Ubuntu-24.04/home/me/app' })).toEqual({
      kind: 'wsl',
      label: 'WSL · Ubuntu-24.04',
      text: 'Ubuntu-24.04:/home/me/app',
      root: '/home/me/app',
    });
  });

  it('转义过的路径还原成能读的样子', () => {
    expect(projectPlace({ path: 'ssh://h/home/%E6%88%91/my%20app' }).text).toBe('h:/home/我/my app');
  });

  it('没有项目不算远程', () => {
    expect(isRemoteProject(undefined)).toBe(false);
    expect(isRemoteProject({ path: 'ssh://h/x' })).toBe(true);
  });
});

describe('panelFilePath', () => {
  const remote = { path: 'ssh://h/srv/my%20app' };

  it('本机项目原样返回，没有项目也是', () => {
    expect(panelFilePath({ path: 'D:\\App' }, 'D:\\App\\src\\a.ts')).toBe('D:\\App\\src\\a.ts');
    expect(panelFilePath(undefined, 'src/a.ts')).toBe('src/a.ts');
  });

  it.each([
    ['/srv/my app/src/a.ts', 'src/a.ts'],
    ['src/a.ts', 'src/a.ts'],
    ['./src/../b.ts', 'b.ts'],
    ['/srv/my app//src/./a.ts', 'src/a.ts'],
    ['..notes.txt', '..notes.txt'],
  ])('远程项目换成项目相对路径：%s', (path, expected) => {
    expect(panelFilePath(remote, path)).toBe(expected);
  });

  it.each(['/etc/hosts', '/srv/my app 2/a.ts', '../other/a.ts', '/srv/my app/../x', '~/.bashrc', '/srv/my app', '.'])('远程项目之外的、项目根本身打不开：%s', (path) => {
    expect(panelFilePath(remote, path)).toBeUndefined();
  });

  it('根目录当项目', () => {
    expect(panelFilePath({ path: 'ssh://h/' }, '/etc/hosts')).toBe('etc/hosts');
  });
});
