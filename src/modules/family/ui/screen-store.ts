"use client";

/**
 * What the kitchen screen keeps on the device itself (IndexedDB), so it
 * doesn't fetch the same things from the server again (Pavel 2026-12-22:
 * "move more info onto the kiosk app"): the slideshow's photo list and the
 * photos. Only the paired kitchen screen stores anything here; the store is
 * wiped when the screen is unpaired or leaves kitchen mode
 * (ForgetScreenData). See docs/SECURITY.md ("Kitchen kiosk").
 *
 * Every call fails soft: with storage off or full, the screen simply asks
 * the server as before.
 */
const DB_NAME = "hm-kitchen";
const STORE = "kv";

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const tx = db.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
          tx.oncomplete = () => db.close();
          tx.onabort = () => db.close();
        } catch {
          db.close();
          resolve(undefined);
        }
      }),
  );
}

export function screenGet<T>(key: string): Promise<T | undefined> {
  return run<T>("readonly", (s) => s.get(key) as IDBRequest<T>);
}

export async function screenPut(key: string, value: unknown): Promise<void> {
  await run("readwrite", (s) => s.put(value, key));
}

export async function screenDelete(key: string): Promise<void> {
  await run("readwrite", (s) => s.delete(key));
}

export async function screenKeys(prefix: string): Promise<string[]> {
  const keys = (await run<IDBValidKey[]>("readonly", (s) => s.getAllKeys())) ?? [];
  return keys.filter((k): k is string => typeof k === "string" && k.startsWith(prefix));
}

/** Removes everything this screen kept. */
export function forgetScreenData(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve();
    try {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}
