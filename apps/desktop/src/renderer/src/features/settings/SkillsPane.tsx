import { BookOpen, FolderOpen, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Badge, Button, EmptyState, Textarea } from '@huaye/ui';
import type { SkillSummary } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';
import { Field, SettingsGroup, SettingsPage, SettingsRow } from './parts';

/**
 * 技能与通用指示。技能是放在文件夹里的 SKILL.md：模型在提醒里看到名称和简介，
 * 任务匹配时用 skill 工具加载全文。这里只负责展示与打开目录，编辑交给用户熟悉的编辑器。
 */
export function SkillsPane(): ReactElement {
  const settings = useApp((s) => s.settings);
  const projectId = useApp((s) => s.currentProjectId());
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [draft, setDraft] = useState(settings.globalInstructions ?? '');

  const refresh = useCallback(() => {
    void api.skills.list(projectId ?? undefined).then(setSkills);
  }, [projectId]);
  useEffect(refresh, [refresh]);

  const saveInstructions = () => {
    if (draft !== (settings.globalInstructions ?? '')) void useApp.getState().updateSettings({ globalInstructions: draft });
  };

  return (
    <SettingsPage title="技能与指示" description="让 AI 按你的习惯做事：通用指示对所有对话生效，技能在任务匹配时按需加载。">
      <SettingsGroup title="通用指示">
        <div className="p-3.5">
          <Field label="对所有对话生效" hint="例如：回答尽量简洁；代码注释用中文；提交信息遵循 Conventional Commits。离开输入框时自动保存。" htmlFor="global-instructions">
            <Textarea
              id="global-instructions"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={saveInstructions}
              rows={5}
              maxLength={20000}
              placeholder="写下希望 AI 始终遵守的偏好…"
            />
          </Field>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="技能"
        actions={
          <span className="flex items-center gap-1">
            <Button size="sm" variant="ghost" icon={<RotateCw />} onClick={refresh}>
              刷新
            </Button>
            <Button size="sm" variant="ghost" icon={<FolderOpen />} onClick={() => void api.skills.openDir()}>
              打开技能目录
            </Button>
          </span>
        }
        footer="每个技能是一个文件夹，内含 SKILL.md（开头可写 name 与 description）。项目内的 .huaye/skills 或 .claude/skills 会被自动识别，同名时项目技能优先。"
      >
        {skills === null ? null : skills.length === 0 ? (
          <EmptyState
            icon={<BookOpen />}
            title="还没有技能"
            description="在技能目录里新建一个文件夹并放入 SKILL.md，回到这里点刷新即可。"
            className="py-8"
          />
        ) : (
          skills.map((s) => (
            <SettingsRow
              key={`${s.scope}:${s.name}`}
              icon={<BookOpen />}
              label={
                <span className="flex items-center gap-2">
                  {s.name}
                  <Badge tone={s.scope === 'project' ? 'accent' : 'neutral'}>{s.scope === 'project' ? '项目' : '个人'}</Badge>
                </span>
              }
              description={s.description || '（没有简介）'}
            >
              <Button size="sm" variant="ghost" onClick={() => void api.system.showItemInFolder(`${s.dir}/SKILL.md`)}>
                显示
              </Button>
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
    </SettingsPage>
  );
}
