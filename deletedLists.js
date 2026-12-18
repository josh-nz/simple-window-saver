// Deleted lists. Runs in the service worker.
//
// The "backup" storage key holds a copy of every saved list, including deleted ones, so a
// list can be recovered if the saved lists are ever lost. "deletedLists" records when each
// list in the backup was deleted. Deleted lists are removed from both after the number of
// days in the settings, or straight away with "Purge deleted lists".

// Changes to the backup and deletedLists keys run one at a time, so one can't overwrite another
let backupKeysQueue = Promise.resolve();

function updateBackupKeys(change) {
  const run = backupKeysQueue.then(async () => {
    const data = await chrome.storage.local.get(["backup", "deletedLists"]);
    const backup = data.backup || {};
    const deleted = data.deletedLists || {};
    const result = await change(backup, deleted);
    await chrome.storage.local.set({ backup, deletedLists: deleted });
    return result;
  });
  backupKeysQueue = run.catch(() => {});
  return run;
}

// Copies the current saved lists into the backup. Deleted lists stay in it until they are purged.
function backupSavedWindows() {
  if (!isStateLoaded) return Promise.resolve();
  return updateBackupKeys((backup, deleted) => {
    Object.assign(backup, savedWindows);
    // a list saved again under a deleted list's name is no longer deleted
    for (const name of Object.keys(savedWindows)) delete deleted[name];
  });
}

// Keeps a copy of a list being deleted and records when it was deleted
async function recordDeletedList(name, savedWindow) {
  await updateBackupKeys((backup, deleted) => {
    backup[name] = savedWindow;
    deleted[name] = { deletedAt: Date.now() };
  });
  await purgeDeletedLists();
}

// A list that was undeleted, or saved again with the same name, is no longer deleted
function forgetDeletedList(name) {
  return updateBackupKeys((backup, deleted) => {
    delete deleted[name];
  });
}

// Lists in the backup that aren't saved and have no deletion date were deleted before
// deletion dates were recorded. They are dated now, so they are kept for the full time.
function dateUntrackedDeletedLists() {
  if (!isStateLoaded) return Promise.resolve();
  const now = Date.now();
  return updateBackupKeys((backup, deleted) => {
    for (const name of Object.keys(backup)) {
      if (!savedWindows[name] && !deleted[name]) deleted[name] = { deletedAt: now };
    }
    for (const name of Object.keys(deleted)) {
      if (savedWindows[name] || !backup[name]) delete deleted[name];
    }
  });
}

// Removes deleted lists that have been kept for the number of days in the settings,
// or every deleted list with all. Resolves to how many were removed.
async function purgeDeletedLists(all = false) {
  if (!isStateLoaded) return 0;
  const { keepDeletedListsDays } = await getSettings();
  const now = Date.now();
  return updateBackupKeys((backup, deleted) => {
    let count = 0;
    for (const [name, { deletedAt }] of Object.entries(deleted)) {
      if (savedWindows[name]) {
        // saved again, so it isn't deleted any more
        delete deleted[name];
        continue;
      }
      // a deletion date in the future means the clock moved back, so keep it rather than guess
      const expired = deletedAt <= now && now - deletedAt >= keepDeletedListsDays * DAY_MS;
      if (all || expired) {
        delete backup[name];
        delete deleted[name];
        // once purged, a deleted list can't be undone from the popup either
        if (all) delete undoWindows[name];
        count++;
      }
    }
    return count;
  });
}
