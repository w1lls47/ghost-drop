# Ghost-Drop

A persistent drag-and-drop file shelf for Windows. Drop files onto the floating shelf from Explorer or a browser, then drag them into another app without losing the shelf copy.

[Download the latest published release](https://github.com/w1lls47/ghost-drop/releases/latest) · [Privacy policy](docs/privacy.html)

## How the shelf works

Ghost-Drop copies dropped files into `%APPDATA%\Ghost-Drop\Shelf`. The copies remain across app restarts until you remove them with a row’s **X** or use **Clear all** and confirm. Dragging a file out does not remove it. There is no age-based auto-delete. Uninstalling removes the app’s user data, including shelf files, so copy out anything you want to keep before uninstalling.

With one file, Ghost-Drop shows the icon and count without opening the shelf. Adding a second file opens it. After an app restart, saved files start collapsed and the shelf opens when you hover. It stays open while the pointer is over the overlay, then closes about 800 ms after the pointer leaves. **Pin** keeps it open.

## Updates

Update checks are manual: right-click the tray icon and choose **Check for updates**. If an update is available, Ghost-Drop downloads it and asks you before restarting to install it. It does not check for updates automatically at launch.

## Platform and installation

Ghost-Drop currently targets Windows x64. Linux is not supported yet. Download the installer from [GitHub Releases](https://github.com/w1lls47/ghost-drop/releases). The installer is unsigned, so Windows may show a SmartScreen warning.

## Run and test from source

Use a supported Node.js LTS release and npm. From the repository folder:

```powershell
npm ci
npm test
npm start
```

The Electron runtime may need to download the first time you run the app, so the first development launch requires internet access. See [`PRODUCTION-BUILD.md`](PRODUCTION-BUILD.md) for Windows installer, release, update, and WinGet steps.

## Known limitations

Multi-file drag-out is best-effort on Windows because Electron’s native drag API is most reliable for one file at a time. Test the target applications you rely on before using Ghost-Drop in a production workflow.
