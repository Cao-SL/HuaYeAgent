import { create } from 'zustand';

interface ExpandedState {
  open: Record<string, boolean | undefined>;
  set(key: string, open: boolean): void;
}

/**
 * 对话里手动展开 / 收起过的条目（工具组、单个调用、思考）。
 * 不放在组件里：一步结束后，流式消息会换成落库的消息，组件重建，本地状态会让用户刚展开的内容自己收起。
 */
const useExpandedStore = create<ExpandedState>((set, get) => ({
  open: {},
  set: (key, open) => set({ open: { ...get().open, [key]: open } }),
}));

export function useExpanded(key: string, fallback = false): [boolean, () => void] {
  const open = useExpandedStore((s) => s.open[key]) ?? fallback;
  return [open, () => useExpandedStore.getState().set(key, !open)];
}
