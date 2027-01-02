import { useCallback, useEffect, useRef, useState } from 'react';
import { api, onEvent } from '../../../lib/api';
import { isRemoteProject } from '../../../lib/project-place';
import { useApp } from '../../../stores/app';
import { useDebouncedCallback } from '../../panel/shared';

/** 项目的 Git 分支；不是仓库、游离 HEAD、读取失败，或者是远程项目时为 undefined */
export function useGitBranch(id: string | undefined): string | undefined {
  // 远程项目暂时查不了 Git：当作没有项目，就不会发请求
  const remote = useApp((s) => isRemoteProject(s.projects.find((p) => p.id === id)));
  const projectId = remote ? undefined : id;
  // 连同项目一起存：切换项目后、新结果回来前，不能把上一个项目的分支显示出来
  const [state, setState] = useState<{ projectId: string; branch?: string } | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return setState(null);
    const status = await api.git.status(projectId).catch(() => null);
    if (mine === seq.current) setState({ projectId, branch: status?.isRepo ? status.branch : undefined });
  }, [projectId]);

  useEffect(() => {
    void reload();
    return () => {
      seq.current++;
    };
  }, [reload]);

  const reloadSoon = useDebouncedCallback(() => void reload(), 1000);
  useEffect(() => {
    if (!projectId) return;
    const off = onEvent('files:changed', (e) => {
      if (e.projectId === projectId) reloadSoon();
    });
    // 文件监听不含 .git：在外部终端切到内容相同的分支时没有事件，窗口重新获得焦点时补查一次
    window.addEventListener('focus', reloadSoon);
    return () => {
      off();
      window.removeEventListener('focus', reloadSoon);
    };
  }, [projectId, reloadSoon]);

  return state && state.projectId === projectId ? state.branch : undefined;
}
