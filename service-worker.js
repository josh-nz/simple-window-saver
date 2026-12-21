// Full MV3 service worker port (best-effort from original background.js)
// Provides persistent state via chrome.storage.local and listens to window/tab events.

try {
  importScripts("./eventHandlers.js", "./settings.js", "./backup.js", "./deletedLists.js");
} catch (e) {
  console.log(e);
}

const DEFAULT_NAME = "Window";

/* BASIC STATE */
// an array of the names of all saved windows
let savedWindowNames = [];

// saved windows, keyed by name
// If the savedWindow has an id, it is currently open.
// Each savedWindow can only correspond to one open window at any given time.
let savedWindows = {}; // name -> savedWindow object

// map the ids of open windows to saved window names
// used to respond to events
let windowIdToName = {}; // open browser window id -> savedWindow name

/* EDGE CASES */
// saved windows that aren't currently open, keyed by name
// used to match new windows to saved windows that are still closed
let closedWindows = {}; // name -> savedWindow for closed windows

// Saved Windows that got deleted this session
let undoWindows = new Object();

// True once the saved windows have been loaded from storage.
// Until then the state above is empty, and writing it would wipe the saved windows.
let isStateLoaded = false;

// Sites whose tabs match a saved list by site rather than full address, from the settings.
// Kept here, and updated when the settings change, so matching can stay synchronous.
let siteMatchHosts = DEFAULT_SETTINGS.siteMatchHosts;

// Lists that didn't match an open window only because tabs on some sites were on different pages,
// so adding those sites to the site list would match them: name -> { hosts, tabs, windowId }.
// Kept in storage as "unmatchedLists" for the settings page. Only site names are kept, not urls.
let unmatchedLists = {};

// Custom SavedWindow object to save only what we need
function SavedWindow(browserWindow) {
  this.id = browserWindow.id;
  this.tabs = listTabs(browserWindow).map(t => savedTab(t.id, getTabUrl(t), t.pinned));
};

// This extension's own pages, such as the settings tab, aren't part of a saved list. The browser
// closes them when the extension reloads or updates, so a list that included one would no longer
// match its window afterwards. Other extensions' pages, such as suspended tabs, are kept.
function isOwnPage(url) {
  return !!url && url.startsWith(chrome.runtime.getURL(''));
}

// The tabs of a window that belong in its saved list
function listTabs(browserWindow) {
  return (browserWindow.tabs || []).filter(t => !isOwnPage(getTabUrl(t)));
}

// The fields kept for each saved tab. Titles and other details aren't stored, because nothing uses them.
function savedTab(id, url, pinned) {
  return { id, url, pinned: !!pinned };
}

// The url a tab is showing or about to show. A tab that hasn't committed its first
// navigation yet (e.g. during session restore) has an empty url and the real one in pendingUrl.
function getTabUrl(tab) {
  return tab.url || tab.pendingUrl || '';
}

// Tab suspender extensions replace a tab's url with their own page and keep the real url
// in a "uri=" parameter, e.g. chrome-extension://<id>/suspended.html#ttl=...&pos=0&uri=https://...
// Compare using the real url so suspended and unsuspended tabs still match.
function normaliseUrl(url) {
  if (url && url.startsWith('chrome-extension://')) {
    const match = url.match(/[#?&]uri=(.*)$/);
    if (match) return match[1];
  }
  return url || '';
}

// helper to read/write chrome.storage.local
 async function getAllStorage() {
  const data = await chrome.storage.local.get(['savedWindowNames','savedWindows','windowIdToName','closedWindows']);
  return {
    savedWindowNames: data.savedWindowNames || [],
    savedWindows: data.savedWindows || {},
    windowIdToName: data.windowIdToName || {},
    closedWindows: data.closedWindows || {}
  };
}

 async function setAllStorage() {
  if (!isStateLoaded) {
    console.error("Not saving: saved windows haven't been loaded from storage yet");
    return;
  }
  await chrome.storage.local.set({
    savedWindowNames,
    savedWindows,
    windowIdToName,
    closedWindows
  });
}

function getSavedWindowFromId(id) {
  return savedWindows[windowIdToName[id]];
}

// Returns true the first time it is called after the browser starts.
// chrome.storage.session survives service worker restarts but is cleared when the browser
// restarts (and when the extension is reloaded or updated).
async function startBrowserSession() {
  const { sessionStarted } = await chrome.storage.session.get('sessionStarted');
  if (sessionStarted) return false;
  await chrome.storage.session.set({ sessionStarted: true });
  return true;
}

// Initialize state from storage and current windows.
// This runs every time the service worker starts, which includes waking up after being suspended.
async function initialize() {
  const s = await getAllStorage();
  const isNewBrowserSession = await startBrowserSession();
  const browserWindows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  siteMatchHosts = (await getSettings()).siteMatchHosts;
  savedWindowNames = s.savedWindowNames;
  savedWindows = s.savedWindows;

  // Ensure savedWindowNames exists and savedWindows has entries
  if (!Array.isArray(savedWindowNames)) savedWindowNames = [];
  if (typeof savedWindows !== 'object' || savedWindows === null) savedWindows = {};
  // Earlier versions also stored a focused flag and each tab's title and window id.
  // Drop them, so they are removed from storage the next time it is written.
  // Also drop this extension's own pages, which earlier versions could save in a list.
  for (const savedWindow of Object.values(savedWindows)) {
    if (!savedWindow || !Array.isArray(savedWindow.tabs)) continue;
    delete savedWindow.focused;
    savedWindow.tabs = savedWindow.tabs
      .filter(t => !isOwnPage(t.url))
      .map(t => savedTab(t.id, t.url, t.pinned));
  }
  isStateLoaded = true;

  // Clean up orphan names and windows
  syncNamesToWindows();

  // Chrome reuses window and tab ids in each browser session, so ids saved last session can
  // belong to unrelated windows/tabs now. Forget them so only tab urls are used for matching.
  if (isNewBrowserSession) {
    for (const name of savedWindowNames) {
      const savedWindow = savedWindows[name];
      savedWindow.id = undefined;
      for (const tab of savedWindow.tabs || []) tab.id = undefined;
    }
  }

  // Rebuild which saved windows are open from the windows that are actually open now
  windowIdToName = {};
  closedWindows = {};
  for (const name of savedWindowNames) closedWindows[name] = savedWindows[name];
  matchOpenWindows(browserWindows, savedWindowNames);
  for (const name in closedWindows) closedWindows[name].id = undefined;

  await setAllStorage();
  await recordUnmatchedLists(browserWindows);
  console.log("Service worker initialized. Saved windows:", savedWindowNames.length,
    "Open:", Object.keys(windowIdToName).length);

  // At browser startup the windows and tabs may not have been restored yet when we first
  // looked, and tabs restored in the background may never fire an update event.
  // Check again a few times while the browser finishes restoring.
  if (isNewBrowserSession) {
    for (const delay of [2000, 5000, 10000, 20000]) {
      setTimeout(() => rematchClosedWindows().catch(console.error), delay);
    }
  }
}

// Check all open windows against saved windows that are not currently open
async function rematchClosedWindows() {
  const names = Object.keys(closedWindows).filter(name => savedWindows[name]);
  const browserWindows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  if (names.length > 0 && matchOpenWindows(browserWindows, names).length > 0) {
    await setAllStorage();
  }
  await recordUnmatchedLists(browserWindows);
}

// Finds the lists that a window would match if some sites were in the site list: every saved
// tab is on the same site as the window's tab in the same position, and the tabs that differ
// are on sites not in the list. A moved, added or closed tab doesn't count, because adding a
// site wouldn't fix it. Each list is recorded once, against the window it is closest to.
function findUnmatchedLists(browserWindows) {
  const found = {};
  for (const name of Object.keys(closedWindows)) {
    const saved = savedWindows[name];
    if (!saved || !saved.tabs || saved.tabs.length === 0) continue;
    for (const browserWindow of browserWindows) {
      if (windowIdToName[browserWindow.id]) continue;
      const tabs = listTabs(browserWindow);
      if (tabs.length < saved.tabs.length) continue;
      const hosts = new Set();
      const sameSites = saved.tabs.every((savedTab, i) => {
        if (tabMatchesSaved(tabs[i], savedTab, true)) return true;
        const host = urlHost(normaliseUrl(savedTab.url));
        if (!host || host !== urlHost(normaliseUrl(getTabUrl(tabs[i])))) return false;
        hosts.add(host);
        return true;
      });
      if (!sameSites || hosts.size === 0) continue;
      if (!found[name] || hosts.size < found[name].hosts.length) {
        found[name] = { hosts: [...hosts].sort(), tabs: saved.tabs.length, windowId: browserWindow.id };
      }
    }
  }
  return found;
}

async function recordUnmatchedLists(browserWindows) {
  unmatchedLists = findUnmatchedLists(browserWindows);
  await chrome.storage.local.set({ unmatchedLists });
}

// Removes lists from the record once they no longer apply: matched, deleted, or their window closed
function forgetUnmatched(isGone) {
  const names = Object.keys(unmatchedLists).filter(name => isGone(name, unmatchedLists[name]));
  if (names.length === 0) return;
  for (const name of names) delete unmatchedLists[name];
  chrome.storage.local.set({ unmatchedLists }).catch(console.error);
}

// Clean up names with no saved window, and saved windows with no name
function syncNamesToWindows() {
  savedWindowNames = savedWindowNames.filter(name => savedWindows[name]);
  const synced = {};
  for (const name of savedWindowNames) synced[name] = savedWindows[name];
  savedWindows = synced;
}

// Matches open browser windows to the given saved windows and marks the matches as open.
// A window already mapped to a saved window can't be matched again, and each saved window
// matches at most one browser window. Saved windows that still have an id (only possible
// within the same browser session) are matched by id first, so a url match can't take their window.
// Returns the names of the saved windows that were matched.
function matchOpenWindows(browserWindows, names) {
  const claimed = new Set(Object.keys(windowIdToName).map(Number));
  const matched = [];
  const tryMatch = (name, isMatch) => {
    const bw = browserWindows.find(w => !claimed.has(w.id) && isMatch(w));
    if (!bw) return;
    claimed.add(bw.id);
    matched.push(name);
    markWindowAsOpen(bw, name);
  };

  for (const name of names) {
    const id = savedWindows[name].id;
    if (id !== undefined && id !== null) tryMatch(name, w => w.id === id);
  }
  for (const name of names) {
    if (!matched.includes(name)) tryMatch(name, w => tabsMatch(w, savedWindows[name]));
  }
  // Only then allow tabs on the sites in the settings to match by site, so an exact match
  // always takes priority
  for (const name of names) {
    if (!matched.includes(name)) tryMatch(name, w => tabsMatch(w, savedWindows[name], true));
  }
  return matched;
}

// compares a current window's tabs to a saved window's tabs
// we are optimistic here: as long as the tabs of the new window
// match those of the saved window, we consider them equal
// even if the new window has more tabs
// Whether a window's tabs start with a saved list's tabs, in order. With bySite, a tab on one of
// the sites in the settings also matches a saved tab on the same site showing a different page.
function tabsMatch(browserWindow, savedWindow, bySite = false) {
  if (!browserWindow.tabs || !savedWindow || !savedWindow.tabs) {
    return false;
  }
  // the extension's own pages, such as a settings tab, don't count either way
  const tabs = listTabs(browserWindow);
  if (tabs.length < savedWindow.tabs.length || savedWindow.tabs.length == 0) {
    return false;
  }
  return savedWindow.tabs.every((savedTab, i) => tabMatchesSaved(tabs[i], savedTab, bySite));
}

function tabMatchesSaved(tab, savedTab, bySite) {
  // Either ID or URL will confirm if it was the same tab.
  // Saved tab ids are cleared at browser startup, so an id match is only from this session.
  if (savedTab.id !== undefined && savedTab.id !== null && tab.id === savedTab.id) return true;
  const url = normaliseUrl(getTabUrl(tab));
  const savedUrl = normaliseUrl(savedTab.url);
  if (url === '') return false;
  if (url === savedUrl) return true;
  if (!bySite) return false;
  // Sites such as web mail change their address as they load, so a restored tab can be on a
  // different page of the same site by the time it is compared
  const entry = siteMatchEntry(savedUrl);
  return !!entry && hostCovered(urlHost(url), entry);
}

// The entry in the settings' site list that covers a url's site, if there is one
function siteMatchEntry(url) {
  const host = urlHost(url);
  return host ? siteMatchHosts.find(entry => hostCovered(host, entry)) : undefined;
}

// A url's host name in lower case, or '' if it has none
function urlHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return '';
  }
}

async function markWindowAsOpen(browserWindow, displayName) {
  delete closedWindows[displayName];
  windowIdToName[browserWindow.id] = displayName;
  savedWindows[displayName].id = browserWindow.id;
  updateBadgeForWindow(browserWindow);
  // a list that matched, or a window that now has a list, is no longer unmatched
  forgetUnmatched((name, entry) => name === displayName || entry.windowId === browserWindow.id);
}

// Puts a name at the top or bottom of the popup list, or leaves it where it is for "none".
// The popup shows the last name in savedWindowNames at the top.
function placeInList(name, position) {
  const index = savedWindowNames.indexOf(name);
  if (position === "none" && index >= 0) return;
  if (index >= 0) savedWindowNames.splice(index, 1);
  if (position === "bottom") savedWindowNames.unshift(name);
  else savedWindowNames.push(name);
}

async function saveWindow(browserWindow, displayName) {
  // we don't accept empty or duplicate names, or a window with nothing to save
  if (displayName == "" || savedWindows[displayName]) return;
  if (listTabs(browserWindow).length == 0) return;

  const newWindow = new SavedWindow(browserWindow);
  savedWindows[displayName] = newWindow;
  const { newListPosition } = await getSettings();
  placeInList(displayName, newListPosition);
  markWindowAsOpen(browserWindow, displayName);

  await setAllStorage();
  await forgetDeletedList(displayName);
  return browserWindow;
}

async function deleteSavedWindow(name) {
  // save info for undo
  const idx = savedWindowNames.indexOf(name);
  const deletedWindow = savedWindows[name];
  if (deletedWindow) {
    undoWindows[name] = { 
      savedWindow: deletedWindow,
      index: idx,
      closedWindow: closedWindows[name]
    };
    delete savedWindows[name]; 
  }

  if (idx >= 0) savedWindowNames.splice(idx, 1);  

  
  // console.log(bw);
  // Also remove from windowIdToName and closedWindows if present
  for (const wid in windowIdToName) {
    if (windowIdToName[wid] === name) {
      // get browserwindow, delete from windowIdToName then update badge
      try {
        const bw = await chrome.windows.get(+wid, {
          populate: true,
          windowTypes: ['normal']
        });
        updateBadgeForWindow(bw);
      } catch (error) {
        console.error(error);
      }
      delete windowIdToName[wid];
      break;
    }
  }
  if (closedWindows[name]) delete closedWindows[name];
  forgetUnmatched(unmatchedName => unmatchedName === name);

  await setAllStorage();
  // keep a copy for the number of days in the settings
  if (deletedWindow) await recordDeletedList(name, deletedWindow);
  return true;
}

// undo a deletion
// called when the user presse the undo button
async function undoDeleteSavedWindow(name) {
  // nothing to undo, for example after "Purge deleted lists"
  if (!undoWindows[name]) return false;
  var savedWindow = undoWindows[name].savedWindow;
  const index = undoWindows[name].index;

  // resave window in the same index
  savedWindows[name] = savedWindow;
  savedWindowNames.splice(index, 0, name);

  // mark it as closed or open
  if (undoWindows[name].closedWindow) { closedWindows[name] = savedWindow; console.log("Closed");}
  else markWindowAsOpen(savedWindow, name);

  
  // clean up
  delete undoWindows[name];
  
  await setAllStorage();
  await forgetDeletedList(name);
  return true;
}

async function openWindow(name) {

  // if the window was opened from a new tab, close the new tab
  await chrome.tabs.query({ active: true, lastFocusedWindow: true, url: "chrome://newtab/" }, function (tab) {
    if (tab[0])
      chrome.tabs.remove(tab[0].id);
  });
  
  // compile the raw list of urls
  const saved = savedWindows[name];
  if (!saved) throw new Error("Window not found: " + name);
  const urls = saved.tabs.map(t => t.url || 'about:blank');

  // create a window and open the tabs in it.
  const createData = { url: urls };
  const win = await chrome.windows.create(createData);
  saved.id = win.id;
  windowIdToName[win.id] = name;
  markWindowAsOpen(win, name);

  // try pinning
  for (let i = 0; i < saved.tabs.length && i < win.tabs.length; i++) {
    if (saved.tabs[i].pinned) {
      try { chrome.tabs.update(win.tabs[i].id, { pinned: true }); } catch (e) { }
    }
  }
  
  // move the list to where the settings say
  const { openedListPosition } = await getSettings();
  placeInList(name, openedListPosition);
  await setAllStorage();

  
  return {saved, win};
}

// message handling
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      await ready;
      if (msg && msg.type === 'getState') {
        const state = await getAllStorage();
        // Also include DEFAULT_NAME
        sendResponse({ DEFAULT_NAME, ...state });
        return;
      } else if (msg && msg.type === 'saveWindow') {
        // browserWindow may be an object from popup; ensure it has tabs if not, fetch
        let bw = msg.browserWindow;
        if (!bw || !bw.tabs) {
          try {
            bw = await chrome.windows.getCurrent({populate:true});
          } catch(e){}
        }
        const saved = await saveWindow(bw, msg.name || "");
        sendResponse({saved});
        return;
      } else if (msg && msg.type === 'deleteSavedWindow') {
        await deleteSavedWindow(msg.name);
        sendResponse({ok:true});
        return;
      } else if (msg && msg.type === 'undoSavedWindow') {
        console.log("undo msg");
        const res = await undoDeleteSavedWindow(msg.name);
        sendResponse(res);
        return;
      } else if (msg && msg.type === 'openWindow') {
        const res = await openWindow(msg.name);
        sendResponse({ok:true, res});
        return;
      } else if (msg && msg.type === 'backupNow') {
        sendResponse(await backupToBookmarks(true));
        return;
      } else if (msg && msg.type === 'purgeDeletedLists') {
        sendResponse({ count: await purgeDeletedLists(true) });
        return;
      } else if (msg && msg.type === 'purgeExpiredDeletedLists') {
        sendResponse({ count: await purgeDeletedLists() });
        return;
      } else if (msg && msg.type === 'renameBackupFolder') {
        sendResponse({ renamed: await renameBackupFolder() });
        return;
      } else if (msg && msg.type === 'backupCheck') {
        sendResponse(await backupToBookmarks());
        return;
      } else if (msg && msg.type === 'updateMsgCount') {
        // stub: set badge text to msg.count
        try { chrome.action.setBadgeText({text: String(msg.count)}); } catch(e){}
        sendResponse({ok:true});
        return;
      } else {
        sendResponse({error:'unknown message'});
        return;
      }
    } catch (err) {
      sendResponse({error:err.message});
    }
  })();
  return true;
});

// Simple badge update stub (MV3 badges are only on action)
async function updateBadgeForTab(tabId, count) {
  try {
    // check if window is saved before updating badge
    if (count != "") {
      const tab = await chrome.tabs.get(tabId);
      if (!windowIdToName[tab.windowId]) count = "";
    }
    chrome.action.setBadgeText({ tabId, text: count });
    chrome.action.setBadgeBackgroundColor({ color: 'green' });
  } catch (e) {
    // The tab can close or be replaced (e.g. by a preloaded page) between the tab event
    // and this update. There is no badge to set for it then, so that's not worth logging.
    if (String(e && e.message).startsWith("No tab with id")) return;
    console.log(e);
  }
}

// Updates the badge for all tabs of an open window, using the window's current tabs.
// Don't pass a saved window to updateBadgeForWindow instead: its tab ids can be out of date,
// e.g. just after the list has been opened in a new window, or after a browser restart.
async function updateBadgeForWindowId(windowId) {
  let browserWindow;
  try {
    browserWindow = await chrome.windows.get(windowId, { populate: true });
  } catch (e) {
    return; // the window has closed, or windowId is WINDOW_ID_NONE
  }
  updateBadgeForWindow(browserWindow);
}

async function updateBadgeForWindow(browserWindow) {
  if (!browserWindow || !browserWindow.id) return;
  // count the tabs in the list, not the extension's own pages
  const count = windowIdToName[browserWindow.id] ? listTabs(browserWindow).length.toString() : "";
  for (let i in browserWindow.tabs) {
    updateBadgeForTab(browserWindow.tabs[i].id, count);
  }
}


// initialize on startup.
// Every event handler waits for this, so events fired while the service worker is starting
// (e.g. tabs loading during browser startup) see the saved windows instead of empty state.
const ready = initialize().catch(console.error);

// Runs a handler once initialization has finished
function whenReady(handler) {
  ready.then(handler).catch(console.error);
}

// Event listeners to track window/tab lifecycle
chrome.windows.onCreated.addListener((window) => {
  whenReady(() => onWindowCreated(window));
}, { windowTypes: ['normal'] });

chrome.windows.onRemoved.addListener((windowId) => {
  whenReady(() => onWindowRemoved(windowId));
}, { windowTypes: ['normal'] });

chrome.windows.onFocusChanged.addListener((windowId) => {
  whenReady(() => onWindowFocusChanged(windowId));
  whenReady(() => backupSavedWindows());
}, { windowTypes: ['normal'] });

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  whenReady(() => onTabUpdated(tabId, changeInfo, tab));
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  whenReady(() => onTabRemoved(tabId, removeInfo));
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  whenReady(() => onTabActivated(activeInfo.tabId, activeInfo.windowId));
});

chrome.tabs.onDetached.addListener((tabId, detachedInfo) => {
  whenReady(() => onTabDetached(tabId, detachedInfo));
});

chrome.tabs.onAttached.addListener((tabId, attachedInfo) => {
  whenReady(() => onTabAttached(tabId, attachedInfo));
});

// Every hour and when the browser starts: back up to bookmarks if one is due,
// and remove deleted lists that have been kept long enough
whenReady(() => ensureBackupAlarm());

// date any deleted lists that were kept before deletion dates were recorded
whenReady(() => dateUntrackedDeletedLists());

function runScheduledTasks() {
  whenReady(() => backupToBookmarks());
  whenReady(() => purgeDeletedLists());
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BACKUP_ALARM) runScheduledTasks();
});

chrome.runtime.onStartup.addListener(runScheduledTasks);

// When the site list in the settings changes, use it, and check unmatched windows again
// in case one now matches
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  whenReady(async () => {
    const { siteMatchHosts: hosts } = await getSettings();
    if (JSON.stringify(hosts) === JSON.stringify(siteMatchHosts)) return;
    siteMatchHosts = hosts;
    await rematchClosedWindows();
  });
});
chrome.runtime.onInstalled.addListener(runScheduledTasks);
