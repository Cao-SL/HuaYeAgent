import type { PermissionRule, ProjectRecord } from '@huaye/shared';

type RuleProject = Pick<ProjectRecord, 'id' | 'parentId'>;

/** 对这个项目生效的持久规则：全局的，加上项目自己的。独立副本同时沿用父项目的规则，对用户来说它们是同一个项目 */
export function rulesForProject(rules: readonly PermissionRule[], project: RuleProject | undefined): PermissionRule[] {
  return rules.filter((r) => {
    if (r.scope === 'global') return true;
    return r.scope === 'project' && !!project && !!r.scopeId && (r.scopeId === project.id || r.scopeId === project.parentId);
  });
}

/** 新的项目级规则记在谁名下。副本里创建的记到父项目：副本用完就删，规则不该跟着丢 */
export function ruleOwnerId(project: RuleProject): string {
  return project.parentId ?? project.id;
}
