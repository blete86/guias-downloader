
const SYNC_TOMBSTONES_KEY = "guias_sync_tombstones_v1";

export function loadSyncTombstones() {
  try {
    const raw = localStorage.getItem(SYNC_TOMBSTONES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      favorites: parsed?.favorites && typeof parsed.favorites === "object" ? parsed.favorites : {},
      recents: parsed?.recents && typeof parsed.recents === "object" ? parsed.recents : {},
    };
  } catch {
    return { favorites: {}, recents: {} };
  }
}

export function saveSyncTombstones(tombObj) {
  try {
    const trimMap = (obj) =>
      Object.fromEntries(
        Object.entries(obj || {})
          .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
          .slice(0, 1000),
      );
    localStorage.setItem(
      SYNC_TOMBSTONES_KEY,
      JSON.stringify({
        favorites: trimMap(tombObj?.favorites),
        recents: trimMap(tombObj?.recents),
      }),
    );
  } catch {
    // ignore
  }
}

function markTombstone(group, url) {
  if (!url) return;
  const tombs = loadSyncTombstones();
  tombs[group][url] = Date.now();
  saveSyncTombstones(tombs);
}

function clearTombstone(group, url) {
  if (!url) return;
  const tombs = loadSyncTombstones();
  if (tombs[group]?.[url]) {
    delete tombs[group][url];
    saveSyncTombstones(tombs);
  }
}

const DB_NAME = "guias_downloader_db";
const DB_VERSION = 10;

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
      } else if (event.oldVersion > 0 && event.oldVersion < 9) {
        // Forzar refresco de carátulas de remakes/reimagined (ej. 2025/2026) conservando intactos Favoritos, PDFs y Progreso
        const gStore = req.transaction.objectStore("games");
        gStore.openCursor().onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            const val = cursor.value;
            if (val && typeof val === "object") {
              cursor.update({ ...val, youtube_embed: null, extras_loaded: false, extras_version: 0 });
            }
            cursor.continue();
          }
        };
      }
      if (!db.objectStoreNames.contains("pdfs")) {
        const pdfStore = db.createObjectStore("pdfs", { keyPath: "url" });
        pdfStore.createIndex("gameUrl", "gameUrl", { unique: false });
      } else {
        const pdfStore = req.transaction.objectStore("pdfs");
        if (!pdfStore.indexNames.contains("gameUrl")) {
          pdfStore.createIndex("gameUrl", "gameUrl", { unique: false });
        }
      }
      if (!db.objectStoreNames.contains("favorites")) {
        db.createObjectStore("favorites", { keyPath: "url" });
      }
      if (!db.objectStoreNames.contains("recent_games")) {
        db.createObjectStore("recent_games", { keyPath: "url" });
      }
      if (!db.objectStoreNames.contains("progress")) {
        db.createObjectStore("progress", { keyPath: "url" });
      }
      if (!db.objectStoreNames.contains("trophies")) {
        db.createObjectStore("trophies", { keyPath: "url" });
      } else if (event.oldVersion > 0 && event.oldVersion < 10) {
        // Limpiar trofeos cacheados antiguos que podían apuntar a otro juego antes de la validación estricta v10
        req.transaction.objectStore("trophies").clear();
      }
      if (!db.objectStoreNames.contains("section_texts")) {
        const stStore = db.createObjectStore("section_texts", { keyPath: "url" });
        stStore.createIndex("gameUrl", "gameUrl", { unique: false });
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

// ------------------------------------------------------------ Índice de guías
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
    fetchedLetters,
  });
  await txDone(tx);
}

// ------------------------------------------------------------ Fichas y PDFs
export async function getCachedGame(url) {
  const db = await openDb();
  const tx = db.transaction("games", "readonly");
  return reqPromise(tx.objectStore("games").get(url));
}

export async function saveCachedGame(game) {
  if (!game?.url) return;
  const db = await openDb();
  const tx = db.transaction("games", "readwrite");
  tx.objectStore("games").put({
    ...game,
    updated_ts: game.updated_ts || Date.now(),
  });
  await txDone(tx);
}

export async function getCachedPdf(url) {
  const db = await openDb();
  const tx = db.transaction("pdfs", "readonly");
  return reqPromise(tx.objectStore("pdfs").get(url));
}

export async function saveCachedPdf(url, record) {
  const db = await openDb();
  const tx = db.transaction(["pdfs", "section_texts"], "readwrite");
  const now = new Date().toISOString();
  tx.objectStore("pdfs").put({ ...record, url, cached_at: now });
  if (record.plainText) {
    tx.objectStore("section_texts").put({
      url,
      gameUrl: record.gameUrl || "",
      filename: record.filename || "",
      text: record.plainText,
      cached_at: now,
    });
  }
  await txDone(tx);
}

export async function deleteCachedPdf(url) {
  const db = await openDb();
  const tx = db.transaction("pdfs", "readwrite");
  tx.objectStore("pdfs").delete(url);
  await txDone(tx);
}

export async function countCachedPdfsForGame(game) {
  if (!game?.sections?.length) return 0;
  const db = await openDb();
  const tx = db.transaction("pdfs", "readonly");
  const store = tx.objectStore("pdfs");
  const urls = game.sections
    .flatMap((g) => g.items || [])
    .filter((i) => i.kind !== "video" && i.kind !== "external_web")
    .map((i) => i.url);
  let count = 0;
  await Promise.all(
    urls.map(async (u) => {
      const k = await reqPromise(store.getKey(u));
      if (k) count += 1;
    }),
  );
  return count;
}

// ------------------------------------------------------------ Textos para buscador interno de guía
export async function getSectionText(url) {
  const db = await openDb();
  const tx = db.transaction("section_texts", "readonly");
  return reqPromise(tx.objectStore("section_texts").get(url));
}

export async function saveSectionText(record) {
  const db = await openDb();
  const tx = db.transaction("section_texts", "readwrite");
  tx.objectStore("section_texts").put({ ...record, cached_at: new Date().toISOString() });
  await txDone(tx);
}

// ------------------------------------------------------------ Favoritos y Recientes (Idea 2 + Offline Pinned)
export async function getAllFavorites() {
  const db = await openDb();
  const tx = db.transaction("favorites", "readonly");
  const list = (await reqPromise(tx.objectStore("favorites").getAll())) || [];
  return list.sort((a, b) => (b.added_at || "").localeCompare(a.added_at || ""));
}

export async function getFavorite(url) {
  const db = await openDb();
  const tx = db.transaction("favorites", "readonly");
  return reqPromise(tx.objectStore("favorites").get(url));
}

export async function saveFavorite(favRecord) {
  if (!favRecord?.url) return;
  clearTombstone("favorites", favRecord.url);
  const nowIso = new Date().toISOString();
  const db = await openDb();
  const tx = db.transaction("favorites", "readwrite");
  tx.objectStore("favorites").put({
    ...favRecord,
    added_at: favRecord.added_at || nowIso,
    updated_at: nowIso,
    updated_ts: Date.now(),
  });
  await txDone(tx);
}

export async function removeFavorite(url) {
  if (!url) return;
  markTombstone("favorites", url);
  const db = await openDb();
  const tx = db.transaction("favorites", "readwrite");
  tx.objectStore("favorites").delete(url);
  await txDone(tx);
}

export async function getAllRecentGames(limit = 12) {
  const db = await openDb();
  const tx = db.transaction("recent_games", "readonly");
  const list = (await reqPromise(tx.objectStore("recent_games").getAll())) || [];
  return list.sort((a, b) => (b.visited_at || "").localeCompare(a.visited_at || "")).slice(0, limit);
}

export async function recordRecentGame(game) {
  if (!game?.url) return;
  clearTombstone("recents", game.url);
  const db = await openDb();
  const tx = db.transaction("recent_games", "readwrite");
  const store = tx.objectStore("recent_games");
  store.put({
    url: game.url,
    name: game.title || game.name || "Juego",
    slug: game.slug || "",
    cover: game.cover_art || game.cover || game.banner || null,
    platform: game.platform || null,
    metacritic_score: game.metacritic_score ?? null,
    has_guide: game.is_catalog_only ? false : (game.has_text_guide !== false),
    visited_at: new Date().toISOString(),
    visited_ts: Date.now(),
  });
  // Mantener solo los 20 más recientes para no inflar IndexedDB
  const all = (await reqPromise(store.getAll())) || [];
  if (all.length > 20) {
    all.sort((a, b) => (b.visited_at || "").localeCompare(a.visited_at || ""));
    for (const old of all.slice(20)) {
      store.delete(old.url);
    }
  }
  await txDone(tx);
}

export async function removeRecentGame(url) {
  if (!url) return;
  markTombstone("recents", url);
  const db = await openDb();
  const tx = db.transaction("recent_games", "readwrite");
  tx.objectStore("recent_games").delete(url);
  await txDone(tx);
}

// ------------------------------------------------------------ Progreso de lectura y trofeos (Idea 3)
export async function getGameProgress(gameUrl) {
  const db = await openDb();
  const tx = db.transaction("progress", "readonly");
  const rec = await reqPromise(tx.objectStore("progress").get(gameUrl));
  return rec || { url: gameUrl, completedSections: [], completedTrophies: [], prePlatinumTrophies: null };
}

export async function saveGameProgress(gameUrl, { completedSections, completedTrophies, prePlatinumTrophies }) {
  const db = await openDb();
  const tx = db.transaction("progress", "readwrite");
  const existing = (await reqPromise(tx.objectStore("progress").get(gameUrl))) || {};
  const nowTs = Date.now();

  const nextSections = completedSections ?? existing.completedSections ?? [];
  const nextTrophies = completedTrophies ?? existing.completedTrophies ?? [];

  // Guardar marca temporal individual por capítulo y trofeo para fusión sin conflictos PC <-> Móvil
  const sectionMarks = { ...(existing.sectionMarks || {}) };
  if (completedSections !== undefined) {
    const prevSet = new Set(existing.completedSections || []);
    const nextSet = new Set(nextSections);
    for (const idx of nextSet) {
      if (!prevSet.has(idx) || !sectionMarks[idx]) sectionMarks[idx] = { done: true, ts: nowTs };
    }
    for (const idx of prevSet) {
      if (!nextSet.has(idx)) sectionMarks[idx] = { done: false, ts: nowTs };
    }
  }

  const trophyMarks = { ...(existing.trophyMarks || {}) };
  if (completedTrophies !== undefined) {
    const prevSet = new Set(existing.completedTrophies || []);
    const nextSet = new Set(nextTrophies);
    for (const id of nextSet) {
      if (!prevSet.has(id) || !trophyMarks[id]) trophyMarks[id] = { done: true, ts: nowTs };
    }
    for (const id of prevSet) {
      if (!nextSet.has(id)) trophyMarks[id] = { done: false, ts: nowTs };
    }
  }

  const nextPrePlatinum =
    prePlatinumTrophies !== undefined ? prePlatinumTrophies : (existing.prePlatinumTrophies ?? null);

  tx.objectStore("progress").put({
    url: gameUrl,
    completedSections: nextSections,
    completedTrophies: nextTrophies,
    prePlatinumTrophies: nextPrePlatinum,
    sectionMarks,
    trophyMarks,
    updated_at: new Date(nowTs).toISOString(),
    updated_ts: nowTs,
  });
  await txDone(tx);
}

export async function getAllProgressMap() {
  const db = await openDb();
  const tx = db.transaction("progress", "readonly");
  const list = (await reqPromise(tx.objectStore("progress").getAll())) || [];
  const map = new Map();
  for (const r of list) map.set(r.url, r);
  return map;
}

// ------------------------------------------------------------ Caché de Trofeos PlayStation (trofeospsn.com)
export async function getCachedTrophies(gameUrl) {
  const db = await openDb();
  const tx = db.transaction("trophies", "readonly");
  return reqPromise(tx.objectStore("trophies").get(gameUrl));
}

export async function saveCachedTrophies(gameUrl, data) {
  const db = await openDb();
  const tx = db.transaction("trophies", "readwrite");
  tx.objectStore("trophies").put({
    url: gameUrl,
    data,
    cached_at: new Date().toISOString(),
  });
  await txDone(tx);
}

// ------------------------------------------------------------ Gestión y Limpieza Inteligente de Memoria IndexedDB
export async function getStorageStats() {
  const db = await openDb();
  const tx = db.transaction(
    ["guides_index", "games", "pdfs", "favorites", "recent_games", "trophies", "section_texts", "meta"],
    "readonly",
  );

  const [guidesCount, allGames, allPdfs, allFavs, recentCount, trophiesCount, textsCount, indexMeta] =
    await Promise.all([
      reqPromise(tx.objectStore("guides_index").count()),
      reqPromise(tx.objectStore("games").getAll()),
      reqPromise(tx.objectStore("pdfs").getAll()),
      reqPromise(tx.objectStore("favorites").getAll()),
      reqPromise(tx.objectStore("recent_games").count()),
      reqPromise(tx.objectStore("trophies").count()),
      reqPromise(tx.objectStore("section_texts").count()),
      reqPromise(tx.objectStore("meta").get("guides_index")),
    ]);

  const favGameUrls = new Set((allFavs || []).map((f) => f.url));
  const favSectionUrls = new Set();
  for (const g of allGames || []) {
    if (favGameUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) favSectionUrls.add(it.url);
        }
      }
    }
  }

  let favPdfBytes = 0;
  let nonFavPdfBytes = 0;
  let favPdfsCount = 0;
  let nonFavPdfsCount = 0;

  for (const p of allPdfs || []) {
    const size = p?.pdfBytes?.byteLength || 0;
    const isFav = (p.gameUrl && favGameUrls.has(p.gameUrl)) || favSectionUrls.has(p.url);
    if (isFav) {
      favPdfBytes += size;
      favPdfsCount += 1;
    } else {
      nonFavPdfBytes += size;
      nonFavPdfsCount += 1;
    }
  }

  let quotaUsageMb = null;
  let quotaTotalMb = null;
  if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (est?.usage != null) quotaUsageMb = Number((est.usage / (1024 * 1024)).toFixed(1));
      if (est?.quota != null) quotaTotalMb = Number((est.quota / (1024 * 1024)).toFixed(0));
    } catch {
      // ignore
    }
  }

  const nonFavGamesCount = (allGames || []).filter((g) => !favGameUrls.has(g.url)).length;

  return {
    guidesCount,
    gamesCount: (allGames || []).length,
    nonFavGamesCount,
    favoritesCount: favGameUrls.size,
    recentCount,
    pdfsCount: (allPdfs || []).length,
    favPdfsCount,
    nonFavPdfsCount,
    trophiesCount,
    textsCount,
    favPdfMb: Number((favPdfBytes / (1024 * 1024)).toFixed(2)),
    nonFavPdfMb: Number((nonFavPdfBytes / (1024 * 1024)).toFixed(2)),
    totalPdfMb: Number(((favPdfBytes + nonFavPdfBytes) / (1024 * 1024)).toFixed(2)),
    quotaUsageMb,
    quotaTotalMb,
    indexUpdatedAt: indexMeta?.updated_at || null,
    indexComplete: !!indexMeta?.complete,
  };
}

/**
 * Limpia la memoria temporal de la app (fichas, PDFs, textos buscables, trofeos y recientes)
 * CONSERVANDO INTACTOS todos los Favoritos (sus fichas, PDFs offline, textos, trofeos y progreso).
 */
export async function cleanNonFavoriteCache() {
  const db = await openDb();
  const tx = db.transaction(
    ["favorites", "games", "pdfs", "section_texts", "trophies", "recent_games"],
    "readwrite",
  );

  const favs = (await reqPromise(tx.objectStore("favorites").getAll())) || [];
  const favGameUrls = new Set(favs.map((f) => f.url));

  const gamesStore = tx.objectStore("games");
  const allGames = (await reqPromise(gamesStore.getAll())) || [];
  const favSectionUrls = new Set();

  for (const g of allGames) {
    if (favGameUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) favSectionUrls.add(it.url);
        }
      }
    } else {
      gamesStore.delete(g.url);
    }
  }

  const pdfStore = tx.objectStore("pdfs");
  const allPdfs = (await reqPromise(pdfStore.getAll())) || [];
  for (const p of allPdfs) {
    const keep = (p.gameUrl && favGameUrls.has(p.gameUrl)) || favSectionUrls.has(p.url);
    if (!keep) pdfStore.delete(p.url);
  }

  const textStore = tx.objectStore("section_texts");
  const allTexts = (await reqPromise(textStore.getAll())) || [];
  for (const t of allTexts) {
    const keep = (t.gameUrl && favGameUrls.has(t.gameUrl)) || favSectionUrls.has(t.url);
    if (!keep) textStore.delete(t.url);
  }

  const trophiesStore = tx.objectStore("trophies");
  const allTrophies = (await reqPromise(trophiesStore.getAll())) || [];
  for (const tr of allTrophies) {
    if (!favGameUrls.has(tr.url)) trophiesStore.delete(tr.url);
  }

  const recentStore = tx.objectStore("recent_games");
  const allRecents = (await reqPromise(recentStore.getAll())) || [];
  for (const r of allRecents) {
    if (!favGameUrls.has(r.url)) recentStore.delete(r.url);
  }

  await txDone(tx);
}

/**
 * Vaciado completo (incluyendo opcionalmente favoritos o índice) cuando el usuario quiere resetear la app.
 */
export async function clearCacheStores({ includeFavorites = false, clearIndex = false } = {}) {
  const db = await openDb();
  if (!includeFavorites) {
    await cleanNonFavoriteCache();
    if (clearIndex) {
      const tx = db.transaction(["guides_index", "meta"], "readwrite");
      tx.objectStore("guides_index").clear();
      tx.objectStore("meta").delete("guides_index");
      await txDone(tx);
    }
    return;
  }

  const names = ["games", "pdfs", "section_texts", "trophies", "recent_games", "favorites"];
  if (clearIndex) names.push("guides_index", "meta");
  const tx = db.transaction(names, "readwrite");
  for (const n of names) {
    if (n === "meta") tx.objectStore("meta").delete("guides_index");
    else tx.objectStore(n).clear();
  }
  await txDone(tx);
}


// ------------------------------------------------------------ Exportación e Importación para Bóveda Cifrada KV
export async function exportVaultDatabaseSnapshot() {
  const db = await openDb();
  const tx = db.transaction(["favorites", "recent_games", "progress", "games", "trophies"], "readonly");
  const [favorites, recents, progressList, allGames, allTrophies] = await Promise.all([
    reqPromise(tx.objectStore("favorites").getAll()),
    reqPromise(tx.objectStore("recent_games").getAll()),
    reqPromise(tx.objectStore("progress").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
    reqPromise(tx.objectStore("trophies").getAll()),
  ]);

  const favMap = {};
  for (const f of favorites || []) {
    if (f?.url) favMap[f.url] = f;
  }

  const recMap = {};
  for (const r of recents || []) {
    if (r?.url) recMap[r.url] = r;
  }

  const progMap = {};
  for (const p of progressList || []) {
    if (p?.url && ((p.completedSections?.length || 0) > 0 || (p.completedTrophies?.length || 0) > 0 || p.sectionMarks || p.trophyMarks)) {
      progMap[p.url] = p;
    }
  }

  // Sincronizar fichas de juegos relevantes (Favoritos, Recientes, con Progreso o con Personalizaciones manuales)
  const relevantUrls = new Set([
    ...Object.keys(favMap),
    ...Object.keys(recMap),
    ...Object.keys(progMap),
  ]);

  const gamesMap = {};
  for (const g of allGames || []) {
    if (!g?.url) continue;
    const hasCustom = Boolean(g.custom_cover_art || g.custom_metacritic_query || g.custom_hltb_query);
    if (relevantUrls.has(g.url) || hasCustom) {
      gamesMap[g.url] = g;
    }
  }

  const trophiesMap = {};
  for (const tr of allTrophies || []) {
    if (tr?.url && favMap[tr.url]) {
      trophiesMap[tr.url] = tr;
    }
  }

  return {
    favorites: favMap,
    recents: recMap,
    progress: progMap,
    games: gamesMap,
    trophies: trophiesMap,
    tombstones: loadSyncTombstones(),
  };
}

export async function applyVaultDatabaseSnapshot(snapshot, { replaceAll = false } = {}) {
  if (!snapshot || typeof snapshot !== "object") return { missingPdfFavorites: [] };

  saveSyncTombstones(snapshot.tombstones || { favorites: {}, recents: {} });

  const db = await openDb();
  const tx = db.transaction(["favorites", "recent_games", "progress", "games", "trophies", "pdfs"], "readwrite");

  const favStore = tx.objectStore("favorites");
  const recStore = tx.objectStore("recent_games");
  const progStore = tx.objectStore("progress");
  const gameStore = tx.objectStore("games");
  const trophyStore = tx.objectStore("trophies");
  const pdfStore = tx.objectStore("pdfs");

  if (replaceAll) {
    favStore.clear();
    recStore.clear();
    progStore.clear();
  } else {
    // Respetar bajas por tombstones en favoritos y recientes
    const favTombs = snapshot.tombstones?.favorites || {};
    const existingFavs = (await reqPromise(favStore.getAll())) || [];
    for (const ef of existingFavs) {
      if (!snapshot.favorites?.[ef.url] && favTombs[ef.url]) {
        favStore.delete(ef.url);
      }
    }

    const recTombs = snapshot.tombstones?.recents || {};
    const existingRecs = (await reqPromise(recStore.getAll())) || [];
    for (const er of existingRecs) {
      if (!snapshot.recents?.[er.url] && recTombs[er.url]) {
        recStore.delete(er.url);
      }
    }
  }

  // Guardar fichas sincronizadas
  for (const g of Object.values(snapshot.games || {})) {
    if (g?.url) gameStore.put(g);
  }

  // Guardar trofeos sincronizados
  for (const tr of Object.values(snapshot.trophies || {})) {
    if (tr?.url && tr?.data) trophyStore.put(tr);
  }

  // Guardar progreso sincronizado
  for (const p of Object.values(snapshot.progress || {})) {
    if (p?.url) progStore.put(p);
  }

  // Guardar recientes (máximo 20 más recientes)
  const sortedRecents = Object.values(snapshot.recents || {})
    .filter((r) => r?.url)
    .sort((a, b) => (b.visited_at || "").localeCompare(a.visited_at || ""))
    .slice(0, 20);
  for (const r of sortedRecents) {
    recStore.put(r);
  }

  // Guardar favoritos ajustando el contador real de PDFs cacheados en ESTE dispositivo
  const allPdfKeys = new Set(((await reqPromise(pdfStore.getAllKeys())) || []).map(String));
  const missingPdfFavorites = [];

  for (const fav of Object.values(snapshot.favorites || {})) {
    if (!fav?.url) continue;
    const gameObj = snapshot.games?.[fav.url] || (await reqPromise(gameStore.get(fav.url)));
    let totalSec = fav.total_sections || 0;
    let localCachedCount = 0;

    if (gameObj?.sections?.length) {
      const textItems = gameObj.sections
        .flatMap((grp) => grp.items || [])
        .filter((it) => it.kind !== "video" && it.kind !== "external_web");
      totalSec = textItems.length;
      localCachedCount = textItems.filter((it) => allPdfKeys.has(it.url)).length;
      if (totalSec > 0 && localCachedCount < totalSec) {
        missingPdfFavorites.push(gameObj);
      }
    }

    favStore.put({
      ...fav,
      total_sections: totalSec,
      cached_pdfs: localCachedCount,
      offline_ready: totalSec === 0 || localCachedCount >= totalSec,
    });
  }

  await txDone(tx);
  return { missingPdfFavorites };
}
