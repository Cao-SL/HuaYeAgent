import { toast } from '@huaye/ui';
import { t } from '../../i18n/core';
import { api } from '../../lib/api';
import { useApp } from '../../stores/app';

/** 用这个模型现在能不能做深度研究；不能时说明原因并返回 false，输入的内容由输入框留着 */
export async function ensureResearchable({ providerId, model }: { providerId?: string; model?: string }): Promise<boolean> {
  if (!providerId || !model) return false;
  const state = await api.research.availability(providerId, model);
  switch (state) {
    case 'ok':
      return true;
    case 'no-search':
      toast.warning(t('research.noSearch'), {
        description: t('research.noSearch.desc'),
        action: { label: t('research.openSettings'), onClick: () => useApp.getState().openSettings('general') },
      });
      return false;
    case 'no-tools':
      toast.warning(t('research.noTools'), { description: t('research.noTools.desc') });
      return false;
  }
}
