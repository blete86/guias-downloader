const DB_NAME = "guias_downloader_db";
const DB_VERSION = 3; // v3 limpia fichas cacheadas antiguas donde Metacritic/HLTB quedaron en null

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      if (!db.objectStoreNames.contains("guides_index")) {
        const idxStore = db.createObjectStore("guides_index", { keyPath: "url" });
        idxStore.createIndex("slug", "slug", { unique: false });
        idxStore.createIndex("norm", "norm", { unique: false });
      }
      if (!db.objectStoreNames.contains("games")) {
        db.createObjectStore("games", { keyPath: "url" });
      } else if (event.oldVersion < 3) {
        // Limpiar fichas antiguas sin Metacritic/HLTB para que se enriquezcan con el nuevo motor v3
        req.transaction.objectStore("games").clear();
      }
      if (!db.objectStoreNames.contains("pdfs")) {
        db.createObjectStore("pdfs", { keyPath: "url" });
      } else if (event.oldVersion < 2) {
        req.transaction.objectStore("pdfs").clear();
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transacción abortada"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getMeta(id) {
  const db = await openDb();
  const tx = db.transaction("meta", "readonly");
  return reqPromise(tx.objectStore("meta").get(id));
}

export async function setMeta(id, data) {
  const db = await openDb();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ ...data, id });
  await txDone(tx);
}

export async function getAllGuidesIndex() {
  const db = await openDb();
  const tx = db.transaction("guides_index", "readonly");
  return (await reqPromise(tx.objectStore("guides_index").getAll())) || [];
}

export async function countGuidesIndex() {
  const db = await openDb();
  const tx = db.transaction("guides_index", "readonly");
  return reqPromise(tx.objectStore("guides_index").count());
}

export async function saveGuidesIndex(entries, { complete = true, fetchedLetters = [] } = {}) {
  const db = await openDb();
  const now = new Date().toISOString();
  const tx = db.transaction(["guides_index", "meta"], "readwrite");
  const store = tx.objectStore("guides_index");
  store.clear();
  for (const e of entries) {
    store.put({ ...e, indexed_at: now });
  }
  tx.objectStore("meta").put({
    id: "guides_index",
    updated_at: now,
    count: entries.length,
    complete,
    fetched_letters: fetchedLetters,
  });
  await txDone(tx);
}

export async function upsertGuidesEntries(entries, { complete = false, fetchedLetters = [] } = {}) {
  if (!entries.length && !complete) return;
  const db = await openDb();
  const now = new Date().toISOString();
  const tx = db.transaction(["guides_index", "meta"], "readwrite");
  const store = tx.objectStore("guides_index");
  for (const e of entries) {
    store.put({ ...e, indexed_at: now });
  }
  const totalCount = await reqPromise(store.count());
  tx.objectStore("meta").put({
    id: "guides_index",
    updated_at: now,
    count: totalCount,
    complete,
    fetched_letters: fetchedLetters,
  });
  await txDone(tx);
}

export async function getCachedGame(url) {
  const db = await openDb();
  const tx = db.transaction("games", "readonly");
  return reqPromise(tx.objectStore("games").get(url));
}

export async function saveCachedGame(game) {
  const db = await openDb();
  const tx = db.transaction("games", "readwrite");
  tx.objectStore("games").put(game);
  await txDone(tx);
}

export async function getCachedPdf(url) {
  const db = await openDb();
  const tx = db.transaction("pdfs", "readonly");
  return reqPromise(tx.objectStore("pdfs").get(url));
}

export async function saveCachedPdf(url, record) {
  const db = await openDb();
  const tx = db.transaction("pdfs", "readwrite");
  tx.objectStore("pdfs").put({ ...record, url, cached_at: new Date().toISOString() });
  await txDone(tx);
}

export async function deleteCachedPdf(url) {
  const db = await openDb();
  const tx = db.transaction("pdfs", "readwrite");
  tx.objectStore("pdfs").delete(url);
  await txDone(tx);
}

export async function getStorageStats() {
  const db = await openDb();
  const tx = db.transaction(["guides_index", "games", "pdfs", "meta"], "readonly");
  const [guidesCount, gamesCount, pdfsCount, indexMeta] = await Promise.all([
    reqPromise(tx.objectStore("guides_index").count()),
    reqPromise(tx.objectStore("games").count()),
    reqPromise(tx.objectStore("pdfs").count()),
    reqPromise(tx.objectStore("meta").get("guides_index")),
  ]);
  return {
    guidesCount,
    gamesCount,
    pdfsCount,
    indexUpdatedAt: indexMeta?.updated_at || null,
    indexComplete: !!indexMeta?.complete,
  };
}

export async function clearCacheStores({ clearIndex = false } = {}) {
  const db = await openDb();
  const names = clearIndex ? ["games", "pdfs", "guides_index", "meta"] : ["games", "pdfs"];
  const tx = db.transaction(names, "readwrite");
  for (const n of names) {
    if (n === "meta") tx.objectStore("meta").delete("guides_index");
    else tx.objectStore(n).clear();
  }
  await txDone(tx);
}
