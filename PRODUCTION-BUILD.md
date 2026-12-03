# Build, test, and release Ghost-Drop

Ghost-Drop targets Windows x64. Build the production installer on Windows; building the Windows target from Linux requires Wine and is not the supported release path.

Use a supported Node.js LTS release. The repository's `allowScripts` policy approves only the reviewed `electron-winstaller@5.4.0` setup script, which selects the bundled 7-Zip executable for the host architecture. With the committed `package.json` and lockfile, `npm ci` should install cleanly under npm 12 without an unreviewed-script warning. Do not approve all dependency scripts at once. If a dependency change introduces a new blocked script, inspect it first, then approve only that exact package and version.

## Build locally

From the repository folder on Windows, run:

```powershell
npm ci
npm test
npm run dist
```

The installer is written to `release\GhostDrop-Setup-<version>.exe`. The update files `latest.yml` and `GhostDrop-Setup-<version>.exe.blockmap` are generated alongside it. `npm ci` requires `package.json` and `package-lock.json` to agree; when the version changes, update the lockfile with `npm install --package-lock-only` before the clean install.

## Test the app before release

Prefer a disposable Windows test account or VM. If testing on your only account, back up `%APPDATA%\Ghost-Drop\Shelf` first and use disposable test files. Install and launch the candidate build, then verify:

1. Drop a local file and a browser item onto the overlay. Confirm they appear in the shelf and can be dragged into representative target apps.
2. Quit from the tray and relaunch. Confirm unremoved files are still listed and their paths still work.
3. Click **X** on a test item. Confirm it disappears from the shelf and its file is removed from `%APPDATA%\Ghost-Drop\Shelf`. Test **Clear all**: cancel once to verify nothing changes, then confirm and verify all remaining rows and stored files are removed.
4. Drop two files with the same name, and verify both remain intact as separate entries.
5. Restart with saved files and verify the count starts collapsed, then opens on pointer hover without importing another file. Check fresh-import auto-open, leave delay, pinning, one/zero-file states, selection, reordering, tray behavior, and multi-file drag-out on Windows.

Electron's Windows native drag behavior and visual rendering must be tested on Windows. In particular, multi-file drag-out is best-effort in the current implementation.

## Publish an app update

1. Bump the version in `package.json`; keep `package-lock.json` aligned.
2. Build on Windows and test the installer locally.
3. Create a GitHub release with a matching `v<version>` tag. Attach the installer, `latest.yml`, and the `.blockmap` file.
4. Keep the release in draft while preparing it, then **publish** it when ready. Draft releases are not available to the in-app updater.
5. In a disposable Windows environment, install the previous published version, choose **Check for updates** in the tray, wait for the download-ready message, choose **Restart to install update**, and confirm the new version after restart.

`npm run dist` builds the files locally; it does not by itself complete the manual release process. The updater checks for a published GitHub release when the user asks it to check. It downloads an available update but waits for the user to choose **Restart to install update**. Test this from the previous *published* version on Windows; a candidate installer alone does not verify the in-app update path.

## Update Winget separately

WinGet does not automatically mirror Ghost-Drop releases. For every new public installer version, update the WinGet manifest with the new package version, installer URL, and SHA-256, validate the manifest, and submit it as a pull request to `microsoft/winget-pkgs`. Microsoft validates and reviews that separate submission. The manifest cannot be finalized until the public installer URL and SHA-256 exist. The Ghost-Drop GitHub release remains the source for the installer and updater metadata.

## Installer notes

The NSIS installer uses a setup wizard and installs per-user by default. Because the installer is unsigned, Windows may show a SmartScreen warning. Uninstall is configured to delete the app's user data, including the persistent shelf; warn users before they uninstall if they still need shelf files.
