// IndexedDB, one object store of named records:
//   meta  { version, passphrase: {salt, iterations, iv, key}, faceId: {credId, iv, key} | null }
//   vault { iv, ct }  (AES-GCM under the DEK)
// Nothing here is readable without the passphrase or Face ID.

const DB = 'card-vault';
const STORE = 'kv';

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const result = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(result?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export const get = (key) => tx('readonly', (s) => s.get(key));
export const put = (key, value) => tx('readwrite', (s) => { s.put(value, key); });

/** Writes several records in one transaction, so meta and vault never get out of step. */
export const putMany = (entries) => tx('readwrite', (s) => { for (const [k, v] of entries) s.put(v, k); });

export const wipe = () => tx('readwrite', (s) => { s.clear(); });

/** Asks the browser not to evict our data under storage pressure. */
export async function persist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
