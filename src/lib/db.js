import { unifyLanguagesDisplay, unifyPlatformDisplay, unifyReleaseDateDisplay } from "./utils";
const SYNC_TOMBSTONES_KEY = "guias_sync_tombstones_v2";
const LEGACY_TOMBSTONES_KEY = "guias_sync_tombstones_v1";

export function loadSyncTombstones() {
  try {
    const raw = localStorage.getItem(SYNC_TOMBSTONES_KEY) || localStorage.getItem(LEGACY_TOMBSTONES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      playing: parsed?.playing && typeof parsed.playing === "object" ? parsed.playing : {},
      favorites: parsed?.favorites && typeof parsed.favorites === "object" ? parsed.favorites : {},
      recents: parsed?.recents && typeof parsed.recents === "object" ? parsed.recents : {},
      games: parsed?.games && typeof parsed.games === "object" ? parsed.games : {},
      trophies: parsed?.trophies && typeof parsed.trophies === "object" ? parsed.trophies : {},
      progress: parsed?.progress && typeof parsed.progress === "object" ? parsed.progress : {},
      wipeAllTs: Number(parsed?.wipeAllTs) || 0,
    };
  } catch {
    return { playing: {}, favorites: {}, recents: {}, games: {}, trophies: {}, progress: {}, wipeAllTs: 0 };
  }
}

export function saveSyncTombstones(tombObj) {
  try {
    const trimMap = (obj) =>
      Object.fromEntries(
        Object.entries(obj || {})
          .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0))
          .slice(0, 1200),
      );
    localStorage.setItem(
      SYNC_TOMBSTONES_KEY,
      JSON.stringify({
        playing: trimMap(tombObj?.playing),
        favorites: trimMap(tombObj?.favorites),
        recents: trimMap(tombObj?.recents),
        games: trimMap(tombObj?.games),
        trophies: trimMap(tombObj?.trophies),
        progress: trimMap(tombObj?.progress),
        wipeAllTs: Number(tombObj?.wipeAllTs) || 0,
      }),
    );
  } catch {
    // ignore
  }
}

function markManyTombstones(groupsWithUrls = [], { setWipeAll = false } = {}) {
  const nowTs = Date.now();
  const tombs = loadSyncTombstones();
  if (setWipeAll) {
    tombs.wipeAllTs = nowTs;
  }
  for (const [group, urls] of groupsWithUrls) {
    if (!tombs[group] || typeof tombs[group] !== "object") tombs[group] = {};
    for (const u of urls || []) {
      if (u) tombs[group][u] = nowTs;
    }
  }
  saveSyncTombstones(tombs);
}

function markTombstone(group, url) {
  if (!url) return;
  const tombs = loadSyncTombstones();
  if (!tombs[group]) tombs[group] = {};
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
const DB_VERSION = 20;
export const PLAYING_PDF_RETENTION_MS = 24 * 60 * 60 * 1000; // Limpieza agresiva 24h solo para binarios PDF fuera de Jugando
export const MAX_TEMP_PDFS_OUTSIDE_PLAYING = 8;

const INFO_RETENTION_DAYS_KEY = "guias_info_retention_days";
export const RETENTION_OPTIONS_DAYS = [
  { days: 7, label: "1 semana" },
  { days: 30, label: "1 mes" },
  { days: 90, label: "3 meses" },
  { days: 180, label: "6 meses" },
  { days: 365, label: "1 año" },
  { days: 0, label: "No borrar nunca" },
];

export function getInfoRetentionDays() {
  try {
    const raw = localStorage.getItem(INFO_RETENTION_DAYS_KEY + "_v31");
    if (raw === null) return 0; // Por defecto 0 = Los datos JSON / IA (trofeos y fichas) NO caducan nunca
    const n = Number(raw);
    return Number.isNaN(n) || n < 0 ? 0 : n;
  } catch {
    return 0;
  }
}

export function setInfoRetentionDays(days) {
  try {
    const n = Math.max(0, Number(days) || 0);
    localStorage.setItem(INFO_RETENTION_DAYS_KEY + "_v31", String(n));
  } catch {
    // ignore
  }
}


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
      } else if (event.oldVersion > 0 && event.oldVersion < 18) {
        const gStore = req.transaction.objectStore("games");
        gStore.openCursor().onsuccess = (ev) => {
          const cur = ev.target.result;
          if (cur) {
            const v = cur.value;
            if (!v?.manual_json_override) {
              const hasBadShots =
                (v?.is_catalog_only && (!Array.isArray(v?.screenshots) || v.screenshots.length === 0)) ||
                (Array.isArray(v?.screenshots) &&
                  v.screenshots.some((u) =>
                    /ytimg\.com|youtube\.com|wsrv\.nl|bing\.net/i.test(decodeURIComponent(u || "")),
                  ));
              if (hasBadShots) {
                cur.update({ ...v, screenshots: [], extras_loaded: false, extras_version: 0 });
              }
            }
            cur.continue();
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
        if (event.oldVersion > 0 && event.oldVersion < 20) {
          pdfStore.clear();
        }
      }
      if (!db.objectStoreNames.contains("playing")) {
        db.createObjectStore("playing", { keyPath: "url" });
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
      } else if (event.oldVersion > 0 && event.oldVersion < 19) {
        const tStore = req.transaction.objectStore("trophies");
        tStore.openCursor().onsuccess = (ev) => {
          const cur = ev.target.result;
          if (cur) {
            const rec = cur.value;
            if (!rec?.data?.manual_override) {
              const list = rec?.data?.trophies || [];
              const hasNavGarbage = list.some((t) =>
                /gu[íi]as\s+platino|no\s+cuentan\s+para\s+el\s+platino|trucos\s+desactivan/i.test(t?.name || ""),
              );
              if (event.oldVersion < 18 || hasNavGarbage || list.length < 8) {
                cur.delete();
              }
            }
            cur.continue();
          }
        };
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
  clearTombstone("games", game.url);
  const unifiedPlatform = game.platform ? unifyPlatformDisplay(game.platform) : game.platform;
  const unifiedRelease = game.release ? unifyReleaseDateDisplay(game.release) : game.release;
  const unifiedVoices = game.voices_languages
    ? unifyLanguagesDisplay(game.voices_languages, { isVoices: true })
    : game.voices_languages;
  const unifiedText = game.text_languages
    ? unifyLanguagesDisplay(game.text_languages, { isVoices: false })
    : game.text_languages;
  const db = await openDb();
  const tx = db.transaction("games", "readwrite");
  tx.objectStore("games").put({
    ...game,
    ...(unifiedPlatform !== undefined ? { platform: unifiedPlatform } : {}),
    ...(unifiedRelease !== undefined ? { release: unifiedRelease } : {}),
    ...(unifiedVoices !== undefined ? { voices_languages: unifiedVoices } : {}),
    ...(unifiedText !== undefined ? { text_languages: unifiedText } : {}),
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
  const tx = db.transaction(["pdfs", "section_texts", "playing", "games"], "readwrite");
  const now = new Date().toISOString();
  const nowTs = Date.now();
  const pdfStore = tx.objectStore("pdfs");
  const textStore = tx.objectStore("section_texts");

  pdfStore.put({ ...record, url, cached_at: now, cached_ts: nowTs });
  if (record.plainText) {
    textStore.put({
      url,
      gameUrl: record.gameUrl || "",
      filename: record.filename || "",
      text: record.plainText,
      cached_at: now,
    });
  }

  // Limpieza agresiva automática SOLO sobre binarios PDF fuera de "Jugando" (máx. 8 capítulos temporales)
  const playingList = (await reqPromise(tx.objectStore("playing").getAll())) || [];
  const playingUrls = new Set(playingList.map((p) => p.url));

  if (!record.gameUrl || !playingUrls.has(record.gameUrl)) {
    const allGames = (await reqPromise(tx.objectStore("games").getAll())) || [];
    const playingSecUrls = new Set();
    for (const g of allGames) {
      if (playingUrls.has(g.url)) {
        for (const grp of g.sections || []) {
          for (const it of grp.items || []) {
            if (it?.url) playingSecUrls.add(it.url);
          }
        }
      }
    }

    const allPdfs = (await reqPromise(pdfStore.getAll())) || [];
    const tempPdfs = allPdfs
      .filter((p) => !((p.gameUrl && playingUrls.has(p.gameUrl)) || playingSecUrls.has(p.url)))
      .sort((a, b) => (b.cached_ts || 0) - (a.cached_ts || 0));

    if (tempPdfs.length > MAX_TEMP_PDFS_OUTSIDE_PLAYING) {
      for (const oldPdf of tempPdfs.slice(MAX_TEMP_PDFS_OUTSIDE_PLAYING)) {
        pdfStore.delete(oldPdf.url);
        textStore.delete(oldPdf.url);
      }
    }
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

// ------------------------------------------------------------ JUGANDO (Guías PDF offline + Trofeos en local + Retención 7 días)
function mergeLibraryCardWithCachedGame(item, gameMap) {
  if (!item?.url) return item;
  const g = gameMap.get(item.url);
  if (!g) return item;
  const bestCover = g.custom_cover_art || g.cover_art || item.cover || g.cover || g.banner || null;
  return {
    ...item,
    name: g.custom_title || g.title || item.name || "Juego",
    cover: bestCover,
    platform: unifyPlatformDisplay(g.platform || item.platform) || null,
    release: unifyReleaseDateDisplay(g.release || item.release) || null,
    metacritic_score: g.metacritic_score ?? item.metacritic_score ?? null,
    hltb_main: g.hltb?.main ?? item.hltb_main ?? null,
    hltb_extra: g.hltb?.main_extra ?? item.hltb_extra ?? null,
    hltb_completionist: g.hltb?.completionist ?? item.hltb_completionist ?? null,
    ficha_locked: Boolean(g.ficha_locked ?? item.ficha_locked),
  };
}

export async function getAllPlaying() {
  const db = await openDb();
  const tx = db.transaction(["playing", "games"], "readonly");
  const [list, allGames] = await Promise.all([
    reqPromise(tx.objectStore("playing").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
  ]);
  const gameMap = new Map((allGames || []).filter((g) => g?.url).map((g) => [g.url, g]));
  return (list || [])
    .map((item) => mergeLibraryCardWithCachedGame(item, gameMap))
    .sort((a, b) => (b.added_at || "").localeCompare(a.added_at || ""));
}

export async function getPlaying(url) {
  const db = await openDb();
  const tx = db.transaction("playing", "readonly");
  return reqPromise(tx.objectStore("playing").get(url));
}

export async function savePlaying(playRecord) {
  if (!playRecord?.url) return;
  clearTombstone("playing", playRecord.url);
  const nowTs = Date.now();
  const nowIso = new Date(nowTs).toISOString();
  const db = await openDb();
  const tx = db.transaction(["playing", "meta"], "readwrite");
  const pStore = tx.objectStore("playing");
  const existing = await reqPromise(pStore.get(playRecord.url));
  const preservedAddedAt = playRecord.added_at || existing?.added_at || nowIso;
  const preservedAddedTs =
    Number(playRecord.added_ts) ||
    Number(existing?.added_ts) ||
    (preservedAddedAt ? Date.parse(preservedAddedAt) : 0) ||
    nowTs;
  pStore.put({
    ...playRecord,
    added_at: preservedAddedAt,
    added_ts: preservedAddedTs,
    updated_at: nowIso,
    updated_ts: nowTs,
  });

  const expMeta = (await reqPromise(tx.objectStore("meta").get("playing_expiry_map"))) || { id: "playing_expiry_map", map: {} };
  if (expMeta.map?.[playRecord.url]) {
    delete expMeta.map[playRecord.url];
    tx.objectStore("meta").put(expMeta);
  }
  await txDone(tx);
}

export async function removePlaying(url) {
  if (!url) return;
  markTombstone("playing", url);
  const db = await openDb();
  const tx = db.transaction(["playing", "meta"], "readwrite");
  tx.objectStore("playing").delete(url);

  // Programar borrado automático de sus guías PDF tras 7 días sin estar en Jugando
  const expMeta = (await reqPromise(tx.objectStore("meta").get("playing_expiry_map"))) || { id: "playing_expiry_map", map: {} };
  const nextMap = { ...(expMeta.map || {}), [url]: Date.now() };
  tx.objectStore("meta").put({ id: "playing_expiry_map", map: nextMap });
  await txDone(tx);
}

export async function purgeExpiredPlayingCaches(maxAgeMs = PLAYING_PDF_RETENTION_MS) {
  const db = await openDb();
  const tx = db.transaction(["playing", "games", "pdfs", "section_texts", "meta"], "readwrite");

  const activePlaying = (await reqPromise(tx.objectStore("playing").getAll())) || [];
  const activeUrls = new Set(activePlaying.map((p) => p.url));

  const expMeta = (await reqPromise(tx.objectStore("meta").get("playing_expiry_map"))) || { id: "playing_expiry_map", map: {} };
  const map = { ...(expMeta.map || {}) };
  const now = Date.now();
  const expiredGameUrls = new Set();
  let mapModified = false;

  for (const [gameUrl, unplayedSinceTs] of Object.entries(map)) {
    if (activeUrls.has(gameUrl)) {
      delete map[gameUrl];
      mapModified = true;
      continue;
    }
    if (now - Number(unplayedSinceTs || 0) >= maxAgeMs) {
      expiredGameUrls.add(gameUrl);
      delete map[gameUrl];
      mapModified = true;
    }
  }

  const allGames = (await reqPromise(tx.objectStore("games").getAll())) || [];
  const expiredSectionUrls = new Set();
  const activeSectionUrls = new Set();
  for (const g of allGames) {
    if (activeUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) activeSectionUrls.add(it.url);
        }
      }
    } else if (expiredGameUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) expiredSectionUrls.add(it.url);
        }
      }
    }
  }

  let deletedPdfs = 0;
  const pdfStore = tx.objectStore("pdfs");
  const allPdfs = (await reqPromise(pdfStore.getAll())) || [];
  for (const p of allPdfs) {
    if ((p.gameUrl && activeUrls.has(p.gameUrl)) || activeSectionUrls.has(p.url)) continue;
    const isExplicitlyExpired =
      (p.gameUrl && expiredGameUrls.has(p.gameUrl)) || expiredSectionUrls.has(p.url);
    const pdfAge = p.cached_ts ? now - p.cached_ts : p.cached_at ? now - Date.parse(p.cached_at) : 0;
    const isOrphanExpired = (!p.gameUrl || !map[p.gameUrl]) && pdfAge >= maxAgeMs;

    if (isExplicitlyExpired || isOrphanExpired) {
      pdfStore.delete(p.url);
      deletedPdfs += 1;
    }
  }

  if (expiredGameUrls.size > 0 || deletedPdfs > 0) {
    const textStore = tx.objectStore("section_texts");
    const allTexts = (await reqPromise(textStore.getAll())) || [];
    for (const t of allTexts) {
      if ((t.gameUrl && activeUrls.has(t.gameUrl)) || activeSectionUrls.has(t.url)) continue;
      if ((t.gameUrl && expiredGameUrls.has(t.gameUrl)) || expiredSectionUrls.has(t.url)) {
        textStore.delete(t.url);
      }
    }
  }

  if (mapModified) {
    tx.objectStore("meta").put({ id: "playing_expiry_map", map });
  }

  await txDone(tx);

  // Purgar fichas y trofeos antiguos según el tiempo configurable (1 semana, 1 mes, 3 meses, 6 meses...).
  // Si el juego está en "Jugando", JAMÁS se borra su información ni sus trofeos.
  const retentionDays = getInfoRetentionDays();
  if (retentionDays > 0) {
    const maxInfoAgeMs = retentionDays * 24 * 60 * 60 * 1000;
    const tx2 = db.transaction(["playing", "favorites", "games", "trophies"], "readwrite");
    const play2 = (await reqPromise(tx2.objectStore("playing").getAll())) || [];
    const fav2 = (await reqPromise(tx2.objectStore("favorites").getAll())) || [];
    const playSet = new Set(play2.map((p) => p.url));
    const favSet = new Set(fav2.map((f) => f.url));

    const trStore = tx2.objectStore("trophies");
    const allTr = (await reqPromise(trStore.getAll())) || [];
    for (const tr of allTr) {
      if (playSet.has(tr.url) || tr?.data?.manual_override) continue;
      const ts = tr.cached_ts || (tr.cached_at ? Date.parse(tr.cached_at) : 0);
      if (ts > 0 && now - ts >= maxInfoAgeMs) {
        trStore.delete(tr.url);
      }
    }

    const gStore = tx2.objectStore("games");
    const allG = (await reqPromise(gStore.getAll())) || [];
    for (const g of allG) {
      if (playSet.has(g.url) || favSet.has(g.url)) continue;
      const hasCustom = Boolean(
        g.ficha_locked || g.manual_json_override || g.ficha_locked || g.custom_title || g.custom_cover_art || g.custom_metacritic_query || g.custom_hltb_query || g.custom_trophies_query,
      );
      if (hasCustom) continue;
      const ts = g.updated_ts || (g.cached_at ? Date.parse(g.cached_at) : 0);
      if (ts > 0 && now - ts >= maxInfoAgeMs) {
        gStore.delete(g.url);
      }
    }
    await txDone(tx2);
  }

  return deletedPdfs;
}

// ------------------------------------------------------------ FAVORITOS (Sin descargar PDFs)
export async function getAllFavorites() {
  const db = await openDb();
  const tx = db.transaction(["favorites", "games"], "readonly");
  const [list, allGames] = await Promise.all([
    reqPromise(tx.objectStore("favorites").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
  ]);
  const gameMap = new Map((allGames || []).filter((g) => g?.url).map((g) => [g.url, g]));
  return (list || [])
    .map((item) => mergeLibraryCardWithCachedGame(item, gameMap))
    .sort((a, b) => (b.added_at || "").localeCompare(a.added_at || ""));
}

export async function getFavorite(url) {
  const db = await openDb();
  const tx = db.transaction("favorites", "readonly");
  return reqPromise(tx.objectStore("favorites").get(url));
}

export async function saveFavorite(favRecord) {
  if (!favRecord?.url) return;
  clearTombstone("favorites", favRecord.url);
  const nowTs = Date.now();
  const nowIso = new Date(nowTs).toISOString();
  const db = await openDb();
  const tx = db.transaction("favorites", "readwrite");
  const fStore = tx.objectStore("favorites");
  const existing = await reqPromise(fStore.get(favRecord.url));
  const preservedAddedAt = favRecord.added_at || existing?.added_at || nowIso;
  const preservedAddedTs =
    Number(favRecord.added_ts) ||
    Number(existing?.added_ts) ||
    (preservedAddedAt ? Date.parse(preservedAddedAt) : 0) ||
    nowTs;
  fStore.put({
    ...favRecord,
    added_at: preservedAddedAt,
    added_ts: preservedAddedTs,
    updated_at: nowIso,
    updated_ts: nowTs,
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

// ------------------------------------------------------------ RECIENTES
export async function getAllRecentGames(limit = 12) {
  const db = await openDb();
  const tx = db.transaction(["recent_games", "games"], "readonly");
  const [list, allGames] = await Promise.all([
    reqPromise(tx.objectStore("recent_games").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
  ]);
  const gameMap = new Map((allGames || []).filter((g) => g?.url).map((g) => [g.url, g]));
  return (list || [])
    .sort((a, b) => (b.visited_at || "").localeCompare(a.visited_at || ""))
    .slice(0, limit)
    .map((item) => mergeLibraryCardWithCachedGame(item, gameMap));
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
    cover: game.custom_cover_art || game.cover_art || game.cover || game.banner || null,
    platform: game.platform || null,
    release: game.release || null,
    metacritic_score: game.metacritic_score ?? null,
    hltb_main: game.hltb?.main ?? game.hltb_main ?? null,
    has_guide: game.is_catalog_only ? false : game.has_text_guide !== false,
    ficha_locked: Boolean(game.ficha_locked),
    visited_at: new Date().toISOString(),
    visited_ts: Date.now(),
  });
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

// ------------------------------------------------------------ Progreso de lectura y trofeos
export async function getGameProgress(gameUrl) {
  const db = await openDb();
  const tx = db.transaction("progress", "readonly");
  const rec = await reqPromise(tx.objectStore("progress").get(gameUrl));
  return (
    rec || {
      url: gameUrl,
      completedSections: [],
      completedTrophies: [],
      prePlatinumTrophies: null,
      readingPositions: {},
    }
  );
}

export async function saveGameProgress(
  gameUrl,
  { completedSections, completedTrophies, prePlatinumTrophies, readingPositionPatch, clearAllReadingPositions = false },
) {
  if (gameUrl) clearTombstone("progress", gameUrl);
  const db = await openDb();
  const tx = db.transaction("progress", "readwrite");
  const existing = (await reqPromise(tx.objectStore("progress").get(gameUrl))) || {};
  const nowTs = Date.now();

  const nextSections = completedSections ?? existing.completedSections ?? [];
  const nextTrophies = completedTrophies ?? existing.completedTrophies ?? [];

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

  const readingPositions = { ...(existing.readingPositions || {}) };
  if (clearAllReadingPositions) {
    for (const secUrl of Object.keys(readingPositions)) {
      const prevEntry = readingPositions[secUrl];
      readingPositions[secUrl] = {
        cleared: true,
        manual: false,
        page: 1,
        totalPages: Math.max(1, Number(prevEntry?.totalPages) || 1),
        ratio: 0,
        pageYRatio: null,
        lineNumber: null,
        totalPageLines: null,
        linePreview: "",
        ts: nowTs,
      };
    }
  }

  if (readingPositionPatch && readingPositionPatch.sectionUrl) {
    const {
      sectionUrl,
      page,
      totalPages,
      ratio,
      cleared = false,
      manual = false,
      pageYRatio = null,
      lineNumber = null,
      totalPageLines = null,
      linePreview = "",
      forceOverwriteManual = false,
    } = readingPositionPatch;

    const prevPos = readingPositions[sectionUrl];
    const hasActiveManual = Boolean(prevPos && !prevPos.cleared && prevPos.manual);

    // Si existe un punto exacto marcado manualmente, el scroll automático normal NO lo sobrescribe a menos que se mueva o se borre expresamente
    if (hasActiveManual && !manual && !cleared && !forceOverwriteManual) {
      // mantener intacto prevPos
    } else {
      const safeTotal = Math.max(1, Number(totalPages) || Number(prevPos?.totalPages) || 1);
      const safePage = Math.max(1, Math.min(safeTotal, Number(page) || 1));
      const safeRatio = Math.max(0, Math.min(1, Number(ratio) || 0));
      const shouldClear = Boolean(cleared) || (!manual && safePage <= 1 && safeRatio < 0.04);

      if (shouldClear) {
        // Guardar registro explícito con `cleared: true` y `ts: nowTs` para que la sincronización en la nube respete el retroceso o borrado
        readingPositions[sectionUrl] = {
          cleared: true,
          manual: false,
          page: 1,
          totalPages: safeTotal,
          ratio: 0,
          pageYRatio: null,
          lineNumber: null,
          totalPageLines: null,
          linePreview: "",
          ts: nowTs,
        };
      } else {
        readingPositions[sectionUrl] = {
          cleared: false,
          manual: Boolean(manual),
          page: safePage,
          totalPages: safeTotal,
          ratio: safeRatio,
          pageYRatio:
            manual && pageYRatio !== null && pageYRatio !== undefined
              ? Math.max(0, Math.min(1, Number(pageYRatio) || 0))
              : null,
          lineNumber: manual && Number(lineNumber) > 0 ? Math.round(Number(lineNumber)) : null,
          totalPageLines: manual && Number(totalPageLines) > 0 ? Math.round(Number(totalPageLines)) : null,
          linePreview: manual && linePreview ? String(linePreview).slice(0, 70) : "",
          ts: nowTs,
        };
      }
    }
  }

  tx.objectStore("progress").put({
    url: gameUrl,
    completedSections: nextSections,
    completedTrophies: nextTrophies,
    prePlatinumTrophies: nextPrePlatinum,
    sectionMarks,
    trophyMarks,
    readingPositions,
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

// ------------------------------------------------------------ Caché Local Persistente de Trofeos PlayStation
export async function getCachedTrophies(gameUrl, fallbackGameMeta = null) {
  if (!gameUrl) return null;
  const db = await openDb();
  const tx = db.transaction(["trophies", "games"], "readonly");
  const direct = await reqPromise(tx.objectStore("trophies").get(gameUrl));
  if (direct?.data?.trophies?.length) return direct;

  if (!fallbackGameMeta) return direct || null;

  const candNorms = new Set(
    [
      fallbackGameMeta.title,
      fallbackGameMeta.original_title,
      fallbackGameMeta.custom_title,
      fallbackGameMeta.english_title,
      fallbackGameMeta.name,
      fallbackGameMeta.slug,
    ]
      .map((s) => normTrKeyDb(s || ""))
      .filter((s) => s.length >= 3),
  );
  if (candNorms.size === 0) return direct || null;

  const [allTrophies, allGames] = await Promise.all([
    reqPromise(tx.objectStore("trophies").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
  ]);

  const gameByUrl = new Map((allGames || []).filter((g) => g?.url).map((g) => [g.url, g]));
  let bestMatch = null;
  let bestRank = -1;

  for (const tr of allTrophies || []) {
    if (!tr?.url || !tr?.data?.trophies?.length) continue;
    const g = gameByUrl.get(tr.url);
    const trNorms = [
      tr.data?.psnEnglishTitle,
      g?.title,
      g?.original_title,
      g?.custom_title,
      g?.english_title,
      g?.slug,
    ]
      .map((s) => normTrKeyDb(s || ""))
      .filter((s) => s.length >= 3);

    const isSameGame = trNorms.some((tn) => candNorms.has(tn));
    if (!isSameGame) continue;

    const lockedIconsCount = tr.data.trophies.filter((t) => Boolean(t?.iconLocked)).length;
    const rank =
      (tr.data.manual_override ? 10000 : 0) +
      lockedIconsCount * 100 +
      tr.data.trophies.length;
    if (rank > bestRank) {
      bestRank = rank;
      bestMatch = tr;
    }
  }

  if (bestMatch) {
    // Espejar también bajo la URL actual para que en próximas lecturas sea directo en O(1)
    try {
      const wtx = db.transaction("trophies", "readwrite");
      wtx.objectStore("trophies").put({
        ...bestMatch,
        url: gameUrl,
      });
      await txDone(wtx);
    } catch {
      // ignore
    }
    return { ...bestMatch, url: gameUrl };
  }

  return direct || null;
}

function normTrKeyDb(s = "") {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export async function saveCachedTrophies(
  gameUrl,
  data,
  { explicitManualTrophyId = null, allowPreviewBulkOverride = false, replaceAllExisting = false } = {},
) {
  const db = await openDb();
  const tx = db.transaction("trophies", "readwrite");
  const store = tx.objectStore("trophies");

  if (!data) {
    markTombstone("trophies", gameUrl);
    store.delete(gameUrl);
  } else {
    clearTombstone("trophies", gameUrl);
    const prevRec = await reqPromise(store.get(gameUrl));
    let safeData = data;

    if (!replaceAllExisting && !allowPreviewBulkOverride && Array.isArray(prevRec?.data?.trophies) && Array.isArray(data?.trophies)) {
      const lockedByIdOrName = new Map();
      for (const pt of prevRec.data.trophies) {
        if ((pt?.iconLocked && pt?.iconUrl) || (pt?.nameLocked && pt?.name) || pt?.tagsLocked) {
          if (pt.id) lockedByIdOrName.set(`id:${pt.id}`, pt);
          const nk = normTrKeyDb(pt.name);
          if (nk) lockedByIdOrName.set(`nm:${nk}`, pt);
        }
      }

      if (lockedByIdOrName.size > 0) {
        const mergedTrophies = data.trophies.map((nt) => {
          if (explicitManualTrophyId && nt?.id === explicitManualTrophyId) {
            return nt;
          }
          const prevLocked =
            (nt?.id && lockedByIdOrName.get(`id:${nt.id}`)) ||
            lockedByIdOrName.get(`nm:${normTrKeyDb(nt?.name)}`);
          if (prevLocked) {
            return {
              ...nt,
              ...(prevLocked.nameLocked && prevLocked.name
                ? { name: prevLocked.name, nameLocked: true }
                : {}),
              ...(prevLocked.tagsLocked && Array.isArray(prevLocked.tags)
                ? { tags: prevLocked.tags, tagsLocked: true }
                : {}),
              ...(prevLocked.iconLocked && prevLocked.iconUrl
                ? {
                    iconUrl: prevLocked.iconUrl,
                    iconSourceUrl: prevLocked.iconSourceUrl || null,
                    iconLocked: true,
                    iconUpdatedTs: prevLocked.iconUpdatedTs || prevRec.cached_ts || Date.now(),
                  }
                : {}),
            };
          }
          return nt;
        });

        safeData = {
          ...data,
          trophies: mergedTrophies,
          iconsResolved: mergedTrophies.length > 0 && mergedTrophies.every((t) => Boolean(t.iconUrl)),
        };
      }
    }

    // Preservar las banderas de protección JSON previas salvo cuando el usuario ordenó reemplazar/eliminar todos los trofeos previos de la App
    if (!replaceAllExisting && prevRec?.data && safeData && typeof safeData === "object") {
      const prevWasJson = Boolean(prevRec.data.manual_override);
      const prevProtSpecs = prevRec.data.json_protected_specs;
      const prevProtByTrId = new Map();
      for (const pt of prevRec.data.trophies || []) {
        if (pt?.jsonProtectedFields) {
          if (pt.id) prevProtByTrId.set(`id:${pt.id}`, pt.jsonProtectedFields);
          const nk = normTrKeyDb(pt.name);
          if (nk) prevProtByTrId.set(`nm:${nk}`, pt.jsonProtectedFields);
        }
      }

      if (prevWasJson || prevProtSpecs || prevProtByTrId.size > 0) {
        const nextTrList = Array.isArray(safeData.trophies)
          ? safeData.trophies.map((nt) => {
              const oldProt =
                (nt?.id && prevProtByTrId.get(`id:${nt.id}`)) ||
                prevProtByTrId.get(`nm:${normTrKeyDb(nt?.name)}`);
              if (!oldProt && !nt?.jsonProtectedFields) return nt;
              return {
                ...nt,
                jsonProtectedFields: { ...(oldProt || {}), ...(nt?.jsonProtectedFields || {}) },
              };
            })
          : safeData.trophies;

        safeData = {
          ...safeData,
          ...(prevWasJson ? { manual_override: true } : {}),
          ...(prevProtSpecs || safeData.json_protected_specs
            ? {
                json_protected_specs: {
                  ...(prevProtSpecs || {}),
                  ...(safeData.json_protected_specs || {}),
                },
              }
            : {}),
          trophies: nextTrList,
        };
      }
    }

    const nowTs = Date.now();
    store.put({
      url: gameUrl,
      data: safeData,
      cached_at: new Date(nowTs).toISOString(),
      cached_ts: nowTs,
    });
  }
  await txDone(tx);
}

// ------------------------------------------------------------ Estadísticas y Limpieza Inteligente de Memoria IndexedDB
export async function getStorageStats() {
  const db = await openDb();
  const tx = db.transaction(
    ["guides_index", "games", "pdfs", "playing", "favorites", "recent_games", "trophies", "section_texts", "meta"],
    "readonly",
  );

  const [guidesCount, allGames, allPdfs, allPlaying, allFavs, recentCount, trophiesCount, textsCount, indexMeta, expMeta] =
    await Promise.all([
      reqPromise(tx.objectStore("guides_index").count()),
      reqPromise(tx.objectStore("games").getAll()),
      reqPromise(tx.objectStore("pdfs").getAll()),
      reqPromise(tx.objectStore("playing").getAll()),
      reqPromise(tx.objectStore("favorites").getAll()),
      reqPromise(tx.objectStore("recent_games").count()),
      reqPromise(tx.objectStore("trophies").count()),
      reqPromise(tx.objectStore("section_texts").count()),
      reqPromise(tx.objectStore("meta").get("guides_index")),
      reqPromise(tx.objectStore("meta").get("playing_expiry_map")),
    ]);

  const playingGameUrls = new Set((allPlaying || []).map((p) => p.url));
  const favGameUrls = new Set((allFavs || []).map((f) => f.url));
  const protectedGameUrls = new Set([...playingGameUrls, ...favGameUrls]);

  const playingSectionUrls = new Set();
  for (const g of allGames || []) {
    if (playingGameUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) playingSectionUrls.add(it.url);
        }
      }
    }
  }

  let playingPdfBytes = 0;
  let tempPdfBytes = 0;
  let playingPdfsCount = 0;
  let tempPdfsCount = 0;

  for (const p of allPdfs || []) {
    const size = p?.pdfBytes?.byteLength || 0;
    const isPlayingPdf = (p.gameUrl && playingGameUrls.has(p.gameUrl)) || playingSectionUrls.has(p.url);
    if (isPlayingPdf) {
      playingPdfBytes += size;
      playingPdfsCount += 1;
    } else {
      tempPdfBytes += size;
      tempPdfsCount += 1;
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

  const tempGamesCount = (allGames || []).filter((g) => !protectedGameUrls.has(g.url)).length;
  const gracePeriodGamesCount = Object.keys(expMeta?.map || {}).filter((u) => !playingGameUrls.has(u)).length;

  return {
    guidesCount,
    gamesCount: (allGames || []).length,
    nonFavGamesCount: tempGamesCount,
    playingCount: playingGameUrls.size,
    favoritesCount: favGameUrls.size,
    gracePeriodGamesCount,
    recentCount,
    pdfsCount: (allPdfs || []).length,
    favPdfsCount: playingPdfsCount,
    nonFavPdfsCount: tempPdfsCount,
    trophiesCount,
    textsCount,
    favPdfMb: Number((playingPdfBytes / (1024 * 1024)).toFixed(2)),
    nonFavPdfMb: Number((tempPdfBytes / (1024 * 1024)).toFixed(2)),
    totalPdfMb: Number(((playingPdfBytes + tempPdfBytes) / (1024 * 1024)).toFixed(2)),
    quotaUsageMb,
    quotaTotalMb,
    indexUpdatedAt: indexMeta?.updated_at || null,
    indexComplete: !!indexMeta?.complete,
  };
}

export async function cleanNonFavoriteCache() {
  // Propuesta 1: Limpieza agresiva ÚNICAMENTE sobre los binarios pesados PDF (y textos de capítulos) que NO estén en Jugando.
  // Los JSON ligeros de Fichas y Trofeos consultados por IA o web se conservan siempre sin caducidad.
  const db = await openDb();
  const tx = db.transaction(["playing", "games", "pdfs", "section_texts", "meta"], "readwrite");

  const playingList = (await reqPromise(tx.objectStore("playing").getAll())) || [];
  const playingUrls = new Set(playingList.map((p) => p.url));

  const allGames = (await reqPromise(tx.objectStore("games").getAll())) || [];
  const playingSectionUrls = new Set();

  for (const g of allGames) {
    if (playingUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) playingSectionUrls.add(it.url);
        }
      }
    }
  }

  const pdfStore = tx.objectStore("pdfs");
  const allPdfs = (await reqPromise(pdfStore.getAll())) || [];
  for (const p of allPdfs) {
    const keep = (p.gameUrl && playingUrls.has(p.gameUrl)) || playingSectionUrls.has(p.url);
    if (!keep) pdfStore.delete(p.url);
  }

  const textStore = tx.objectStore("section_texts");
  const allTexts = (await reqPromise(textStore.getAll())) || [];
  for (const t of allTexts) {
    const keep = (t.gameUrl && playingUrls.has(t.gameUrl)) || playingSectionUrls.has(t.url);
    if (!keep) textStore.delete(t.url);
  }

  tx.objectStore("meta").put({ id: "playing_expiry_map", map: {} });

  await txDone(tx);
}

export async function clearCacheStores({
  includeFavorites = false,
  clearIndex = false,
  preserveEssentialGameData = false,
} = {}) {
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

  const names = ["games", "pdfs", "section_texts", "trophies", "recent_games", "favorites", "playing", "progress"];
  if (clearIndex) names.push("guides_index", "meta");
  const tx = db.transaction(names, "readwrite");

  const [playKeys, favKeys, recKeys, allGames, trophyKeys, progKeys] = await Promise.all([
    reqPromise(tx.objectStore("playing").getAllKeys()),
    reqPromise(tx.objectStore("favorites").getAllKeys()),
    reqPromise(tx.objectStore("recent_games").getAllKeys()),
    reqPromise(tx.objectStore("games").getAll()),
    reqPromise(tx.objectStore("trophies").getAllKeys()),
    reqPromise(tx.objectStore("progress").getAllKeys()),
  ]);

  if (preserveEssentialGameData) {
    // Borrar Jugando, Favoritos, Recientes, Progreso, PDFs, portadas, capturas y vídeos,
    // PERO CONSERVAR INTACTOS: código/datos de HLTB, enlace/nota de Metacritic y TODOS los Trofeos (iconos, textos, DLCs)!
    const trophyUrlSet = new Set((trophyKeys || []).map(String));
    const deletedGameKeys = [];
    const nowTs = Date.now();
    const gStore = tx.objectStore("games");

    for (const g of allGames || []) {
      if (!g?.url) continue;
      const keepEssential = Boolean(
        trophyUrlSet.has(g.url) ||
          g.hltb_id ||
          g.hltb ||
          g.custom_hltb_query ||
          g.metacritic_link ||
          g.metacritic_score != null ||
          g.custom_metacritic_query,
      );
      if (keepEssential) {
        gStore.put({
          url: g.url,
          slug: g.slug || "",
          title: g.custom_title || g.title || g.name || "",
          original_title: g.original_title || g.title || "",
          english_title: g.english_title || null,
          platform: g.platform || null,
          developer: g.developer || null,
          publisher: g.publisher || null,
          release: g.release || null,
          voices_languages: g.voices_languages || null,
          text_languages: g.text_languages || null,
          is_catalog_only: Boolean(g.is_catalog_only),
          sections: g.sections || [],
          hltb_id: g.hltb_id || g.hltb?.hltbId || null,
          hltb: g.hltb || null,
          custom_hltb_query: g.custom_hltb_query || null,
          metacritic_link: g.metacritic_link || null,
          metacritic_score: g.metacritic_score ?? null,
          metacritic_title: g.metacritic_title || null,
          custom_metacritic_query: g.custom_metacritic_query || null,
          custom_trophies_query: g.custom_trophies_query || null,
          trophies_source: g.trophies_source || null,
          screenshots: [],
          youtube_embed: null,
          cover_art: null,
          custom_cover_art: null,
          ficha_locked: false,
          extras_loaded: false,
          updated_ts: nowTs,
        });
      } else {
        gStore.delete(g.url);
        deletedGameKeys.push(g.url);
      }
    }

    markManyTombstones(
      [
        ["playing", playKeys],
        ["favorites", favKeys],
        ["recents", recKeys],
        ["progress", progKeys],
        ["games", deletedGameKeys],
      ],
      { setWipeAll: false },
    );

    for (const storeName of ["pdfs", "section_texts", "recent_games", "favorites", "playing", "progress"]) {
      tx.objectStore(storeName).clear();
    }
    if (clearIndex) {
      tx.objectStore("guides_index").clear();
      tx.objectStore("meta").delete("guides_index");
    }
    await txDone(tx);
    return;
  }

  const gameKeys = (allGames || []).map((g) => g?.url).filter(Boolean);
  markManyTombstones(
    [
      ["playing", playKeys],
      ["favorites", favKeys],
      ["recents", recKeys],
      ["games", gameKeys],
      ["trophies", trophyKeys],
      ["progress", progKeys],
    ],
    { setWipeAll: true },
  );

  for (const n of names) {
    if (n === "meta") tx.objectStore("meta").delete("guides_index");
    else tx.objectStore(n).clear();
  }
  await txDone(tx);
}

// ------------------------------------------------------------ Exportación e Importación Completa para Bóveda Cifrada KV
export async function exportVaultDatabaseSnapshot() {
  const db = await openDb();
  const tx = db.transaction(["playing", "favorites", "recent_games", "progress", "games", "trophies"], "readonly");
  const [playingList, favorites, recents, progressList, allGames, allTrophies] = await Promise.all([
    reqPromise(tx.objectStore("playing").getAll()),
    reqPromise(tx.objectStore("favorites").getAll()),
    reqPromise(tx.objectStore("recent_games").getAll()),
    reqPromise(tx.objectStore("progress").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
    reqPromise(tx.objectStore("trophies").getAll()),
  ]);

  const playMap = {};
  for (const p of playingList || []) {
    if (p?.url) playMap[p.url] = p;
  }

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
    if (
      p?.url &&
      ((p.completedSections?.length || 0) > 0 ||
        (p.completedTrophies?.length || 0) > 0 ||
        p.sectionMarks ||
        p.trophyMarks)
    ) {
      progMap[p.url] = p;
    }
  }

  const relevantUrls = new Set([
    ...Object.keys(playMap),
    ...Object.keys(favMap),
    ...Object.keys(recMap),
    ...Object.keys(progMap),
  ]);

  const gamesMap = {};
  for (const g of allGames || []) {
    if (!g?.url) continue;
    const hasCustom = Boolean(
      g.ficha_locked ||
        g.manual_json_override ||
        g.hltb_id ||
        g.hltb ||
        g.metacritic_link ||
        g.custom_title ||
        g.custom_cover_art ||
        g.custom_metacritic_query ||
        g.custom_hltb_query ||
        g.custom_trophies_query,
    );
    if (relevantUrls.has(g.url) || hasCustom) {
      gamesMap[g.url] = g;
    }
  }

  const trophiesMap = {};
  const sortedTrophies = [...(allTrophies || [])]
    .filter((tr) => tr?.url && tr?.data?.trophies?.length)
    .sort((a, b) => (b.cached_ts || 0) - (a.cached_ts || 0));

  for (const tr of sortedTrophies) {
    trophiesMap[tr.url] = tr;
    if (!gamesMap[tr.url]) {
      const gMatch = (allGames || []).find((x) => x?.url === tr.url);
      if (gMatch) gamesMap[tr.url] = gMatch;
    }
  }

  return {
    playing: playMap,
    favorites: favMap,
    recents: recMap,
    progress: progMap,
    games: gamesMap,
    trophies: trophiesMap,
    tombstones: loadSyncTombstones(),
  };
}

export async function applyVaultDatabaseSnapshot(snapshot, { replaceAll = false } = {}) {
  if (!snapshot || typeof snapshot !== "object") return { missingPlayingGames: [] };

  saveSyncTombstones(snapshot.tombstones || { playing: {}, favorites: {}, recents: {} });

  const db = await openDb();
  const tx = db.transaction(
    ["playing", "favorites", "recent_games", "progress", "games", "trophies", "pdfs", "meta"],
    "readwrite",
  );

  const playStore = tx.objectStore("playing");
  const favStore = tx.objectStore("favorites");
  const recStore = tx.objectStore("recent_games");
  const progStore = tx.objectStore("progress");
  const gameStore = tx.objectStore("games");
  const trophyStore = tx.objectStore("trophies");
  const pdfStore = tx.objectStore("pdfs");
  const metaStore = tx.objectStore("meta");

  const expMeta = (await reqPromise(metaStore.get("playing_expiry_map"))) || { id: "playing_expiry_map", map: {} };
  const expMap = { ...(expMeta.map || {}) };

  if (replaceAll) {
    playStore.clear();
    favStore.clear();
    recStore.clear();
    progStore.clear();
    gameStore.clear();
    trophyStore.clear();
  } else {
    const wipeAllTs = Number(snapshot.tombstones?.wipeAllTs) || 0;
    const playTombs = snapshot.tombstones?.playing || {};
    const existingPlay = (await reqPromise(playStore.getAll())) || [];
    for (const ep of existingPlay) {
      const epTs = Number(ep.updated_ts) || (ep.updated_at ? Date.parse(ep.updated_at) : 0) || 1;
      const delTs = Math.max(wipeAllTs, Number(playTombs[ep.url]) || 0);
      if (!snapshot.playing?.[ep.url] && delTs >= epTs) {
        playStore.delete(ep.url);
        expMap[ep.url] = Date.now();
      }
    }

    const favTombs = snapshot.tombstones?.favorites || {};
    const existingFavs = (await reqPromise(favStore.getAll())) || [];
    for (const ef of existingFavs) {
      const efTs = Number(ef.updated_ts) || (ef.updated_at ? Date.parse(ef.updated_at) : 0) || 1;
      const delTs = Math.max(wipeAllTs, Number(favTombs[ef.url]) || 0);
      if (!snapshot.favorites?.[ef.url] && delTs >= efTs) {
        favStore.delete(ef.url);
      }
    }

    const recTombs = snapshot.tombstones?.recents || {};
    const existingRecs = (await reqPromise(recStore.getAll())) || [];
    for (const er of existingRecs) {
      const erTs = Number(er.visited_ts) || (er.visited_at ? Date.parse(er.visited_at) : 0) || 1;
      const delTs = Math.max(wipeAllTs, Number(recTombs[er.url]) || 0);
      if (!snapshot.recents?.[er.url] && delTs >= erTs) {
        recStore.delete(er.url);
      }
    }

    const gameTombs = snapshot.tombstones?.games || {};
    const existingGames = (await reqPromise(gameStore.getAll())) || [];
    for (const eg of existingGames) {
      const egTs = Number(eg.updated_ts) || (eg.cached_at ? Date.parse(eg.cached_at) : 0) || 1;
      const delTs = Math.max(wipeAllTs, Number(gameTombs[eg.url]) || 0);
      if (!snapshot.games?.[eg.url] && delTs >= egTs) {
        gameStore.delete(eg.url);
      }
    }

    const trophyTombs = snapshot.tombstones?.trophies || {};
    const existingTrophies = (await reqPromise(trophyStore.getAll())) || [];
    for (const et of existingTrophies) {
      const etTs = Number(et.cached_ts) || (et.cached_at ? Date.parse(et.cached_at) : 0) || 1;
      const delTs = Math.max(wipeAllTs, Number(trophyTombs[et.url]) || 0);
      if (!snapshot.trophies?.[et.url] && delTs >= etTs) {
        trophyStore.delete(et.url);
      }
    }

    const progTombs = snapshot.tombstones?.progress || {};
    const existingProg = (await reqPromise(progStore.getAll())) || [];
    for (const epr of existingProg) {
      const eprTs = Number(epr.updated_ts) || (epr.updated_at ? Date.parse(epr.updated_at) : 0) || 1;
      const delTs = Math.max(wipeAllTs, Number(progTombs[epr.url]) || 0);
      if (!snapshot.progress?.[epr.url] && delTs >= eprTs) {
        progStore.delete(epr.url);
      }
    }
  }

  for (const g of Object.values(snapshot.games || {})) {
    if (g?.url) gameStore.put(g);
  }

  const allTrophyKeys = new Set(((await reqPromise(trophyStore.getAllKeys())) || []).map(String));
  for (const tr of Object.values(snapshot.trophies || {})) {
    if (tr?.url && tr?.data) {
      trophyStore.put(tr);
      allTrophyKeys.add(tr.url);
    }
  }

  for (const p of Object.values(snapshot.progress || {})) {
    if (p?.url) progStore.put(p);
  }

  const sortedRecents = Object.values(snapshot.recents || {})
    .filter((r) => r?.url)
    .sort((a, b) => (b.visited_at || "").localeCompare(a.visited_at || ""))
    .slice(0, 20);
  for (const r of sortedRecents) {
    recStore.put(r);
  }

  for (const fav of Object.values(snapshot.favorites || {})) {
    if (!fav?.url) continue;
    favStore.put({
      ...fav,
      offline_ready: false,
    });
  }

  const allPdfKeys = new Set(((await reqPromise(pdfStore.getAllKeys())) || []).map(String));
  const missingPlayingGames = [];

  for (const play of Object.values(snapshot.playing || {})) {
    if (!play?.url) continue;
    delete expMap[play.url];
    const gameObj = snapshot.games?.[play.url] || (await reqPromise(gameStore.get(play.url)));
    let totalSec = play.total_sections || 0;
    let localCachedCount = 0;
    const hasLocalTrophies = allTrophyKeys.has(play.url);

    if (gameObj?.sections?.length) {
      const textItems = gameObj.sections
        .flatMap((grp) => grp.items || [])
        .filter((it) => it.kind !== "video" && it.kind !== "external_web");
      totalSec = textItems.length;
      localCachedCount = textItems.filter((it) => allPdfKeys.has(it.url)).length;
    }

    const pdfsComplete = totalSec === 0 || localCachedCount >= totalSec;
    if (gameObj && (!pdfsComplete || !hasLocalTrophies)) {
      missingPlayingGames.push(gameObj);
    }

    playStore.put({
      ...play,
      total_sections: totalSec,
      cached_pdfs: localCachedCount,
      trophies_cached: hasLocalTrophies,
      offline_ready: pdfsComplete,
    });
  }

  metaStore.put({ id: "playing_expiry_map", map: expMap });

  await txDone(tx);
  return { missingPlayingGames };
}


// ------------------------------------------------------------ Limpieza Granular por Categorías (Trofeos, Guías PDF, Carátulas/Fichas, Recientes)
export async function clearSelectiveCache({
  clearTrophies = false,
  clearGuidesPdfs = false,
  clearCoversAndFichas = false,
  clearRecents = false,
  protectPlayingAndFavorites = true,
} = {}) {
  const db = await openDb();
  const tx = db.transaction(
    ["playing", "favorites", "games", "pdfs", "section_texts", "trophies", "recent_games", "meta"],
    "readwrite",
  );

  const playingList = (await reqPromise(tx.objectStore("playing").getAll())) || [];
  const favsList = (await reqPromise(tx.objectStore("favorites").getAll())) || [];
  const playingUrls = new Set(playingList.map((p) => p.url));
  const favUrls = new Set(favsList.map((f) => f.url));
  const protectedUrls = protectPlayingAndFavorites
    ? new Set([...playingUrls, ...favUrls])
    : new Set(playingUrls); // Los activos en Jugando siempre conservan su integridad salvo reset de fábrica

  const allGames = (await reqPromise(tx.objectStore("games").getAll())) || [];
  const playingSectionUrls = new Set();
  for (const g of allGames) {
    if (playingUrls.has(g.url)) {
      for (const grp of g.sections || []) {
        for (const it of grp.items || []) {
          if (it.url) playingSectionUrls.add(it.url);
        }
      }
    }
  }

  let removedCount = 0;
  const delTrophyUrls = [];
  const delGameUrls = [];
  const delRecentUrls = [];

  if (clearTrophies) {
    const trStore = tx.objectStore("trophies");
    const allTr = (await reqPromise(trStore.getAll())) || [];
    for (const tr of allTr) {
      if (protectPlayingAndFavorites && playingUrls.has(tr.url)) continue;
      trStore.delete(tr.url);
      delTrophyUrls.push(tr.url);
      removedCount += 1;
    }
  }

  if (clearGuidesPdfs) {
    const pdfStore = tx.objectStore("pdfs");
    const allPdfs = (await reqPromise(pdfStore.getAll())) || [];
    for (const p of allPdfs) {
      const inPlaying = (p.gameUrl && playingUrls.has(p.gameUrl)) || playingSectionUrls.has(p.url);
      if (protectPlayingAndFavorites && inPlaying) continue;
      pdfStore.delete(p.url);
      removedCount += 1;
    }

    const txtStore = tx.objectStore("section_texts");
    const allTxts = (await reqPromise(txtStore.getAll())) || [];
    for (const t of allTxts) {
      const inPlaying = (t.gameUrl && playingUrls.has(t.gameUrl)) || playingSectionUrls.has(t.url);
      if (protectPlayingAndFavorites && inPlaying) continue;
      txtStore.delete(t.url);
    }

    tx.objectStore("meta").put({ id: "playing_expiry_map", map: {} });
  }

  if (clearCoversAndFichas) {
    const gStore = tx.objectStore("games");
    for (const g of allGames) {
      if (protectedUrls.has(g.url)) {
        continue;
      }
      const hasEssentialRefs = Boolean(
        g.hltb_id || g.hltb || g.custom_hltb_query || g.metacritic_link || g.custom_metacritic_query,
      );
      if (hasEssentialRefs) {
        gStore.put({
          url: g.url,
          slug: g.slug || "",
          title: g.title || g.name || "",
          original_title: g.original_title || g.title || "",
          english_title: g.english_title || null,
          platform: g.platform || null,
          is_catalog_only: Boolean(g.is_catalog_only),
          hltb_id: g.hltb_id || g.hltb?.hltbId || null,
          hltb: g.hltb || null,
          custom_hltb_query: g.custom_hltb_query || null,
          metacritic_link: g.metacritic_link || null,
          metacritic_score: g.metacritic_score ?? null,
          metacritic_title: g.metacritic_title || null,
          custom_metacritic_query: g.custom_metacritic_query || null,
          screenshots: [],
          youtube_embed: null,
          cover_art: null,
          custom_cover_art: null,
          extras_loaded: false,
          updated_ts: Date.now(),
        });
        removedCount += 1;
      } else {
        gStore.delete(g.url);
        delGameUrls.push(g.url);
        removedCount += 1;
      }
    }
  }

  if (clearRecents) {
    const recStore = tx.objectStore("recent_games");
    const allRecs = (await reqPromise(recStore.getAll())) || [];
    for (const r of allRecs) {
      recStore.delete(r.url);
      delRecentUrls.push(r.url);
      removedCount += 1;
    }
  }

  if (delTrophyUrls.length || delGameUrls.length || delRecentUrls.length) {
    markManyTombstones([
      ["trophies", delTrophyUrls],
      ["games", delGameUrls],
      ["recents", delRecentUrls],
    ]);
  }

  await txDone(tx);
  return removedCount;
}

// ------------------------------------------------------------ Exportación e Importación JSON de Backup Local Completo
export async function buildFullAppBackupJson({ includeLocalKeys = false } = {}) {
  const db = await openDb();
  const tx = db.transaction(["playing", "favorites", "recent_games", "progress", "games", "trophies"], "readonly");
  const [playing, favorites, recents, progress, allGames, trophies] = await Promise.all([
    reqPromise(tx.objectStore("playing").getAll()),
    reqPromise(tx.objectStore("favorites").getAll()),
    reqPromise(tx.objectStore("recent_games").getAll()),
    reqPromise(tx.objectStore("progress").getAll()),
    reqPromise(tx.objectStore("games").getAll()),
    reqPromise(tx.objectStore("trophies").getAll()),
  ]);

  const relevantUrls = new Set([
    ...(playing || []).map((x) => x.url),
    ...(favorites || []).map((x) => x.url),
    ...(recents || []).map((x) => x.url),
    ...(progress || []).map((x) => x.url),
    ...(trophies || []).map((x) => x.url),
  ]);

  const gamesToSave = (allGames || []).filter((g) => {
    if (!g?.url) return false;
    const hasCustom = Boolean(
      g.ficha_locked || g.custom_title || g.custom_cover_art || g.custom_metacritic_query || g.custom_hltb_query || g.custom_trophies_query,
    );
    return relevantUrls.has(g.url) || hasCustom;
  });

  const payload = {
    app: "guias-downloader",
    backupVersion: 1,
    exportedAt: new Date().toISOString(),
    settings: {
      infoRetentionDays: getInfoRetentionDays(),
      collapsePlaying: localStorage.getItem("guias_collapse_playing_section") === "1",
      collapseFavorites: localStorage.getItem("guias_collapse_favorites_section") === "1",
      workerProxyUrl: localStorage.getItem("guias_custom_cors_proxy") || "",
    },
    data: {
      playing: playing || [],
      favorites: favorites || [],
      recents: recents || [],
      progress: progress || [],
      games: gamesToSave,
      trophies: trophies || [],
      tombstones: loadSyncTombstones(),
    },
  };

  if (includeLocalKeys) {
    payload.localKeys = {
      geminiApiKey: localStorage.getItem("guias_gemini_ai_studio_api_key") || "",
      groqApiKey: localStorage.getItem("guias_groq_api_key") || "",
      mistralApiKey: localStorage.getItem("guias_mistral_api_key") || "",
      nvidiaApiKey: localStorage.getItem("guias_nvidia_api_key") || "",
      preferredAiProvider: localStorage.getItem("guias_preferred_ai_provider") || "auto",
      steamGridDbApiKey: localStorage.getItem("guias_steamgriddb_api_key") || "",
    };
  }

  return payload;
}

export async function restoreFullAppBackupJson(parsedJson, { replaceExisting = false } = {}) {
  if (!parsedJson || typeof parsedJson !== "object" || parsedJson.app !== "guias-downloader" || !parsedJson.data) {
    throw new Error("El archivo seleccionado no es un JSON de backup válido de Guías Downloader.");
  }

  if (parsedJson.settings) {
    if (typeof parsedJson.settings.infoRetentionDays === "number") {
      setInfoRetentionDays(parsedJson.settings.infoRetentionDays);
    }
    if (typeof parsedJson.settings.collapsePlaying === "boolean") {
      localStorage.setItem("guias_collapse_playing_section", parsedJson.settings.collapsePlaying ? "1" : "0");
    }
    if (typeof parsedJson.settings.collapseFavorites === "boolean") {
      localStorage.setItem("guias_collapse_favorites_section", parsedJson.settings.collapseFavorites ? "1" : "0");
    }
    if (parsedJson.settings.workerProxyUrl && !localStorage.getItem("guias_custom_cors_proxy")) {
      localStorage.setItem("guias_custom_cors_proxy", parsedJson.settings.workerProxyUrl);
    }
  }

  if (parsedJson.localKeys) {
    if (parsedJson.localKeys.geminiApiKey && !localStorage.getItem("guias_gemini_ai_studio_api_key")) {
      localStorage.setItem("guias_gemini_ai_studio_api_key", parsedJson.localKeys.geminiApiKey);
    }
    if (parsedJson.localKeys.groqApiKey && !localStorage.getItem("guias_groq_api_key")) {
      localStorage.setItem("guias_groq_api_key", parsedJson.localKeys.groqApiKey);
    }
    if (parsedJson.localKeys.mistralApiKey && !localStorage.getItem("guias_mistral_api_key")) {
      localStorage.setItem("guias_mistral_api_key", parsedJson.localKeys.mistralApiKey);
    }
    if (parsedJson.localKeys.nvidiaApiKey && !localStorage.getItem("guias_nvidia_api_key")) {
      localStorage.setItem("guias_nvidia_api_key", parsedJson.localKeys.nvidiaApiKey);
    }
    if (parsedJson.localKeys.preferredAiProvider) {
      localStorage.setItem("guias_preferred_ai_provider", parsedJson.localKeys.preferredAiProvider);
    }
    if (parsedJson.localKeys.steamGridDbApiKey && !localStorage.getItem("guias_steamgriddb_api_key")) {
      localStorage.setItem("guias_steamgriddb_api_key", parsedJson.localKeys.steamGridDbApiKey);
    }
  }

  // Convertir los arrays del backup al formato snapshot de applyVaultDatabaseSnapshot
  const toMap = (arr) => {
    const m = {};
    for (const item of Array.isArray(arr) ? arr : []) {
      if (item?.url) m[item.url] = item;
    }
    return m;
  };

  const snap = {
    playing: toMap(parsedJson.data.playing),
    favorites: toMap(parsedJson.data.favorites),
    recents: toMap(parsedJson.data.recents),
    progress: toMap(parsedJson.data.progress),
    games: toMap(parsedJson.data.games),
    trophies: toMap(parsedJson.data.trophies),
    tombstones: parsedJson.data.tombstones || loadSyncTombstones(),
  };

  const { missingPlayingGames } = await applyVaultDatabaseSnapshot(snap, { replaceAll: replaceExisting });
  return {
    playingCount: Object.keys(snap.playing).length,
    favoritesCount: Object.keys(snap.favorites).length,
    trophiesCount: Object.keys(snap.trophies).length,
    progressCount: Object.keys(snap.progress).length,
    missingPlayingGames,
  };
}


// ------------------------------------------------------------ Gestor Individual de Fichas Almacenadas (Eliminar partes o ficha completa)
export async function getAllStoredGamesList() {
  const db = await openDb();
  const tx = db.transaction(
    ["games", "playing", "favorites", "recent_games", "trophies", "progress", "pdfs"],
    "readonly",
  );
  const [games, playing, favorites, recents, trophies, progress, pdfs] = await Promise.all([
    reqPromise(tx.objectStore("games").getAll()),
    reqPromise(tx.objectStore("playing").getAll()),
    reqPromise(tx.objectStore("favorites").getAll()),
    reqPromise(tx.objectStore("recent_games").getAll()),
    reqPromise(tx.objectStore("trophies").getAll()),
    reqPromise(tx.objectStore("progress").getAll()),
    reqPromise(tx.objectStore("pdfs").getAll()),
  ]);

  const byUrl = new Map();
  const ensure = (url, fallbackTitle = "") => {
    if (!url) return null;
    if (!byUrl.has(url)) {
      byUrl.set(url, {
        url,
        title: fallbackTitle || url,
        inPlaying: false,
        inFavorites: false,
        inRecents: false,
        hasScreenshots: false,
        screenshotsCount: 0,
        hasCustomCover: false,
        hasVideo: false,
        hasTrophies: false,
        trophiesCount: 0,
        hasPdfs: false,
        pdfsCount: 0,
        hasProgress: false,
      });
    }
    const item = byUrl.get(url);
    if (fallbackTitle && (!item.title || item.title === url)) item.title = fallbackTitle;
    return item;
  };

  const sectionUrlToGameUrl = new Map();
  for (const g of games || []) {
    const rec = ensure(g.url, g.title || g.name);
    if (!rec) continue;
    rec.screenshotsCount = Array.isArray(g.screenshots) ? g.screenshots.length : 0;
    rec.hasScreenshots = rec.screenshotsCount > 0;
    rec.hasCustomCover = Boolean(g.custom_cover_art);
    rec.hasVideo = Boolean(g.youtube_embed);
    for (const grp of g.sections || []) {
      for (const it of grp.items || []) {
        if (it?.url) sectionUrlToGameUrl.set(it.url, g.url);
      }
    }
  }

  for (const p of playing || []) {
    const rec = ensure(p.url, p.name);
    if (rec) rec.inPlaying = true;
  }
  for (const f of favorites || []) {
    const rec = ensure(f.url, f.name);
    if (rec) rec.inFavorites = true;
  }
  for (const r of recents || []) {
    const rec = ensure(r.url, r.name);
    if (rec) rec.inRecents = true;
  }
  for (const tr of trophies || []) {
    const rec = ensure(tr.url);
    if (rec && tr.data?.trophies?.length) {
      rec.hasTrophies = true;
      rec.trophiesCount = tr.data.trophies.length;
    }
  }
  for (const pr of progress || []) {
    const hasAny = (pr.completedSections?.length || 0) > 0 || (pr.completedTrophies?.length || 0) > 0;
    if (hasAny) {
      const rec = ensure(pr.url);
      if (rec) rec.hasProgress = true;
    }
  }
  for (const pdf of pdfs || []) {
    const gUrl = pdf.gameUrl || sectionUrlToGameUrl.get(pdf.url);
    if (gUrl && byUrl.has(gUrl)) {
      const rec = byUrl.get(gUrl);
      rec.pdfsCount += 1;
      rec.hasPdfs = true;
    }
  }

  return Array.from(byUrl.values()).sort((a, b) =>
    (a.title || "").localeCompare(b.title || "", "es", { sensitivity: "base" }),
  );
}

export async function deleteSpecificGameData(
  gameUrl,
  {
    clearImages = false,
    clearVideo = false,
    clearTrophies = false,
    clearPdfs = false,
    clearProgress = false,
    deleteAll = false,
  } = {},
) {
  if (!gameUrl) return;
  const db = await openDb();
  const tx = db.transaction(
    ["games", "playing", "favorites", "recent_games", "trophies", "progress", "pdfs", "section_texts", "meta"],
    "readwrite",
  );

  const gameStore = tx.objectStore("games");
  const gameObj = await reqPromise(gameStore.get(gameUrl));
  const sectionUrls = new Set();
  for (const grp of gameObj?.sections || []) {
    for (const it of grp.items || []) {
      if (it?.url) sectionUrls.add(it.url);
    }
  }

  if (deleteAll || clearPdfs) {
    const pdfStore = tx.objectStore("pdfs");
    const allPdfs = (await reqPromise(pdfStore.getAll())) || [];
    for (const p of allPdfs) {
      if (p.gameUrl === gameUrl || sectionUrls.has(p.url)) {
        pdfStore.delete(p.url);
      }
    }
    const txtStore = tx.objectStore("section_texts");
    const allTxts = (await reqPromise(txtStore.getAll())) || [];
    for (const t of allTxts) {
      if (t.gameUrl === gameUrl || sectionUrls.has(t.url)) {
        txtStore.delete(t.url);
      }
    }
  }

  if (deleteAll || clearTrophies) {
    tx.objectStore("trophies").delete(gameUrl);
    markTombstone("trophies", gameUrl);
  }

  if (deleteAll || clearProgress) {
    tx.objectStore("progress").delete(gameUrl);
    markTombstone("progress", gameUrl);
  }

  if (deleteAll) {
    gameStore.delete(gameUrl);
    tx.objectStore("playing").delete(gameUrl);
    tx.objectStore("favorites").delete(gameUrl);
    tx.objectStore("recent_games").delete(gameUrl);
    markTombstone("games", gameUrl);
    markTombstone("playing", gameUrl);
    markTombstone("favorites", gameUrl);
    markTombstone("recents", gameUrl);

    const expMeta = (await reqPromise(tx.objectStore("meta").get("playing_expiry_map"))) || { id: "playing_expiry_map", map: {} };
    if (expMeta.map?.[gameUrl]) {
      delete expMeta.map[gameUrl];
      tx.objectStore("meta").put(expMeta);
    }
  } else if (gameObj) {
    const nextGame = { ...gameObj };
    if (clearImages) {
      nextGame.screenshots = [];
      nextGame.custom_cover_art = null;
      nextGame.cover_art = null;
      nextGame.extras_loaded = false;
      nextGame.extras_version = 0;
    }
    if (clearVideo) {
      nextGame.youtube_embed = null;
      nextGame.extras_loaded = false;
      nextGame.extras_version = 0;
    }
    nextGame.updated_ts = Date.now();
    gameStore.put(nextGame);

    // Actualizar contadores en Jugando si se borraron sus PDFs o Trofeos
    const playStore = tx.objectStore("playing");
    const playRec = await reqPromise(playStore.get(gameUrl));
    if (playRec) {
      playStore.put({
        ...playRec,
        ...(clearPdfs ? { cached_pdfs: 0, offline_ready: (playRec.total_sections || 0) === 0 } : {}),
        ...(clearTrophies ? { trophies_cached: false } : {}),
        ...(clearImages ? { cover: gameObj.cover || gameObj.banner || null } : {}),
      });
    }
  }

  await txDone(tx);
}
