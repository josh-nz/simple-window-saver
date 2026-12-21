// Tests for keeping and purging deleted lists (deletedLists.js), in a simulated browser.
// Each scenario starts with a fresh browser. Storage writes take a random few milliseconds,
// so writes that overlap in the real browser overlap here too.
//
// Run from anywhere with Node (no packages needed):   node tests/deletedLists.test.js

const { DAY, makeChecker, fakeLocalStorage, makeClock, loadScripts } = require('./helpers');

const { check, summary } = makeChecker();
const list = n => ({ id: undefined, tabs: Array.from({ length: n }, (_, i) => ({ url: 'https://x.example/' + i, pinned: false })) });

// A browser with the given saved lists, backup key and settings
function world({ saved = {}, backup = {}, deletedLists, settings = {} } = {}) {
  const { clock, ClockDate } = makeClock(new Date(2026, 11, 18, 9, 0).getTime());
  const store = { backup, settings };
  if (deletedLists) store.deletedLists = deletedLists;
  const chrome = { storage: { local: fakeLocalStorage(store, { randomDelay: true }) } };
  const { ctx, js } = loadScripts(['settings.js', 'deletedLists.js'], {
    chrome, Date: ClockDate, isStateLoaded: true, savedWindows: saved, undoWindows: {},
  });
  return {
    ctx, js, store, clock,
    // deletes a saved list the way the service worker does: keeps undo, then records it
    remove: async name => {
      const savedWindow = ctx.savedWindows[name];
      delete ctx.savedWindows[name];
      ctx.undoWindows[name] = { savedWindow };
      await js(`recordDeletedList(${JSON.stringify(name)}, ${JSON.stringify(savedWindow)})`);
    },
    purge: (all = false) => js(`purgeDeletedLists(${all})`),
  };
}

(async () => {
  // --- Lists deleted before deletion dates were recorded ---
  {
    const w = world({ saved: { A: list(2) }, backup: { A: list(2), Old1: list(3), Old2: list(1) } });
    await w.js('dateUntrackedDeletedLists()');
    const d = w.store.deletedLists;
    check('lists already deleted are dated now', d.Old1.deletedAt === w.clock.now() && d.Old2.deletedAt === w.clock.now());
    check('a saved list is not marked deleted', !d.A);
    check('nothing is removed straight away', Object.keys(w.store.backup).length === 3);
  }
  {
    const w = world({ saved: { A: list(1) }, backup: { A: list(1) }, deletedLists: { A: { deletedAt: 1 }, Gone: { deletedAt: 1 } } });
    await w.js('dateUntrackedDeletedLists()');
    check('stale records tidied: saved again, or no longer in the backup', JSON.stringify(w.store.deletedLists) === '{}');
  }

  // --- Deleting and expiring ---
  {
    const w = world({ saved: { A: list(2), B: list(4) } });
    await w.js('backupSavedWindows()');
    await w.remove('B');
    check('deleting keeps a copy and records the date', w.store.backup.B.tabs.length === 4 && w.store.deletedLists.B.deletedAt === w.clock.now());
    w.clock.advance(29 * DAY);
    check('after 29 days, with the default of 30: kept', await w.purge() === 0 && !!w.store.backup.B);
    w.clock.advance(1 * DAY);
    check('after 30 days: removed from the backup and the record', await w.purge() === 1 && !w.store.backup.B && !w.store.deletedLists.B);
    check('saved lists are untouched', !!w.store.backup.A && !!w.ctx.savedWindows.A);
    check('expiring keeps undo for a popup that is still open', !!w.ctx.undoWindows.B);
  }
  {
    const w = world({ saved: { C: list(1) }, settings: { keepDeletedListsDays: 0 } });
    await w.remove('C');
    check('0 days: removed straight away', !w.store.backup.C && !w.store.deletedLists.C);
  }
  {
    const w = world({ saved: { H: list(1) }, settings: { keepDeletedListsDays: 1 } });
    await w.remove('H');
    w.clock.advance(-10 * DAY);
    check('clock moved back: kept rather than removed', await w.purge() === 0 && !!w.store.backup.H);
  }

  // --- Purge deleted lists ---
  {
    const w = world({ saved: { A: list(1), D: list(1), E: list(2) }, settings: { keepDeletedListsDays: 7 } });
    await w.js('backupSavedWindows()');
    await w.remove('D');
    await w.remove('E');
    check('purge removes every deleted list', await w.purge(true) === 2 && !w.store.backup.D && !w.store.backup.E && JSON.stringify(w.store.deletedLists) === '{}');
    check('purge also stops them being undone', !w.ctx.undoWindows.D && !w.ctx.undoWindows.E);
    check('purge leaves saved lists', !!w.store.backup.A);
  }

  // --- Saving or undoing under a deleted list's name ---
  {
    const w = world({ saved: { F: list(1) } });
    await w.remove('F');
    w.ctx.savedWindows.F = list(5);
    await w.js('forgetDeletedList("F")');
    check('saved again under the same name: no longer deleted', !w.store.deletedLists.F);
    w.clock.advance(30 * DAY);
    check('...and purge leaves it', await w.purge(true) === 0 && !!w.store.backup.F);
    await w.js('backupSavedWindows()');
    check('...and its backup copy is the new list', w.store.backup.F.tabs.length === 5);
  }
  {
    const w = world({ saved: { G: list(1) } });
    await w.remove('G');
    w.ctx.savedWindows.G = list(1);
    check('a deleted name saved again is never purged, even without being forgotten', await w.purge(true) === 0 && !!w.store.backup.G && !w.store.deletedLists.G);
  }

  // --- Writes at the same time ---
  {
    const w = world({ saved: { H: list(1), I: list(1), J: list(1) } });
    await w.js('backupSavedWindows()');
    await w.remove('H');
    await Promise.all([w.js('backupSavedWindows()'), w.remove('J'), w.purge(true), w.js('backupSavedWindows()')]);
    check('writes at the same time do not undo each other', !!w.store.backup.I && !w.store.backup.H && !w.store.deletedLists.H, JSON.stringify(Object.keys(w.store.backup)));
  }

  // --- Before the saved lists have loaded ---
  {
    const w = world({ backup: { K: list(1) } });
    w.ctx.isStateLoaded = false;
    await w.js('dateUntrackedDeletedLists()');
    const removed = await w.purge(true);
    check('before the lists load: nothing dated or purged', removed === 0 && !w.store.deletedLists && !!w.store.backup.K);
  }

  // --- The setting ---
  {
    const w = world();
    const accepts = async value => {
      try { await w.js(`setSetting("keepDeletedListsDays", ${JSON.stringify(value)})`); return true; } catch (e) { return false; }
    };
    for (const [value, ok] of [[0, true], [30, true], [365, true], [-1, false], [1.5, false], ['30', false]]) {
      check(`days to keep ${JSON.stringify(value)} ${ok ? 'accepted' : 'refused'}`, await accepts(value) === ok);
    }
    w.store.settings = { keepDeletedListsDays: -5 };
    check('an invalid stored value falls back to 30 days', (await w.js('getSettings()')).keepDeletedListsDays === 30);
  }

  summary();
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
