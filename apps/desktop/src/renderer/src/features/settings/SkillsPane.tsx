import { BookOpen, FolderOpen, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Badge, Button, EmptyState, Textarea } from '@huaye/ui';
import type { SkillSummary } from '../../../../shared/api';
import { api, onEvent } from '../../lib/api';
import { isRemoteProjectId, useApp } from '../../stores/app';
import { Field, SettingsGroup, SettingsPage, SettingsRow } from './parts';
import { useT } from '../../i18n';

/** 技能从哪来：项目、个人，或某个插件 */
export function SkillSource({ skill }: { skill: Pick<SkillSummary, 'scope' | 'plugin'> }): ReactElement {
  const t = useT();
  if (skill.scope === 'project') return <Badge tone="accent">{t('perm.scope.project')}</Badge>;
  if (skill.scope === 'plugin') return <Badge className="max-w-1/2">{t('skills.fromPlugin', { name: skill.plugin ?? '' })}</Badge>;
  return <Badge>{t('skills.personal')}</Badge>;
}

/**
 * 技能与通用指示。技能是放在文件夹里的 SKILL.md：模型在提醒里看到名称和简介，
 * 任务匹配时用 skill 工具加载全文。这里只负责展示与打开目录，编辑交给用户熟悉的编辑器。
 */
export function SkillsPane(): ReactElement {
  const settings = useApp((s) => s.settings);
  const currentId = useApp((s) => s.currentProjectId());
  // 远程项目里的技能暂时读不到，只列个人的
  const projectId = isRemoteProjectId(currentId) ? null : currentId;
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [draft, setDraft] = useState(settings.globalInstructions ?? '');
  const t = useT();

  const refresh = useCallback(() => {
    void api.skills.list(projectId ?? undefined).then(setSkills);
  }, [projectId]);
  useEffect(() => {
    refresh();
    return onEvent('plugins:changed', refresh);
  }, [refresh]);

  const saveInstructions = () => {
    if (draft !== (settings.globalInstructions ?? '')) void useApp.getState().updateSettings({ globalInstructions: draft });
  };

  return (
    <SettingsPage title={t('settings.tab.skills')} description={t('skills.description')}>
      <SettingsGroup title={t('skills.instructions')}>
        <div className="p-3.5">
          <Field label={t('skills.instructions.label')} hint={t('skills.instructions.hint')} htmlFor="global-instructions">
            <Textarea
              id="global-instructions"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={saveInstructions}
              rows={5}
              maxLength={20000}
              placeholder={t('skills.instructions.placeholder')}
            />
          </Field>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t('skills.title')}
        actions={
          <span className="flex items-center gap-1">
            <Button size="sm" variant="ghost" icon={<RotateCw />} onClick={refresh}>
              {t('common.refresh')}
            </Button>
            <Button size="sm" variant="ghost" icon={<FolderOpen />} onClick={() => void api.skills.openDir()}>
              {t('skills.openDir')}
            </Button>
          </span>
        }
        footer={t('skills.footer')}
      >
        {skills === null ? null : skills.length === 0 ? (
          <EmptyState
            icon={<BookOpen />}
            title={t('skills.empty')}
            description={t('skills.empty.desc')}
            className="py-8"
          />
        ) : (
          skills.map((s) => (
            <SettingsRow
              key={`${s.scope}:${s.name}`}
              icon={<BookOpen />}
              label={
                <span className="flex items-center gap-2">
                  <span className="truncate" title={s.name}>
                    {s.name}
                  </span>
                  <SkillSource skill={s} />
                </span>
              }
              description={s.description || t('skills.noDescription')}
            >
              <Button size="sm" variant="ghost" onClick={() => void api.system.showItemInFolder(`${s.dir}/SKILL.md`)}>
                {t('common.show')}
              </Button>
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
    </SettingsPage>
  );
}
