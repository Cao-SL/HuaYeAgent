import { useCallback, useEffect, useRef, useState } from 'react';
import { toast, toastUndo } from '@huaye/ui';
import type { Asset } from '@huaye/shared';
import { api } from '../../lib/api';
import { t } from '../../i18n/core';
import { attempt } from '../panel/shared';

/**
 * 主进程删除资源后无法恢复，所以先只从界面移除，撤销提示消失后才真正删除。
 * 时机跟着提示本身走而不是另设定时器：鼠标停在提示上时它不会消失，各走各的会出现「还能点撤销，但已经删了」。
 */
export function useDelayedDelete(): { hidden: ReadonlySet<string>; remove(asset: Asset): void } {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef(new Map<string, string | number>());

  const unhide = useCallback((id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const commit = useCallback(
    async (id: string) => {
      if (!pending.current.delete(id)) return;
      const ok = await attempt(async () => {
        await api.assets.delete(id);
        return true;
      }, t('common.deleteFailed'));
      if (!ok) unhide(id);
    },
    [unhide],
  );

  const remove = useCallback(
    (asset: Asset) => {
      if (pending.current.has(asset.id)) return;
      setHidden((prev) => new Set(prev).add(asset.id));
      const toastId = toastUndo(
        asset.kind === 'video' ? t('mediaLib.videoDeleted') : t('mediaLib.imageDeleted'),
        () => {
          if (pending.current.delete(asset.id)) unhide(asset.id);
        },
        { onAutoClose: () => void commit(asset.id), onDismiss: () => void commit(asset.id) },
      );
      pending.current.set(asset.id, toastId);
    },
    [commit, unhide],
  );

  useEffect(() => {
    const map = pending.current;
    const flush = (): void => {
      for (const [id, toastId] of [...map]) {
        void commit(id);
        // 已经删掉了，撤销按钮不能再留着
        toast.dismiss(toastId);
      }
    };
    // 直接关窗口时组件不会卸载，单独处理
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [commit]);

  return { hidden, remove };
}
