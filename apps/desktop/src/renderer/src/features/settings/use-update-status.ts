import { useEffect, useRef, useState } from 'react';
import { toast } from '@huaye/ui';
import type { UpdateStatus } from '../../../../shared/api';
import { api, onEvent } from '../../lib/api';
import { t } from '../../i18n/core';
import { useApp } from '../../stores/app';

/** 订阅主进程推送的更新状态；首次挂载时主动拉一次，避免错过之前的推送。 */
export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const lang = useApp((s) => s.settings.language);
  const pulled = useRef(false);
  useEffect(() => {
    const off = onEvent('updates:status', (s) => setStatus(s));
    return off;
  }, []);
  useEffect(() => {
    let alive = true;
    const first = !pulled.current;
    pulled.current = true;
    api.updates
      .status()
      // 首次拉取不覆盖已收到的推送（推送更新）；切换语言后的重拉要覆盖，主进程按新语言给出禁用原因
      .then((s) => alive && setStatus((cur) => (first ? (cur ?? s) : s)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [lang]);
  return status;
}

export async function installUpdate(): Promise<void> {
  try {
    await api.updates.install();
  } catch (e) {
    toast.error(t('update.installFailed'), { description: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * 后台下载完成时在任意界面提示一次。不自动重启：用户可能正在等 Agent 跑完，
 * 由用户决定何时点「重启并更新」（设置 → 关于里也随时可以点）。
 */
export function useUpdateReadyNotice(): void {
  const status = useUpdateStatus();
  const notified = useRef<string | null>(null);
  useEffect(() => {
    if (status?.state !== 'ready' || notified.current === status.version) return;
    notified.current = status.version;
    toast(t('update.readyToast', { version: status.version }), {
      description: t('update.readyToast.desc'),
      duration: Infinity,
      action: { label: t('update.restart'), onClick: () => void installUpdate() },
    });
  }, [status]);
}
