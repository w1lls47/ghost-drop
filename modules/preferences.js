/**
 * PREFERENCES (small, separate from the persistent shelf on purpose)
 * --------------------------------------------------------------------
 * Whether the user has seen the onboarding tutorial is stored in a small
 * JSON file in Electron's standard per-user app-data folder. It is separate
 * from the persistent shelf and is removed on uninstall by the installer.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function prefsPath() {
  return path.join(app.getPath('userData'), 'preferences.json');
}

function getPrefs() {
  try {
    return JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function setTutorialSeen() {
  const prefs = getPrefs();
  prefs.tutorialSeen = true;
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(prefsPath(), JSON.stringify(prefs));
  } catch {
    // Non-critical — worst case the tutorial just shows again next launch.
  }
}

module.exports = { getPrefs, setTutorialSeen };
