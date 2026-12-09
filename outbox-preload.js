// Outbox window only (audit P1-3).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('rzOutbox', {
  list: () => ipcRenderer.invoke('outbox', 'list'),
  retry: id => ipcRenderer.invoke('outbox', 'retry', id),
  del: id => ipcRenderer.invoke('outbox', 'del', id),
  open: id => ipcRenderer.invoke('outbox', 'open', id)
});
