// Settings page: shows the current settings and saves each one as soon as it changes.

// How long the "Saved" message shows before it is removed
const STATUS_SHOW_MS = 300;

let status;
let hideTimer;

document.addEventListener('DOMContentLoaded', async () => {
  status = document.getElementById('status');
  const settings = await getSettings();

  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    for (const input of document.querySelectorAll(`input[name="${key}"]`)) {
      input.checked = input.value === settings[key];
      input.addEventListener('change', async () => {
        try {
          await setSetting(key, input.value);
          showStatus("Saved");
        } catch (e) {
          console.error(e);
          showStatus("Couldn't save that setting.", true);
        }
      });
    }
  }

  setUpBackupSettings(settings);
});

// Sets up a box for a setting that is 0 or a whole number above 0. It saves when the number is
// committed (Enter, leaving the box or the arrows), not on each key. onSaved runs after a save.
// beforeSave, if given, runs first with the new and old values, and stops the save by returning false.
function setUpWholeNumberInput(id, key, value, description, onSaved, beforeSave) {
  const input = document.getElementById(id);
  input.value = String(value);
  input.addEventListener('change', async () => {
    const text = input.value.trim();
    // digits only: no minus sign, decimal point or exponent
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
      input.value = String(value);
      showStatus(description + " must be 0 or a whole number above 0.", true);
      return;
    }
    try {
      if (beforeSave && !await beforeSave(Number(text), value)) {
        input.value = String(value);
        return;
      }
      await setSetting(key, Number(text));
      value = Number(text);
      input.value = String(value); // tidies input like "007"
      showStatus("Saved");
      if (onSaved) Promise.resolve(onSaved(value)).catch(console.error);
    } catch (e) {
      console.error(e);
      input.value = String(value);
      showStatus("Couldn't save that setting.", true);
    }
  });
}

/* BOOKMARK BACKUPS */

const BOOKMARKS_PERMISSION = { permissions: ['bookmarks'] };

function setUpBackupSettings(settings) {
  const button = document.getElementById('backupNow');

  setUpWholeNumberInput('backupIntervalDays', 'backupIntervalDays', settings.backupIntervalDays, "Days between backups",
    async (days) => {
      if (days > 0) {
        // back up now if one is due, rather than waiting up to an hour for the next check
        chrome.runtime.sendMessage({ type: 'backupCheck' });
      } else {
        // Turned off, so give the permission back. Existing backups stay in the bookmarks.
        await chrome.permissions.remove(BOOKMARKS_PERMISSION);
      }
    },
    async (days) => {
      if (days === 0) return true;
      // Asked before anything else: the browser only shows the permission prompt straight
      // after a click or key press. If permission was already given, it answers yes without asking.
      const granted = await chrome.permissions.request(BOOKMARKS_PERMISSION);
      if (!granted) showStatus("Backups need permission to change bookmarks.", true);
      return granted;
    });

  button.addEventListener('click', async () => {
    const granted = await chrome.permissions.request(BOOKMARKS_PERMISSION);
    if (!granted) {
      showStatus("Backups need permission to change bookmarks.", true);
      return;
    }
    button.disabled = true;
    renderBackupInfo({ ...await getBackupInfo(), lastResult: "Backing up…" });
    chrome.runtime.sendMessage({ type: 'backupNow' }, async () => {
      button.disabled = false;
      renderBackupInfo(await getBackupInfo());
    });
  });

  setUpWholeNumberInput('backupsToKeep', 'backupsToKeep', settings.backupsToKeep, "Backups to keep");

  // Saved when the name is committed (Enter or leaving the box), not on each key
  const folderInput = document.getElementById('backupFolderName');
  let folderName = settings.backupFolderName;
  folderInput.value = folderName;
  folderInput.addEventListener('change', async () => {
    const name = folderInput.value.trim();
    if (name === folderName) {
      folderInput.value = folderName; // only spaces were added
      return;
    }
    if (!name) {
      folderInput.value = folderName;
      showStatus("The folder name can't be blank.", true);
      return;
    }
    try {
      await setSetting('backupFolderName', name);
      folderName = name;
      folderInput.value = name;
      showStatus("Saved");
      // rename the existing folder now if possible, otherwise it happens at the next backup
      chrome.runtime.sendMessage({ type: 'renameBackupFolder' });
    } catch (e) {
      console.error(e);
      folderInput.value = folderName;
      showStatus("Couldn't save that setting.", true);
    }
  });

  getBackupInfo().then(renderBackupInfo);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.bookmarkBackup) renderBackupInfo(changes.bookmarkBackup.newValue || {});
  });
}

async function getBackupInfo() {
  const { bookmarkBackup } = await chrome.storage.local.get('bookmarkBackup');
  return bookmarkBackup || {};
}

function renderBackupInfo(info) {
  const lines = [];
  lines.push(info.lastBackupAt
    ? "Last backup: " + new Date(info.lastBackupAt).toLocaleString()
    : "No backups yet");
  if (info.lastResult) lines.push(info.lastResult);
  // one element per line, so the lines are spaced like the rest of the page
  document.getElementById('backupInfo').replaceChildren(...lines.map(line => {
    const div = document.createElement('div');
    div.textContent = line;
    return div;
  }));
}

// Shows a message under the settings. "Saved" disappears after 300 ms.
// An error stays until the next change.
function showStatus(text, isError = false) {
  clearTimeout(hideTimer);

  status.textContent = text;
  status.classList.toggle('error', isError);
  status.classList.add('visible');

  if (!isError) {
    hideTimer = setTimeout(() => {
      status.classList.remove('visible');
    }, STATUS_SHOW_MS);
  }
}
