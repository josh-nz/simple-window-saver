// Backs up the saved lists to bookmarks every few days. Runs in the service worker.
//
// Browsers close and laptops sleep, so this doesn't rely on a timer going off at the right
// moment. The time of the last backup is stored, and an hourly alarm and browser start-up
// both check whether a backup is due. A backup only runs when it is due and the lists have
// changed since the last one.
//
// Backups go in one bookmarks folder, one subfolder per backup, then one folder per list.
// Each backup's folder name ends with this installation's id, so with bookmark sync on, each
// browser only removes its own old backups.

const BACKUP_ALARM = "bookmarkBackupCheck";
const BACKUP_CHECK_MINUTES = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

// Backups run one at a time
let backupQueue = Promise.resolve();

// Creates the hourly check if it doesn't exist. Alarms can be cleared when the browser
// restarts or the extension updates, so this runs every time the service worker starts.
async function ensureBackupAlarm() {
  const alarm = await chrome.alarms.get(BACKUP_ALARM);
  if (!alarm) {
    await chrome.alarms.create(BACKUP_ALARM, { delayInMinutes: 1, periodInMinutes: BACKUP_CHECK_MINUTES });
  }
}

// Backs up if a backup is due. With force (the "Back up now" button), backs up straight away.
// Resolves to { ok, message }.
function backupToBookmarks(force = false) {
  const run = backupQueue.then(() => runBackup(force));
  backupQueue = run.catch(() => {});
  return run;
}

async function runBackup(force) {
  let result;
  try {
    result = await backupIfDue(force);
  } catch (e) {
    console.error("Bookmark backup failed:", e);
    result = { ok: false, message: "Backup failed: " + (e && e.message || e) };
  }
  // Not due is the usual result of the hourly check, so it isn't recorded
  if (result.message) await updateBackupState({ lastResult: result.message, lastCheckedAt: Date.now() });
  return result;
}

async function backupIfDue(force) {
  // Never back up before the saved lists have loaded, or an empty backup could replace a good one
  if (!isStateLoaded) return { ok: false, message: "Not backed up: saved lists haven't loaded yet" };

  const { backupIntervalDays } = await getSettings();
  if (!force && !backupIntervalDays) return { ok: true, message: null };

  if (!await chrome.permissions.contains({ permissions: ["bookmarks"] })) {
    return { ok: false, message: "Not backed up: permission to change bookmarks hasn't been given" };
  }

  // Top of the popup first
  const names = savedWindowNames.filter(name => savedWindows[name]).reverse();
  if (names.length === 0) return { ok: false, message: "Not backed up: there are no saved lists" };

  const state = await getBackupState();
  const now = Date.now();
  const last = state.lastBackupAt || 0;
  // A last backup in the future means the clock has moved back, so back up anyway
  const isDue = last > now || now - last >= backupIntervalDays * DAY_MS;
  if (!force && !isDue) return { ok: true, message: null };

  const hash = await hashLists(names);
  if (!force && hash === state.lastHash && await isFolder(state.lastFolderId)) {
    return { ok: true, message: "No changes since the last backup" };
  }

  return await writeBackup(names, hash, now, state);
}

async function writeBackup(names, hash, now, state) {
  let installId = state.installId;
  if (!installId) {
    // Stored before writing, so a backup that fails partway can still be pruned later
    installId = crypto.randomUUID().slice(0, 8);
    await updateBackupState({ installId });
  }

  const { backupFolderName } = await getSettings();
  const root = await getBackupRootFolder(state.rootFolderId, backupFolderName);
  const folder = await chrome.bookmarks.create({
    parentId: root.id,
    index: 0,
    title: formatBackupDate(now) + " (" + installId + ")"
  });

  let tabCount = 0;
  let skipped = 0;
  try {
    for (const name of names) {
      const listFolder = await chrome.bookmarks.create({ parentId: folder.id, title: name });
      for (const tab of savedWindows[name].tabs) {
        if (!tab.url) { skipped++; continue; }
        try {
          await chrome.bookmarks.create({ parentId: listFolder.id, title: tab.url, url: tab.url });
          tabCount++;
        } catch (e) {
          // the browser refuses some urls as bookmarks
          skipped++;
        }
      }
    }
  } catch (e) {
    // Don't leave half a backup behind. The previous backups are still there.
    try { await chrome.bookmarks.removeTree(folder.id); } catch (removeError) { }
    throw e;
  }

  // Only remove old backups once the new one is complete
  const { backupsToKeep } = await getSettings();
  await pruneOldBackups(root.id, installId, folder.id, backupsToKeep);

  let message = "Backed up " + names.length + (names.length == 1 ? " list" : " lists") +
    " (" + tabCount + (tabCount == 1 ? " tab" : " tabs") + ")";
  if (skipped) message += ". " + skipped + (skipped == 1 ? " tab was" : " tabs were") + " skipped";

  await updateBackupState({
    rootFolderId: root.id,
    lastFolderId: folder.id,
    lastBackupAt: now,
    lastHash: hash
  });
  return { ok: true, message };
}

// Finds the backups folder: by its stored id, then by name, otherwise creates it.
// If the name setting has changed, the existing folder is renamed, so earlier backups stay with the new ones.
async function getBackupRootFolder(storedId, name) {
  if (await isFolder(storedId)) {
    await renameFolder(storedId, name);
    return { id: storedId };
  }
  const found = (await chrome.bookmarks.search({ title: name })).find(node => !node.url);
  if (found) return found;
  // with no parentId, it goes in "Other bookmarks"
  return chrome.bookmarks.create({ title: name });
}

async function renameFolder(id, name) {
  const [node] = await chrome.bookmarks.get(id);
  if (node.title !== name) await chrome.bookmarks.update(id, { title: name });
}

// Renames the backups folder to match the setting, if there is a folder and permission to change it.
// Otherwise it is renamed at the next backup. Resolves to true if it was renamed now.
function renameBackupFolder() {
  const run = backupQueue.then(async () => {
    if (!await chrome.permissions.contains({ permissions: ["bookmarks"] })) return false;
    const { rootFolderId } = await getBackupState();
    if (!await isFolder(rootFolderId)) return false;
    const { backupFolderName } = await getSettings();
    await renameFolder(rootFolderId, backupFolderName);
    return true;
  });
  backupQueue = run.catch(() => {});
  return run;
}

// Keeps this installation's newest backups, including the new one, and removes the rest.
// Keeping 0 means keep every backup. Other browsers' backups are left alone.
async function pruneOldBackups(rootId, installId, newFolderId, keep) {
  if (keep === 0) return;
  const suffix = " (" + installId + ")";
  const mine = (await chrome.bookmarks.getChildren(rootId))
    .filter(node => !node.url && node.title.endsWith(suffix) && node.id !== newFolderId)
    .sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
  for (const old of mine.slice(keep - 1)) {
    try { await chrome.bookmarks.removeTree(old.id); } catch (e) { console.log(e); }
  }
}

async function isFolder(id) {
  if (!id) return false;
  try {
    const [node] = await chrome.bookmarks.get(id);
    return !!node && !node.url;
  } catch (e) {
    return false;
  }
}

// A fingerprint of what a backup contains, to skip backups when nothing has changed
async function hashLists(names) {
  const content = JSON.stringify(names.map(name => [name, savedWindows[name].tabs.map(tab => tab.url)]));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

// e.g. 2026-12-18 09:30, in local time
function formatBackupDate(time) {
  const d = new Date(time);
  const pad = n => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
    " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

async function getBackupState() {
  const { bookmarkBackup } = await chrome.storage.local.get("bookmarkBackup");
  return bookmarkBackup || {};
}

async function updateBackupState(changes) {
  const state = await getBackupState();
  await chrome.storage.local.set({ bookmarkBackup: { ...state, ...changes } });
}
