// User settings, shared by the service worker and the settings page.
// They are kept in chrome.storage.local under the "settings" key.

// Where a newly saved list goes in the popup: "top" or "bottom".
// Where an opened list goes: "top", "none" (stays where it is) or "bottom".
// How often to back up the lists to bookmarks: a whole number of days, where 0 is never.
// How many of this browser's bookmark backups to keep: a whole number, where 0 keeps every backup.
// The name of the bookmarks folder that holds the backups.
// How many days to keep deleted lists before removing them: a whole number, where 0 removes them straight away.
const DEFAULT_SETTINGS = {
  newListPosition: "top",
  openedListPosition: "top",
  backupIntervalDays: 0,
  backupsToKeep: 1,
  backupFolderName: "Simple Window Saver backups",
  keepDeletedListsDays: 30
};

const MAX_FOLDER_NAME_LENGTH = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

const SETTING_VALUES = {
  newListPosition: ["top", "bottom"],
  openedListPosition: ["top", "none", "bottom"],
  backupIntervalDays: value => Number.isSafeInteger(value) && value >= 0,
  backupsToKeep: value => Number.isSafeInteger(value) && value >= 0,
  keepDeletedListsDays: value => Number.isSafeInteger(value) && value >= 0,
  // not blank, no spaces at either end, and not too long
  backupFolderName: value => typeof value === "string" && value.length > 0 &&
    value === value.trim() && value.length <= MAX_FOLDER_NAME_LENGTH
};

// Whether a value is allowed for a setting. Each entry above is a list of values or a check.
function isValidSetting(key, value) {
  const allowed = SETTING_VALUES[key];
  if (!allowed) return false;
  return typeof allowed === "function" ? allowed(value) : allowed.includes(value);
}

// Returns every setting, using the default for any that is missing or not a known value.
async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  const result = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (settings && isValidSetting(key, settings[key])) result[key] = settings[key];
  }
  return result;
}

async function setSetting(key, value) {
  if (!isValidSetting(key, value)) {
    throw new Error("Unknown setting: " + key + " = " + value);
  }
  const settings = await getSettings();
  settings[key] = value;
  await chrome.storage.local.set({ settings });
}
