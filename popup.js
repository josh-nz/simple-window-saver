// Popup rewritten to use chrome.runtime messaging (MV3-compatible)

let savedWindowListEl, formEl, nameInput, template;
// let undoInfo = {};
function $(id){ return document.getElementById(id); }
document.addEventListener('DOMContentLoaded', init);

async function init() {
  console.log("popup init");
  // initialize variables we'll need
  savedWindowListEl = $('savedWindowList');
  formEl = $('form');
  nameInput = $('nameInput');
  template = $('template');

  // initialize links
  formEl.addEventListener('submit', saveWindowHandler);
  $('settingsLink').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  // refresh UI
  refresh();
}

async function refresh() {
  const state = await getState();
  const savedWindows = state.savedWindows || {};
  const savedWindowNames = state.savedWindowNames || [];

  chrome.windows.getCurrent({ populate: true }, async (currentWindow) => {
    const currentWindowName = state.windowIdToName[currentWindow.id];
    
    // display form if current window is not saved or in incognito
    if (!currentWindowName) {
      if (currentWindow.incognito)
        $('incognitoMsg').style.display = "block";

      {
        nameInput.value = state.DEFAULT_NAME;
        formEl.style.display = "block";
        nameInput.focus();
        nameInput.select();
      }
    }
    else {
      formEl.style.display = "none";
    }

    // populate list of windows
    // The most recently saved or opened window is last in savedWindowNames.
    // Each item is inserted at the top of the list, so going first to last puts it at the top.
    savedWindowListEl.replaceChildren();
    for (const name of savedWindowNames) {
      const savedWindow = savedWindows[name];
      if (!savedWindow) continue;
      appendWindowToList(name, currentWindowName, state);
    }
  });
}

async function getState() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({type:'getState'}, (resp) => resolve(resp));
  });
}

async function saveWindowHandler(e) {
  e.preventDefault();
  const displayName = nameInput.value || "";
  
  // gather current window via chrome.windows.getCurrent
  chrome.windows.getCurrent({ populate: true }, async (currentWindow) => {
    const msg = { type: 'saveWindow', browserWindow: currentWindow, name: displayName };
    chrome.runtime.sendMessage(msg, (resp) => {
      // refresh UI
      refresh();
      nameInput.value = "";
    });
  });
}

// Adds a saved window to the top of the list.
// This is synchronous, using the state refresh() already has, so items are added
// in the order refresh() calls it.
function appendWindowToList(displayName, currentWindowName, state) {
  const savedWindows = state.savedWindows || {};

  const savedWindow = savedWindows[displayName];
  const li = template.cloneNode(true);
  li.removeAttribute(("id"));
  li.setAttribute("data-name", displayName);
  
  var undoInfo = {};
  li.querySelector(".delete").addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    
    chrome.runtime.sendMessage({ type: 'deleteSavedWindow', name: displayName }, (resp) => {  });

    undoInfo = {
      class: li.className,
      text: getText(li)
    };
    
    li.className = "deleted";
    setText(li, [{ bold: displayName }, " was deleted."]);

    // show the form if current window
    if (displayName == currentWindowName) {
      nameInput.value = state.DEFAULT_NAME;
      formEl.style.display = "block";
      nameInput.focus();
      nameInput.select();
    }
  });

  li.querySelector(".undo").addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();

    await chrome.runtime.sendMessage({ type: 'undoSavedWindow', name: displayName }, async (resp) => { 
      if (resp) {
        const state = await getState();

        chrome.windows.getCurrent({ populate: true }, async (currentWindow) => {
          const currentWindowName = state.windowIdToName[currentWindow.id];
          
          // display form and update list item if current window is not saved and opened
          if (!currentWindowName) {
            nameInput.value = state.DEFAULT_NAME;
            formEl.style.display = "block";
            nameInput.focus();
            nameInput.select();
          } else formEl.style.display = "none";
        });
        
        // undo UI
        li.className = undoInfo.class;
        restoreText(li, undoInfo.text);
      }
    });
});
  
  var count = savedWindow.tabs.length;
  var label = displayName + " (" + count + ")";
  var text = [label];
  // current - not clickable
  if (displayName == currentWindowName) {
    li.className = "current";
    text = ["This is ", { bold: label }, "."];
  } 
  // closed saved window - focus
  else if (savedWindow.id && state.windowIdToName[savedWindow.id]) {
    li.className = "open";
    li.addEventListener('click', (e) => {
      e.preventDefault();

      // close the popup once the other window has focus
      chrome.windows.update(savedWindow.id, {focused: true}, () => window.close());
    });
  }
  // opened saved window - open
  else {
    li.addEventListener('click', () => {
      // Wait for the window to open, then close the popup, which otherwise can stay open
      // in the original window. If opening failed, keep the popup open and refresh it instead.
      chrome.runtime.sendMessage({ type: 'openWindow', name: displayName }, (resp) => {
        if (resp && resp.ok) window.close();
        else refresh();
      });
    });
  }

  setText(li, text);
  savedWindowListEl.insertBefore(li, savedWindowListEl.firstChild);
}

// given a list element, sets the text.
// parts is a list of plain strings and { bold: string } items. Everything is added
// as text, never as HTML, so a list name can't add markup to the popup.
function setText(element, parts) {
  element.querySelector('.text').replaceChildren(...parts.map(part => {
    if (typeof part === 'string') return document.createTextNode(part);
    const b = document.createElement('b');
    b.textContent = part.bold;
    return b;
  }));
}

// given a list element, gets a copy of its text, for restoreText()
function getText(element) {
  return Array.from(element.querySelector('.text').childNodes, node => node.cloneNode(true));
}

// given a list element, puts back text saved by getText()
function restoreText(element, nodes) {
  element.querySelector('.text').replaceChildren(...nodes);
}



