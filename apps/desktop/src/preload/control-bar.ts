import { contextBridge, ipcRenderer } from 'electron';
import { CONTROL_BAR_STATE, CONTROL_BAR_STOP, type ControlBarBridge, type ControlBarState } from '../shared/control-bar';

const bridge: ControlBarBridge = {
  onState: (cb) => void ipcRenderer.on(CONTROL_BAR_STATE, (_e, state: ControlBarState) => cb(state)),
  stop: () => ipcRenderer.send(CONTROL_BAR_STOP),
};

contextBridge.exposeInMainWorld('controlBar', bridge);
