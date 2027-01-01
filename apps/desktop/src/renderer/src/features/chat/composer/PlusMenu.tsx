import { useEffect, useRef, useState, type ReactElement } from 'react';
import { AtSign, Blocks, Paperclip, Plus, Puzzle, ShieldCheck, Slash, Sparkles, WandSparkles } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  cn,
} from '@huaye/ui';
import type { McpServerRecord, PermissionMode } from '@huaye/shared';
import type { McpStatus, SkillSummary } from '../../../../../shared/api';
import { api, onEvent } from '../../../lib/api';
import { useApp } from '../../../stores/app';
import { usePlugins } from '../../../stores/plugins';
import { useT, type MessageKey } from '../../../i18n';
import { ModeMenuItems } from '../pickers';
import { COMMANDS, CREATE_COMMANDS, type ComposerCommand } from './commands';
import { MenuTooltip } from './MenuTooltip';

// 命令加技能可能很长，子菜单默认不滚动
const subContentClass = 'max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto';

const MCP_STATE: Record<McpStatus['state'], { label: MessageKey; dot: string }> = {
  connected: { label: 'mcp.state.connected', dot: 'bg-success' },
  connecting: { label: 'mcp.state.connecting', dot: 'bg-warning' },
  error: { label: 'mcp.state.error', dot: 'bg-danger' },
  disconnected: { label: 'mcp.state.disconnected', dot: 'bg-border-strong' },
};

type McpData = { servers: McpServerRecord[]; status: McpStatus[] } | 'loading' | 'failed';

/** 菜单打开期间的技能与 MCP 数据。只在打开时取：两者都可能随时被改动，常驻订阅又没必要 */
function useMenuData(open: boolean, projectId: string | undefined): { skills: SkillSummary[]; mcp: McpData } {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [mcp, setMcp] = useState<McpData>('loading');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api.skills
      .list(projectId)
      .then((list) => alive && setSkills(list))
      .catch(() => alive && setSkills([]));
    void Promise.all([api.mcp.list(), api.mcp.status()])
      .then(([servers, status]) => alive && setMcp({ servers: servers.filter((s) => s.enabled), status }))
      .catch(() => alive && setMcp('failed'));
    const off = onEvent('mcp:status', (status) => {
      setMcp((cur) => (typeof cur === 'string' ? cur : { ...cur, status }));
    });
    return () => {
      alive = false;
      off();
    };
  }, [open, projectId]);

  return { skills, mcp };
}

function McpItems({ data }: { data: McpData }): ReactElement {
  const t = useT();
  const openMcpSettings = (): void => useApp.getState().openSettings('mcp');
  const note =
    data === 'loading'
      ? t('common.loading')
      : data === 'failed'
        ? t('mcp.loadFailed')
        : data.servers.length === 0
          ? t('composer.plus.mcp.empty')
          : null;
  return (
    <>
      {note && <p className="px-2 py-1 text-xs text-tertiary">{note}</p>}
      {typeof data !== 'string' &&
        data.servers.map((s) => {
          const status = data.status.find((x) => x.id === s.id);
          const state = MCP_STATE[status?.state ?? 'disconnected'];
          return (
            <DropdownMenuItem
              key={s.id}
              title={status?.error ?? s.name}
              icon={<span className={cn('size-2 shrink-0 rounded-full', state.dot)} />}
              onSelect={openMcpSettings}
            >
              <span className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="shrink-0 text-xs text-tertiary group-data-[highlighted]/item:text-on-accent/90">
                  {t(state.label)}
                </span>
              </span>
            </DropdownMenuItem>
          );
        })}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={openMcpSettings}>{t('composer.plus.mcp.manage')}</DropdownMenuItem>
    </>
  );
}

export function PlusMenu({
  canMention,
  skillsProjectId,
  onAttach,
  onMention,
  onCommand,
  onSkill,
  onPluginCommand,
  mode,
  onModeChange,
  focusInput,
}: {
  /** 有项目才能引用文件 */
  canMention: boolean;
  /** 列哪个项目的技能；没有项目和远程项目不传，只列个人的 */
  skillsProjectId: string | undefined;
  onAttach(): void;
  onMention(): void;
  onCommand(c: ComposerCommand): void;
  onSkill(s: SkillSummary): void;
  /** name 是 <插件>:<命令>，不带斜杠 */
  onPluginCommand(name: string): void;
  mode: PermissionMode;
  onModeChange(m: PermissionMode): void;
  focusInput(): void;
}): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { skills, mcp } = useMenuData(open, skillsProjectId);
  const pluginCommands = usePlugins((s) => s.commands);
  // 选完往往接着打字：关闭后焦点回输入框，而不是停在「+」上
  const toInput = useRef(false);
  const andType = (run: () => void) => () => {
    toInput.current = true;
    run();
  };

  const commandItem = (c: ComposerCommand): ReactElement => (
    <DropdownMenuItem key={c.cmd} icon={<c.icon />} onSelect={andType(() => onCommand(c))}>
      {t(c.label)}
    </DropdownMenuItem>
  );

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <MenuTooltip menuOpen={open} content={t('composer.plus')}>
        <DropdownMenuTrigger asChild>
          <IconButton
            hideTooltip
            label={t('composer.plus')}
            icon={<Plus />}
            className="aria-expanded:bg-subtle aria-expanded:text-primary"
          />
        </DropdownMenuTrigger>
      </MenuTooltip>
      <DropdownMenuContent
        align="start"
        className="w-[240px]"
        onCloseAutoFocus={(e) => {
          if (!toInput.current) return;
          toInput.current = false;
          e.preventDefault();
          focusInput();
        }}
      >
        <DropdownMenuItem icon={<Paperclip />} onSelect={andType(onAttach)}>
          {t('composer.plus.attach')}
        </DropdownMenuItem>
        {canMention && (
          <DropdownMenuItem icon={<AtSign />} shortcut="@" onSelect={andType(onMention)}>
            {t('composer.plus.mention')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger icon={<Slash />}>{t('composer.plus.commands')}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={cn(subContentClass, 'w-[320px]')}>
            {COMMANDS.map((c) => (
              <DropdownMenuItem key={c.cmd} icon={<c.icon />} onSelect={andType(() => onCommand(c))}>
                <span className="flex items-baseline gap-2">
                  <span className="shrink-0 font-mono text-xs">{c.cmd}</span>
                  <span className="min-w-0 truncate text-secondary group-data-[highlighted]/item:text-on-accent">
                    {t(c.label)}
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
            {pluginCommands.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{t('plugins.slash.group')}</DropdownMenuLabel>
                {pluginCommands.map((c) => (
                  <DropdownMenuItem key={c.name} icon={<Puzzle />} title={c.description || c.name} onSelect={andType(() => onPluginCommand(c.name))}>
                    <span className="flex items-baseline gap-2">
                      <span className="max-w-[60%] shrink-0 truncate font-mono text-xs">/{c.name}</span>
                      <span className="min-w-0 truncate text-xs text-tertiary group-data-[highlighted]/item:text-on-accent/90">{c.description}</span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </>
            )}
            {skills.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{t('composer.plus.skills')}</DropdownMenuLabel>
                {skills.map((s) => (
                  <DropdownMenuItem
                    key={`${s.scope}:${s.name}`}
                    icon={<Sparkles />}
                    title={s.description}
                    onSelect={andType(() => onSkill(s))}
                  >
                    <span className="flex items-baseline gap-2">
                      <span className="max-w-[60%] shrink-0 truncate">{s.name}</span>
                      <span className="min-w-0 truncate text-xs text-tertiary group-data-[highlighted]/item:text-on-accent/90">
                        {s.description}
                      </span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger icon={<Blocks />}>{t('composer.plus.mcp')}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={cn(subContentClass, 'w-[260px]')}>
            <McpItems data={mcp} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger icon={<WandSparkles />}>{t('composer.plus.create')}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>{CREATE_COMMANDS.map(commandItem)}</DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger icon={<ShieldCheck />}>{t('composer.plus.mode')}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent numberKeys className={cn(subContentClass, 'w-[300px]')}>
            <ModeMenuItems value={mode} onChange={onModeChange} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
