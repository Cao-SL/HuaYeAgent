import { toast } from '@huaye/ui';
import { t } from '../i18n';
import { useApp } from '../stores/app';
import { api } from './api';

/**
 * 对话里的链接：网页交给系统浏览器，其余当作本地文件交给主进程判断怎么打开。
 * 模型列出产物时常写成 `[汇报.pptx](汇报.pptx)`，以前这类链接点了没反应。
 */
export async function openLink(href: string): Promise<void> {
  if (/^https?:|^mailto:/i.test(href)) return api.system.openExternal(href);
  const cid = useApp.getState().activeId;
  if (!cid) return;
  try {
    const r = await api.files.openLink(cid, href);
    if (r.action === 'panel') useApp.getState().openPanel('files', { filePath: r.path });
    else if (r.action === 'revealed') toast.info(t('link.revealed'));
    else if (r.action === 'missing') toast.error(t('link.missing', { path: r.path }));
    // 生成的图片、PPT 在本机，照常打开；指向远程文件的在本机上找不到，也不该拿同名的本机文件顶替
    else if (r.action === 'remote') toast(t('remote.link'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}
