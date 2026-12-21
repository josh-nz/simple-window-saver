// Tests for matching open windows to saved lists, run against the real service worker code in a
// simulated browser. Covers matching by site for sites that change their own address, the
// extension's own pages being left out of lists, and the record of lists that didn't match.
//
// Run from anywhere with Node (no packages needed):   node tests/matching.test.js
// It exits with a non-zero code if any check fails.

const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.join(__dirname, '..');
const OWN = 'chrome-extension://ownid123/';
// A simulated browser with saved lists, open windows and optional settings, running the service worker
function makeWorld({ saved, windows, settings }) {
  const local = { savedWindowNames: Object.keys(saved), savedWindows: saved, windowIdToName: {}, closedWindows: {} };
  if (settings) local.settings = settings;
  const session = {};
  const badges = {};
  const ev = () => ({ addListener() {} });
  const changeListeners = [];
  const chrome = {
    runtime: { getURL: p => OWN + p, onMessage: ev(), onStartup: ev(), onInstalled: ev(), lastError: undefined },
    storage: {
      local: {
        get: async k => { const o = {}; for (const x of (k === null ? Object.keys(local) : [].concat(k))) if (local[x] !== undefined) o[x] = JSON.parse(JSON.stringify(local[x])); return o; },
        set: async o => { const changes = {}; for (const k of Object.keys(o)) changes[k] = { oldValue: local[k], newValue: o[k] }; Object.assign(local, JSON.parse(JSON.stringify(o))); for (const l of changeListeners) l(changes, 'local'); },
      },
      session: { get: async () => ({ ...session }), set: async o => Object.assign(session, o) },
      onChanged: { addListener: l => changeListeners.push(l) },
    },
    windows: { getAll: async () => JSON.parse(JSON.stringify(windows)), get: (id, opts, cb) => { const w = windows.find(w => w.id === id); const r = w && JSON.parse(JSON.stringify(w)); if (cb) cb(r); return Promise.resolve(r); }, onCreated: ev(), onRemoved: ev(), onFocusChanged: ev() },
    tabs: { get: async id => { for (const w of windows) for (const t of w.tabs) if (t.id === id) return { ...t, windowId: w.id }; throw new Error('No tab with id: ' + id); }, query: (q, cb) => cb && cb([]), onUpdated: ev(), onRemoved: ev(), onActivated: ev(), onDetached: ev(), onAttached: ev() },
    action: { setBadgeText: ({ tabId, text }) => { badges[tabId] = text; }, setBadgeBackgroundColor() {} },
    alarms: { get: async () => ({}), create: async () => {}, onAlarm: ev() },
    permissions: { contains: async () => false },
  };
  const ctx = { chrome, URL, console: { ...console, log() {} }, setTimeout: () => 0, crypto: require('crypto').webcrypto, TextEncoder, Date };
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx); };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'service-worker.js'), 'utf8') + '\nthis.__ready = ready;', ctx);
  return { ctx, local, badges, windows, js: code => vm.runInContext(code, ctx) };
}
const tab = (id, url) => ({ id, url, pinned: false, status: 'complete' });
const wait = () => new Promise(r => setTimeout(r, 30));
let pass = 0, fail = 0;
const check = (l, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'ok  ' : 'FAIL') + ' ' + l + (x ? '  ' + x : '')); };
const MAIL_ID = 'https://outlook.cloud.microsoft/mail/inbox/id/AAkALg';
const MAIL = 'https://outlook.cloud.microsoft/mail/';
(async () => {
  // Today's case: saved with a message open, restored and redirected before matching
  let w = makeWorld({
    saved: { Window: { tabs: [tab(1, MAIL_ID), tab(2, 'https://a.example/'), tab(3, 'https://b.example/')] } },
    windows: [{ id: 9, tabs: [tab(11, MAIL), tab(12, 'https://a.example/'), tab(13, 'https://b.example/')] }],
  });
  await w.ctx.__ready;
  check('Outlook changed its address: window still matches (default list)', w.js('windowIdToName[9]') === 'Window');
  await wait();
  check('badge shows 3', w.badges[11] === '3', JSON.stringify(w.badges));

  // The same, with Outlook removed from the list: no match, as before
  w = makeWorld({
    saved: { Window: { tabs: [tab(1, MAIL_ID), tab(2, 'https://a.example/')] } },
    windows: [{ id: 9, tabs: [tab(11, MAIL), tab(12, 'https://a.example/')] }],
    settings: { siteMatchHosts: ['mail.google.com'] },
  });
  await w.ctx.__ready;
  check('site not in the list: does not match', w.js('windowIdToName[9]') === undefined);
  // Adding the site in the settings matches it straight away
  await w.js('setSetting("siteMatchHosts", ["mail.google.com", "outlook.cloud.microsoft"])'); await wait();
  check('adding the site matches the window straight away', w.js('windowIdToName[9]') === 'Window');

  // A different page on an unlisted site still blocks the match
  w = makeWorld({
    saved: { L: { tabs: [tab(1, MAIL_ID), tab(2, 'https://a.example/one')] } },
    windows: [{ id: 9, tabs: [tab(11, MAIL), tab(12, 'https://a.example/two')] }],
  });
  await w.ctx.__ready;
  check('other tabs must still match exactly', w.js('windowIdToName[9]') === undefined);

  // Order still matters
  w = makeWorld({
    saved: { L: { tabs: [tab(1, MAIL_ID), tab(2, 'https://a.example/')] } },
    windows: [{ id: 9, tabs: [tab(12, 'https://a.example/'), tab(11, MAIL)] }],
  });
  await w.ctx.__ready;
  check('moved tab: no match', w.js('windowIdToName[9]') === undefined);

  // Subdomains are covered; a lookalike host is not
  w = makeWorld({
    saved: { Sub: { tabs: [tab(1, 'https://x.office.com/a')] }, Fake: { tabs: [tab(2, 'https://notoffice.com/a')] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://x.office.com/b')] }, { id: 8, tabs: [tab(12, 'https://notoffice.com/b')] }],
    settings: { siteMatchHosts: ['office.com'] },
  });
  await w.ctx.__ready;
  check('subdomain of a listed site matches', w.js('windowIdToName[9]') === 'Sub');
  check('lookalike site (notoffice.com) does not', w.js('windowIdToName[8]') === undefined);

  // A tab on a listed site moving to another site does not match
  w = makeWorld({
    saved: { L: { tabs: [tab(1, MAIL_ID)] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://login.microsoftonline.com/')] }],
  });
  await w.ctx.__ready;
  check('listed site redirected to a different site: no match', w.js('windowIdToName[9]') === undefined);

  // Exact match takes priority over a site match
  w = makeWorld({
    saved: { Loose: { tabs: [tab(1, MAIL_ID)] }, Exact: { tabs: [tab(2, MAIL)] } },
    windows: [{ id: 9, tabs: [tab(11, MAIL)] }],
  });
  await w.ctx.__ready;
  check('exact match wins over a site match', w.js('windowIdToName[9]') === 'Exact' && w.js('Object.values(windowIdToName).includes("Loose")') === false);

  // A single tab list on a listed site matches (the 80% rule could not)
  w = makeWorld({
    saved: { Mail: { tabs: [tab(1, MAIL_ID)] } },
    windows: [{ id: 9, tabs: [tab(11, MAIL), tab(12, 'https://extra.example/')] }],
  });
  await w.ctx.__ready;
  check('one-tab list on a listed site matches', w.js('windowIdToName[9]') === 'Mail');

  // After matching, the list follows the window
  w.js('onTabChanged(11, 9)'); await wait();
  check('list then follows the window', JSON.stringify(w.js('savedWindows.Mail.tabs.map(t => t.url)')) === JSON.stringify([MAIL, 'https://extra.example/']));

  // Invalid stored list falls back to the default
  w = makeWorld({ saved: {}, windows: [], settings: { siteMatchHosts: ['Not A Host'] } });
  await w.ctx.__ready;
  check('invalid stored list falls back to the default', w.js('siteMatchHosts.includes("outlook.cloud.microsoft")'));


  // Earlier fix still holds: a list saved with the settings tab, closed by an extension reload
  w = makeWorld({
    saved: { goo: { tabs: [tab(1, 'https://a.example/'), tab(2, 'https://b.example/'), tab(3, OWN + 'options.html')] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://a.example/'), tab(12, 'https://b.example/')] }],
  });
  await w.ctx.__ready;
  check('settings tab closed by a reload: still matches', w.js('windowIdToName[9]') === 'goo' && w.js('savedWindows.goo.tabs.length') === 2);
  w = makeWorld({
    saved: { goo: { tabs: [tab(1, 'https://a.example/'), tab(2, 'https://b.example/')] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://a.example/'), tab(13, OWN + 'options.html'), tab(12, 'https://b.example/')] }],
  });
  await w.ctx.__ready;
  check('settings tab open between tabs: still matches', w.js('windowIdToName[9]') === 'goo');

  // --- Unmatched lists ---
  const TEAMS1 = 'https://teams.microsoft.com/v2/chat/1', TEAMS2 = 'https://teams.microsoft.com/v2/';
  w = makeWorld({
    saved: { Work: { tabs: [tab(1, TEAMS1), tab(2, 'https://a.example/'), tab(3, MAIL_ID)] }, Other: { tabs: [tab(4, 'https://z.example/')] } },
    windows: [{ id: 9, tabs: [tab(11, TEAMS2), tab(12, 'https://a.example/'), tab(13, MAIL)] }, { id: 8, tabs: [tab(14, 'https://new.example/')] }],
  });
  await w.ctx.__ready;
  let u = w.local.unmatchedLists;
  check('window only blocked by an unlisted site: recorded with that site', JSON.stringify(u) === JSON.stringify({ Work: { hosts: ['teams.microsoft.com'], tabs: 3, windowId: 9 } }), JSON.stringify(u));
  check('an unrelated window and list are not recorded', !u.Other);
  check('no urls are stored, only sites', !JSON.stringify(u).includes('/v2'));
  // Clicking "Add teams.microsoft.com" saves the setting: window matches, record clears
  await w.js('setSetting("siteMatchHosts", [...DEFAULT_SETTINGS.siteMatchHosts, "teams.microsoft.com"])'); await wait();
  check('adding the site matches the window', w.js('windowIdToName[9]') === 'Work');
  check('...and the list leaves the record', JSON.stringify(w.local.unmatchedLists) === '{}', JSON.stringify(w.local.unmatchedLists));

  // A moved tab is not recorded, because adding a site would not help
  w = makeWorld({
    saved: { L: { tabs: [tab(1, 'https://a.example/1'), tab(2, 'https://b.example/1')] } },
    windows: [{ id: 9, tabs: [tab(12, 'https://b.example/1'), tab(11, 'https://a.example/1')] }],
  });
  await w.ctx.__ready;
  check('moved tab: not recorded', JSON.stringify(w.local.unmatchedLists) === '{}');

  // Two unlisted sites differ: both named
  w = makeWorld({
    saved: { L: { tabs: [tab(1, 'https://a.example/1'), tab(2, 'https://b.example/1')] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://a.example/2'), tab(12, 'https://b.example/2')] }],
  });
  await w.ctx.__ready;
  check('two sites differ: both listed', JSON.stringify(w.local.unmatchedLists.L.hosts) === '["a.example","b.example"]');
  // Window closes: record cleared
  await w.js('onWindowRemoved(9)'); await wait();
  check('window closed: record cleared', JSON.stringify(w.local.unmatchedLists) === '{}');

  // List deleted: record cleared
  w = makeWorld({
    saved: { L: { tabs: [tab(1, 'https://a.example/1')] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://a.example/2')] }],
  });
  await w.ctx.__ready;
  check('recorded before delete', !!w.local.unmatchedLists.L);
  await w.js('deleteSavedWindow("L")'); await wait();
  check('list deleted: record cleared', JSON.stringify(w.local.unmatchedLists) === '{}');

  // The tab moves back to the saved page later: it matches through a tab event, record cleared
  w = makeWorld({
    saved: { L: { tabs: [tab(1, 'https://a.example/1')] } },
    windows: [{ id: 9, tabs: [tab(11, 'https://a.example/2')] }],
  });
  await w.ctx.__ready;
  w.windows[0].tabs[0].url = 'https://a.example/1';
  w.js('onTabChanged(11, 9)'); await wait();
  check('matches later through a tab event: record cleared', w.js('windowIdToName[9]') === 'L' && JSON.stringify(w.local.unmatchedLists) === '{}');
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
