import { describe, expect, it } from 'vitest';
import type { PermissionRule } from '@huaye/shared';
import { ruleOwnerId, rulesForProject } from './project-rules';

const rule = (id: string, scope: PermissionRule['scope'], scopeId?: string): PermissionRule => ({ id, effect: 'allow', pattern: 'Shell(ls*)', scope, scopeId, createdAt: 0 });
const rules = [rule('g', 'global'), rule('p', 'project', 'parent'), rule('c', 'project', 'copy'), rule('o', 'project', 'other'), rule('broken', 'project')];
const ids = (project: Parameters<typeof rulesForProject>[1]) => rulesForProject(rules, project).map((r) => r.id);

describe('项目规则的归属', () => {
  it('副本同时用自己和父项目的规则，父项目不用副本的', () => {
    expect(ids({ id: 'copy', parentId: 'parent' })).toEqual(['g', 'p', 'c']);
    expect(ids({ id: 'parent' })).toEqual(['g', 'p']);
    expect(ids(undefined)).toEqual(['g']);
  });

  it('新规则记在父项目上', () => {
    expect(ruleOwnerId({ id: 'copy', parentId: 'parent' })).toBe('parent');
    expect(ruleOwnerId({ id: 'parent' })).toBe('parent');
  });
});
