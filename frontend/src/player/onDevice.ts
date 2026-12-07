/**
 * What Play keeps on the device from Plekstender (the sync pack): the track table, your
 * stations and what they play from, MOAR!'s memory, the lyrics found in files. Kept so Play
 * goes on when Plekstender can't be reached (away.ts), and so a reload needn't fetch it all
 * again. In the browser's own database (IndexedDB), one value per key; forgotten on signing
 * out. Where there's no such database, nothing's kept.
 */

const DB = 'plekstender'
const STORE = 'kept'

let opening: Promise<IDBDatabase | null> | null = null

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const request = indexedDB.open(DB, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE)
      request.onsuccess = () => {
        const db = request.result
        // (Another tab upgrading it: let go, opened again next time.)
        db.onversionchange = () => {
          db.close()
          opening = null
        }
        resolve(db)
      }
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return opening
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined)
        try {
          const tx = db.transaction(STORE, mode)
          const request = work(tx.objectStore(STORE))
          tx.oncomplete = () => resolve(request ? request.result : undefined)
          tx.onerror = () => resolve(undefined)
          tx.onabort = () => resolve(undefined)
        } catch {
          resolve(undefined)
        }
      }),
  )
}

/** What's kept under `key`, if anything. */
export function onDevice<T>(key: string): Promise<T | undefined> {
  return run<T>('readonly', (store) => store.get(key) as IDBRequest<T>)
}

/** Keep `value` under `key` (structured: arrays and objects as they are). */
export async function keepOnDevice(key: string, value: unknown): Promise<void> {
  await run('readwrite', (store) => {
    store.put(value, key)
  })
}

/** Forget what's under `key`. */
export async function dropFromDevice(key: string): Promise<void> {
  await run('readwrite', (store) => {
    store.delete(key)
  })
}

/** The keys kept that start with `prefix`. */
export async function keptKeys(prefix: string): Promise<string[]> {
  const keys = await run<IDBValidKey[]>('readonly', (store) => store.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`)))
  return (keys ?? []).map(String)
}

/** Forget everything kept (signing out). */
export async function forgetDevice(): Promise<void> {
  await run('readwrite', (store) => {
    store.clear()
  })
}
