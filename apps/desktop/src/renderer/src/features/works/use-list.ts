import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@huaye/ui';
import { t, type MessageKey } from '../../i18n/core';
import { errMsg } from '../panel/shared';

export interface ListState<T> {
  /** null 表示还没有读到过数据 */
  items: T[] | null;
  error: string | null;
  reload(): Promise<void>;
  retry(): void;
}

/** 进入页面时读一次列表。fetchList 要用模块级函数，否则每次渲染都会重新读取 */
export function useList<T>(fetchList: () => Promise<T[]>, failKey: MessageKey): ListState<T> {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const list = await fetchList();
      // 聚焦刷新和生成完成的刷新可能重叠，只认最后一次，免得旧结果盖掉新结果
      if (mine !== seq.current) return;
      setItems(list);
      setError(null);
    } catch (e) {
      if (mine !== seq.current) return;
      // 已经读到的内容继续留在界面上，刷新失败只提示
      setError(errMsg(e));
      toast.error(t(failKey), { description: errMsg(e) });
    }
  }, [fetchList, failKey]);

  useEffect(() => {
    void reload();
    return () => {
      seq.current++;
    };
  }, [reload]);

  const retry = useCallback(() => {
    setError(null);
    void reload();
  }, [reload]);

  return { items, error, reload, retry };
}
