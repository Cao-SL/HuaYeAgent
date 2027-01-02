/** 点过一次「删除」、等第二次确认的那一项。via 是从哪里点的：菜单里的确认和按键的确认互不相认 */
export interface ArmedDelete {
  path: string;
  via: 'menu' | 'key';
  at: number;
}

/** 多久没有第二次就恢复原状 */
export const ARMED_MS = 4000;
/** 两次之间至少隔这么久：双击不能算确认过了 */
export const MIN_GAP_MS = 400;

/** 远程没有回收站，删了就没有了，所以要两次。这一次是进入等待确认、真的删，还是离上一次太近不算 */
export function deleteStep(armed: ArmedDelete | null, path: string, via: ArmedDelete['via'], now: number): 'arm' | 'delete' | 'ignore' {
  if (!armed || armed.path !== path || armed.via !== via || now - armed.at > ARMED_MS) return 'arm';
  return now - armed.at < MIN_GAP_MS ? 'ignore' : 'delete';
}
