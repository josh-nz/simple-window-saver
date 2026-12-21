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

  setUpSiteMatchHosts(settings);
  setUpBackupSettings(settings);
  setUpDeletedLists(settings);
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

/* SITES THAT CHANGE THEIR OWN ADDRESS */

function setUpSiteMatchHosts(settings) {
  const input = document.getElementById('siteMatchInput');
  renderSiteMatchHosts(settings.siteMatchHosts);

  const add = async () => {
    const host = hostFromInput(input.value);
    if (!host) {
      showStatus("Enter a site, such as outlook.cloud.microsoft, or paste a link to it.", true);
      return;
    }
    if (await addSiteMatchHost(host)) input.value = "";
  };
  document.getElementById('siteMatchAdd').addEventListener('click', add);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add();
    }
  });

  // the list can also change from elsewhere, such as another settings tab or an Add button below
  renderUnmatchedLists();
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) renderSiteMatchHosts((await getSettings()).siteMatchHosts);
    if (changes.unmatchedLists) renderUnmatchedLists();
  });
}

// Shows the lists that didn't match an open window only because tabs on some sites were on a
// different page, each with a button to add each of those sites
async function renderUnmatchedLists() {
  const { unmatchedLists = {} } = await chrome.storage.local.get('unmatchedLists');
  const entries = Object.entries(unmatchedLists).sort((a, b) => a[0].localeCompare(b[0]));
  document.getElementById('unmatchedBox').hidden = entries.length === 0;
  document.getElementById('unmatchedLists').replaceChildren(...entries.map(([name, { hosts, tabs }]) => {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = name;
    const sites = hosts.length === 1 ? "a tab on " + hosts[0] + " was"
      : "tabs on " + hosts.slice(0, -1).join(", ") + " and " + hosts[hosts.length - 1] + " were";
    li.append(b, " (" + tabs + (tabs == 1 ? " tab" : " tabs") + "): " + sites + " on a different page.");
    const buttons = document.createElement('div');
    for (const host of hosts) {
      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = "Add " + host;
      add.addEventListener('click', () => addSiteMatchHost(host));
      buttons.append(add);
    }
    li.append(buttons);
    return li;
  }));
}

// Adds a site to the list. Resolves to whether it is now in the list.
async function addSiteMatchHost(host) {
  const hosts = (await getSettings()).siteMatchHosts;
  const coveredBy = hosts.find(entry => hostCovered(host, entry));
  if (coveredBy) {
    showStatus(coveredBy === host ? host + " is already in the list." : host + " is already covered by " + coveredBy + ".");
    return true;
  }
  if (hosts.length >= MAX_SITE_MATCH_HOSTS) {
    showStatus("The list can have up to " + MAX_SITE_MATCH_HOSTS + " sites.", true);
    return false;
  }
  try {
    await setSetting('siteMatchHosts', [...hosts, host]);
    renderSiteMatchHosts([...hosts, host]);
    showStatus("Saved");
    return true;
  } catch (e) {
    console.error(e);
    showStatus("Couldn't save that setting.", true);
    return false;
  }
}

async function removeSiteMatchHost(host) {
  const hosts = (await getSettings()).siteMatchHosts.filter(entry => entry !== host);
  try {
    await setSetting('siteMatchHosts', hosts);
    renderSiteMatchHosts(hosts);
    showStatus("Saved");
  } catch (e) {
    console.error(e);
    showStatus("Couldn't save that setting.", true);
  }
}

function renderSiteMatchHosts(hosts) {
  const list = document.getElementById('siteMatchHosts');
  if (hosts.length === 0) {
    const li = document.createElement('li');
    li.textContent = "No sites";
    list.replaceChildren(li);
    return;
  }
  list.replaceChildren(...hosts.map(host => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = host;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = "Remove";
    remove.setAttribute('aria-label', "Remove " + host);
    remove.addEventListener('click', () => removeSiteMatchHost(host));
    li.append(name, remove);
    return li;
  }));
}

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

/* DELETED LISTS */

function setUpDeletedLists(settings) {
  let keepDays = settings.keepDeletedListsDays;
  setUpWholeNumberInput('keepDeletedListsDays', 'keepDeletedListsDays', keepDays, "Days to keep deleted lists",
    (days) => {
      keepDays = days;
      // remove any lists that are now past the new limit
      chrome.runtime.sendMessage({ type: 'purgeExpiredDeletedLists' });
      renderDeletedLists(keepDays);
    });

  const purgeButton = document.getElementById('purgeDeleted');
  const purgeRow = document.getElementById('purgeRow');
  const confirmRow = document.getElementById('purgeConfirm');
  purgeButton.addEventListener('click', () => {
    const count = document.querySelectorAll('#deletedLists li[data-name]').length;
    document.getElementById('purgeConfirmText').textContent =
      "Permanently remove " + count + (count == 1 ? " deleted list" : " deleted lists") + "? This can't be undone.";
    purgeRow.hidden = true;
    confirmRow.hidden = false;
  });
  document.getElementById('purgeCancel').addEventListener('click', () => {
    confirmRow.hidden = true;
    purgeRow.hidden = false;
  });
  document.getElementById('purgeYes').addEventListener('click', () => {
    confirmRow.hidden = true;
    purgeRow.hidden = false;
    chrome.runtime.sendMessage({ type: 'purgeDeletedLists' }, (resp) => {
      const count = resp && resp.count || 0;
      showStatus(count == 1 ? "Removed 1 deleted list" : "Removed " + count + " deleted lists");
      renderDeletedLists(keepDays);
    });
  });

  renderDeletedLists(keepDays);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.deletedLists || changes.backup)) renderDeletedLists(keepDays);
  });
}

// Lists the deleted lists, most recently deleted first, with when each will be removed
async function renderDeletedLists(keepDays) {
  const { backup = {}, deletedLists = {} } = await chrome.storage.local.get(['backup', 'deletedLists']);
  const entries = Object.entries(deletedLists)
    .filter(([name]) => backup[name])
    .sort((a, b) => b[1].deletedAt - a[1].deletedAt);

  const list = document.getElementById('deletedLists');
  // keep lists open that were open before this refresh
  const openNames = new Set(Array.from(list.querySelectorAll('li[data-name] > details[open]'),
    details => details.parentElement.dataset.name));

  if (entries.length === 0) {
    const li = document.createElement('li');
    li.textContent = "No deleted lists";
    list.replaceChildren(li);
  } else {
    list.replaceChildren(...entries.map(([name, { deletedAt }]) => {
      const tabs = backup[name].tabs || [];
      const removeAt = new Date(deletedAt + keepDays * DAY_MS);
      const li = document.createElement('li');
      li.dataset.name = name;

      // the summary line, with the arrow after it, opens and closes the list of tabs
      const details = document.createElement('details');
      details.open = openNames.has(name);
      const summary = document.createElement('summary');
      const b = document.createElement('b');
      b.textContent = name;
      summary.append(b, " (" + tabs.length + (tabs.length == 1 ? " tab" : " tabs") + "), deleted " +
        new Date(deletedAt).toLocaleDateString() + ", removed after " + removeAt.toLocaleDateString());

      const tabList = document.createElement('ul');
      tabList.className = 'tabs';
      tabList.append(...tabs.map(tab => {
        const item = document.createElement('li');
        item.append(tabLink(tab));
        return item;
      }));

      details.append(summary, tabList);
      li.append(details);
      return li;
    }));
  }
  document.getElementById('purgeDeleted').disabled = entries.length === 0;
}

// Addresses that could run code when opened are shown as text, never as links
const UNSAFE_URL = /^\s*(javascript|data|vbscript):/i;

// A link to a deleted list's tab, showing its title if one was stored (older lists have them),
// otherwise its url. It opens in a new tab through the tabs API, which, unlike a plain link,
// can also open browser and extension pages.
function tabLink(tab) {
  const url = tab.url || "";
  const text = tab.title || url || "(blank tab)";
  if (!url || UNSAFE_URL.test(url)) {
    const span = document.createElement('span');
    span.textContent = text;
    return span;
  }
  const a = document.createElement('a');
  a.href = url;
  a.textContent = text;
  a.title = url;
  a.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url });
  });
  return a;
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
