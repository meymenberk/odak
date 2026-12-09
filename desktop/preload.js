'use strict';
// Exposed to the main (dashboard) window only. Nothing else is bridged.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('odak', {
  isElectron: true,
  setChatBounds(rect) {
    if (rect == null) return ipcRenderer.send('odak:chat-bounds', null);
    const { x, y, width, height } = rect;
    ipcRenderer.send('odak:chat-bounds', { x, y, width, height });
  },
  toggleFullscreen() {
    ipcRenderer.send('odak:fullscreen');
  },
  guardFocus(ms) {
    ipcRenderer.send('odak:guard-focus', ms);
  },
  openClaudeLink(url) {
    return ipcRenderer.invoke('odak:claude-link', url);
  },
  onFullscreenChange(cb) {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, value) => cb(Boolean(value));
    ipcRenderer.on('odak:fullscreen-changed', handler);
    return () => ipcRenderer.removeListener('odak:fullscreen-changed', handler);
  },
});
