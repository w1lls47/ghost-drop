/**
 * Ghost-Drop overlay renderer — v1.3.3
 *
 * State machine  (body[data-state]):
 *   idle      — no files cached, no external drag happening
 *   hover     — an external OS drag (file from Explorer/browser) is
 *                hovering over the window (dragDepth > 0). Show the
 *                cyan accept highlight. Panel stays closed.
 *   populated — files cached, mouse is NOT hovering. Faint ghost,
 *                cyan border, count badge.
 *   expanded  — files cached AND mouse is hovering (no external drag).
 *                Panel animates open via CSS.
 *
 * Panel animation is pure CSS; the native window gets exactly two
 * setBounds() calls per expand/collapse — expand first (window grows),
 * collapse-done last (window shrinks, AFTER the CSS transition ends).
 */

// ── DOM refs ─────────────────────────────────────────────────────────────────
const body       = document.body;
const dropzone   = document.getElementById('dropzone');
const countEl    = document.getElementById('count');
const filePanel  = document.getElementById('filePanel');
const fileListEl = document.getElementById('fileList');
const pinBtnEl   = document.getElementById('pinBtn');
const clearAllBtnEl = document.getElementById('clearAllBtn');

// ── State ─────────────────────────────────────────────────────────────────────
/** @type {{name:string, path:string}[]} */
let cachedFiles   = [];
const selectedPaths = new Set();

let dragDepth     = 0;   // counts OS drag enter/leave pairs (inbound file gesture)
let outboundDragActive = false; // suppresses synthetic inbound drag state during native drag-out
let isExpanded    = false;
let isExpanding   = false;
let isPinned      = false; // true = shelf stays open regardless of mouse position
let isReordering  = false;
let loadingCount  = 0;   // number of active URL/blob fetches

let expandTimer   = null;
let collapseTimer = null;
let pointerLeaveGuardTimer = null;
let pointerEnterGuardTimer = null;
const HOVER_EXPAND_DELAY_MS = 60;
const SHELF_LEAVE_DELAY_MS = 800;
const NEW_IMPORT_GRACE_MS = 5000;
const WINDOW_RESIZE_GUARD_MS = 120;
let autoExpandUntil = 0;

// When the native window repositions on expand/collapse (setBounds moves it
// up or down by 250px), Chromium synthesises spurious mouseleave/mouseenter
// events. These flags suppress those phantom events for a short window so
// the state machine doesn't immediately re-collapse after expanding, or
// re-expand after collapsing.
let ignoringMouseLeave = false;
let ignoringMouseEnter = false;

// ── File type helpers ─────────────────────────────────────────────────────────
const IMAGE_EXTS = new Set(['.png','.jpg','.jpeg','.gif','.webp','.bmp','.svg','.ico','.avif']);
const TYPE_ICONS = {
  '.mp4':'🎬','.mov':'🎬','.avi':'🎬','.mkv':'🎬','.wmv':'🎬','.webm':'🎬',
  '.mp3':'🎵','.wav':'🎵','.aac':'🎵','.flac':'🎵','.ogg':'🎵','.m4a':'🎵',
  '.pdf':'📄',
  '.psd':'🎨','.ai':'🎨','.eps':'🎨','.fig':'🎨','.sketch':'🎨',
  '.zip':'🗜️','.rar':'🗜️','.7z':'🗜️','.tar':'🗜️','.gz':'🗜️',
  '.doc':'📝','.docx':'📝','.txt':'📝','.rtf':'📝',
  '.xls':'📊','.xlsx':'📊','.csv':'📊',
  '.ppt':'🖼️','.pptx':'🖼️',
  '.exe':'⚙️','.msi':'⚙️','.dmg':'⚙️',
  '.yml':'⚙️','.yaml':'⚙️','.json':'⚙️','.xml':'⚙️','.ini':'⚙️','.conf':'⚙️',
};
const DEFAULT_ICON = '📄';

function getExt(name) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i).toLowerCase() : '';
}
function isImageFile(name)  { return IMAGE_EXTS.has(getExt(name)); }
function typeIcon(name)     { return TYPE_ICONS[getExt(name)] || DEFAULT_ICON; }
function toFileUrl(p)       { return 'file:///' + p.replace(/\\/g, '/').replace(/^\//, ''); }

function mergeCachedFiles(files) {
  const byPath = new Map(cachedFiles.map(file => [file.path, file]));
  for (const file of files) {
    if (file && file.path && !byPath.has(file.path)) byPath.set(file.path, file);
  }
  cachedFiles = Array.from(byPath.values());
}

// ── Visual state machine ──────────────────────────────────────────────────────
function syncState() {
  if (dragDepth > 0) {
    body.dataset.state = 'hover';
  } else if (isExpanded && cachedFiles.length > 0) {
    body.dataset.state = 'expanded';
  } else if (cachedFiles.length > 0) {
    body.dataset.state = 'populated';
  } else {
    body.dataset.state = 'idle';
  }
}

function setLoading(delta) {
  loadingCount = Math.max(0, loadingCount + delta);
  body.dataset.loading = loadingCount > 0 ? 'true' : 'false';
}

function render() {
  syncState();
  // Count badge
  if (cachedFiles.length === 0) {
    countEl.classList.add('hidden');
  } else {
    countEl.textContent = String(cachedFiles.length);
    countEl.classList.remove('hidden');
  }
  renderFileList();
}

// ── File list rendering ───────────────────────────────────────────────────────
function renderFileList() {
  if (isReordering) return; // don't stomp the DOM mid-drag
  fileListEl.innerHTML = '';
  for (const f of cachedFiles) {
    fileListEl.appendChild(makeRow(f));
  }
}

function makeRow(f) {
  const li = document.createElement('li');
  li.className = 'file-row' + (selectedPaths.has(f.path) ? ' selected' : '');
  li.dataset.path = f.path;
  li.draggable = true;

  // ── Thumbnail or type icon ──
  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  if (isImageFile(f.name)) {
    const img = document.createElement('img');
    img.src = toFileUrl(f.path);
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.onerror = () => { thumb.removeChild(img); thumb.textContent = typeIcon(f.name); };
    thumb.appendChild(img);
  } else {
    thumb.textContent = typeIcon(f.name);
  }

  // ── Filename ──
  const nameEl = document.createElement('span');
  nameEl.className = 'file-name';
  nameEl.textContent = f.name;
  nameEl.title = f.name;

  // ── Reorder grip ──
  const grip = document.createElement('span');
  grip.className = 'grip';
  grip.textContent = '⠿';
  grip.draggable = false;

  // ── Remove button ──
  const xBtn = document.createElement('button');
  xBtn.className = 'remove-btn';
  xBtn.textContent = '×';
  xBtn.title = 'Remove';
  xBtn.draggable = false;

  li.append(thumb, nameEl, grip, xBtn);
  return li;
}

// ── Expand / Collapse ─────────────────────────────────────────────────────────
function requestExpand(fromNewImport = false) {
  // Shelf only opens when there are 2 or more files. With a single file the
  // icon + count badge is enough — no need to expand the drawer.
  if (cachedFiles.length < 2) return;
  if (fromNewImport) autoExpandUntil = Date.now() + NEW_IMPORT_GRACE_MS;
  if (isExpanded || isExpanding) {
    clearCollapseTimer();
    if (fromNewImport) scheduleImportGraceCheck();
    return;
  }
  clearCollapseTimer();
  filePanel.classList.remove('collapsing');
  isExpanding = true;
  // Ignore transient leave events while the main process applies new bounds.
  ignoringMouseLeave = true;
  window.ghostDrop.expand().then(resized => {
    if (!resized) throw new Error('The native window did not accept expanded bounds.');
    // Restart the short guard after the acknowledged resize, then wait two
    // compositor frames before revealing the panel to avoid clipping/flicker.
    guardPointerLeaveDuringResize();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      isExpanding = false;
      isExpanded = true;
      syncState();
      if (fromNewImport) {
        scheduleImportGraceCheck();
      } else if (!isPinned && dragDepth === 0 && !isPointerOverOverlay()) {
        scheduleCollapse();
      }
    }));
  }).catch(error => {
    isExpanding = false;
    ignoringMouseLeave = false;
    console.error('Failed to expand the overlay window:', error);
  });
}

function requestCollapse() {
  if (!isExpanded) return;
  // Never collapse while a file drag is active — doing so would shrink the
  // window and remove the drop target while the user is still carrying a file.
  if (dragDepth > 0) return;
  // Shelf is pinned — user wants it to stay open.
  if (isPinned) return;
  clearExpandTimer();
  autoExpandUntil = 0;
  filePanel.classList.add('collapsing');
  isExpanded = false;
  // A genuine pointer re-entry during the close should reverse the CSS
  // transition instead of being ignored until the shelf has already vanished.
  syncState(); // removes 'expanded' → CSS collapse transition starts
}

function clearExpandTimer()  { if (expandTimer)  { clearTimeout(expandTimer);  expandTimer  = null; } }
function clearCollapseTimer(){ if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = null; } }
function guardPointerLeaveDuringResize() {
  clearTimeout(pointerLeaveGuardTimer);
  ignoringMouseLeave = true;
  pointerLeaveGuardTimer = setTimeout(() => {
    pointerLeaveGuardTimer = null;
    ignoringMouseLeave = false;
    if (isExpanded && !isPinned && dragDepth === 0 && !isPointerOverOverlay()) {
      scheduleCollapse();
    }
  }, WINDOW_RESIZE_GUARD_MS);
}
function guardPointerEnterDuringResize() {
  clearTimeout(pointerEnterGuardTimer);
  ignoringMouseEnter = true;
  pointerEnterGuardTimer = setTimeout(() => {
    pointerEnterGuardTimer = null;
    ignoringMouseEnter = false;
    if (!isExpanded && cachedFiles.length >= 2 && dragDepth === 0 && isPointerOverOverlay()) {
      scheduleHoverExpand();
    }
  }, WINDOW_RESIZE_GUARD_MS);
}
function scheduleCollapse() {
  if (!isExpanded || isPinned) return;
  clearCollapseTimer();
  const importGrace = Math.max(0, autoExpandUntil - Date.now());
  collapseTimer = setTimeout(requestCollapse, Math.max(SHELF_LEAVE_DELAY_MS, importGrace));
}
function scheduleImportGraceCheck() {
  clearCollapseTimer();
  const remainingGrace = Math.max(0, autoExpandUntil - Date.now());
  collapseTimer = setTimeout(() => {
    collapseTimer = null;
    if (isExpanded && !isPinned && !isPointerOverOverlay()) requestCollapse();
  }, remainingGrace);
}
function isPointerOverOverlay() {
  return body.matches(':hover');
}

// After the CSS transform finishes, snap the window back to icon size
filePanel.addEventListener('transitionend', e => {
  if (e.target !== filePanel) return;
  if (e.propertyName === 'transform' && !isExpanded) {
    filePanel.classList.remove('collapsing');
    window.ghostDrop.collapseDone().then(resized => {
      if (!resized) return;
      // The window moves down on collapse. Ignore a resize-generated mouseenter
      // briefly, then reopen if the real pointer is still over the icon.
      guardPointerEnterDuringResize();
    }).catch(error => console.error('Failed to resize the overlay window:', error));
  }
});

// ── Hover (pointer, not file drag) ────────────────────────────────────────────
function scheduleHoverExpand() {
  if (cachedFiles.length < 2 || dragDepth > 0) return;
  clearCollapseTimer();
  if (isExpanded || isExpanding || expandTimer) return;
  expandTimer = setTimeout(() => {
    expandTimer = null;
    if (!isExpanded && dragDepth === 0 && cachedFiles.length >= 2 && isPointerOverOverlay()) {
      requestExpand();
    }
  }, HOVER_EXPAND_DELAY_MS);
}

function onPointerEnter() {
  // The OS may not deliver mousemove here when a native drag ends in another app.
  if (outboundDragActive) {
    outboundDragActive = false;
    dragDepth = 0;
    render();
  }
  if (ignoringMouseEnter) return; // suppress post-collapse spurious event
  if (dragDepth > 0) return; // they're carrying a file — don't expand the list
  scheduleHoverExpand();
}

function onPointerLeave() {
  clearExpandTimer();
  if (ignoringMouseLeave) return; // suppress post-expand spurious event
  if (isReordering) return;
  // Don't start the collapse timer while an external drag is active over this
  // window (dragDepth > 0). The 'mouseleave' that fires as the user picks up
  // a file and brings it back would otherwise shrink the window mid-drag,
  // making the drop target disappear.
  if (dragDepth > 0) return;
  scheduleCollapse();
}

// Listen on the document body rather than `window`: Chromium does not reliably
// dispatch DOM mouseenter events to window, which made hover-only expansion fail.
body.addEventListener('pointerenter', onPointerEnter);
body.addEventListener('pointerleave', onPointerLeave);

// ── Inbound: intercept all native drag events on this window ──────────────────
['dragenter','dragover','drop'].forEach(evt =>
  window.addEventListener(evt, e => { e.preventDefault(); e.stopPropagation(); })
);

window.addEventListener('dragenter', () => {
  // Electron can synthesize dragenter while startDrag() is carrying a file
  // out. Treating that as inbound leaves the watermark in its active state.
  if (outboundDragActive) return;
  dragDepth++;
  render();
});
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); render(); });

// dragend fires when the user cancels a drag (Escape key) or the drag
// ends without a successful drop. Reset dragDepth so the state machine
// doesn't get stuck in 'hover' and also clear any pending collapse that
// was held off during the drag.
window.addEventListener('dragend', () => {
  outboundDragActive = false;
  dragDepth = 0;
  render();
  if (isExpanded && !isReordering && !isPointerOverOverlay()) {
    scheduleCollapse();
  }
});

window.addEventListener('drop', async e => {
  dragDepth = 0;

  // Collect synchronous data NOW — getData() only works inside the event handler
  const uriList  = e.dataTransfer.getData('text/uri-list');
  const files    = Array.from(e.dataTransfer.files  || []);
  const items    = Array.from(e.dataTransfer.items  || []);

  const added = await processDropData(files, items, uriList);
  if (added.length > 0) {
    mergeCachedFiles(added);
    render();
    requestExpand(true);
  } else {
    render();
  }
});

// When the cursor moves freely (no button held, no ongoing reorder), clear any
// stale dragDepth. Electron's startDrag() fires dragenter on the window as the
// cursor moves, but never fires dragend or dragleave when the native drag ends
// outside — leaving dragDepth stuck at >0 and blocking pointer-based expansion.
window.addEventListener('mousemove', e => {
  if (e.buttons === 0) outboundDragActive = false;
  if (e.buttons === 0 && dragDepth > 0 && !isReordering) {
    dragDepth = 0;
    render();
  }
  if (e.buttons === 0) scheduleHoverExpand();
});

async function processDropData(files, items, uriList) {
  const result = [];

  // ── Path 1: local files (Explorer, download bar, desktop) ──
  const localPaths = files
    .map(f => window.ghostDrop.getPathForFile(f))
    .filter(p => p && p.length > 0);

  if (localPaths.length > 0) {
    // Guard: when an outbound native drag ends, Electron/Chromium fires a
    // 'drop' event on this window carrying the same shelf file paths we just
    // dragged out. Without this check, copyFileIn() would create "(1)", "(2)"
    // duplicates every time the user drags a file to another app — 1 file
    // becomes 2, then 4, then 8, and so on. Only ingest paths that are not
    // already on the shelf.
    const freshPaths = localPaths.filter(
      p => !cachedFiles.some(f => f.path === p)
    );
    if (freshPaths.length === 0) return result; // all paths already on shelf — nothing to do

    setLoading(+1);
    try {
      const cached = await window.ghostDrop.dropFiles(freshPaths);
      result.push(...cached);
    } finally {
      setLoading(-1);
    }
    return result; // local files always win — skip URL / blob paths
  }

  // ── Path 2: URL from browser image drag (text/uri-list) ──
  if (uriList) {
    const urls = uriList
      .split(/\r?\n/)
      .map(u => u.trim())
      .filter(u => u && !u.startsWith('#') &&
                   (u.startsWith('http://') || u.startsWith('https://')));

    for (const url of urls) {
      setLoading(+1);
      try {
        const cached = await window.ghostDrop.fetchUrl(url);
        if (cached) result.push(cached);
      } catch {
        // fetch failed — silently skip this URL
      } finally {
        setLoading(-1);
        // Update the badge as each file lands, not only when all are done
        if (result.length > 0) {
          mergeCachedFiles(result.splice(0));
          render();
          requestExpand(true);
        }
      }
    }
    return result;
  }

  // ── Path 3: raw blob (canvas export, data-URI drag, etc.) ──
  for (const file of files) {
    if (!file || file.size === 0) continue;
    setLoading(+1);
    try {
      const buffer = await file.arrayBuffer();
      const extHint = file.type ? '.' + file.type.split('/')[1].split('+')[0] : '';
      const name = file.name || ('file' + extHint);
      const cached = await window.ghostDrop.writeBlob(buffer, name);
      if (cached) result.push(cached);
    } catch {
      // blob write failed — skip
    } finally {
      setLoading(-1);
    }
  }

  // ── Path 4: string items (e.g. text dragged in — ignore gracefully) ──
  void items; // already used uriList (synchronous); nothing else here is useful

  return result;
}

// ── File list interactions ─────────────────────────────────────────────────────

// Click: toggle selection (any click that isn't on grip or X)
fileListEl.addEventListener('click', async e => {
  // X button
  const xBtn = e.target.closest('.remove-btn');
  if (xBtn) {
    e.stopPropagation();
    const row = xBtn.closest('.file-row');
    if (!row) return;
    const p = row.dataset.path;
    const file = cachedFiles.find(f => f.path === p);
    if (!file) return;
    xBtn.disabled = true;
    try {
      const deleted = await window.ghostDrop.deleteFile(file.name);
      if (deleted === false) throw new Error('The backend did not confirm deletion.');
    } catch (error) {
      console.error(`Failed to delete "${file.name}" from the shelf (${p}); the row was kept.`, error);
      xBtn.disabled = false;
      return;
    }
    cachedFiles = cachedFiles.filter(f => f.path !== p);
    selectedPaths.delete(p);
    render();
    if (cachedFiles.length === 0) {
      isPinned = false;
      pinBtnEl.classList.remove('active');
      requestCollapse();
    } else if (cachedFiles.length === 1 && isExpanded) {
      // Dropped to 1 file — shelf doesn't show for single files, collapse it
      isPinned = false;
      pinBtnEl.classList.remove('active');
      requestCollapse();
    }
    return;
  }

  // Grip — handled by mousedown below
  if (e.target.closest('.grip')) return;

  // Row body — toggle selection
  const row = e.target.closest('.file-row');
  if (!row) return;
  const p = row.dataset.path;
  if (selectedPaths.has(p)) selectedPaths.delete(p);
  else selectedPaths.add(p);
  renderFileList();
});

// Grip mousedown → reorder (custom loop, not HTML5 drag — we don't want to
// accidentally trigger a native OS drag when repositioning within the shelf)
fileListEl.addEventListener('mousedown', e => {
  const grip = e.target.closest('.grip');
  if (!grip) return;
  e.preventDefault();
  startReorder(grip.closest('.file-row').dataset.path);
});

function startReorder(targetPath) {
  isReordering = true;
  const targetRow = () => fileListEl.querySelector(`[data-path="${CSS.escape(targetPath)}"]`);
  if (targetRow()) targetRow().classList.add('dragging-reorder');

  function onMove(ev) {
    const rows = Array.from(fileListEl.children);
    const fromIdx = cachedFiles.findIndex(f => f.path === targetPath);
    if (fromIdx === -1 || rows.length < 2) return;

    let toIdx = rows.length - 1;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (ev.clientY < r.top + r.height / 2) { toIdx = i; break; }
    }
    if (toIdx !== fromIdx) {
      const [moved] = cachedFiles.splice(fromIdx, 1);
      cachedFiles.splice(toIdx, 0, moved);
      renderFileList();
      const r = targetRow();
      if (r) r.classList.add('dragging-reorder');
    }
  }

  function onUp() {
    isReordering = false;
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup',   onUp);
    const r = targetRow();
    if (r) r.classList.remove('dragging-reorder');
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup',   onUp);
}

// ── Outbound drags ────────────────────────────────────────────────────────────
function handOff(subset) {
  if (subset.length === 0) return;
  outboundDragActive = true;
  window.ghostDrop.startNativeDrag(subset.map(f => f.path));

  // Files stay on the shelf. Only the × button removes them.
  // Reset dragDepth: when an outbound native drag starts, Chromium can fire a
  // spurious dragenter on the window. If that drag ends outside (e.g. dropped
  // into Premiere), no matching dragleave ever fires, leaving dragDepth stuck
  // at 1 and the app frozen in the teal hover state. Resetting here unblocks it.
  dragDepth = 0;
  render();

  // After startNativeDrag the OS drag takes ownership of the cursor.
  // Ghost-Drop's window won't receive a mouseleave event while the OS drag
  // is in flight, so the collapse timer never starts on its own — the shelf
  // stays open permanently. Kick the timer here so the shelf retracts cleanly
  // after the user drops the file into another app.
  if (isExpanded && !isReordering) scheduleCollapse();
}

// Drag the main ghost icon → hand off selection (or everything if nothing selected)
dropzone.setAttribute('draggable', 'true');
dropzone.addEventListener('dragstart', e => {
  if (cachedFiles.length === 0) { e.preventDefault(); return; }
  e.preventDefault(); // suppress Chromium's web drag; we use startNativeDrag
  const subset = selectedPaths.size > 0
    ? cachedFiles.filter(f => selectedPaths.has(f.path))
    : [...cachedFiles];
  handOff(subset);
});

// Drag an individual row → hand off just that one file
fileListEl.addEventListener('dragstart', e => {
  if (isReordering) { e.preventDefault(); return; }
  const row = e.target.closest('.file-row');
  if (!row) { e.preventDefault(); return; }
  e.preventDefault();
  const f = cachedFiles.find(x => x.path === row.dataset.path);
  if (f) handOff([f]);
});

// Clear every persisted shelf item only after an explicit confirmation.
clearAllBtnEl.addEventListener('click', async e => {
  e.stopPropagation();
  if (cachedFiles.length === 0 || clearAllBtnEl.disabled) return;

  const filesToDelete = [...cachedFiles];
  const confirmed = window.confirm(
    `Permanently delete all ${filesToDelete.length} files from the shelf? This cannot be undone.`
  );
  if (!confirmed) return;

  clearAllBtnEl.disabled = true;
  const results = await Promise.all(filesToDelete.map(async file => {
    try {
      const deleted = await window.ghostDrop.deleteFile(file.name);
      if (deleted === false) throw new Error('The backend did not confirm deletion.');
      return { file, deleted: true };
    } catch (error) {
      console.error(`Failed to clear "${file.name}" from the shelf (${file.path}).`, error);
      return { file, deleted: false };
    }
  }));

  const deletedPaths = new Set(results.filter(result => result.deleted).map(result => result.file.path));
  cachedFiles = cachedFiles.filter(file => !deletedPaths.has(file.path));
  for (const filePath of deletedPaths) selectedPaths.delete(filePath);
  render();

  if (cachedFiles.length <= 1 && isExpanded) {
    isPinned = false;
    pinBtnEl.classList.remove('active');
    requestCollapse();
  }
  clearAllBtnEl.disabled = false;

  const failedCount = results.length - deletedPaths.size;
  if (failedCount > 0) {
    window.alert(`Could not delete ${failedCount} file${failedCount === 1 ? '' : 's'}. The remaining item(s) are still on the shelf.`);
  }
});

// ── Pin button ───────────────────────────────────────────────────────────────
pinBtnEl.addEventListener('click', e => {
  e.stopPropagation();
  isPinned = !isPinned;
  pinBtnEl.classList.toggle('active', isPinned);
  pinBtnEl.title = isPinned ? 'Unpin shelf' : 'Pin shelf open';
  // If unpinned outside the overlay, resume the normal delayed collapse.
  if (!isPinned && isExpanded && !isPointerOverOverlay()) scheduleCollapse();
});

// ── Initial render ────────────────────────────────────────────────────────────
render();
window.ghostDrop.listShelf().then(files => {
  // Keep any files dropped while the initial IPC request was in flight.
  mergeCachedFiles(Array.isArray(files) ? files : []);
  render();
  // Hover can begin before this asynchronous restore finishes (or the pointer
  // may already be over the icon when the window opens). Honor that hover now.
  if (cachedFiles.length >= 2 && isPointerOverOverlay()) {
    scheduleHoverExpand();
  }
}).catch(error => {
  console.error('Failed to load the persisted shelf files:', error);
});
