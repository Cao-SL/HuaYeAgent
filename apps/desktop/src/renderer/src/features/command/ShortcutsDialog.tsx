import type { ReactElement } from 'react';
import { Dialog, DialogContent, Kbd, parseShortcut } from '@huaye/ui';
import { useApp } from '../../stores/app';
import { SHORTCUTS, type ShortcutDef } from './use-shortcuts';
import { useT, type MessageKey } from '../../i18n';

const GROUPS: Array<[ShortcutDef['group'], MessageKey]> = [
  ['general', 'shortcuts.group.general'],
  ['chat', 'shortcuts.group.chat'],
  ['view', 'command.group.view'],
];

export function ShortcutsDialog(): ReactElement {
  const open = useApp((s) => s.shortcutsOpen);
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={(o) => useApp.getState().setShortcutsOpen(o)}>
      <DialogContent title={t('shortcuts.title')} size="md">
        <div className="grid grid-cols-1 gap-5">
          {GROUPS.map(([g, label]) => (
            <section key={g}>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-tertiary">{t(label)}</h3>
              <div className="overflow-hidden rounded-lg border border-border bg-surface">
                {SHORTCUTS.filter((s) => s.group === g).map((s, i) => (
                  <div key={s.keys + s.label} className={`flex h-9 items-center justify-between px-3 ${i > 0 ? 'border-t border-border' : ''}`}>
                    <span className="text-sm text-primary">{t(s.label)}</span>
                    <Kbd keys={parseShortcut(s.keys)} size="sm" />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
