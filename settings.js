// User settings, shared by the service worker and the settings page.
// They are kept in chrome.storage.local under the "settings" key.

// Where a newly saved list goes in the popup: "top" or "bottom".
// Where an opened list goes: "top", "none" (stays where it is) or "bottom".
const DEFAULT_SETTINGS = {
  newListPosition: "top",
  openedListPosition: "top"
};

const SETTING_VALUES = {
  newListPosition: ["top", "bottom"],
  openedListPosition: ["top", "none", "bottom"]
};

// Returns every setting, using the default for any that is missing or not a known value.
async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  const result = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (settings && SETTING_VALUES[key].includes(settings[key])) result[key] = settings[key];
  }
  return result;
}

async function setSetting(key, value) {
  if (!SETTING_VALUES[key] || !SETTING_VALUES[key].includes(value)) {
    throw new Error("Unknown setting: " + key + " = " + value);
  }
  const settings = await getSettings();
  settings[key] = value;
  await chrome.storage.local.set({ settings });
}
