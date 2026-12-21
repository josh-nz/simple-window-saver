// Tests for bookmark backups (backup.js) and their settings, in a simulated browser.
// Each scenario starts with a fresh browser.
//
// Run from anywhere with Node (no packages needed):   node tests/backup.test.js

const { webcrypto } = require('crypto');
const { DAY, makeChecker, fakeLocalStorage, fakeBookmarks, makeClock, loadScripts } = require('./helpers');

const { check, summary } = makeChecker();
const START = new Date(2026, 11, 18, 9, 30).getTime(); // 18 Dec 2026, 09:30 local time
const INSTALL = 'abcd1234';
const tab = url => ({ id: undefined, url, pinned: false });

// A browser with saved lists (top of the popup first) and the given settings.
// granted is whether the bookmarks permission has been given.
function world({ lists = { Work: ['https://a.example/', 'https://b.example/'], Old: ['https://c.example/', ''] },
                 settings = { backupIntervalDays: 7, backupsToKeep: 5 }, granted = true } = {}) {
  const { clock, ClockDate } = makeClock(START);
  const store = { settings };
  const bookmarks = fakeBookmarks(clock);
  const permissions = { granted };
  const savedWindows = {};
  for (const [name, urls] of Object.entries(lists)) savedWindows[name] = { tabs: urls.map(tab) };
  const chrome = {
    storage: { local: fakeLocalStorage(store) },
    permissions: { contains: async () => permissions.granted },
    bookmarks: bookmarks.api,
    alarms: { get: async () => undefined, create: async () => {} },
  };
  const { ctx, js } = loadScripts(['settings.js', 'backup.js'], {
    chrome, Date: ClockDate,
    crypto: { randomUUID: () => INSTALL + '-0000-0000-0000-000000000000', subtle: webcrypto.subtle },
    isStateLoaded: true, savedWindows,
    // the popup shows the last name at the top
    savedWindowNames: Object.keys(lists).reverse(),
  });
  const w = {
    ctx, js, store, clock, bookmarks, permissions,
    run: (force = false) => js(`backupToBookmarks(${force})`),
    root: () => bookmarks.nodes[store.bookmarkBackup && store.bookmarkBackup.rootFolderId],
    backups: () => w.root() ? bookmarks.children(w.root().id) : [],
    titles: () => w.backups().map(n => n.title),
  };
  return w;
}

(async () => {
  // --- Turning it on ---
  {
    const w = world({ settings: {} });
    const r = await w.run();
    check('off by default: nothing backed up or recorded', r.message === null && !w.store.bookmarkBackup && Object.keys(w.bookmarks.nodes).length === 1);
  }
  {
    const w = world({ granted: false });
    const r = await w.run();
    check('no bookmark permission: skipped, and the reason recorded',
      !w.root() && /permission/.test(w.store.bookmarkBackup.lastResult), r.message);
  }

  // --- What a backup contains ---
  {
    const w = world();
    const r = await w.run();
    const [backup] = w.backups();
    const lists = w.bookmarks.children(backup.id);
    check('backup folder named with the date, time and this browser\'s id', backup.title === '2026-12-18 09:30 (' + INSTALL + ')', backup.title);
    check('folder created in Other bookmarks with the default name', w.root().parentId === '2' && w.root().title === 'Simple Window Saver backups');
    check('one folder per list, top of the popup first', lists.map(l => l.title).join() === 'Work,Old');
    check('one bookmark per tab, titled with its url', w.bookmarks.children(lists[0].id).map(b => b.url + '|' + b.title).join() === 'https://a.example/|https://a.example/,https://b.example/|https://b.example/');
    check('a tab with no url is skipped and counted', w.bookmarks.children(lists[1].id).length === 1 && r.message === 'Backed up 2 lists (3 tabs). 1 tab was skipped', r.message);
    check('time of the backup recorded', w.store.bookmarkBackup.lastBackupAt === START);
  }

  // --- When a backup runs ---
  {
    const w = world();
    await w.run();
    w.clock.advance(6 * DAY);
    let r = await w.run();
    check('6 days into a 7-day interval: not due, nothing recorded', w.backups().length === 1 && r.message === null);
    w.clock.advance(1 * DAY);
    r = await w.run();
    check('7 days, lists unchanged: skipped as unchanged', w.backups().length === 1 && r.message === 'No changes since the last backup', r.message);
    w.ctx.savedWindows.Work.tabs.push(tab('https://d.example/'));
    r = await w.run();
    check('lists changed and due: backed up, newest first', w.backups().length === 2 && w.titles()[0].startsWith('2026-12-25'), JSON.stringify(w.titles()));
    r = await w.run(true);
    check('Back up now: runs even when not due and unchanged', w.backups().length === 3, r.message);
  }
  {
    const w = world({ settings: { backupIntervalDays: 45, backupsToKeep: 0 } });
    await w.run();
    w.ctx.savedWindows.Work.tabs.push(tab('https://d.example/'));
    w.clock.advance(44 * DAY);
    await w.run();
    check('any whole number of days: 45 days not due after 44', w.backups().length === 1);
    w.clock.advance(1 * DAY);
    await w.run();
    check('...and due after 45', w.backups().length === 2);
  }
  {
    const w = world();
    await w.run();
    w.ctx.savedWindows.Work.tabs.push(tab('https://d.example/'));
    w.clock.advance(-30 * DAY);
    await w.run();
    check('clock moved back: backup treated as due', w.backups().length === 2);
  }

  // --- Keeping old backups ---
  {
    const w = world({ settings: { backupIntervalDays: 7, backupsToKeep: 5 } });
    await w.run();
    // a backup made by another browser, synced into the same folder
    await w.bookmarks.api.create({ parentId: w.root().id, title: '2026-01-01 00:00 (other999)' });
    for (let i = 0; i < 6; i++) { w.clock.advance(DAY); await w.run(true); }
    const mine = w.titles().filter(t => t.endsWith('(' + INSTALL + ')'));
    check('keep 5: only the newest 5 of this browser\'s backups are kept', mine.length === 5 && !mine.includes('2026-12-18 09:30 (' + INSTALL + ')'), JSON.stringify(mine));
    check("another browser's backup is left alone", w.titles().includes('2026-01-01 00:00 (other999)'));
    w.store.settings.backupsToKeep = 1;
    w.clock.advance(DAY); await w.run(true);
    check('keep 1: only the new backup is kept', w.titles().filter(t => t.endsWith('(' + INSTALL + ')')).length === 1);
    w.store.settings.backupsToKeep = 0;
    for (let i = 0; i < 3; i++) { w.clock.advance(DAY); await w.run(true); }
    check('keep 0: nothing removed', w.titles().filter(t => t.endsWith('(' + INSTALL + ')')).length === 4);
  }
  {
    const w = world({ settings: { backupIntervalDays: 7 } });
    for (let i = 0; i < 3; i++) { w.clock.advance(DAY); await w.run(true); }
    check('default keeps 1 backup', w.backups().length === 1);
  }

  // --- Safety ---
  {
    const w = world();
    await w.run();
    await w.bookmarks.api.removeTree(w.root().id);
    w.clock.advance(7 * DAY);
    const r = await w.run();
    check('backups folder deleted: recreated at the next due backup, even unchanged', w.backups().length === 1, r.message);
  }
  {
    const w = world();
    await w.run();
    const before = Object.keys(w.bookmarks.nodes).length;
    w.ctx.savedWindows.Work.tabs.push(tab('https://d.example/'));
    w.clock.advance(7 * DAY);
    w.bookmarks.options.failListFolders = true;
    let r = await w.run();
    w.bookmarks.options.failListFolders = false;
    check('failure partway: the partial backup is removed', Object.keys(w.bookmarks.nodes).length === before);
    check('...the error is recorded', r.ok === false && /Backup failed/.test(w.store.bookmarkBackup.lastResult), r.message);
    check('...and the earlier backup is untouched', w.backups().length === 1);
    r = await w.run();
    check('the next check tries again and succeeds', r.ok && w.backups().length === 2, r.message);
  }
  {
    const w = world();
    w.bookmarks.options.failUrl = 'https://a.example/';
    const r = await w.run(true);
    check('a url the browser refuses is skipped, the rest saved', r.message === 'Backed up 2 lists (2 tabs). 2 tabs were skipped', r.message);
  }
  {
    const w = world();
    w.ctx.isStateLoaded = false;
    const r = await w.run(true);
    check('never backs up before the saved lists have loaded', !w.root() && /haven't loaded/.test(r.message));
  }
  {
    const w = world({ lists: {} });
    const r = await w.run(true);
    check('no saved lists: skipped', !w.root() && /no saved lists/.test(r.message));
  }
  {
    const w = world();
    const results = await Promise.all([w.run(true), w.run(true), w.run(true)]);
    check('backups started together run one after the other', results.every(r => r.ok) && w.backups().length === 3);
  }

  // --- The folder name ---
  {
    const w = world();
    await w.run();
    const id = w.root().id;
    w.store.settings.backupFolderName = 'Window lists';
    w.clock.advance(DAY); await w.run(true);
    check('name changed: the same folder is renamed at the next backup', w.root().id === id && w.root().title === 'Window lists');
    w.store.settings.backupFolderName = 'Renamed now';
    let renamed = await w.js('renameBackupFolder()');
    check('rename straight away when the setting changes', renamed === true && w.root().title === 'Renamed now');
    w.permissions.granted = false;
    w.store.settings.backupFolderName = 'Later';
    renamed = await w.js('renameBackupFolder()');
    check('without permission: not renamed now', renamed === false && w.root().title === 'Renamed now');
    w.permissions.granted = true;
    w.clock.advance(DAY); await w.run(true);
    check('...renamed at the next backup instead', w.root().title === 'Later');
    await w.bookmarks.api.removeTree(id);
    w.store.settings.backupFolderName = 'Fresh folder';
    w.clock.advance(DAY); await w.run(true);
    check('folder deleted: a new one is created with the set name', w.root().id !== id && w.root().title === 'Fresh folder');
  }

  // --- The settings themselves ---
  {
    const w = world();
    const accepts = async (key, value) => {
      try { await w.js(`setSetting(${JSON.stringify(key)}, ${JSON.stringify(value)})`); return true; } catch (e) { return false; }
    };
    for (const [value, ok] of [[0, true], [1, true], [45, true], [-1, false], [2.5, false], ['7', false]]) {
      check(`days between backups ${JSON.stringify(value)} ${ok ? 'accepted' : 'refused'}`, await accepts('backupIntervalDays', value) === ok);
    }
    for (const [value, ok] of [[0, true], [12, true], [-1, false], [1.5, false], ['3', false]]) {
      check(`backups to keep ${JSON.stringify(value)} ${ok ? 'accepted' : 'refused'}`, await accepts('backupsToKeep', value) === ok);
    }
    for (const [value, ok] of [['My backups', true], ['', false], ['  padded ', false], ['x'.repeat(100), true], ['x'.repeat(101), false], [5, false]]) {
      check(`folder name ${JSON.stringify(value).slice(0, 16)} ${ok ? 'accepted' : 'refused'}`, await accepts('backupFolderName', value) === ok);
    }
    w.store.settings = { backupIntervalDays: -3, backupsToKeep: 'lots', backupFolderName: '' };
    const s = await w.js('getSettings()');
    check('invalid stored values fall back to the defaults (never, keep 1, default name)',
      s.backupIntervalDays === 0 && s.backupsToKeep === 1 && s.backupFolderName === 'Simple Window Saver backups');
  }

  summary();
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
