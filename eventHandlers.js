/* TAB EVENTS */
// For most tab events, we simply resave the entire window.
// While more wasteful, this makes the code much more robust.

// updates a window in response to a tab event
function onTabChanged(tabId, windowId) {
  chrome.windows.get(windowId, { populate: true }, function (browserWindow) {
    // exit if the window is already gone
    if (chrome.runtime.lastError || !browserWindow || !browserWindow.tabs) return;
    // exit no tabs are in the window anymore, happens when window is closing
    if (browserWindow.tabs.length == 0) return;

    var name = windowIdToName[windowId];
    if (!name) {
      // the window isn't saved yet, check if it matches a closed saved window
      const closedNames = Object.keys(closedWindows).filter(n => savedWindows[n]);
      name = matchOpenWindows([browserWindow], closedNames)[0];
    }
    // if the window is saved, we update it, unless only the extension's own pages are left in it
    if (name && listTabs(browserWindow).length > 0) {
      savedWindows[name] = new SavedWindow(browserWindow);
    }

    // update the changed tab if window is saved
    const count = name ? savedWindows[name].tabs.length.toString() : "";
    if (tabId && name) {
      updateBadgeForTab(tabId, count);
    }
    
    setAllStorage();

    // update for current focused tab
    chrome.tabs.query({
      active: true,
      windowId: windowId
    }, (tabs) => {
      const savedWindow = getSavedWindowFromId(windowId);
      if (savedWindow && tabs && tabs.length > 0 && tabs[0].id != tabId) {
        updateBadgeForTab(tabs[0].id, savedWindow.tabs.length.toString());
      }
    });
  });
}

// When tabs are updated or created/moved, keep savedWindows in sync if they correspond
async function onTabUpdated(tabId, changeInfo, tab) {
  console.log("onTabUpdated");
  onTabChanged(tabId, tab.windowId);
}

async function onTabRemoved(tabId, removeInfo) {
  // skip if tab is closed with window
  if (removeInfo.isWindowClosing) return;
  onTabChanged(tabId, removeInfo.windowId);
}

async function onTabActivated(tabId, windowId) {
  const name = windowIdToName[windowId];
  console.log("onTabActivated");
  if (name) {
    const count = savedWindows[name].tabs.length.toString();
    updateBadgeForTab(tabId, count);
  }
}

async function onTabDetached(tabId, detachedInfo) {
  const oldWindowId = detachedInfo.oldWindowId;
  await onTabChanged(tabId, oldWindowId);
  try {
    updateBadgeForTab(tabId, "");
    if (windowIdToName[oldWindowId]) updateBadgeForWindowId(oldWindowId);
  } catch (e) {
    console.log("onTabDetached error:" + e);
  }
}

async function onTabAttached(tabId, attachedInfo) {
  const newWindowId = attachedInfo.newWindowId;

  try {
    onTabChanged(tabId, newWindowId);
  } catch (e) {
    console.log(e);
  }
}

// Update badges for new window
async function onWindowCreated(browserWindow) {
  updateBadgeForWindow(browserWindow);
}

// Update internal mapping when a window is removed
async function onWindowRemoved(windowId) {
  const name = windowIdToName[windowId];
  // a list can't match a window that has closed
  forgetUnmatched((unmatchedName, entry) => entry.windowId === windowId);
  
  if (name && savedWindows[name]) {
    // mark as closed: keep the savedWindow but clear id
    savedWindows[name].id = undefined;
    closedWindows[name] = savedWindows[name];
    delete windowIdToName[windowId];
    await setAllStorage();
  }
}

async function onWindowFocusChanged(windowId) {
  if (windowIdToName[windowId]) updateBadgeForWindowId(windowId);
}
