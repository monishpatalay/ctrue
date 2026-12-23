import { contextBridge, ipcRenderer } from 'electron';
const shared = {
  config: () => ipcRenderer.invoke('ctrue:config'),
  onEvent: (callback: (event: { action: string; payload?: unknown }) => void) => { const listener = (_: Electron.IpcRendererEvent, value: { action: string; payload?: unknown }) => callback(value); ipcRenderer.on('ctrue:event', listener); return () => ipcRenderer.removeListener('ctrue:event', listener); }
};
const popup = {
  ...shared,
  popupAsk: (text: string) => ipcRenderer.invoke('ctrue:popup-ask', text), popupHide: () => ipcRenderer.invoke('ctrue:popup-hide'), popupClear: () => ipcRenderer.invoke('ctrue:popup-clear'), popupMicOff: () => ipcRenderer.invoke('ctrue:popup-mic-off'), popupStep: (delta: number) => ipcRenderer.invoke('ctrue:popup-step', delta), popupResize: (bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke('ctrue:popup-resize', bounds),
};
const main = {
  ...shared,
  credentials: () => ipcRenderer.invoke('ctrue:credentials'), refresh: () => ipcRenderer.invoke('ctrue:refresh'), signout: () => ipcRenderer.invoke('ctrue:signout'),
  currentScreen: () => ipcRenderer.invoke('ctrue:current-screen'), selectSource: (id: string) => ipcRenderer.invoke('ctrue:select-source', id), protect: (enabled: boolean) => ipcRenderer.invoke('ctrue:protect', enabled), shortcuts: (value: unknown) => ipcRenderer.invoke('ctrue:shortcuts', value), recording: (on: boolean) => ipcRenderer.invoke('ctrue:recording', on),
  popupState: (value: unknown) => ipcRenderer.invoke('ctrue:popup-state', value),
  openaiKey: () => ipcRenderer.invoke('ctrue:openai-key'), setOpenaiKey: (value: string | null) => ipcRenderer.invoke('ctrue:set-openai-key', value),
  call: () => ipcRenderer.invoke('ctrue:call'), saveCall: (value: string | null) => ipcRenderer.invoke('ctrue:save-call', value),
  permissions: () => ipcRenderer.invoke('ctrue:permissions'), requestPermission: (kind: 'screen' | 'microphone') => ipcRenderer.invoke('ctrue:request-permission', kind), relaunch: () => ipcRenderer.invoke('ctrue:relaunch'),
  minimize: () => ipcRenderer.invoke('ctrue:minimize'), maximize: () => ipcRenderer.invoke('ctrue:maximize'), quit: () => ipcRenderer.invoke('ctrue:quit'), openLogin: () => ipcRenderer.invoke('ctrue:open-login'), openAccount: () => ipcRenderer.invoke('ctrue:open-account'), installUpdate: () => ipcRenderer.invoke('ctrue:install-update'), openDownload: () => ipcRenderer.invoke('ctrue:open-download'), checkUpdate: () => ipcRenderer.invoke('ctrue:check-update'),
};
contextBridge.exposeInMainWorld('ctrue', process.argv.includes('--ctrue-popup') ? popup : main);
