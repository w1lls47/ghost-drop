# Ghost-Drop

A drag-and-drop file shelf for Windows. Drag a file onto it from a browser or
Explorer, then drag it back out into Premiere, Photoshop, Discord, anywhere —
Ghost-Drop handles the routing and staging so you never see a save dialog.

Files you drop are copied to a persistent shelf at `%APPDATA%\Ghost-Drop\Shelf`
and remain there across app restarts until you click a file's **X** or use the
header's **Clear all** control (with confirmation). There is no age-based
auto-delete. New imports are written directly to the shelf; no per-session
staging folder is created. Leftover temp folders from older versions are
cleaned at startup. Uninstall removes the app's user data, including the shelf.

One file shows only the icon and count. Adding a second file opens the shelf
automatically; after a restart, saved files start collapsed and open on hover.
The shelf stays open while the pointer is over the overlay and folds about
800 ms after it leaves. Pin keeps it open. A fresh import keeps the shelf open
for a five-second initial grace period; if it is hovered, it stays open until
the pointer leaves.

This is the same category of utility as macOS tools like Yoink/Dropzone,
built from scratch for the spec you gave me, mapped 1:1 onto Electron's
native drag-and-drop APIs.

## Running it (development / testing)

```bash
npm install
npm start
```

Requires Node.js + npm. `npm install` pulls in Electron (~31).

## Building the real, shippable installer

See **`PRODUCTION-BUILD.md`** for Windows build, release, and update steps.

## How the spec maps to the code

| Spec module | File |
|---|---|
| 1. UI Overlay | `modules/uiOverlay.js` + `renderer/index.html`, `renderer/style.css`, `renderer/renderer.js` |
| 2. OS Interceptor | `modules/osInterceptor.js` + the drag handlers in `renderer/renderer.js` |
| 3. Ghost Directory | `modules/ghostDirectory.js` |
| 4. First-launch tutorial | `modules/preferences.js` + `renderer/tutorial.*` |

**`main.js`** raises the overlay, wires IPC, stands up the tray, cleans up
leftover temp folders from older versions, and shows the tutorial on first
launch. The renderer restores shelf entries from disk each time it starts.

## v2 additions — the hover-expand shelf

The icon itself is unchanged in spirit: idle at ~20% opacity, lights up on
an external drag, shows a count badge once populated. What's new is what
happens when you genuinely hover your mouse over it (not drag a file onto
it — those are deliberately different gestures, handled separately in
`renderer.js` via `dragDepth` vs `isExpanded`):

- The window itself grows downward with a hand-rolled spring-eased
  animation (`animateOverlayHeight` in `modules/uiOverlay.js`) — there's no
  built-in animated `setBounds()` on Windows, so this steps the height
  across ~60fps `setInterval` ticks with an overshoot ease on the way open
  and a calm ease on the way closed.
- A frosted "liquid glass" panel fades/scales in underneath (CSS
  `backdrop-filter: blur()` + a soft top-edge highlight in `style.css`),
  listing every cached file.
- Click a row to select it (multi-select, no modifier key needed); drag the
  small grip icon to reorder the shelf; move the mouse away and it folds
  back down automatically after a short debounce so it doesn't flicker on
  every tiny mouse jitter.
- Dragging the main icon hands off your current selection (or everything,
  if nothing's selected) via the same native `startDrag()` mechanism as
  before. Dragging an individual row hands off just that one file.

All of this is genuinely invisible unless you go looking for it — the idle
icon looks identical to v1 until you actually hover or populate it.

## The first-launch tutorial

A separate small frameless card window (`renderer/tutorial.html/css/js`),
shown automatically once on first launch and reachable anytime after via
**tray icon → "Show tutorial."** Six short slides: what it is, drop-in,
drag-out (files stay on shelf), the hover shelf, removing files, and the
shelf persistence model. "Seen" state is a one-line JSON flag in
modules/preferences.js, stored in Electron's standard per-user app-data
folder as a tutorial preference, separate from the persistent shelf files.

## The tray menu

Right-click the tray icon for: **Show/hide overlay**, **Show tutorial**,
**Support FlushTech** (opens the Lemon Squeezy page in the default browser —
no in-app payment flow, just a link), **Check for updates** (manual only —
no background polling; shows a dialog if you're already on the latest
version), and **Quit Ghost-Drop**.

## A few implementation notes worth knowing

- **The overlay genuinely has no exit button**, per the spec. The supported
  way to quit is the **system tray icon** (right-click → "Quit Ghost-Drop").
  The tray isn't part of the UI overlay module; it makes the no-chrome design
  usable without requiring Task Manager.
- **Outbound drag uses `webContents.startDrag()`**, Electron's real API for
  this — your spec's "tricking the target app via the clipboard data
  object" is functionally what this does, it just goes through the OS's
  native drag session (not the literal copy/paste clipboard) since that's
  the channel apps like Premiere actually watch for an incoming file drag.
- **Multi-file drag-out is best-effort.** Electron only *officially*
  supports starting a native drag with a single file (`file: path`).
  Passing an array (`files: [...]`) works on macOS but is undocumented and
  flakier on Windows — since your build target is Windows, I pass both, so
  it'll do the right thing where Windows supports it and fall back to "drag
  the first cached file" where it doesn't. If you only ever drop one file at
  a time, you'll never notice this limitation at all.
- **`File.path` is deprecated in modern Electron** (28+) for security
  reasons. The inbound side uses `webUtils.getPathForFile()` in the preload
  script instead — same result, just the current sanctioned way to resolve
  a dropped file's real OS path.
- **What gets deleted and when.** Shelf files in `%APPDATA%\Ghost-Drop\Shelf`
  persist across restarts until the user clicks the file's **X**. There is no
  age-based sweep or per-session staging folder. Uninstall removes the app's
  user data, including the shelf. On startup, the app cleans any orphaned
  `GhostDrop_*` temp folders left by earlier versions.
- **Window placement**: top-right corner of the primary display, 150×150,
  24px margin, `alwaysOnTop` at the `screen-saver` z-level so it stays above
  fullscreen apps on Windows too.

## Known rough edges (haven't been able to test on a real Windows box from here)

- `transparent: true` BrowserWindows occasionally render with a thin border
  artifact on some Windows/GPU driver combos — if you see that, the fix is
  usually `win.setBackgroundColor('#00000000')` plus disabling hardware
  acceleration for just this window. Flag it if you hit it and I'll patch it.
- I haven't been able to verify the native drag-out actually lands inside
  Premiere/Photoshop specifically from this environment (no GUI here to test
  with) — the API is the documented, correct one for this, but that's worth
  a real first-run check on your end before you trust it for a recording.
