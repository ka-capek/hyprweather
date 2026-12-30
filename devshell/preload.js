/*
 * Most k trvalému úložišti.
 *
 * Chromium neuchová localStorage pro vlastní schéma `app://` mezi spuštěními —
 * zápisy skončí v Session Storage a po restartu jsou pryč. Cache počasí
 * a zapamatované město proto drží hlavní proces v JSON souboru.
 *
 * `get` je synchronní schválně: kód v aplikaci se ptá na uložený stav při
 * startu a nemá smysl kvůli tomu dělat celou vrstvu asynchronní.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('appStore', {
  get: function (key) { return ipcRenderer.sendSync('store:get', key); },
  set: function (key, value) { ipcRenderer.send('store:set', key, value); },
});

contextBridge.exposeInMainWorld('appVisibility', {
  onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    const handler = (_event, visible) => listener(visible);
    ipcRenderer.on('app:visibility', handler);
    // Replay the current value on startup/reload, even if the change predated us.
    listener(ipcRenderer.sendSync('app:visibility'));
    return () => ipcRenderer.removeListener('app:visibility', handler);
  },
});

contextBridge.exposeInMainWorld('hyprland', {
  getState: function () { return ipcRenderer.sendSync('hyprland:state'); },
  onState: function (listener) {
    if (typeof listener !== 'function') return function () {};
    const handler = function (_event, state) { listener(state); };
    ipcRenderer.on('hyprland:state', handler);
    return function () { ipcRenderer.removeListener('hyprland:state', handler); };
  },
});
