import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { EventName, HuayeBridge, HuayeEvents } from '../shared/api';

// 只暴露最小的桥：通用 invoke 与事件订阅。类型化代理在渲染进程侧生成（见 renderer/src/lib/api.ts）。
const bridge: HuayeBridge = {
  invoke: (channel, ...args) => ipcRenderer.invoke('huaye:invoke', channel, ...args),
  on<E extends EventName>(event: E, cb: (payload: HuayeEvents[E]) => void) {
    const listener = (_e: IpcRendererEvent, payload: HuayeEvents[E]) => cb(payload);
    ipcRenderer.on(event, listener);
    return () => {
      ipcRenderer.removeListener(event, listener);
    };
  },
  platform: process.platform,
  material: process.argv.includes('--huaye-material'),
  noBlur: process.argv.includes('--huaye-no-blur'),
};

contextBridge.exposeInMainWorld('huayeBridge', bridge);
