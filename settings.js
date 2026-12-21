// User settings, shared by the service worker and the settings page.
// They are kept in chrome.storage.local under the "settings" key.

// Where a newly saved list goes in the popup: "top" or "bottom".
// Where an opened list goes: "top", "none" (stays where it is) or "bottom".
// How often to back up the lists to bookmarks: a whole number of days, where 0 is never.
// How many of this browser's bookmark backups to keep: a whole number, where 0 keeps every backup.
// The name of the bookmarks folder that holds the backups.
// How many days to keep deleted lists before removing them: a whole number, where 0 removes them straight away.
// Sites that change their own address as they load, such as web mail. Their tabs match a saved
// list by site rather than by full address. Each is a host name, and also covers its subdomains.
const DEFAULT_SETTINGS = {
  newListPosition: "top",
  openedListPosition: "top",
  backupIntervalDays: 0,
  backupsToKeep: 1,
  backupFolderName: "Simple Window Saver backups",
  keepDeletedListsDays: 30,
  siteMatchHosts: ["outlook.cloud.microsoft", "outlook.office.com", "outlook.office365.com", "mail.google.com"]
};

const MAX_FOLDER_NAME_LENGTH = 100;
const MAX_SITE_MATCH_HOSTS = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

const SETTING_VALUES = {
  newListPosition: ["top", "bottom"],
  openedListPosition: ["top", "none", "bottom"],
  backupIntervalDays: value => Number.isSafeInteger(value) && value >= 0,
  backupsToKeep: value => Number.isSafeInteger(value) && value >= 0,
  keepDeletedListsDays: value => Number.isSafeInteger(value) && value >= 0,
  // not blank, no spaces at either end, and not too long
  backupFolderName: value => typeof value === "string" && value.length > 0 &&
    value === value.trim() && value.length <= MAX_FOLDER_NAME_LENGTH,
  // a list of different host names
  siteMatchHosts: value => Array.isArray(value) && value.length <= MAX_SITE_MATCH_HOSTS &&
    value.every(isHostName) && new Set(value).size === value.length
};

// A host name in lower case, such as outlook.cloud.microsoft or localhost
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

function isHostName(value) {
  return typeof value === "string" && HOST_NAME.test(value);
}

// Whether a host is the site in a list entry or one of its subdomains
function hostCovered(host, entry) {
  return host === entry || host.endsWith("." + entry);
}

// The host name from what someone typed or pasted: a host name, or a link to the site.
// Returns null if there isn't one.
function hostFromInput(text) {
  let host = String(text || "").trim().toLowerCase();
  if (host.includes("://")) {
    // only web links: browser and extension pages aren't sites
    try {
      const url = new URL(host);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      host = url.hostname;
    } catch (e) {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d)/.test(host)) {
    // a link with no site in it, such as mailto: or javascript:
    return null;
  } else {
    // a host name, perhaps with a port or a path after it
    host = host.split(/[\/?#:]/)[0];
  }
  host = host.replace(/\.$/, "");
  return isHostName(host) ? host : null;
}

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
