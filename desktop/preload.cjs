const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('openlifeDesktop', {
  isDesktop: true,
  platform: process.platform,
  getStatus: () => ipcRenderer.invoke('desktop:status'),
  retryStart: () => ipcRenderer.invoke('desktop:retry'),
  openLogs: () => ipcRenderer.invoke('desktop:open-logs'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data'),
  undoSource: () => ipcRenderer.invoke('desktop:undo'),
  resetRuntime: () => ipcRenderer.invoke('desktop:reset-runtime'),
  onBootState: (handler) => {
    const listener = (_event, payload) => handler(payload)
    ipcRenderer.on('desktop:boot-state', listener)
    return () => ipcRenderer.removeListener('desktop:boot-state', listener)
  },
})
