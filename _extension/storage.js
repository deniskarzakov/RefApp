// Общий слой хранения: выбранная папка (File System Access API) лежит в IndexedDB.
// Подключается в background.js через importScripts, в popup/options — через <script>.

// Имя базы IndexedDB не меняем при ребрендинге: в ней хранится выбранная
// пользователем папка (rootDir), иначе после обновления её пришлось бы выбирать заново.
const DB_NAME = 'refcollector';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const ROOT_KEY = 'rootDir';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key, value) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB: транзакция прервана'));
    });
  } finally {
    db.close();
  }
}

function getRootDir() {
  return idbGet(ROOT_KEY);
}

function setRootDir(handle) {
  return idbSet(ROOT_KEY, handle);
}

function ensureInbox(root) {
  // Если пользователь выбрал саму папку inbox, пишем прямо в неё, без вложенного inbox.
  if (root && typeof root.name === 'string' && root.name.toLowerCase() === 'inbox') {
    return Promise.resolve(root);
  }
  return root.getDirectoryHandle('inbox', { create: true });
}
