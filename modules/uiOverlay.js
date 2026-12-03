/**
 * THE UI OVERLAY (The Target) — v1.3.3
 * ----------------------------------------
 * ANIMATION APPROACH (why it changed from v1.1):
 * The previous version called setBounds() ~60 times per animation via
 * setInterval. On Windows with a transparent BrowserWindow, the DWM
 * compositor batches those calls and only repaints at its own cadence,
 * so the user sees only the first and last frame — no animation.
 *
 * The window starts at icon size. It grows once before the CSS panel
 * transitions with opacity and transform, then shrinks once after the
 * transition finishes. This keeps per-frame work inside Chromium's
 * compositor and limits native resizing to two setBounds calls per cycle:
 *   • expand:        one call to full height (before CSS starts)
 *   • collapse-done: one call back to icon size (after CSS finishes)
 */

const { BrowserWindow, screen } = require('electron');
const path = require('path');

const ICON_SIZE     = 150;
const EXPANDED_H    = 400;   // icon (150) + gap (8) + panel (242)
const MARGIN        = 24;

let _anchor = null;

function getAnchor() {
  if (_anchor) return _anchor;
  const { workArea } = screen.getPrimaryDisplay();
  _anchor = {
    x:      workArea.x + workArea.width  - ICON_SIZE - MARGIN,
    // bottom: the y-coordinate of the BOTTOM edge of the icon.
    // The icon sits in the bottom-right corner; the panel unfolds above it.
    bottom: workArea.y + workArea.height - MARGIN,
  };
  return _anchor;
}

function createOverlayWindow() {
  const { x, bottom } = getAnchor();
  const y = bottom - ICON_SIZE;

  const win = new BrowserWindow({
    width:  ICON_SIZE,
    height: ICON_SIZE,
    x, y,
    frame:          false,
    transparent:    true,
    backgroundColor:'#00000000',
    alwaysOnTop:    true,
    resizable:      false,
    movable:        false,
    minimizable:    false,
    maximizable:    false,
    fullscreenable: false,
    skipTaskbar:    true,
    hasShadow:      false,
    title:          'Ghost-Drop',
    webPreferences: {
      preload:          path.join(__dirname, '..', 'renderer', 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
      sandbox:          false, // webUtils.getPathForFile needs this off
    },
  });

  // 'screen-saver' level keeps the overlay above fullscreen apps on Windows
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

/**
 * Wire acknowledged IPC channels so the renderer animates only after native
 * window bounds have been updated by the main process.
 *
 * ghost-drop:expand       → called first; snap window to EXPANDED_H so
 *                           there's room for the CSS animation to run into.
 * ghost-drop:collapse-done → called after the CSS collapse transition ends;
 *                           snap window back to ICON_SIZE.
 */
function wireResizeChannel(ipcMain, win) {
  const { x, bottom } = getAnchor();

  ipcMain.handle('ghost-drop:expand', () => {
    if (!win || win.isDestroyed()) return false;
    // Grow the window UPWARD: keep the bottom edge fixed, raise the top.
    win.setBounds({ x, y: bottom - EXPANDED_H, width: ICON_SIZE, height: EXPANDED_H });
    return true;
  });

  ipcMain.handle('ghost-drop:collapse-done', () => {
    if (!win || win.isDestroyed()) return false;
    // Shrink back to icon size; bottom edge stays at the same screen position.
    win.setBounds({ x, y: bottom - ICON_SIZE, width: ICON_SIZE, height: ICON_SIZE });
    return true;
  });
}

function createTutorialWindow() {
  const win = new BrowserWindow({
    width: 460, height: 580,
    frame:          false,
    transparent:    true,
    backgroundColor:'#00000000',
    alwaysOnTop:    true,
    resizable:      false,
    minimizable:    false,
    maximizable:    false,
    fullscreenable: false,
    skipTaskbar:    true,
    hasShadow:      true,
    title:          'Welcome to Ghost-Drop',
    webPreferences: {
      preload:          path.join(__dirname, '..', 'renderer', 'preload-tutorial.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  });
  win.center();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'tutorial.html'));
  return win;
}

module.exports = { createOverlayWindow, createTutorialWindow, wireResizeChannel, ICON_SIZE, EXPANDED_H };
