// The only bridge between the page and Electron: five messages and the path of a dropped file, no
// Node access in the page.
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('kbShell', {
  popOutAgent: () => ipcRenderer.send('kb:popOutAgent'),
  getToken: () => ipcRenderer.invoke('kb:getToken'),
  showItem: (target) => ipcRenderer.send('kb:showItem', String(target)),
  pickProject: () => ipcRenderer.invoke('kb:pickProject'),
  pickAudio: (one) => ipcRenderer.invoke('kb:pickAudio', one === true),
  // Only for a file the user handed to the window: the page cannot make one up.
  pathForFile: (file) => webUtils.getPathForFile(file),
});
