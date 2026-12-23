import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('app', {
  state: () => ipcRenderer.invoke('state'),
  agree: () => ipcRenderer.invoke('agree'),
  setPaused: (paused: boolean) => ipcRenderer.invoke('paused', paused),
  save: (settings: unknown) => ipcRenderer.invoke('save', settings),
  onState: (fn: (state: unknown) => void) => ipcRenderer.on('state', (_e, state) => fn(state)),
});
