// Backing tracks are too big for localStorage, so each song's audio file is
// kept in IndexedDB under the song's id.

const DB_NAME = 'soundbox';
const STORE = 'song-audio';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function saveAudio(songId: string, file: Blob): Promise<void> {
  await run('readwrite', (store) => store.put(file, songId));
}

export async function loadAudio(songId: string): Promise<Blob | null> {
  const blob: unknown = await run('readonly', (store) => store.get(songId));
  return blob instanceof Blob ? blob : null;
}

export async function deleteAudio(songId: string): Promise<void> {
  await run('readwrite', (store) => store.delete(songId));
}
