/**
 * GHOST-DROP — main process v1.3.4
 * ----------------------------------
 * Boot order is intentional:
 *
 *   1. Raise the overlay window FIRST — so the user sees it within ~300 ms
 *      of clicking the icon, before any heavy I/O has started. Perceived
 *      launch speed is the goal, not actual launch speed.
 *   2. Wire IPC channels immediately — renderer will be loading in parallel.
 *   3. Stand up the tray.
 *   4. Remove any leftover temp folders from earlier app versions.
 *   5. Show the tutorial on first ever launch.
 *   6. No automatic update check — user triggers manually via tray menu.
 */

const { app, ipcMain, Tray, Menu, nativeImage, shell, dialog } = require('electron');
const path = require('path');
const fs   = require('fs');

const ghostDirectory  = require('./modules/ghostDirectory');
const preferences     = require('./modules/preferences');
const { createOverlayWindow, createTutorialWindow, wireResizeChannel } = require('./modules/uiOverlay');
const { registerInterceptors } = require('./modules/osInterceptor');

const SUPPORT_URL = 'https://flushop.lemonsqueezy.com/checkout/buy/7ee734e4-2fe7-403e-bf67-162c00549ae6';

// ── Simple file logger (writes to %APPDATA%\Ghost-Drop\updater.log) ───────────
function writeLog(msg) {
  try {
    const logDir  = app.getPath('userData');
    const logFile = path.join(logDir, 'updater.log');
    const line    = `[${new Date().toISOString()}] ${msg}\n`;
    fs.appendFileSync(logFile, line);
  } catch (_) {}
}

// ── Auto-updater ──────────────────────────────────────────────────────────────
// Only active in a packaged build — dev mode skips it entirely.
let autoUpdater      = null;
let updateAvailable  = false;
let updateDownloaded = false;
let downloadPercent  = 0;   // 0-100, shown in tray while downloading
let checkInProgress  = false; // guard against double-click on "Check for updates"

if (app.isPackaged) {
  try {
    autoUpdater = require('electron-updater').autoUpdater;
    autoUpdater.autoDownload = true;              // Download silently in background
    autoUpdater.autoInstallOnAppQuit = false;     // User chooses when to restart
    // Ghost-Drop ships without a code-signing certificate, so the downloaded
    // installer has no digital signature. electron-updater checks this property
    // with `!= null`, so assigning the boolean `false` does NOT skip the check —
    // it evaluates as truthy (false != null) and then tries to call false() which
    // throws "TypeError: false is not a function". The correct disable is a
    // no-op function that returns null (null = "signature is acceptable").
    autoUpdater.verifyUpdateCodeSignature = async () => null;

    autoUpdater.on('update-available', (info) => {
      writeLog(`update-available version=${info.version}`);
      checkInProgress  = false;
      updateAvailable  = true;
      updateDownloaded = false;
      rebuildTrayMenu(); // Tray now shows "Downloading update..."
    });

    autoUpdater.on('download-progress', (progress) => {
      // Update tooltip with live percentage so the user can see it's moving.
      // Rebuild the menu label every 10% — avoid hammering the tray on every byte.
      const pct = Math.round(progress.percent);
      downloadPercent = pct;
      if (tray) tray.setToolTip(`Ghost-Drop — Downloading update ${pct}%`);
      if (pct % 10 === 0) rebuildTrayMenu();
    });

    autoUpdater.on('update-downloaded', () => {
      updateDownloaded = true;
      downloadPercent  = 0;
      if (tray) tray.setToolTip('Ghost-Drop');
      rebuildTrayMenu(); // Tray now shows "Restart to install update"
      dialog.showMessageBox({
        type: 'info',
        title: 'Ghost-Drop - Update Ready',
        message: 'The update has been downloaded. Click "Restart to install" in the tray whenever you are ready.',
        buttons: ['OK'],
      }).catch(() => {});
    });

    autoUpdater.on('update-not-available', () => {
      writeLog('update-not-available');
      checkInProgress = false;
      rebuildTrayMenu();
      dialog.showMessageBox({
        type: 'info',
        title: 'Ghost-Drop',
        message: 'You are on the latest version.',
        buttons: ['OK'],
      }).catch(() => {});
    });

    autoUpdater.on('error', (err) => {
      console.error('[Ghost-Drop] updater error:', err.message);
      writeLog(`ERROR code=${err.code} message=${err.message} stack=${err.stack}`);
      // Reset state so the tray shows "Check for updates" again — not a
      // permanently-stuck "Downloading update..." the user can never retry.
      checkInProgress  = false;
      updateAvailable  = false;
      updateDownloaded = false;
      downloadPercent  = 0;
      if (tray) tray.setToolTip('Ghost-Drop');
      rebuildTrayMenu();
      const isSigError    = err.code === 'ERR_UPDATER_INVALID_SIGNATURE';
      const wasDownloading = !isSigError && err.message && err.message.toLowerCase().includes('download');
      dialog.showMessageBox({
        type: 'info',
        title: 'Ghost-Drop',
        message: isSigError
          ? 'Update verification failed. The installer could not be validated after download. Try again or install the latest version manually from GitHub.'
          : wasDownloading
          ? 'Update download failed. Try "Check for updates" again in a moment.'
          : 'Could not check for updates. Please check your internet connection.',
        buttons: ['OK'],
      }).catch(() => {});
    });
  } catch (e) {
    console.warn('[Ghost-Drop] electron-updater not available:', e.message);
  }
}

let mainWindow    = null;
let tutorialWindow = null;
let tray          = null;

// Single-instance lock — prevent two Ghost-Drop processes competing over the
// same shelf directory and in-memory file list.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

async function bootstrap() {
  // ── 1. Window first (perceived speed) ────────────────────────────────────
  mainWindow = createOverlayWindow();

  // ── 2. IPC channels (renderer may already be loading) ────────────────────
  wireResizeChannel(ipcMain, mainWindow);
  registerInterceptors(ipcMain, mainWindow);

  // ── 3. Tray ───────────────────────────────────────────────────────────────
  createTray();
  wireTutorialChannels();

  // ── 4. Remove temp directories left by earlier versions after a crash ──────
  ghostDirectory.purgeOrphans().catch(() => {});

  // ── 5. First-launch tutorial ──────────────────────────────────────────────
  if (!preferences.getPrefs().tutorialSeen) {
    setTimeout(openTutorial, 700);
  }

  // ── 6. No automatic update check — user triggers manually via tray menu ──
}

// ── Tutorial ─────────────────────────────────────────────────────────────────

function openTutorial() {
  if (tutorialWindow && !tutorialWindow.isDestroyed()) {
    tutorialWindow.focus();
    return;
  }
  tutorialWindow = createTutorialWindow();
  tutorialWindow.on('closed', () => { tutorialWindow = null; });
}

function wireTutorialChannels() {
  ipcMain.on('ghost-drop:tutorial-seen',  () => preferences.setTutorialSeen());
  ipcMain.on('ghost-drop:tutorial-close', () => {
    if (tutorialWindow && !tutorialWindow.isDestroyed()) tutorialWindow.close();
  });
}

// ── Tray ──────────────────────────────────────────────────────────────────────

function buildTrayMenuTemplate() {
  const template = [
    {
      label: 'Show / hide overlay',
      click: () => {
        if (!mainWindow) return;
        if (mainWindow.isVisible()) mainWindow.hide();
        else mainWindow.show();
      },
    },
    {
      label: 'Show tutorial',
      click: openTutorial,
    },
    { type: 'separator' },
    {
      label: 'Support FlushTech',
      click: () => shell.openExternal(SUPPORT_URL),
    },
    { type: 'separator' },
  ];

  if (autoUpdater) {
    if (updateDownloaded) {
      template.push({
        label: 'Restart to install update',
        click: () => autoUpdater.quitAndInstall(false, true),
      });
    } else if (updateAvailable) {
      const pctLabel = downloadPercent > 0 ? ` ${downloadPercent}%` : '...';
      template.push({ label: `Downloading update${pctLabel}`, enabled: false });
    } else {
      template.push({
        label: checkInProgress ? 'Checking...' : 'Check for updates',
        enabled: !checkInProgress,
        click: () => {
          if (checkInProgress) return;
          checkInProgress = true;
          writeLog('check-for-updates triggered');
          rebuildTrayMenu(); // Shows "Checking..." while in-flight
          autoUpdater.checkForUpdates().catch((e) => {
            writeLog(`checkForUpdates() threw: ${e.message}`);
            // The error event normally resets this, but recover if only the
            // returned promise rejects so the tray remains usable.
            if (!checkInProgress) return;
            checkInProgress = false;
            updateAvailable = false;
            updateDownloaded = false;
            downloadPercent = 0;
            if (tray) tray.setToolTip('Ghost-Drop');
            rebuildTrayMenu();
            dialog.showMessageBox({
              type: 'info',
              title: 'Ghost-Drop',
              message: 'Could not check for updates. Please check your internet connection.',
              buttons: ['OK'],
            }).catch(() => {});
          });
        },
      });
    }
    template.push({ type: 'separator' });
  }

  template.push({
    label: 'Quit Ghost-Drop',
    click: () => app.quit(),
  });

  return template;
}

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate()));
}

function createTray() {
  const trayIcon = nativeImage
    .createFromPath(path.join(__dirname, 'assets', 'icon.png'))
    .resize({ width: 16, height: 16 });

  tray = new Tray(trayIcon);
  tray.setToolTip('Ghost-Drop');
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate()));
  tray.on('click', () => tray.popUpContextMenu());
}

// The overlay has no close button — stay alive in tray if window is somehow
// closed programmatically. Only the tray "Quit" item should exit the process.
app.on('window-all-closed', () => {});

app.whenReady().then(bootstrap);
