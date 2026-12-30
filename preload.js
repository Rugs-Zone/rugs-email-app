// 9 Dec 2026 (audit P2-2): the one small, named link between the mail page and the Windows app.
// The page (or ui.js) calls window.rzDesktop.*; the app no longer reads the page every second.
const { contextBridge, ipcRenderer } = require('electron');
const send = (...a) => ipcRenderer.send('rz', ...a);
contextBridge.exposeInMainWorld('rzDesktop', {
  version: 3,   // 2: understands savedOnly (Work offline); 3: lowPower + setLowPower (low-power mode)
  lowPower: (() => { try { return ipcRenderer.sendSync('rz-low') || { on: false }; } catch { return { on: false }; } })(),   // {on, auto, why}
  setLowPower: mode => send('lowmode', mode === 'on' || mode === 'off' ? mode : 'auto'),
  ask: what => send('ask', String(what || '')),                         // 'file' | 'io' | 'pop' | 'outbox'
  unread: (n, png) => send('unread', Number(n) || 0, String(png || '')), // taskbar badge
  theme: dark => send('theme', !!dark),                                  // window buttons light / dark
  log: text => send('log', String(text || '').slice(0, 500))             // problems the app should know about
});
