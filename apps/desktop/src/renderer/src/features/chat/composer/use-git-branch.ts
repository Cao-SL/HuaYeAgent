import { useCallback, useEffect, useRef, useState } from 'react';
import { api, onEvent } from '../../../lib/api';
import { useIsRemoteProject } from '../../../stores/app';
import { useDebouncedCallback } from '../../panel/shared';

/** 项目的 Git 分支；不是仓库、游离 HEAD 或读取失败时为 undefined */
export function useGitBranch(projectId: string | undefined): string | undefined {
  // 连同项目一起存：切换项目后、新结果回来前，不能把上一个项目的分支显示出来
  const [state, setState] = useState<{ projectId: string; branch?: string } | null>(null);
  const seq = useRef(0);
  const remote = useIsRemoteProject(projectId);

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
    // 文件监听不含 .git：在外部终端切到内容相同的分支时没有事件，窗口重新获得焦点时补查一次。
    // 远程项目不补查：每查一次是一次新的连接
    if (remote) return off;
    window.addEventListener('focus', reloadSoon);
    return () => {
      off();
      window.removeEventListener('focus', reloadSoon);
    };
  }, [projectId, remote, reloadSoon]);

  return state && state.projectId === projectId ? state.branch : undefined;
}
