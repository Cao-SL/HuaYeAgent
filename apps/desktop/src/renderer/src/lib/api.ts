import { API_SHAPE, type EventName, type HuayeApi, type HuayeBridge, type HuayeEvents } from '../../../shared/api';

declare global {
  interface Window {
    huayeBridge: HuayeBridge;
  }
}

const bridge: HuayeBridge = window.huayeBridge;

function buildApi(): HuayeApi {
  const api: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
  for (const [ns, methods] of Object.entries(API_SHAPE)) {
    api[ns] = {};
    for (const m of methods as string[]) {
      api[ns][m] = async (...args: unknown[]) => {
        try {
          return await bridge.invoke(`${ns}.${m}`, ...args);
        } catch (e) {
          // Electron 会把错误包装成 "Error invoking remote method 'x': Error: msg"，只保留原始信息
          const msg = e instanceof Error ? e.message : String(e);
          throw new Error(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
        }
      };
    }
  }
  return api as unknown as HuayeApi;
}

export const api = buildApi();

export function onEvent<E extends EventName>(event: E, cb: (payload: HuayeEvents[E]) => void): () => void {
  return bridge.on(event, cb);
}

export const platform = bridge.platform;
export const isMac = platform === 'darwin';
export const isWin = platform === 'win32';
export const modKey = isMac ? '⌘' : 'Ctrl';

export function assetUrl(assetId: string): string {
  return `huaye-asset://asset/${assetId}`;
}
