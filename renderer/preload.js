const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ghostDrop', {
  // ── Inbound ──────────────────────────────────────────────────────────────
  /** Copy local files (from Explorer / download bar) into the shelf. */
  dropFiles:   (paths)              => ipcRenderer.invoke('ghost-drop:drop-files', paths),
  /** Fetch a remote URL and save it to the shelf (browser image drag). */
  fetchUrl:    (url)                => ipcRenderer.invoke('ghost-drop:fetch-url', url),
  /** Write a raw ArrayBuffer (blob from browser) to the shelf. */
  writeBlob:   (buffer, fileName)   => ipcRenderer.invoke('ghost-drop:write-blob', buffer, fileName),
  /** List files currently persisted on the shelf. */
  listShelf:   ()                   => ipcRenderer.invoke('ghost-drop:list-shelf'),
  /** Delete a persisted shelf file by its stored file name. */
  deleteFile:  (name)               => ipcRenderer.invoke('ghost-drop:delete-file', name),

  // ── Window sizing (animation) ─────────────────────────────────────────────
  /** Expand the native window and resolve after the main process applies bounds. */
  expand:       ()  => ipcRenderer.invoke('ghost-drop:expand'),
  /** Snap to icon size and resolve after the main process applies bounds. */
  collapseDone: ()  => ipcRenderer.invoke('ghost-drop:collapse-done'),

  // ── Outbound ─────────────────────────────────────────────────────────────
  /** Start an OS-native drag carrying the given shelf file paths. */
  startNativeDrag: (paths) => ipcRenderer.send('ghost-drop:start-native-drag', paths),

  /**
   * Resolve a dropped File object to its real OS path.
   * webUtils.getPathForFile() is the Electron 28+ replacement for the
   * (now removed) File.path property.
   * Returns an empty string for browser-originated blobs (no local path).
   */
  getPathForFile: (file) => webUtils.getPathForFile(file),
});
