'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('PlugOutDesktop', {
  isDesktop: true,
  close: function () {
    ipcRenderer.send('plugout:close');
  }
});
