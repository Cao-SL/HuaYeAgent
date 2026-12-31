import { describe, expect, it } from 'vitest';
import type { ProjectRecord } from '@huaye/shared';
import { recentProjects } from './recent-projects';

const project = (id: string, lastOpenedAt: number): ProjectRecord => ({
  id,
  name: id,
  path: `/repo/${id}`,
  mode: 'auto',
  sandbox: 'host-restricted',
  network: false,
  createdAt: 0,
  lastOpenedAt,
});

const ids = (list: ProjectRecord[]): string[] => list.map((p) => p.id);

describe('recentProjects', () => {
  const list = [project('old', 1), project('new', 3), project('mid', 2)];

  it('按最近打开倒序，不改动传入的数组', () => {
    expect(ids(recentProjects(list, undefined))).toEqual(['new', 'mid', 'old']);
    expect(ids(list)).toEqual(['old', 'new', 'mid']);
  });

  it('超过上限时截断', () => {
    expect(ids(recentProjects(list, 'new', 2))).toEqual(['new', 'mid']);
  });

  it('当前项目排不进上限时占用最后一个位置', () => {
    expect(ids(recentProjects(list, 'old', 2))).toEqual(['new', 'old']);
  });

  it('不列出独立副本', () => {
    const copy = { ...project('copy', 9), parentId: 'old' };
    expect(ids(recentProjects([...list, copy], 'copy'))).toEqual(['new', 'mid', 'old']);
  });

  it('当前项目已被移除时按普通列表处理', () => {
    expect(ids(recentProjects(list, 'gone', 2))).toEqual(['new', 'mid']);
  });
});
