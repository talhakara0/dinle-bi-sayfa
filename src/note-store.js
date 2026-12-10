let connection;

function openStore() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('dinle-bi-sayfa', 1);
    request.onupgradeneeded = () => {
      const notes = request.result.createObjectStore('notes', { keyPath: 'id' });
      notes.createIndex('book', 'book');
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
  }).catch((error) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

async function accessNotes(mode, action) {
  const database = await openStore();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('notes', mode);
    const request = action(transaction.objectStore('notes'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? request.error);
  });
}

export async function pdfKey(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function loadNotes(book) {
  const notes = await accessNotes('readonly', (store) => store.index('book').getAll(book));
  return notes.sort((left, right) => left.created - right.created || left.id.localeCompare(right.id));
}

export function saveBookNote(note) {
  return accessNotes('readwrite', (store) => store.put(note));
}
