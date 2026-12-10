const LIMITS = { books: 24 * 1024 ** 2, audio: 48 * 1024 ** 2 };
let connection;

function openCache() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('dinle-bi-sayfa-cache', 1);
    request.onupgradeneeded = () => {
      for (const name of Object.keys(LIMITS)) {
        const store = request.result.createObjectStore(name, { keyPath: 'key' });
        store.createIndex('accessed', 'accessed');
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        connection = undefined;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Önbellek açılamadı.'));
  }).catch((error) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

async function transact(scope, mode, operation) {
  try {
    const database = await openCache();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(scope, mode);
      let data;
      operation(transaction.objectStore(scope), (value) => { data = value; });
      transaction.oncomplete = () => resolve(data);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    // A full or unavailable browser cache must not block reading.
  }
}

export function readCache(scope, key) {
  return transact(scope, 'readwrite', (store, result) => {
    const get = store.get(key);
    get.onsuccess = () => {
      const entry = get.result;
      if (!entry) return;
      store.put({ ...entry, accessed: Date.now() });
      result(entry.value);
    };
  });
}

export function writeCache(scope, key, value, bytes) {
  if (bytes > LIMITS[scope]) return;
  return transact(scope, 'readwrite', (store) => {
    store.put({ key, value, bytes, accessed: Date.now() });
    const rows = store.index('accessed').getAll();
    rows.onsuccess = () => {
      let excess = rows.result.reduce((sum, entry) => sum + entry.bytes, 0) - LIMITS[scope];
      for (const entry of rows.result) {
        if (excess <= 0) break;
        if (entry.key === key) continue;
        store.delete(entry.key);
        excess -= entry.bytes;
      }
    };
  });
}
