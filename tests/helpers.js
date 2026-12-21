// Shared pieces for the tests: a check that counts passes and failures, simulated storage and
// bookmarks, and a clock the tests can move.

const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.join(__dirname, '..');
const DAY = 24 * 60 * 60 * 1000;

// Records each check and prints it. Call summary() at the end to print totals and set the exit code.
function makeChecker() {
  let pass = 0, fail = 0;
  return {
    check(label, condition, detail = '') {
      condition ? pass++ : fail++;
      console.log((condition ? 'ok  ' : 'FAIL') + ' ' + label + (detail ? '  ' + detail : ''));
    },
    summary() {
      console.log(`\n${pass} passed, ${fail} failed`);
      if (fail) process.exitCode = 1;
    },
  };
}

// chrome.storage.local over a plain object. Writes can be slowed by a random few milliseconds,
// so writes that overlap in the real browser overlap here too.
function fakeLocalStorage(store, { randomDelay = false } = {}) {
  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  return {
    get: async keys => {
      const result = {};
      for (const key of [].concat(keys)) if (store[key] !== undefined) result[key] = copy(store[key]);
      return result;
    },
    set: async values => {
      if (randomDelay) await new Promise(r => setTimeout(r, Math.random() * 5));
      Object.assign(store, copy(values));
    },
  };
}

// chrome.bookmarks over a plain object of nodes, with "Other bookmarks" as id "2".
// failUrl makes creating a bookmark for that url fail; failListFolders makes creating a list's
// folder inside a backup fail, as a stand-in for any failure partway through a backup.
function fakeBookmarks(clock) {
  const nodes = { 2: { id: '2', title: 'Other bookmarks' } };
  let nextId = 10;
  const options = { failUrl: null, failListFolders: false };
  const children = id => Object.values(nodes).filter(n => n.parentId === id).sort((a, b) => a.index - b.index);
  const isBackupFolder = id => nodes[id] && nodes[nodes[id].parentId] && nodes[id].parentId !== '2';
  const api = {
    create: async ({ parentId = '2', title, url, index }) => {
      if (url && url === options.failUrl) throw new Error("Can't bookmark this url");
      if (!url && options.failListFolders && isBackupFolder(parentId)) throw new Error('Simulated failure');
      const siblings = children(parentId);
      const at = index === undefined ? siblings.length : index;
      for (const sibling of siblings) if (sibling.index >= at) sibling.index++;
      const node = { id: String(nextId++), parentId, title, url, index: at, dateAdded: clock.now() + nextId };
      nodes[node.id] = node;
      return { ...node };
    },
    get: async id => {
      if (!nodes[id]) throw new Error("Can't find bookmark for id.");
      return [{ ...nodes[id] }];
    },
    getChildren: async id => children(id).map(n => ({ ...n })),
    search: async ({ title }) => Object.values(nodes).filter(n => n.title === title).map(n => ({ ...n })),
    update: async (id, { title }) => {
      nodes[id].title = title;
      return { ...nodes[id] };
    },
    removeTree: async id => {
      const remove = nodeId => {
        for (const child of children(nodeId)) remove(child.id);
        delete nodes[nodeId];
      };
      remove(id);
    },
  };
  return { api, nodes, children, options };
}

// A clock the tests move by hand, and a Date that reads it
function makeClock(start) {
  let time = start;
  const clock = { now: () => time, set: t => { time = t; }, advance: ms => { time += ms; } };
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  return { clock, ClockDate };
}

// Loads the extension's scripts into a fresh context with the given globals
function loadScripts(files, globals) {
  const ctx = { console: { ...console, log() {}, error() {} }, setTimeout, TextEncoder, URL, ...globals };
  vm.createContext(ctx);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  return { ctx, js: code => vm.runInContext(code, ctx) };
}

module.exports = { DAY, makeChecker, fakeLocalStorage, fakeBookmarks, makeClock, loadScripts };
