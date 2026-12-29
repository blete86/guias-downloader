/**
 * Motor Criptográfico Zero-Knowledge (Web Crypto API: PBKDF2-SHA256 + AES-256-GCM)
 * y Sincronización Bidireccional Inteligente PC ↔ Móvil sobre Cloudflare Worker + KV.
 *
 * Doble Cerradura:
 *  - Cerradura 1 (Borde Cloudflare): Cabecera X-Sync-Token validada en tiempo constante contra SYNC_SECRET.
 *  - Cerradura 2 (Cliente Local): PBKDF2-SHA256 (250.000 iteraciones) + AES-256-GCM con salt (16B) e IV (12B) aleatorios.
 *    Tu Contraseña Maestra jamás viaja por la red y Cloudflare KV solo almacena texto cifrado indescifrable.
 */
import { applyVaultDatabaseSnapshot, exportVaultDatabaseSnapshot } from "./db";
import { getCustomProxy } from "./http";
import { getSteamGridDbApiKey, setSteamGridDbApiKey } from "./steamGridDb";
import {
  loadApiKeyTimestamps,
  loadLearnedIconBrain,
  mergeLearnedIconBrains,
  saveApiKeyTimestamps,
  saveLearnedIconBrain,
} from "./appLogger";
import {
  getGeminiApiKey,
  getGroqApiKey,
  getMistralApiKey,
  getNvidiaApiKey,
  getPreferredAiProvider,
  setGeminiApiKey,
  setGroqApiKey,
  setMistralApiKey,
  setNvidiaApiKey,
  setPreferredAiProvider,
} from "./geminiAi";
import { pinGameToPlaying } from "./api";
import { queryClient } from "./queryClient";

const PBKDF2_ITERATIONS = 250000;

const SYNC_KEYS = {
  TOKEN: "guias_cloud_sync_token",
  PASS: "guias_cloud_master_pass",
  REMEMBER: "guias_cloud_remember_pass",
  INC_APIS: "guias_cloud_include_apis",
  LAST_SYNC: "guias_cloud_last_sync_iso",
};

let sessionMasterPass = "";
let syncingNow = false;
const syncListeners = new Set();

export function onCloudSyncStateChange(fn) {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

function emitSyncState(extra = {}) {
  const st = { ...getCloudSyncStatus(), ...extra };
  for (const fn of syncListeners) {
    try {
      fn(st);
    } catch {
      // ignore
    }
  }
}

export function getCleanWorkerBaseUrl(rawInput) {
  const raw = (rawInput ?? getCustomProxy() ?? "").trim();
  if (!raw) return "";
  let clean = raw
    .replace(/\{url\}/gi, "")
    .replace(/[?&]url=$/i, "")
    .replace(/\?$/, "")
    .replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  try {
    const u = new URL(clean);
    u.searchParams.delete("url");
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return clean;
  }
}

export function loadCloudCredentials() {
  try {
    const rememberRaw = localStorage.getItem(SYNC_KEYS.REMEMBER);
    const rememberMaster = rememberRaw === null ? true : rememberRaw === "1";
    const incRaw = localStorage.getItem(SYNC_KEYS.INC_APIS);
    const includeApis = incRaw === null ? true : incRaw === "1";
    const syncToken = (localStorage.getItem(SYNC_KEYS.TOKEN) || "").trim();
    const storedPass = rememberMaster ? (localStorage.getItem(SYNC_KEYS.PASS) || "") : "";
    const masterPass = sessionMasterPass || storedPass;
    const lastSyncIso = localStorage.getItem(SYNC_KEYS.LAST_SYNC) || "";

    return {
      workerBaseUrl: getCleanWorkerBaseUrl(),
      syncToken,
      masterPass,
      rememberMaster,
      includeApis,
      lastSyncIso,
    };
  } catch {
    return {
      workerBaseUrl: getCleanWorkerBaseUrl(),
      syncToken: "",
      masterPass: sessionMasterPass || "",
      rememberMaster: true,
      includeApis: true,
      lastSyncIso: "",
    };
  }
}

export function saveCloudCredentials({ syncToken, masterPass, rememberMaster = true, includeApis = true }) {
  try {
    const cleanToken = (syncToken || "").trim();
    if (cleanToken) localStorage.setItem(SYNC_KEYS.TOKEN, cleanToken);
    else localStorage.removeItem(SYNC_KEYS.TOKEN);

    localStorage.setItem(SYNC_KEYS.REMEMBER, rememberMaster ? "1" : "0");
    localStorage.setItem(SYNC_KEYS.INC_APIS, includeApis ? "1" : "0");

    const cleanPass = (masterPass || "").trim();
    sessionMasterPass = cleanPass;
    if (rememberMaster && cleanPass) {
      localStorage.setItem(SYNC_KEYS.PASS, cleanPass);
    } else {
      localStorage.removeItem(SYNC_KEYS.PASS);
    }
  } catch {
    // ignore
  }
  emitSyncState();
}

export function getCloudSyncStatus() {
  const creds = loadCloudCredentials();
  const hasWorker = Boolean(creds.workerBaseUrl);
  const hasToken = Boolean(creds.syncToken);
  const hasPass = Boolean(creds.masterPass && creds.masterPass.length >= 8);
  const ready = hasWorker && hasToken && hasPass;
  const configured = hasWorker && hasToken;

  let formattedLast = "";
  if (creds.lastSyncIso) {
    const d = new Date(creds.lastSyncIso);
    if (!Number.isNaN(d.getTime())) {
      formattedLast = d.toLocaleString("es-ES", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
  }

  let badgeText = "Configuración pendiente";
  if (configured) {
    badgeText = formattedLast
      ? `Cifrado Activo • Últ. Sync: ${formattedLast}`
      : "Bóveda Lista para Sincronizar";
  }

  return {
    syncing: syncingNow,
    configured,
    ready,
    hasWorker,
    hasToken,
    hasPass,
    lastSyncIso: creds.lastSyncIso,
    formattedLast,
    badgeText,
  };
}

// ------------------------------------------------------------ Criptografía Web Crypto AES-256-GCM
function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesGcmKey(masterPassword, saltBytes, iterations = PBKDF2_ITERATIONS) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error("Web Crypto API requiere contexto seguro (HTTPS en GitHub Pages o localhost).");
  }
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(masterPassword),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptVaultPayload(plainObject, masterPassword) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveAesGcmKey(masterPassword, salt, PBKDF2_ITERATIONS);

  const plainBytes = new TextEncoder().encode(JSON.stringify(plainObject));
  const cipherBuffer = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plainBytes);

  return {
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuffer)),
    clientUpdatedAt: new Date().toISOString(),
  };
}

export async function decryptVaultEnvelope(envelope, masterPassword) {
  if (!envelope || envelope.alg !== "AES-256-GCM" || !envelope.ct || !envelope.iv || !envelope.salt) {
    throw new Error("El paquete recibido de KV no tiene un formato cifrado AES-256-GCM válido.");
  }
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ct);
  const iter = Number(envelope.iter) || PBKDF2_ITERATIONS;

  const aesKey = await deriveAesGcmKey(masterPassword, salt, iter);
  let plainBuffer;
  try {
    plainBuffer = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ct);
  } catch {
    throw new Error(
      "Cerradura 2 rechazada: Contraseña Maestra incorrecta o datos alterados (falló verificación AES-256-GCM).",
    );
  }

  return JSON.parse(new TextDecoder().decode(plainBuffer));
}

// ------------------------------------------------------------ Construcción y Fusión Inteligente Bidireccional
async function buildLocalSnapshot(includeApis = true) {
  const dbSnap = await exportVaultDatabaseSnapshot();
  const payload = {
    schema: "guias-downloader-vault-v1",
    exportedAt: Date.now(),
    ...dbSnap,
  };
  payload.iconBrain = loadLearnedIconBrain();
  if (includeApis) {
    payload.apis = {
      sgdb: getSteamGridDbApiKey(),
      gemini: getGeminiApiKey(),
      groq: getGroqApiKey(),
      mistral: getMistralApiKey(),
      nvidia: getNvidiaApiKey(),
      preferredAi: getPreferredAiProvider(),
      timestamps: loadApiKeyTimestamps(),
    };
  }
  return payload;
}

function toTimestamp(record, fallbackField = "updated_at") {
  if (!record) return 0;
  if (typeof record.updated_ts === "number") return record.updated_ts;
  if (typeof record.visited_ts === "number") return record.visited_ts;
  const iso = record[fallbackField] || record.added_at || record.cached_at;
  const parsed = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(parsed) ? 1 : parsed;
}

function mergeProgressEntry(loc, rem) {
  if (loc && !rem) return loc;
  if (!loc && rem) return rem;

  const url = loc.url || rem.url;

  // Fusionar marcas individuales por capítulo y trofeo (sin perder avances simultáneos de PC y Móvil)
  const mergeMarksMap = (locMarks = {}, remMarks = {}, locArr = [], remArr = [], isNumericKey = false) => {
    const combined = {};
    // Poblar con arrays heredados si aún no tenían mapa de marcas individuales
    const locFallbackTs = toTimestamp(loc);
    const remFallbackTs = toTimestamp(rem);

    for (const item of locArr) {
      combined[item] = locMarks[item] || { done: true, ts: locFallbackTs };
    }
    for (const [k, v] of Object.entries(locMarks)) {
      if (!combined[k] || (v?.ts || 0) >= (combined[k]?.ts || 0)) combined[k] = v;
    }

    for (const item of remArr) {
      const rMark = remMarks[item] || { done: true, ts: remFallbackTs };
      if (!combined[item] || (rMark.ts || 0) > (combined[item].ts || 0)) {
        combined[item] = rMark;
      }
    }
    for (const [k, v] of Object.entries(remMarks)) {
      if (!combined[k] || (v?.ts || 0) > (combined[k]?.ts || 0)) {
        combined[k] = v;
      }
    }

    const activeList = Object.entries(combined)
      .filter(([, v]) => Boolean(v?.done))
      .map(([k]) => (isNumericKey ? Number(k) : k));

    if (isNumericKey) activeList.sort((a, b) => a - b);
    return { marks: combined, list: activeList };
  };

  const secMerged = mergeMarksMap(
    loc.sectionMarks,
    rem.sectionMarks,
    loc.completedSections,
    rem.completedSections,
    true,
  );
  const trMerged = mergeMarksMap(
    loc.trophyMarks,
    rem.trophyMarks,
    loc.completedTrophies,
    rem.completedTrophies,
    false,
  );

  // Fusionar última página exacta de lectura por capítulo (conservando la lectura más reciente entre PC y Móvil)
  const mergedReadingPositions = { ...(loc.readingPositions || {}) };
  for (const [secUrl, remPos] of Object.entries(rem.readingPositions || {})) {
    const locPos = mergedReadingPositions[secUrl];
    if (!locPos || (Number(remPos?.ts) || 0) > (Number(locPos?.ts) || 0)) {
      mergedReadingPositions[secUrl] = remPos;
    }
  }

  const newestTs = Math.max(toTimestamp(loc), toTimestamp(rem)) || 1;
  const newerPrePlat =
    toTimestamp(rem) > toTimestamp(loc)
      ? (rem.prePlatinumTrophies ?? loc.prePlatinumTrophies ?? null)
      : (loc.prePlatinumTrophies ?? rem.prePlatinumTrophies ?? null);

  return {
    url,
    completedSections: secMerged.list,
    completedTrophies: trMerged.list,
    prePlatinumTrophies: newerPrePlat,
    sectionMarks: secMerged.marks,
    trophyMarks: trMerged.marks,
    readingPositions: mergedReadingPositions,
    updated_at: new Date(newestTs).toISOString(),
    updated_ts: newestTs,
  };
}

function hasLegacyPollutedScreenshots(gameObj) {
  if (!Array.isArray(gameObj?.screenshots) || !gameObj.screenshots.length) return false;
  if (gameObj.manual_json_override) return false;
  return (gameObj.extras_version || 0) < 9;
}

function mergeGameFicha(loc, rem) {
  if (loc && !rem) return loc;
  if (!loc && rem) return rem;

  const locTs = toTimestamp(loc, "cached_at");
  const remTs = toTimestamp(rem, "cached_at");
  const newer = remTs > locTs ? rem : loc;
  const older = remTs > locTs ? loc : rem;

  const locLockTs = Number(loc.ficha_locked_ts) || 0;
  const remLockTs = Number(rem.ficha_locked_ts) || 0;
  let resolvedFichaLocked = Boolean(newer.ficha_locked ?? older.ficha_locked);
  const resolvedFichaLockedTs = Math.max(locLockTs, remLockTs);
  if (locLockTs > 0 || remLockTs > 0) {
    resolvedFichaLocked = remLockTs > locLockTs ? Boolean(rem.ficha_locked) : Boolean(loc.ficha_locked);
  }

  const cleanNewerShots = !hasLegacyPollutedScreenshots(newer) ? newer.screenshots : [];
  const cleanOlderShots = !hasLegacyPollutedScreenshots(older) ? older.screenshots : [];

  return {
    ...older,
    ...newer,
    ficha_locked: resolvedFichaLocked,
    ficha_locked_ts: resolvedFichaLockedTs || undefined,
    english_title: newer.english_title || older.english_title || null,
    voices_languages: newer.voices_languages || older.voices_languages || null,
    text_languages: newer.text_languages || older.text_languages || null,
    custom_screenshots: Boolean(newer.custom_screenshots ?? older.custom_screenshots),
    custom_title: newer.custom_title ?? older.custom_title ?? null,
    title: newer.custom_title || newer.title || older.custom_title || older.title,
    custom_cover_art: newer.custom_cover_art ?? older.custom_cover_art ?? null,
    custom_trophies_query: newer.custom_trophies_query ?? older.custom_trophies_query ?? null,
    trophies_source: newer.trophies_source ?? older.trophies_source ?? null,
    cover_art: newer.custom_cover_art || newer.cover_art || older.custom_cover_art || older.cover_art || null,
    custom_metacritic_query: newer.custom_metacritic_query ?? older.custom_metacritic_query ?? null,
    metacritic_score: newer.metacritic_score ?? older.metacritic_score ?? null,
    metacritic_link: newer.metacritic_link || older.metacritic_link || null,
    custom_hltb_query: newer.custom_hltb_query ?? older.custom_hltb_query ?? null,
    hltb_id: newer.hltb_id || newer.hltb?.hltbId || older.hltb_id || older.hltb?.hltbId || null,
    hltb: newer.hltb || older.hltb || null,
    youtube_embed: newer.youtube_embed || older.youtube_embed || null,
    json_protected_fields: { ...(older.json_protected_fields || {}), ...(newer.json_protected_fields || {}) },
    attempted_sections: { ...(older.attempted_sections || {}), ...(newer.attempted_sections || {}) },
    screenshots: cleanNewerShots?.length ? cleanNewerShots : cleanOlderShots || [],
    sections: newer.sections?.length ? newer.sections : older.sections || [],
  };
}

function normTrophyKeySimple(str = "") {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function mergeTrophyRecordEntry(locRec, remRec) {
  if (locRec && !remRec) return locRec;
  if (!locRec && remRec) return remRec;

  const locTs = Number(locRec.cached_ts) || toTimestamp(locRec, "cached_at");
  const remTs = Number(remRec.cached_ts) || toTimestamp(remRec, "cached_at");
  const newerRec = remTs > locTs ? remRec : locRec;
  const olderRec = newerRec === remRec ? locRec : remRec;

  const olderTs = newerRec === remRec ? locTs : remTs;
  if ((Number(newerRec?.data?.replaced_all_ts) || 0) > olderTs) {
    return newerRec;
  }

  const newerList = newerRec?.data?.trophies || [];
  const olderList = olderRec?.data?.trophies || [];
  if (!newerList.length) return olderRec;

  const olderByKey = new Map();
  for (const ot of olderList) {
    const k = ot?.id || normTrophyKeySimple(ot?.name);
    if (k) olderByKey.set(k, ot);
    const nk = normTrophyKeySimple(ot?.name);
    if (nk && !olderByKey.has(nk)) olderByKey.set(nk, ot);
  }

  const mergedList = newerList.map((nt) => {
    const matchOld = olderByKey.get(nt?.id) || olderByKey.get(normTrophyKeySimple(nt?.name));
    if (!matchOld) return nt;
    if (matchOld.nameLocked && matchOld.name && !nt.nameLocked) {
      nt = { ...nt, name: matchOld.name, nameLocked: true };
    }
    if (matchOld.tagsLocked && Array.isArray(matchOld.tags) && !nt.tagsLocked) {
      nt = { ...nt, tags: matchOld.tags, tagsLocked: true };
    }
    if (matchOld.jsonProtectedFields || nt.jsonProtectedFields) {
      nt = {
        ...nt,
        jsonProtectedFields: { ...(matchOld.jsonProtectedFields || {}), ...(nt.jsonProtectedFields || {}) },
      };
    }

    if (nt.iconLocked && matchOld.iconLocked) {
      const nIconTs = Number(nt.iconUpdatedTs) || (newerRec === remRec ? remTs : locTs);
      const oIconTs = Number(matchOld.iconUpdatedTs) || (olderRec === remRec ? remTs : locTs);
      return oIconTs > nIconTs
        ? { ...nt, iconUrl: matchOld.iconUrl, iconSourceUrl: matchOld.iconSourceUrl || null, iconLocked: true, iconUpdatedTs: oIconTs }
        : nt;
    }
    if (matchOld.iconLocked && matchOld.iconUrl && !nt.iconLocked) {
      return {
        ...nt,
        iconUrl: matchOld.iconUrl,
        iconSourceUrl: matchOld.iconSourceUrl || null,
        iconLocked: true,
        iconUpdatedTs: matchOld.iconUpdatedTs || Date.now(),
      };
    }
    if (!nt.iconUrl && matchOld.iconUrl) {
      return { ...nt, iconUrl: matchOld.iconUrl, iconSourceUrl: matchOld.iconSourceUrl || null, iconLocked: Boolean(matchOld.iconLocked) };
    }
    return nt;
  });

  const mergedTs = Math.max(locTs, remTs);
  return {
    ...olderRec,
    ...newerRec,
    cached_ts: mergedTs,
    cached_at: new Date(mergedTs).toISOString(),
    data: {
      ...(olderRec.data || {}),
      ...(newerRec.data || {}),
      json_protected_specs: {
        ...(olderRec.data?.json_protected_specs || {}),
        ...(newerRec.data?.json_protected_specs || {}),
      },
      trophies: mergedList,
      iconsResolved: mergedList.length > 0 && mergedList.every((t) => Boolean(t.iconUrl)),
    },
  };
}

function mergeTombDict(remDict = {}, locDict = {}) {
  const out = { ...(remDict || {}) };
  for (const [u, ts] of Object.entries(locDict || {})) {
    const nTs = Number(ts) || 0;
    if (!out[u] || nTs > Number(out[u])) out[u] = nTs;
  }
  return out;
}

export function smartMergeSnapshots(localSnap, remoteSnap) {
  const mergedWipeAllTs = Math.max(
    Number(localSnap.tombstones?.wipeAllTs) || 0,
    Number(remoteSnap.tombstones?.wipeAllTs) || 0,
  );
  const mergedPlayTombs = mergeTombDict(remoteSnap.tombstones?.playing, localSnap.tombstones?.playing);
  const mergedFavTombs = mergeTombDict(remoteSnap.tombstones?.favorites, localSnap.tombstones?.favorites);
  const mergedRecTombs = mergeTombDict(remoteSnap.tombstones?.recents, localSnap.tombstones?.recents);
  const mergedGameTombs = mergeTombDict(remoteSnap.tombstones?.games, localSnap.tombstones?.games);
  const mergedTrophyTombs = mergeTombDict(remoteSnap.tombstones?.trophies, localSnap.tombstones?.trophies);
  const mergedProgTombs = mergeTombDict(remoteSnap.tombstones?.progress, localSnap.tombstones?.progress);

  const allPlayUrls = new Set([
    ...Object.keys(localSnap.playing || {}),
    ...Object.keys(remoteSnap.playing || {}),
  ]);
  const mergedPlaying = {};
  let playingAddedFromCloud = 0;

  for (const url of allPlayUrls) {
    const loc = localSnap.playing?.[url] || null;
    const rem = remoteSnap.playing?.[url] || null;
    const tombTs = Math.max(mergedWipeAllTs, Number(mergedPlayTombs[url]) || 0);
    const newestTs = Math.max(toTimestamp(loc), toTimestamp(rem));

    if (tombTs >= newestTs) continue;

    if (loc && !rem) {
      mergedPlaying[url] = loc;
    } else if (!loc && rem) {
      mergedPlaying[url] = rem;
      playingAddedFromCloud += 1;
    } else {
      const remWins = toTimestamp(rem) > toTimestamp(loc);
      const locAddTs = Number(loc.added_ts) || (loc.added_at ? Date.parse(loc.added_at) : 0) || 0;
      const remAddTs = Number(rem.added_ts) || (rem.added_at ? Date.parse(rem.added_at) : 0) || 0;
      const origAddTs = locAddTs && remAddTs ? Math.min(locAddTs, remAddTs) : (locAddTs || remAddTs || 0);
      const origAddIso =
        origAddTs > 0
          ? (origAddTs === locAddTs && loc.added_at ? loc.added_at : rem.added_at || new Date(origAddTs).toISOString())
          : (loc.added_at || rem.added_at || undefined);
      mergedPlaying[url] = remWins
        ? {
            ...loc,
            ...rem,
            cover: rem.cover || loc.cover || null,
            ...(origAddIso ? { added_at: origAddIso, added_ts: origAddTs } : {}),
          }
        : {
            ...rem,
            ...loc,
            cover: loc.cover || rem.cover || null,
            ...(origAddIso ? { added_at: origAddIso, added_ts: origAddTs } : {}),
          };
    }
  }

  const allFavUrls = new Set([
    ...Object.keys(localSnap.favorites || {}),
    ...Object.keys(remoteSnap.favorites || {}),
  ]);
  const mergedFavorites = {};
  let favsAddedFromCloud = 0;
  let favsUpdatedFromCloud = 0;

  for (const url of allFavUrls) {
    const loc = localSnap.favorites?.[url] || null;
    const rem = remoteSnap.favorites?.[url] || null;
    const tombTs = Math.max(mergedWipeAllTs, Number(mergedFavTombs[url]) || 0);
    const newestTs = Math.max(toTimestamp(loc), toTimestamp(rem));

    if (tombTs >= newestTs) continue;

    if (loc && !rem) {
      mergedFavorites[url] = loc;
    } else if (!loc && rem) {
      mergedFavorites[url] = rem;
      favsAddedFromCloud += 1;
    } else {
      const remWins = toTimestamp(rem) > toTimestamp(loc);
      const locAddTs = Number(loc.added_ts) || (loc.added_at ? Date.parse(loc.added_at) : 0) || 0;
      const remAddTs = Number(rem.added_ts) || (rem.added_at ? Date.parse(rem.added_at) : 0) || 0;
      const origAddTs = locAddTs && remAddTs ? Math.min(locAddTs, remAddTs) : (locAddTs || remAddTs || 0);
      const origAddIso =
        origAddTs > 0
          ? (origAddTs === locAddTs && loc.added_at ? loc.added_at : rem.added_at || new Date(origAddTs).toISOString())
          : (loc.added_at || rem.added_at || undefined);
      mergedFavorites[url] = remWins
        ? {
            ...loc,
            ...rem,
            cover: rem.cover || loc.cover || null,
            ...(origAddIso ? { added_at: origAddIso, added_ts: origAddTs } : {}),
          }
        : {
            ...rem,
            ...loc,
            cover: loc.cover || rem.cover || null,
            ...(origAddIso ? { added_at: origAddIso, added_ts: origAddTs } : {}),
          };
      if (remWins) favsUpdatedFromCloud += 1;
    }
  }

  const allRecUrls = new Set([
    ...Object.keys(localSnap.recents || {}),
    ...Object.keys(remoteSnap.recents || {}),
  ]);
  const mergedRecents = {};
  for (const url of allRecUrls) {
    const loc = localSnap.recents?.[url] || null;
    const rem = remoteSnap.recents?.[url] || null;
    const tombTs = Math.max(mergedWipeAllTs, Number(mergedRecTombs[url]) || 0);
    const locTs = toTimestamp(loc, "visited_at");
    const remTs = toTimestamp(rem, "visited_at");
    if (tombTs >= Math.max(locTs, remTs)) continue;

    mergedRecents[url] = remTs > locTs ? { ...loc, ...rem } : { ...rem, ...loc };
  }

  const allProgUrls = new Set([
    ...Object.keys(localSnap.progress || {}),
    ...Object.keys(remoteSnap.progress || {}),
  ]);
  const mergedProgress = {};
  let progressUpdated = 0;
  for (const url of allProgUrls) {
    const loc = localSnap.progress?.[url] || null;
    const rem = remoteSnap.progress?.[url] || null;
    const tombTs = Math.max(mergedWipeAllTs, Number(mergedProgTombs[url]) || 0);
    const newestProgTs = Math.max(toTimestamp(loc), toTimestamp(rem));
    if (tombTs >= newestProgTs) continue;

    if (!loc && rem) progressUpdated += 1;
    else if (loc && rem && toTimestamp(rem) > toTimestamp(loc)) progressUpdated += 1;
    mergedProgress[url] = mergeProgressEntry(loc, rem);
  }

  const allGameUrls = new Set([
    ...Object.keys(localSnap.games || {}),
    ...Object.keys(remoteSnap.games || {}),
  ]);
  const mergedGames = {};
  for (const url of allGameUrls) {
    const locG = localSnap.games?.[url] || null;
    const remG = remoteSnap.games?.[url] || null;
    const tombTs = Math.max(mergedWipeAllTs, Number(mergedGameTombs[url]) || 0);
    const newestGameTs = Math.max(toTimestamp(locG, "cached_at"), toTimestamp(remG, "cached_at"));
    if (tombTs >= newestGameTs) continue;
    mergedGames[url] = mergeGameFicha(locG, remG);
  }

  const allTrophyUrls = new Set([
    ...Object.keys(remoteSnap.trophies || {}),
    ...Object.keys(localSnap.trophies || {}),
  ]);
  const mergedTrophies = {};
  for (const url of allTrophyUrls) {
    const locT = localSnap.trophies?.[url] || null;
    const remT = remoteSnap.trophies?.[url] || null;
    const tombTs = Math.max(mergedWipeAllTs, Number(mergedTrophyTombs[url]) || 0);
    const locTTs = Number(locT?.cached_ts) || toTimestamp(locT, "cached_at");
    const remTTs = Number(remT?.cached_ts) || toTimestamp(remT, "cached_at");
    if (tombTs >= Math.max(locTTs, remTTs)) continue;
    mergedTrophies[url] = mergeTrophyRecordEntry(locT, remT);
  }

  const locApiTs = localSnap.apis?.timestamps || {};
  const remApiTs = remoteSnap.apis?.timestamps || {};
  const mergedApiTs = { ...remApiTs };
  const resolveApiField = (field, fallback = "") => {
    const lTs = Number(locApiTs[field]) || 0;
    const rTs = Number(remApiTs[field]) || 0;
    const lVal = localSnap.apis?.[field];
    const rVal = remoteSnap.apis?.[field];
    if (lTs > 0 || rTs > 0) {
      mergedApiTs[field] = Math.max(lTs, rTs);
      if (lTs >= rTs) return lVal !== undefined ? lVal : (rVal ?? fallback);
      return rVal !== undefined ? rVal : (lVal ?? fallback);
    }
    return lVal || rVal || fallback;
  };

  const mergedApis = {
    sgdb: resolveApiField("sgdb", ""),
    gemini: resolveApiField("gemini", ""),
    groq: resolveApiField("groq", ""),
    mistral: resolveApiField("mistral", ""),
    nvidia: resolveApiField("nvidia", ""),
    preferredAi: resolveApiField("preferredAi", "auto"),
    timestamps: mergedApiTs,
  };

  const mergedIconBrain = mergeLearnedIconBrains(localSnap.iconBrain, remoteSnap.iconBrain);

  return {
    mergedPayload: {
      schema: "guias-downloader-vault-v2",
      exportedAt: Date.now(),
      playing: mergedPlaying,
      favorites: mergedFavorites,
      recents: mergedRecents,
      progress: mergedProgress,
      games: mergedGames,
      trophies: mergedTrophies,
      tombstones: {
        playing: mergedPlayTombs,
        favorites: mergedFavTombs,
        recents: mergedRecTombs,
        games: mergedGameTombs,
        trophies: mergedTrophyTombs,
        progress: mergedProgTombs,
        wipeAllTs: mergedWipeAllTs,
      },
      apis: mergedApis,
      iconBrain: mergedIconBrain,
    },
    stats: {
      totalPlaying: Object.keys(mergedPlaying).length,
      playingAddedFromCloud,
      totalFavorites: Object.keys(mergedFavorites).length,
      favsAddedFromCloud,
      favsUpdatedFromCloud,
      totalProgress: Object.keys(mergedProgress).length,
      progressUpdated,
    },
  };
}

// ------------------------------------------------------------ Diagnóstico y Sincronización con Cloudflare KV
export async function diagnoseCloudVault(overrideCreds = null) {
  const creds = overrideCreds || loadCloudCredentials();
  const workerBaseUrl = getCleanWorkerBaseUrl(creds.workerBaseUrl);
  const syncToken = (creds.syncToken || "").trim();

  if (!workerBaseUrl) {
    throw new Error("Introduce primero la URL de tu Cloudflare Worker arriba (ej. https://...workers.dev).");
  }

  let pingData;
  try {
    const pingResp = await fetch(`${workerBaseUrl}?ping=1`, { cache: "no-store" });
    pingData = await pingResp.json();
  } catch {
    throw new Error("No se pudo conectar con la URL del Worker. Verifica que esté desplegado en Cloudflare.");
  }

  if (!pingData || !pingData.ok) {
    throw new Error("El Worker respondió, pero aún tiene el código antiguo sin Bóveda KV. Pulsa «Copiar código Worker» y actualízalo en Cloudflare.");
  }
  if (!pingData.kvBound) {
    throw new Error("⚠️ Worker activo, pero falta vincular el KV Namespace con el nombre GUIAS_KV en Settings → Bindings.");
  }
  if (!pingData.secretConfigured) {
    throw new Error("⚠️ KV vinculado, pero falta crear el secreto SYNC_SECRET en Settings → Variables and Secrets de tu Worker.");
  }
  if (!syncToken) {
    return "✅ Worker y Bóveda KV verificados en Cloudflare. Escribe ahora tu SYNC_SECRET en Cerradura 1.";
  }

  const vaultResp = await fetch(`${workerBaseUrl}?vault=1`, {
    method: "GET",
    headers: {
      "X-Sync-Token": syncToken,
      Accept: "application/json",
    },
    cache: "no-store",
  });
  const vaultData = await vaultResp.json();
  if (vaultResp.status === 401 || !vaultData.ok) {
    throw new Error(vaultData?.error || "Token del Worker (SYNC_SECRET) incorrecto.");
  }

  if (vaultData.empty) {
    return "✅ Conexión y Cerradura 1 verificadas al 100%. La bóveda KV está limpia y lista para tu primera sincronización.";
  }

  const savedDate = vaultData.envelope?.serverSavedAt
    ? new Date(vaultData.envelope.serverSavedAt).toLocaleString("es-ES")
    : "reciente";
  return `✅ Bóveda KV conectada y autenticada. Contiene una copia cifrada (${savedDate}).`;
}

async function applyPayloadAndRefreshUi(payload, includeApis, { replaceAll = false } = {}) {
  const { missingPlayingGames } = await applyVaultDatabaseSnapshot(payload, { replaceAll });

  if (payload.iconBrain) {
    const mergedBrain = mergeLearnedIconBrains(loadLearnedIconBrain(), payload.iconBrain);
    saveLearnedIconBrain(mergedBrain);
  }

  if (includeApis && payload.apis) {
    const curTsMap = loadApiKeyTimestamps();
    const incomingTsMap = payload.apis.timestamps || {};
    const nextTsMap = { ...curTsMap };

    const syncSingleKey = (field, rawVal, getterFn, setterFn) => {
      const incTs = Number(incomingTsMap[field]) || 0;
      const locTs = Number(curTsMap[field]) || 0;
      if (replaceAll || incTs > locTs) {
        setterFn(rawVal || "");
        if (incTs > 0) nextTsMap[field] = incTs;
      } else if (!locTs && !incTs && rawVal && !getterFn()) {
        setterFn(rawVal);
      }
    };

    syncSingleKey("sgdb", payload.apis.sgdb, getSteamGridDbApiKey, setSteamGridDbApiKey);
    syncSingleKey("gemini", payload.apis.gemini, getGeminiApiKey, setGeminiApiKey);
    syncSingleKey("groq", payload.apis.groq, getGroqApiKey, setGroqApiKey);
    syncSingleKey("mistral", payload.apis.mistral, getMistralApiKey, setMistralApiKey);
    syncSingleKey("nvidia", payload.apis.nvidia, getNvidiaApiKey, setNvidiaApiKey);

    if (payload.apis.preferredAi) {
      const incPrefTs = Number(incomingTsMap.preferredAi) || 0;
      const locPrefTs = Number(curTsMap.preferredAi) || 0;
      if (replaceAll || incPrefTs > locPrefTs || getPreferredAiProvider() === "auto") {
        setPreferredAiProvider(payload.apis.preferredAi);
        if (incPrefTs > 0) nextTsMap.preferredAi = incPrefTs;
      }
    }

    saveApiKeyTimestamps(nextTsMap);
  }

  queryClient.invalidateQueries();

  if (missingPlayingGames.length > 0) {
    (async () => {
      for (const playGame of missingPlayingGames.slice(0, 6)) {
        try {
          await pinGameToPlaying(playGame);
          queryClient.invalidateQueries();
          emitSyncState();
        } catch {
          // silencioso en segundo plano
        }
      }
    })();
  }
}

const KV_SINGLE_PUT_THRESHOLD_CHARS = 14 * 1024 * 1024; // > 14 MB se divide automáticamente en bloques seguros
const KV_CHUNK_SIZE_CHARS = 10 * 1024 * 1024; // 10 MB por bloque cifrado en Cloudflare KV

function humanizeVaultFetchError(err, fallbackMsg = "Error de conexión con tu Cloudflare Worker.") {
  const raw = String(err?.message || err || "");
  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    return "No se pudo conectar con tu Cloudflare Worker (red interrumpida o tamaño superado; si aún tienes un Worker antiguo, actualízalo desde Memoria → Copiar código Worker).";
  }
  return raw || fallbackMsg;
}

async function uploadEncryptedVaultSmart(workerBaseUrl, syncToken, encryptedEnvelope) {
  const ctStr = String(encryptedEnvelope?.ct || "");
  // Si cabe holgadamente en una sola clave KV (<= 14 MB), subir en 1 sola petición (compatible con cualquier versión del Worker)
  if (ctStr.length <= KV_SINGLE_PUT_THRESHOLD_CHARS) {
    let putResp;
    try {
      putResp = await fetch(`${workerBaseUrl}?vault=1`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Sync-Token": syncToken,
        },
        body: JSON.stringify(encryptedEnvelope),
      });
    } catch (err) {
      throw new Error(humanizeVaultFetchError(err));
    }
    const putData = await putResp.json().catch(() => null);
    if (!putResp.ok || !putData?.ok) {
      throw new Error(putData?.error || "Error subiendo bóveda cifrada a Cloudflare KV.");
    }
    return { chunkCount: 1 };
  }

  // Si supera 14 MB (muchas imágenes gameplay o iconos locales), fragmentar automáticamente en bloques de 10 MB
  const chunks = [];
  for (let offset = 0; offset < ctStr.length; offset += KV_CHUNK_SIZE_CHARS) {
    chunks.push(ctStr.slice(offset, offset + KV_CHUNK_SIZE_CHARS));
  }
  if (chunks.length > 32) {
    throw new Error("La bóveda supera el máximo permitido de 320 MB incluso fragmentada.");
  }

  const uploadId = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  for (let idx = 0; idx < chunks.length; idx += 1) {
    let partResp;
    try {
      partResp = await fetch(`${workerBaseUrl}?vault=1&part=${idx}&uid=${encodeURIComponent(uploadId)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Sync-Token": syncToken,
        },
        body: JSON.stringify({ chunk: chunks[idx] }),
      });
    } catch (err) {
      throw new Error(humanizeVaultFetchError(err));
    }
    const partData = await partResp.json().catch(() => null);
    if (!partResp.ok || !partData?.ok || partData?.part !== idx) {
      throw new Error(
        partData?.error ||
          "Tu biblioteca supera 14 MB y requiere el Worker v9 con soporte multi-bloque. Pulsa «Copiar código Worker» en Memoria y actualízalo en Cloudflare.",
      );
    }
  }

  const manifest = {
    v: 2,
    alg: encryptedEnvelope.alg,
    kdf: encryptedEnvelope.kdf,
    iter: encryptedEnvelope.iter,
    salt: encryptedEnvelope.salt,
    iv: encryptedEnvelope.iv,
    ctChunkCount: chunks.length,
    chunkUploadId: uploadId,
    totalCtChars: ctStr.length,
    clientUpdatedAt: encryptedEnvelope.clientUpdatedAt || new Date().toISOString(),
  };

  let commitResp;
  try {
    commitResp = await fetch(`${workerBaseUrl}?vault=1`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Sync-Token": syncToken,
      },
      body: JSON.stringify(manifest),
    });
  } catch (err) {
    throw new Error(humanizeVaultFetchError(err));
  }
  const commitData = await commitResp.json().catch(() => null);
  if (!commitResp.ok || !commitData?.ok) {
    throw new Error(commitData?.error || "No se pudo confirmar el manifiesto fragmentado en Cloudflare KV.");
  }

  return { chunkCount: chunks.length };
}

async function downloadEncryptedVaultSmart(workerBaseUrl, syncToken, { useBackup = false } = {}) {
  const endpoint = useBackup ? `${workerBaseUrl}?vault=1&backup=1` : `${workerBaseUrl}?vault=1`;
  let getResp;
  try {
    getResp = await fetch(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Sync-Token": syncToken,
      },
      cache: "no-store",
    });
  } catch (err) {
    throw new Error(humanizeVaultFetchError(err));
  }

  let getData;
  try {
    getData = await getResp.json();
  } catch {
    throw new Error("El Worker no devolvió una respuesta JSON válida. Asegúrate de actualizar el código del Worker.");
  }

  if (!getResp.ok || !getData.ok) {
    throw new Error(getData?.error || "No se pudo acceder a la bóveda en Cloudflare KV.");
  }

  if (getData.empty || !getData.envelope) {
    return { empty: true, envelope: null };
  }

  const envObj = getData.envelope;
  const chunkCount = Number(envObj.ctChunkCount) || 0;
  if (!envObj.ct && chunkCount > 0) {
    const uid = envObj.chunkUploadId || "default";
    const parts = await Promise.all(
      Array.from({ length: chunkCount }, async (_, idx) => {
        const partUrl = useBackup
          ? `${workerBaseUrl}?vault=1&backup=1&part=${idx}`
          : `${workerBaseUrl}?vault=1&part=${idx}&uid=${encodeURIComponent(uid)}`;
        let pResp;
        try {
          pResp = await fetch(partUrl, {
            method: "GET",
            headers: {
              Accept: "application/json",
              "X-Sync-Token": syncToken,
            },
            cache: "no-store",
          });
        } catch (err) {
          throw new Error(humanizeVaultFetchError(err));
        }
        const pData = await pResp.json().catch(() => null);
        if (!pResp.ok || !pData?.ok || typeof pData.chunk !== "string") {
          throw new Error(pData?.error || `Falta el fragmento cifrado #${idx + 1}/${chunkCount} en Cloudflare KV.`);
        }
        return pData.chunk;
      }),
    );
    return {
      empty: false,
      envelope: {
        ...envObj,
        ct: parts.join(""),
      },
    };
  }

  return { empty: false, envelope: envObj };
}

/**
 * Ejecuta la sincronización cifrada Zero-Knowledge PC ↔ Móvil (con fragmentación automática multi-bloque en KV).
 * Modos: 'merge' (fusión inteligente), 'push' (forzar subida), 'pull' (forzar descarga), 'restore-prev' (copia previa KV).
 */
export async function runEncryptedCloudSync(mode = "merge", overrideCreds = null) {
  if (syncingNow) throw new Error("Ya hay una sincronización en curso.");

  const creds = overrideCreds || loadCloudCredentials();
  const workerBaseUrl = getCleanWorkerBaseUrl(creds.workerBaseUrl);
  const syncToken = (creds.syncToken || "").trim();
  const masterPass = (creds.masterPass || "").trim();
  const includeApis = creds.includeApis !== false;

  if (!workerBaseUrl) {
    const err = new Error("1️⃣ Configura primero la URL de tu Cloudflare Worker.");
    err.needsSetup = true;
    throw err;
  }
  if (!syncToken) {
    const err = new Error("2️⃣ Introduce el Token del Worker (SYNC_SECRET) en Cerradura 1.");
    err.needsSetup = true;
    throw err;
  }
  if (!masterPass || masterPass.length < 8) {
    const err = new Error("3️⃣ Introduce tu Contraseña Maestra (mínimo 8 caracteres) en Cerradura 2.");
    err.needsSetup = true;
    throw err;
  }

  syncingNow = true;
  emitSyncState({ syncing: true });

  try {
    if (mode === "push") {
      const localSnap = await buildLocalSnapshot(includeApis);
      const encryptedEnvelope = await encryptVaultPayload(localSnap, masterPass);
      const upInfo = await uploadEncryptedVaultSmart(workerBaseUrl, syncToken, encryptedEnvelope);
      const blocksTag = upInfo.chunkCount > 1 ? ` en ${upInfo.chunkCount} bloques KV` : "";

      const nowIso = new Date().toISOString();
      localStorage.setItem(SYNC_KEYS.LAST_SYNC, nowIso);
      emitSyncState({ syncing: false });
      return `⬆️ Subida cifrada completada${blocksTag} (${Object.keys(localSnap.playing || {}).length} jugando, ${Object.keys(localSnap.favorites).length} favoritos y ${Object.keys(localSnap.progress).length} progresos guardados en KV).`;
    }

    const getData = await downloadEncryptedVaultSmart(workerBaseUrl, syncToken, {
      useBackup: mode === "restore-prev",
    });

    if (getData.empty || !getData.envelope) {
      if (mode === "pull" || mode === "restore-prev") {
        return mode === "restore-prev"
          ? "ℹ️ Aún no existe una copia previa de respaldo en Cloudflare KV."
          : "ℹ️ La bóveda en la nube aún está vacía. Sincroniza o sube primero desde el dispositivo que tenga tus datos.";
      }

      const localSnap = await buildLocalSnapshot(includeApis);
      const encryptedEnvelope = await encryptVaultPayload(localSnap, masterPass);
      await uploadEncryptedVaultSmart(workerBaseUrl, syncToken, encryptedEnvelope);

      localStorage.setItem(SYNC_KEYS.LAST_SYNC, new Date().toISOString());
      emitSyncState({ syncing: false });
      return `🔒 Primera bóveda cifrada creada en Cloudflare KV (${Object.keys(localSnap.playing || {}).length} jugando · ${Object.keys(localSnap.favorites).length} favoritos). Ya puedes pulsar Sincronizar en tu otro dispositivo.`;
    }

    const remoteSnap = await decryptVaultEnvelope(getData.envelope, masterPass);

    if (mode === "pull" || mode === "restore-prev") {
      await applyPayloadAndRefreshUi(remoteSnap, includeApis, { replaceAll: true });
      localStorage.setItem(SYNC_KEYS.LAST_SYNC, new Date().toISOString());
      emitSyncState({ syncing: false });
      const totalFavs = Object.keys(remoteSnap.favorites || {}).length;
      return mode === "restore-prev"
        ? `⏪ Copia previa de KV restaurada y descifrada (${totalFavs} favoritos).`
        : `⬇️ Datos descargados y descifrados desde la nube (${totalFavs} favoritos).`;
    }

    const localSnap = await buildLocalSnapshot(includeApis);
    const { mergedPayload, stats } = smartMergeSnapshots(localSnap, remoteSnap);

    await applyPayloadAndRefreshUi(mergedPayload, includeApis, { replaceAll: false });

    const reEncrypted = await encryptVaultPayload(mergedPayload, masterPass);
    const upInfo = await uploadEncryptedVaultSmart(workerBaseUrl, syncToken, reEncrypted);
    const blocksTag = upInfo.chunkCount > 1 ? ` · ${upInfo.chunkCount} bloques KV` : "";

    localStorage.setItem(SYNC_KEYS.LAST_SYNC, new Date().toISOString());
    emitSyncState({ syncing: false });
    return `☁️ Sincronizado PC ↔ Móvil (${stats.totalPlaying} jugando · ${stats.totalFavorites} favoritos · ${stats.totalProgress} con progreso${blocksTag}).`;
  } finally {
    syncingNow = false;
    emitSyncState({ syncing: false });
  }
}


// ------------------------------------------------------------ Sincronización Automática Inteligente (Ahorro de Tokens API)
let autoSyncDebounceTimer = null;
let lastAutoSyncRunTs = 0;
let autoSyncIntervalInstalled = false;
let globalSyncedUiCallback = null;

const AUTO_SYNC_DEBOUNCE_MS = 1600;
const AUTO_SYNC_MIN_GAP_MS = 6 * 1000;
const AUTO_SYNC_PERIODIC_MS = 5 * 60 * 1000;

export function scheduleAutoCloudSync(customDelayMs = AUTO_SYNC_DEBOUNCE_MS, { urgent = false } = {}) {
  const st = getCloudSyncStatus();
  if (!st.ready) return;

  clearTimeout(autoSyncDebounceTimer);
  const baseDelay = typeof customDelayMs === "number" && customDelayMs >= 300 ? customDelayMs : AUTO_SYNC_DEBOUNCE_MS;
  const elapsed = Date.now() - lastAutoSyncRunTs;
  const waitMs = urgent
    ? Math.min(baseDelay, 900)
    : elapsed < AUTO_SYNC_MIN_GAP_MS
      ? Math.max(baseDelay, AUTO_SYNC_MIN_GAP_MS - elapsed)
      : baseDelay;

  autoSyncDebounceTimer = setTimeout(async () => {
    if (syncingNow) {
      // Si había una sincronización corriendo justo en ese instante, reintentar enseguida al terminar para no perder el último cambio
      scheduleAutoCloudSync(1500, { urgent });
      return;
    }
    const nowSt = getCloudSyncStatus();
    if (!nowSt.ready) return;
    lastAutoSyncRunTs = Date.now();
    try {
      await runEncryptedCloudSync("merge");
      globalSyncedUiCallback?.();
    } catch {
      // silencioso en segundo plano
    }
  }, waitMs);
}

export function initAutomaticCloudSyncLifecycle(onSyncedCallback) {
  globalSyncedUiCallback = onSyncedCallback;
  if (autoSyncIntervalInstalled || typeof window === "undefined") return;
  autoSyncIntervalInstalled = true;

  const trySilentPullMerge = async (minStaleMs = 90 * 1000) => {
    if (syncingNow) return;
    const st = getCloudSyncStatus();
    if (!st.ready) return;
    const lastTs = st.lastSyncIso ? Date.parse(st.lastSyncIso) : 0;
    if (lastTs > 0 && Date.now() - lastTs < minStaleMs) return;

    lastAutoSyncRunTs = Date.now();
    try {
      await runEncryptedCloudSync("merge");
      onSyncedCallback?.();
    } catch {
      // silencioso
    }
  };

  setTimeout(() => {
    trySilentPullMerge(60 * 1000);
  }, 1500);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      trySilentPullMerge(45 * 1000);
    }
  });

  setInterval(() => {
    if (document.visibilityState === "visible") {
      trySilentPullMerge(AUTO_SYNC_PERIODIC_MS - 5000);
    }
  }, AUTO_SYNC_PERIODIC_MS);
}
