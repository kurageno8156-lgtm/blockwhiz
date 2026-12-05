const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('craftmateInstaller', {
  status: () => ipcRenderer.invoke('craftmate:status'),
  install: () => ipcRenderer.invoke('craftmate:install'),
  launch: () => ipcRenderer.invoke('craftmate:launch'),
});

contextBridge.exposeInMainWorld('craftmateBoot', {
  retry: () => ipcRenderer.invoke('craftmate:boot-retry'),
});

contextBridge.exposeInMainWorld('craftmateUpdate', {
  apply: (opts) => ipcRenderer.invoke('craftmate:update:apply', opts),
  cancel: () => ipcRenderer.invoke('craftmate:update:cancel'),
  onProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('craftmate:update-progress', handler);
    return () => ipcRenderer.removeListener('craftmate:update-progress', handler);
  },
});
