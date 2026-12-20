/**
 * store.js — persistence layer.
 *
 * IndexedDB with a transparent localStorage fallback (private browsing, or
 * any environment where IDB is blocked). Everything is a simple key/value
 * get/set/getAll over two logical stores: `srs` and `meta`.
 *
 * Storage is split into namespaces, one per course plus `app` for
 * course-independent preferences. Each namespace is its own IndexedDB
 * database (and its own localStorage prefix), so two courses can share card
 * ids without colliding and resetting one course can never touch another.
 * Every call works on the current namespace unless one is passed explicitly.
 *
 * All state is client-side. Nothing here ever touches the network (README §1, §8).
 */

const DB_VERSION = 1;
const STORES = ['srs', 'meta'];

/**
 * The English → Japanese course deliberately keeps the pre-rename database
 * name (the app was "Nihongo Tabi") and the `nt:` localStorage prefix. The
 * github.io origin is the same before and after the move, so renaming either
 * would orphan existing SRS progress rather than carry it over.
 */
const NAMES = {
  'en-ja': { db: 'nihongo-tabi', ls: 'nt' },
  app: { db: 'wayword', ls: 'ww' },
};
const namesFor = (ns) => NAMES[ns] || { db: `wayword-${ns}`, ls: `ww-${ns}` };

let current = 'en-ja';
const dbPromises = new Map();
const fallbackFor = new Set(); // namespaces that ended up on localStorage

/** Point every un-namespaced call at a course's storage. */
export function useNamespace(ns) {
  current = ns;
}

export function namespace() {
  return current;
}

function openDB(ns) {
  if (dbPromises.has(ns)) return dbPromises.get(ns);

  const promise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      fallbackFor.add(ns);
      return resolve(null);
    }
    let settled = false;
    // Safari/private-mode can hang the open request rather than erroring.
    const bail = setTimeout(() => {
      if (!settled) { settled = true; fallbackFor.add(ns); resolve(null); }
    }, 2000);

    let req;
    try { req = indexedDB.open(namesFor(ns).db, DB_VERSION); }
    catch {
      clearTimeout(bail);
      fallbackFor.add(ns);
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      if (settled) { req.result.close(); return; }
      settled = true; clearTimeout(bail); resolve(req.result);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true; clearTimeout(bail); fallbackFor.add(ns); resolve(null);
    };
  });

  dbPromises.set(ns, promise);
  return promise;
}

/* ---------- localStorage fallback ---------- */

const lsKey = (ns, store, key) => `${namesFor(ns).ls}:${store}:${key}`;

const fallback = {
  get(ns, store, key) {
    const raw = localStorage.getItem(lsKey(ns, store, key));
    return raw === null ? undefined : JSON.parse(raw);
  },
  write(ns, rows) {
    // Keep the existing per-record layout for browsers without IndexedDB.
    // If a later write hits the quota, undo the earlier changes in reverse.
    const undo = [];
    try {
      for (const row of rows) {
        const k = lsKey(ns, row[0], row[1]);
        const old = localStorage.getItem(k);
        if (row.length === 2) localStorage.removeItem(k);
        else localStorage.setItem(k, JSON.stringify(row[2]));
        undo.push([k, old]);
      }
    } catch (error) {
      for (const [k, old] of undo.reverse()) {
        if (old === null) localStorage.removeItem(k);
        else localStorage.setItem(k, old);
      }
      throw error;
    }
  },
  entries(ns, store) {
    const prefix = lsKey(ns, store, '');
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) out.push([k.slice(prefix.length), JSON.parse(localStorage.getItem(k))]);
    }
    return out;
  },
  clear(ns, store) {
    const prefix = lsKey(ns, store, '');
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) doomed.push(k);
    }
    doomed.forEach((k) => localStorage.removeItem(k));
  },
};

/* ---------- transactions and interrupted writes ---------- */

// A successful request can still be rolled back at commit (e.g. quota).
// Resolve only when the entire transaction commits, including bulk writes.
function tx(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    try {
      const result = fn(t);
      t.oncomplete = () => resolve(result);
    } catch (error) {
      t.abort();
      reject(error);
    }
  });
}

// If a write fails after opening IndexedDB, the other cards can still be
// there. Keep just the changed records in one durable batch per namespace.
// [store, key] deletes, [store, key, value] replaces. Each read, including
// a backup after reopening the app, sees these over the last committed data.
const pendingKey = (ns) => `${namesFor(ns).ls}:pending`;

function pendingFor(ns) {
  let raw;
  try { raw = localStorage.getItem(pendingKey(ns)); }
  catch { return []; } // localStorage blocked but IndexedDB may still work
  return raw ? JSON.parse(raw) : [];
}

function overlay(entries, changes, store) {
  if (!changes.length) return entries;
  const merged = new Map(entries);
  for (const row of changes) {
    if (row[0] !== store) continue;
    if (row.length === 2) merged.delete(row[1]);
    else merged.set(row[1], row[2]);
  }
  return [...merged];
}

// Serialise writes and resets per namespace, including the fallback step.
// Two failed transactions must never replace one another's pending data.
const writing = new Map();
function inOrder(ns, write) {
  const previous = writing.get(ns) || Promise.resolve();
  const work = previous.then(write, write);
  writing.set(ns, work);
  return work;
}

/** Save records together, including a card and its daily statistics. */
export function writeBatch(changes, ns = current) {
  return inOrder(ns, async () => {
    const db = await openDB(ns);
    const pending = pendingFor(ns);
    if (!db && !pending.length) return fallback.write(ns, changes);
    const merged = new Map();
    for (const row of [...pending, ...changes]) merged.set(`${row[0]}:${row[1]}`, row);
    const batch = [...merged.values()];
    const stores = [...new Set(batch.map(([name]) => name))];
    try {
      if (!db) throw new Error('IndexedDB unavailable');
      await tx(db, stores, 'readwrite', (t) => {
        for (const row of batch) {
          const os = t.objectStore(row[0]);
          if (row.length === 2) os.delete(row[1]);
          else os.put(row[2], row[1]);
        }
      });
    } catch {
      // setItem replaces the entire batch atomically, or throws if the
      // fallback too is full. Never acknowledge an unsaved review.
      localStorage.setItem(pendingKey(ns), JSON.stringify(batch));
      return;
    }
    if (pending.length) localStorage.removeItem(pendingKey(ns));
  });
}

/* ---------- public API ---------- */

export async function get(store, key, ns = current) {
  const db = await openDB(ns);
  const pending = pendingFor(ns).find(([s, k]) => s === store && k === key);
  if (pending) return pending[2];
  if (!db) return fallback.get(ns, store, key);
  return (await tx(db, store, 'readonly', (t) => t.objectStore(store).get(key))).result;
}

export async function set(store, key, value, ns = current) {
  return writeBatch([[store, key, value]], ns);
}

export async function del(store, key, ns = current) {
  return writeBatch([[store, key]], ns);
}

export async function getAll(store, ns = current) {
  const db = await openDB(ns);
  // The usual review queue needs only values, not a second copy of every key.
  if (db && !pendingFor(ns).length) {
    return (await tx(db, store, 'readonly', (t) => t.objectStore(store).getAll())).result;
  }
  return (await entries(store, ns)).map(([, value]) => value);
}

/** Every [key, value] in a store — what a backup needs (getAll drops the keys). */
export async function entries(store, ns = current) {
  const db = await openDB(ns);
  const pending = pendingFor(ns);
  if (!db) return overlay(fallback.entries(ns, store), pending, store);
  // Both come back in key order, so they pair up. A failed read rejects
  // instead of quietly exporting a backup with only the pending changes.
  const [keys, values] = await tx(db, store, 'readonly', (t) => {
    const os = t.objectStore(store);
    return [os.getAllKeys(), os.getAll()];
  });
  return overlay(keys.result.map((key, i) => [key, values.result[i]]), pending, store);
}

export async function setMany(store, entries, ns = current) {
  // entries: [[key, value], ...]
  if (entries.length) return writeBatch(entries.map(([key, value]) => [store, key, value]), ns);
}

/** Wipes one namespace — a course reset never reaches another course. */
export async function clearAll(ns = current) {
  return inOrder(ns, async () => {
    const db = await openDB(ns);
    if (db) await tx(db, STORES, 'readwrite', (t) => {
      for (const s of STORES) t.objectStore(s).clear();
    });
    for (const s of STORES) fallback.clear(ns, s);
    localStorage.removeItem(pendingKey(ns));
  });
}

export function backend(ns = current) {
  return fallbackFor.has(ns) ? 'localStorage' : 'IndexedDB';
}
