import JSZip from "jszip";
import {
  buildFullAppBackupJson,
  clearSelectiveCache,
  countCachedPdfsForGame,
  deleteCachedPdf,
  restoreFullAppBackupJson,
  getAllFavorites,
  getAllGuidesIndex,
  getAllPlaying,
  getAllProgressMap,
  getAllRecentGames,
  getCachedGame,
  getCachedPdf,
  getCachedTrophies,
  getFavorite,
  getGameProgress,
  getInfoRetentionDays,
  getMeta,
  getPlaying,
  RETENTION_OPTIONS_DAYS,
  setInfoRetentionDays,
  getSectionText,
  purgeExpiredPlayingCaches,
  recordRecentGame,
  removeFavorite as dbRemoveFavorite,
  removePlaying as dbRemovePlaying,
  removeRecentGame as dbRemoveRecentGame,
  saveCachedGame,
  saveCachedPdf,
  saveCachedTrophies,
  saveFavorite,
  saveGameProgress as dbSaveGameProgress,
  saveGuidesIndex,
  savePlaying,
  saveSectionText,
  upsertGuidesEntries,
} from "./db";
export {
  buildFullAppBackupJson,
  clearSelectiveCache,
  countCachedPdfsForGame,
  getAllFavorites,
  restoreFullAppBackupJson,
  getAllPlaying,
  getAllProgressMap,
  getAllRecentGames,
  getFavorite,
  getGameProgress,
  getInfoRetentionDays,
  getPlaying,
  purgeExpiredPlayingCaches,
  RETENTION_OPTIONS_DAYS,
  setInfoRetentionDays,
};
import { fetchText, hasMojibake, resetProxyCooldowns } from "./http";
import { getManualAiOnlyMode } from "./geminiAi";
import { learnFromUserIconSelection } from "./appLogger";
import { scheduleAutoCloudSync } from "./cloudSync";
import { fetchSectionHtmlCached, fetchSectionPlainTextOnly, PDF_LAYOUT_VERSION, preloadPdfFonts, renderSectionPdfBytes } from "./pdfRender";
export { preloadPdfFonts };
import {
  buildCatalogOnlyGame,
  resolveGameCoverArt,
  resolveGameplayScreenshots,
  resolveHltbByCustomInput,
  resolveHltbData,
  resolveMetacriticByCustomInput,
  resolveMetacriticData,
  isYearOnlyReleaseDate,
  resolveMissingGameMetadata,
  resolveOfficialMetacriticTitle,
  resolveWikidataGameIds,
  searchUniversalGamesCatalog,
} from "./gameExtras";
import {
  detectPlayStationPlatform,
  fetchSingleTrophyHowTo,
  fetchTrofeosPsnByCustomInput,
  fetchTrofeosPsnGuide,
  buildFallbackTrophySiteUrls,
  resolveDirectTrophySiteUrls,
  resolvePlayStationTrophyIconsInBackground,
  resolvePlayStationTrophyIconsWithReview,
  resolveSingleTrophyHowToOnDemand,
  shouldCheckTrophiesForGame,
  detectMismatchedTrophyNamesWithAi,
  expandAllTrophiesHowToWithAi,
  extractStructuredTrophiesFromUrlOrHtml,
  hasIncompletePlatinumSpecs,
  normalizeSpecsObject,
  resolveMissingPlatinumSpecs,
} from "./trofeosPsn";
export { detectPlayStationPlatform, fetchSingleTrophyHowTo, shouldCheckTrophiesForGame };
import {
  ELITEGUIAS_BASE,
  fetchYoutube,
  isGuideUrl,
  letterPageUrl,
  LETTERS,
  parseGamePage,
  parseLetterPage,
  parseSectionImages,
} from "./scrapers";
import {
  EDITION_KEYWORDS,
  extractEditionTokens,
  extractNumeralTokens,
  isNumeralToken,
  normalize,
  safeFilename,
  tokenizeGameTitle,
  unifyLanguagesDisplay,
  unifyPlatformDisplay,
  unifyReleaseDateDisplay,
} from "./utils";

const INDEX_TTL_MS = 168 * 3600 * 1000;
const SEARCH_LIMIT = 30;

// Caché en memoria (RAM) sincronizada con IndexedDB para filtrado en < 1 ms al escribir
const memoryIndex = new Map();
const fetchedLetters = new Set();
const inFlightLetters = new Map();
const indexListeners = new Set();

let initPromise = null;
let isIndexComplete = false;
let backgroundSyncRunning = false;

export function onIndexUpdate(listener) {
  indexListeners.add(listener);
  return () => indexListeners.delete(listener);
}

export function getIndexStatus() {
  return {
    count: memoryIndex.size,
    complete: isIndexComplete,
    syncing: backgroundSyncRunning || inFlightLetters.size > 0,
  };
}

function notifyIndexListeners() {
  const st = getIndexStatus();
  for (const fn of indexListeners) {
    try {
      fn(st);
    } catch {
      // ignore
    }
  }
}

async function fetchStaticPrebuiltIndex() {
  try {
    const base = import.meta.env.BASE_URL || "./";
    const res = await fetch(`${base}guides-index.json`, { cache: "no-cache" });
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data) && data.length > 50) return data;
  } catch {
    // ignore
  }
  return null;
}

function synthesizeBundlesInMemory() {
  const part1Map = new Map();
  const part2Map = new Map();
  const editionRe = /\b(?:hd-2d|hd\s+2d|remake|remaster|remastered|reimagined|hd|pixel|definitive|collection)\b/i;

  for (const item of memoryIndex.values()) {
    if (item.url.startsWith("bundle://")) continue;
    const m1 = item.name.match(/^(.+?)\s+(I|1)\s+(.+)$/i);
    if (m1 && editionRe.test(m1[3])) {
      const key = `${normalize(m1[1])}::${normalize(m1[3])}`;
      part1Map.set(key, { item, prefix: m1[1].trim(), isRoman: /^i$/i.test(m1[2]), suffix: m1[3].trim() });
    }
    const m2 = item.name.match(/^(.+?)\s+(II|2)\s+(.+)$/i);
    if (m2 && editionRe.test(m2[3])) {
      const key = `${normalize(m2[1])}::${normalize(m2[3])}`;
      part2Map.set(key, { item });
    }
  }

  for (const [key, p1] of part1Map.entries()) {
    const p2 = part2Map.get(key);
    if (!p2) continue;
    const combinedLabel = p1.isRoman
      ? `${p1.prefix} I & II ${p1.suffix}`
      : `${p1.prefix} 1 & 2 ${p1.suffix}`;
    const normCombined = normalize(combinedLabel);
    const rel1 = p1.item.url.replace(/^https?:\/\/(?:www\.)?eliteguias\.com\/guias\//i, "");
    const rel2 = p2.item.url.replace(/^https?:\/\/(?:www\.)?eliteguias\.com\/guias\//i, "");
    const bundleUrl = `bundle://eliteguias/${rel1}|${rel2}`;

    if (!memoryIndex.has(bundleUrl)) {
      memoryIndex.set(bundleUrl, {
        name: combinedLabel,
        url: bundleUrl,
        slug: normCombined.replace(/\s+/g, "-"),
        norm: normCombined,
        tokens: tokenizeGameTitle(combinedLabel, { dropConnectors: true }),
        editions: extractEditionTokens(combinedLabel),
      });
    }
  }
}

function populateMemory(entries) {
  for (const e of entries) {
    if (e && e.url && e.name) {
      memoryIndex.set(e.url, {
        name: e.name,
        url: e.url,
        slug: e.slug,
        norm: e.norm || normalize(e.name),
        tokens: tokenizeGameTitle(e.name, { dropConnectors: true }),
        editions: extractEditionTokens(e.name),
      });
    }
  }
  synthesizeBundlesInMemory();
}

async function ensureLetterFetched(letter) {
  const l = /^[a-z]$/i.test(letter) ? letter.toLowerCase() : "0";
  if (isIndexComplete || fetchedLetters.has(l)) return;

  if (inFlightLetters.has(l)) {
    await inFlightLetters.get(l);
    return;
  }

  const p = (async () => {
    const url = letterPageUrl(l);
    const html = await fetchText(url);
    const items = parseLetterPage(html, url);
    populateMemory(items);
    fetchedLetters.add(l);
    const allDone = LETTERS.every((x) => fetchedLetters.has(x));
    if (allDone) isIndexComplete = true;
    await upsertGuidesEntries(items, {
      complete: isIndexComplete,
      fetchedLetters: Array.from(fetchedLetters),
    });
    notifyIndexListeners();
  })().finally(() => {
    inFlightLetters.delete(l);
    notifyIndexListeners();
  });

  inFlightLetters.set(l, p);
  await p;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startBackgroundIndexSync() {
  if (backgroundSyncRunning || isIndexComplete) return;
  backgroundSyncRunning = true;
  notifyIndexListeners();

  (async () => {
    try {
      // 1) Intentar primero cargar portada de novedades (rápida, 1 petición)
      try {
        const latestUrl = `${ELITEGUIAS_BASE}/guias/guias.php`;
        const html = await fetchText(latestUrl);
        const items = parseLetterPage(html, latestUrl);
        if (items.length) {
          populateMemory(items);
          await upsertGuidesEntries(items, {
            complete: false,
            fetchedLetters: Array.from(fetchedLetters),
          });
          notifyIndexListeners();
        }
      } catch {
        // continuar con páginas por letra
      }

      // 2) Sincronizar progresivamente las letras restantes de 2 en 2 con pausa suave (evita HTTP 429 en proxies gratuitos)
      const pending = () => LETTERS.filter((l) => !fetchedLetters.has(l));
      while (pending().length > 0 && !isIndexComplete) {
        const batch = pending().slice(0, 2);
        await Promise.allSettled(batch.map((l) => ensureLetterFetched(l)));
        if (pending().length > 0) await sleep(320);
      }
    } finally {
      backgroundSyncRunning = false;
      notifyIndexListeners();
    }
  })();
}

async function initMemoryIndex() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    // 1) Cargar instantáneamente lo que ya exista en IndexedDB
    try {
      const [stored, meta] = await Promise.all([getAllGuidesIndex(), getMeta("guides_index")]);
      if (stored.length > 0) {
        populateMemory(stored);
        if (Array.isArray(meta?.fetched_letters)) {
          meta.fetched_letters.forEach((l) => fetchedLetters.add(l));
        }
        if (meta?.complete || stored.length > 900) {
          isIndexComplete = true;
          LETTERS.forEach((l) => fetchedLetters.add(l));
        }
        notifyIndexListeners();

        const age = meta?.updated_at ? Date.now() - Date.parse(meta.updated_at) : Infinity;
        if (isIndexComplete && age < INDEX_TTL_MS) {
          return;
        }
      }
    } catch {
      // IndexedDB bloqueado en modo privado estricto: seguimos en RAM
    }

    // 2) Cargar el índice estático pregenerado por GitHub Actions (public/guides-index.json)
    const prebuilt = await fetchStaticPrebuiltIndex();
    if (prebuilt && prebuilt.length > 50) {
      memoryIndex.clear();
      populateMemory(prebuilt);
      isIndexComplete = true;
      LETTERS.forEach((l) => fetchedLetters.add(l));
      notifyIndexListeners();
      saveGuidesIndex(prebuilt, { complete: true, fetchedLetters: LETTERS }).catch(() => {});
      return;
    }

    // 3) Si guides-index.json está vacío (ej. npm run dev local), lanzar sincronización progresiva en segundo plano
    if (!isIndexComplete) {
      startBackgroundIndexSync();
    }
  })();

  return initPromise;
}

export function warmUpGuidesIndex() {
  initMemoryIndex().catch(() => {});
}

export async function buildLiveGuidesIndex(onProgress) {
  memoryIndex.clear();
  fetchedLetters.clear();
  isIndexComplete = false;
  const total = LETTERS.length;
  let done = 0;

  for (let i = 0; i < LETTERS.length; i += 2) {
    const slice = LETTERS.slice(i, i + 2);
    await Promise.allSettled(slice.map((l) => ensureLetterFetched(l)));
    done = Math.min(total, i + 2);
    onProgress?.(done, total);
    if (done < total) await sleep(300);
  }

  if (memoryIndex.size === 0) {
    throw new Error("No se pudo descargar el índice de guías.");
  }

  const all = Array.from(memoryIndex.values());
  isIndexComplete = true;
  await saveGuidesIndex(all, { complete: true, fetchedLetters: LETTERS });
  notifyIndexListeners();
  return all;
}

function tokenMatchesDoc(qTok, isLastToken, totalQueryTokens, docTokens, docNorm) {
  // Si es número o romano ("1".."20"): exigir coincidencia de token entero (evita que "i" coincida con "vii" o "reimagined")
  if (isNumeralToken(qTok)) {
    if (docTokens.includes(qTok)) return true;
    // Solo si es una búsqueda de 1 única letra "i" o "v" que el usuario acaba de empezar a teclear
    if (isLastToken && totalQueryTokens === 1 && /^[ivx]$/.test(qTok)) {
      return docNorm.startsWith(qTok);
    }
    return false;
  }

  // Palabra normal o marcador de edición ("hd2d", "remake", "reimag", "dragon")
  if (docTokens.some((dt) => dt === qTok || dt.startsWith(qTok))) return true;
  if (qTok.length >= 4 && docTokens.some((dt) => dt.includes(qTok))) return true;

  // Palabras compuestas unidas o separadas (ej. "spiderman" vs "spider man", "hd2d" vs "hd 2d")
  if (qTok.length >= 4 && docTokens.join("").includes(qTok)) return true;

  return false;
}

function scoreGuideMatch(qTokens, queryEditions, queryNumerals, rawNorm, doc) {
  const docTokens = doc.tokens || tokenizeGameTitle(doc.name, { dropConnectors: true });
  const docNorm = doc.norm || normalize(doc.name);

  for (let i = 0; i < qTokens.length; i += 1) {
    const qt = qTokens[i];
    const isLast = i === qTokens.length - 1;
    if (!tokenMatchesDoc(qt, isLast, qTokens.length, docTokens, docNorm)) {
      return null;
    }
  }

  const docEditions = doc.editions || extractEditionTokens(doc.name);
  const docNumerals = extractNumeralTokens(doc.name);
  let score = 100;

  // Coincidencia exacta canónica (ej. "dragon quest 1 2 hd2d remake" == "Dragon Quest I & II HD-2D Remake")
  if (docTokens.join(" ") === qTokens.join(" ") || docNorm === rawNorm) {
    score += 120;
  } else if (docTokens.slice(0, qTokens.length).join(" ") === qTokens.join(" ") || docNorm.startsWith(rawNorm)) {
    score += 75;
  } else if (docTokens[0] === qTokens[0] || docTokens[0]?.startsWith(qTokens[0])) {
    score += 40;
  }

  // Coincidencia exacta en cantidad de números de entrega ("I & II" tiene ["1","2"], mientras "I" solo ["1"])
  if (queryNumerals.length > 0) {
    if (docNumerals.length === queryNumerals.length && queryNumerals.every((n) => docNumerals.includes(n))) {
      score += 55;
    } else {
      score -= 20;
    }
  }

  // Prioridad a ediciones modernas Remake / Reimagined / HD-2D cuando el usuario las escribe o busca sagas actuales
  if (queryEditions.length > 0) {
    const matchedEd = queryEditions.filter((e) => docEditions.includes(e)).length;
    score += matchedEd * 45;
  } else if (docEditions.some((e) => EDITION_KEYWORDS.has(e))) {
    // Pequeño impulso para que los remakes recientes no queden enterrados debajo de originales de hace 25 años por tener el nombre más largo
    score += 8;
  }

  // Penalizar exceso de tokens irrelevantes sin penalizar palabras de edición modernas
  const nonEditionExtraTokens = Math.max(0, docTokens.filter((t) => !EDITION_KEYWORDS.has(t)).length - qTokens.length);
  score -= nonEditionExtraTokens * 4;

  return {
    score,
    name: doc.name,
    url: doc.url,
    slug: doc.slug,
    tokensSig: docTokens.join(" "),
  };
}

function filterMemoryIndex(rawQuery) {
  const rawNorm = normalize(rawQuery);
  const qTokens = tokenizeGameTitle(rawQuery, { dropConnectors: true });
  if (!qTokens.length) return [];

  const queryEditions = extractEditionTokens(rawQuery);
  const queryNumerals = extractNumeralTokens(rawQuery);

  const matches = [];
  for (const doc of memoryIndex.values()) {
    const m = scoreGuideMatch(qTokens, queryEditions, queryNumerals, rawNorm, doc);
    if (m) matches.push(m);
  }

  matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "es"));
  return matches.slice(0, SEARCH_LIMIT);
}

export async function searchGames(q) {
  const term = normalize(q);
  if (!term) return [];

  await initMemoryIndex();

  if (!isIndexComplete) {
    const firstChar = term[0];
    const primaryLetter = /^[a-z]$/.test(firstChar) ? firstChar : "0";
    const needed = [];

    if (!fetchedLetters.has(primaryLetter)) needed.push(primaryLetter);
    if (term.length >= 3 && !term.startsWith("the ") && primaryLetter !== "t" && !fetchedLetters.has("t")) {
      needed.push("t");
    }

    if (needed.length > 0) {
      await Promise.allSettled(needed.map((l) => ensureLetterFetched(l)));
    }
    startBackgroundIndexSync();
  }

  const rawGuideMatches = filterMemoryIndex(q);
  const guideMatches = rawGuideMatches.map(({ name, url, slug }) => ({
    name,
    url,
    slug,
    hasGuide: true,
  }));

  const qTokensSig = tokenizeGameTitle(q, { dropConnectors: true }).join(" ");
  const hasExactCanonicalGuide = rawGuideMatches.some((g) => g.tokensSig === qTokensSig);

  // Si la consulta tiene >= 3 letras y no hay coincidencia canónica exacta o hay pocos resultados en Eliteguías,
  // consultar también el catálogo universal (Steam Store + Wikidata Full-Text) para títulos recientes o sin guía.
  if (term.length >= 3 && (!hasExactCanonicalGuide || guideMatches.length < 6)) {
    const existingSigs = new Set();
    for (const g of rawGuideMatches) {
      existingSigs.add(g.tokensSig);
      existingSigs.add(normalize(g.name));
    }
    const catalogMatches = await searchUniversalGamesCatalog(q, existingSigs);
    return [...guideMatches, ...catalogMatches].slice(0, SEARCH_LIMIT);
  }

  return guideMatches;
}

async function fetchScreenshotsFromFirstSection(sections) {
  for (const group of sections || []) {
    for (const item of group.items || []) {
      if (item.url.includes("eliteguias.com")) {
        try {
          return parseSectionImages(await fetchSectionHtmlCached(item.url), item.url, 8);
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

/**
 * Carga ultrarrápida de la ficha base (portada, info y todas las secciones de la guía en < 0.8s)
 * sin bloquear la pantalla esperando a Metacritic, HLTB o YouTube.
 */
async function buildBundledEliteguiasGame(bundleUrl, fallbackName = "") {
  const payload = bundleUrl.replace(/^bundle:\/\/eliteguias\//i, "");
  const relParts = payload.split("|").map((s) => s.trim()).filter(Boolean);
  if (relParts.length < 2) {
    throw new Error("Bundle de guías no válido.");
  }

  const fullUrls = relParts.map((rel) =>
    /^https?:\/\//i.test(rel) ? rel : `${ELITEGUIAS_BASE}/guias/${rel.replace(/^\/+/, "")}`,
  );

  const htmlPages = await Promise.all(fullUrls.map((u) => fetchText(u, { timeoutMs: 9000 })));
  const parsedGames = htmlPages.map((html, idx) => parseGamePage(html, fullUrls[idx]));

  const first = parsedGames[0];
  let combinedTitle = fallbackName;
  if (!combinedTitle) {
    const m1 = first.title.match(/^(.+?)\s+(I|1)\s+(.+)$/i);
    combinedTitle = m1
      ? `${m1[1].trim()} ${/^i$/i.test(m1[2]) ? "I & II" : "1 & 2"} ${m1[3].trim()}`
      : parsedGames.map((g) => g.title).join(" & ");
  }

  // Unificar todas las secciones de Parte I y Parte II con numeración continua 1..N
  const mergedSections = [];
  let globalIdx = 0;
  parsedGames.forEach((pg, partIdx) => {
    const shortPartTag = parsedGames.length === 2 ? (partIdx === 0 ? "Parte I" : "Parte II") : `Parte ${partIdx + 1}`;
    const partHeader = pg.title || shortPartTag;
    for (const grp of pg.sections || []) {
      const groupLabel =
        grp.group && grp.group.toLowerCase() !== "guía"
          ? `${partHeader} · ${grp.group}`
          : partHeader;
      const renumberedItems = (grp.items || []).map((it) => {
        globalIdx += 1;
        return {
          ...it,
          index: globalIdx,
          filename: safeFilename(`${globalIdx} - [${shortPartTag}] ${it.name}`),
        };
      });
      if (renumberedItems.length > 0) {
        mergedSections.push({ group: groupLabel, items: renumberedItems });
      }
    }
  });

  const slug = normalize(combinedTitle).replace(/\s+/g, "-") || first.slug;
  return {
    url: bundleUrl,
    source_url: fullUrls[0],
    slug,
    title: combinedTitle,
    platform: first.platform || parsedGames[1]?.platform || null,
    developer: first.developer || parsedGames[1]?.developer || null,
    publisher: first.publisher || parsedGames[1]?.publisher || null,
    release: first.release || parsedGames[1]?.release || null,
    voices_languages: first.voices_languages || parsedGames[1]?.voices_languages || null,
    text_languages: first.text_languages || parsedGames[1]?.text_languages || null,
    banner: first.banner || parsedGames[1]?.banner || null,
    cover: null, // Forzar resolución de la carátula oficial del título conjunto ("I & II")
    cover_art: null,
    sections: mergedSections,
    has_text_guide: mergedSections.some((g) => g.items.some((it) => it.kind === "guide")),
    is_catalog_only: false,
    metacritic_score: null,
    metacritic_link: null,
    youtube_embed: null,
    youtube_link: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${combinedTitle} gameplay español`)}`,
    hltb: null,
    screenshots: [],
    extras_loaded: false,
    cached_at: new Date().toISOString(),
  };
}

export async function getGame(url, refresh = false, fallbackName = "") {
  const cleanUrl = (url || "").trim();
  const isCatalogUrl = cleanUrl.startsWith("catalog://wikidata/") || cleanUrl.startsWith("catalog://steam/");
  const isBundleUrl = cleanUrl.startsWith("bundle://eliteguias/");

  if (!isCatalogUrl && !isBundleUrl && !isGuideUrl(cleanUrl)) {
    throw new Error("La URL debe pertenecer a una guía válida o ficha del catálogo");
  }

  const previousCached = await getCachedGame(cleanUrl).catch(() => null);
  if (!refresh && previousCached && !hasMojibake(previousCached.title)) {
    recordRecentGame(previousCached).catch(() => {});
    return previousCached;
  }

  let baseGame;
  if (isCatalogUrl) {
    baseGame = await buildCatalogOnlyGame(cleanUrl, fallbackName);
  } else if (isBundleUrl) {
    baseGame = await buildBundledEliteguiasGame(cleanUrl, fallbackName);
  } else {
    const html = await fetchText(cleanUrl, { timeoutMs: 8000 });
    const game = parseGamePage(html, cleanUrl);
    baseGame = {
      ...game,
      is_catalog_only: false,
      metacritic_score: null,
      metacritic_link: null,
      youtube_embed: null,
      youtube_link: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${game.title} gameplay español`)}`,
      hltb: null,
      screenshots: [],
      extras_loaded: false,
      cached_at: new Date().toISOString(),
    };
  }

  baseGame.original_title = baseGame.original_title || baseGame.title;
  if (previousCached) {
    baseGame.original_title = previousCached.original_title || baseGame.original_title;
    if (previousCached.ficha_locked) {
      baseGame.ficha_locked = true;
      baseGame.ficha_locked_ts = previousCached.ficha_locked_ts;
    }
    if (previousCached.manual_json_override) {
      baseGame.manual_json_override = true;
    }
    if (previousCached.json_protected_fields) {
      baseGame.json_protected_fields = { ...previousCached.json_protected_fields };
      const jp = previousCached.json_protected_fields;
      if (jp.title && previousCached.title) baseGame.title = previousCached.title;
      if (jp.english_title && previousCached.english_title) baseGame.english_title = previousCached.english_title;
      if (jp.platform && previousCached.platform) baseGame.platform = previousCached.platform;
      if (jp.developer && previousCached.developer) baseGame.developer = previousCached.developer;
      if (jp.publisher && previousCached.publisher) baseGame.publisher = previousCached.publisher;
      if (jp.release && previousCached.release) baseGame.release = previousCached.release;
      if (jp.voices_languages && previousCached.voices_languages) baseGame.voices_languages = previousCached.voices_languages;
      if (jp.text_languages && previousCached.text_languages) baseGame.text_languages = previousCached.text_languages;
      if (jp.cover_art && (previousCached.custom_cover_art || previousCached.cover_art)) {
        baseGame.cover_art = previousCached.custom_cover_art || previousCached.cover_art;
        baseGame.custom_cover_art = previousCached.custom_cover_art || previousCached.cover_art;
      }
      if (jp.metacritic_score && previousCached.metacritic_score != null) {
        baseGame.metacritic_score = previousCached.metacritic_score;
      }
      if (jp.metacritic_link && previousCached.metacritic_link) {
        baseGame.metacritic_link = previousCached.metacritic_link;
      }
      if (jp.hltb && previousCached.hltb) {
        baseGame.hltb = previousCached.hltb;
        baseGame.hltb_id = previousCached.hltb_id || previousCached.hltb?.hltbId || null;
      }
      if (jp.youtube_embed && previousCached.youtube_embed) {
        baseGame.youtube_embed = previousCached.youtube_embed;
      }
      if (jp.screenshots && previousCached.screenshots?.length) {
        baseGame.screenshots = previousCached.screenshots;
      }
    }
    if (previousCached.custom_title) {
      baseGame.custom_title = previousCached.custom_title;
      baseGame.title = previousCached.custom_title;
    }
    if (previousCached.metacritic_title) {
      baseGame.metacritic_title = previousCached.metacritic_title;
    }
    if (previousCached.english_title) {
      baseGame.english_title = previousCached.english_title;
    }
    if (previousCached.voices_languages && !baseGame.voices_languages) {
      baseGame.voices_languages = previousCached.voices_languages;
    }
    if (previousCached.text_languages && !baseGame.text_languages) {
      baseGame.text_languages = previousCached.text_languages;
    }
    if (previousCached.custom_screenshots && previousCached.screenshots?.length) {
      baseGame.custom_screenshots = true;
      baseGame.screenshots = previousCached.screenshots;
    }
    if (previousCached.attempted_sections && !refresh) {
      baseGame.attempted_sections = previousCached.attempted_sections;
    }
    if (previousCached.custom_cover_art) {
      baseGame.custom_cover_art = previousCached.custom_cover_art;
      baseGame.cover_art = previousCached.custom_cover_art;
    }
    if (previousCached.custom_metacritic_query) {
      baseGame.custom_metacritic_query = previousCached.custom_metacritic_query;
    }
    if (previousCached.custom_hltb_query) {
      baseGame.custom_hltb_query = previousCached.custom_hltb_query;
    }
    if (previousCached.hltb_id) {
      baseGame.hltb_id = previousCached.hltb_id;
    }
    if (previousCached.hltb && !baseGame.hltb) {
      baseGame.hltb = previousCached.hltb;
    }
    if (previousCached.metacritic_link && !baseGame.metacritic_link) {
      baseGame.metacritic_link = previousCached.metacritic_link;
      if (previousCached.metacritic_score != null && baseGame.metacritic_score == null) {
        baseGame.metacritic_score = previousCached.metacritic_score;
      }
    }
    if (previousCached.custom_trophies_query) {
      baseGame.custom_trophies_query = previousCached.custom_trophies_query;
    }
    if (previousCached.trophies_source) {
      baseGame.trophies_source = previousCached.trophies_source;
    }
  }
  await saveCachedGame(baseGame);
  recordRecentGame(baseGame).catch(() => {});
  return baseGame;
}

/**
 * Enriquecimiento no bloqueante en segundo plano: Metacritic, HLTB, YouTube y capturas
 * van apareciendo conforme responde cada servicio sin frenar la navegación ni la descarga de PDFs.
 */
/**
 * Enriquecimiento con Cerrojo Permanente por Apartado (`attempted_sections` en IndexedDB + Bóveda KV):
 *  - Si `sections` es null (primera visita histórica al juego): ejecuta solo los apartados que NUNCA se hayan intentado antes,
 *    respetando el interruptor global `getManualAiOnlyMode()` (0 tokens IA si está en modo manual) y sellando cada apartado
 *    en `attempted_sections` para que jamás vuelva a reintentarse automáticamente si quedó vacío.
 *  - Si `sections` es un array explícito (ej. `["screenshots"]`, `["video"]`, `["metadata"]`, `["scores"]`, `["all"]`) lanzado
 *    por clic manual del usuario: ejecuta ÚNICAMENTE esos apartados solicitados sin tocar los demás!
 */
export async function enrichGameExtras(baseGame, onPartialUpdate, { sections = null, manualAi = false, bypassJsonProtection = false } = {}) {
  if (!baseGame || !baseGame.url || baseGame.ficha_locked) return baseGame;
  const title = baseGame.title || baseGame.slug.replace(/-/g, " ");
  const releaseText = baseGame.release || "";
  let current = {
    ...baseGame,
    attempted_sections: { ...(baseGame.attempted_sections || {}) },
  };

  const jp = current.json_protected_fields || {};
  const isLegacyFullJson = Boolean(current.manual_json_override && Object.keys(jp).length === 0);
  const isJsonLockedField = (fieldKey, hasNonEmptyVal) =>
    !bypassJsonProtection && Boolean(jp[fieldKey] || (isLegacyFullJson && hasNonEmptyVal));

  const isExplicitManual = Array.isArray(sections) && sections.length > 0;
  const wantAllExplicit = isExplicitManual && sections.includes("all");
  const shouldRunSection = (secKey, alreadyHasValue) => {
    if (secKey === "video" && isJsonLockedField("youtube_embed", Boolean(current.youtube_embed))) return false;
    if (secKey === "screenshots" && isJsonLockedField("screenshots", Boolean(current.screenshots?.length))) return false;
    if (secKey === "cover" && isJsonLockedField("cover_art", Boolean(current.custom_cover_art || current.cover_art))) return false;
    if (
      secKey === "metadata" &&
      isJsonLockedField("platform", Boolean(current.platform)) &&
      isJsonLockedField("developer", Boolean(current.developer)) &&
      isJsonLockedField("publisher", Boolean(current.publisher)) &&
      isJsonLockedField("release", Boolean(current.release)) &&
      isJsonLockedField("voices_languages", Boolean(current.voices_languages)) &&
      isJsonLockedField("text_languages", Boolean(current.text_languages))
    ) {
      return false;
    }
    if (
      secKey === "scores" &&
      isJsonLockedField("metacritic_score", current.metacritic_score != null) &&
      isJsonLockedField("hltb", Boolean(current.hltb))
    ) {
      return false;
    }
    if (wantAllExplicit) return true;
    if (isExplicitManual) return sections.includes(secKey);
    if (alreadyHasValue) return false;
    return !current.attempted_sections?.[secKey];
  };

  const allowAiForMetadata = manualAi || (wantAllExplicit ? true : !getManualAiOnlyMode());

  const runVideo = shouldRunSection("video", Boolean(current.youtube_embed));
  const runMetadata = shouldRunSection(
    "metadata",
    Boolean(
      current.platform &&
        current.developer &&
        current.publisher &&
        current.release &&
        !isYearOnlyReleaseDate(current.release) &&
        current.voices_languages &&
        current.text_languages,
    ),
  );
  const runScreenshots = shouldRunSection("screenshots", (current.screenshots?.length || 0) >= 9);
  const runCover = shouldRunSection("cover", Boolean(current.custom_cover_art || current.cover_art));
  const runScores = shouldRunSection("scores", Boolean(current.metacritic_score != null && current.hltb));

  if (!runVideo && !runMetadata && !runScreenshots && !runCover && !runScores) {
    if (!current.extras_loaded || current.extras_version !== 11) {
      current = { ...current, extras_loaded: true, extras_version: 11, cached_at: new Date().toISOString() };
      await saveCachedGame(current);
    }
    return current;
  }

  const applyPatch = (rawPatch) => {
    const safePatch = { ...rawPatch };
    // Blindaje absoluto: ningún dato cargado/actualizado por JSON puede ser sobrescrito por IA ni por refrescos automáticos
    if (isJsonLockedField("title", Boolean(current.title))) delete safePatch.title;
    if (isJsonLockedField("english_title", Boolean(current.english_title))) delete safePatch.english_title;
    if (isJsonLockedField("platform", Boolean(current.platform))) delete safePatch.platform;
    if (isJsonLockedField("developer", Boolean(current.developer))) delete safePatch.developer;
    if (isJsonLockedField("publisher", Boolean(current.publisher))) delete safePatch.publisher;
    if (isJsonLockedField("release", Boolean(current.release))) delete safePatch.release;
    if (isJsonLockedField("voices_languages", Boolean(current.voices_languages))) delete safePatch.voices_languages;
    if (isJsonLockedField("text_languages", Boolean(current.text_languages))) delete safePatch.text_languages;
    if (isJsonLockedField("cover_art", Boolean(current.custom_cover_art || current.cover_art))) {
      delete safePatch.cover_art;
      delete safePatch.custom_cover_art;
    }
    if (isJsonLockedField("metacritic_score", current.metacritic_score != null)) delete safePatch.metacritic_score;
    if (isJsonLockedField("metacritic_link", Boolean(current.metacritic_link))) delete safePatch.metacritic_link;
    if (isJsonLockedField("hltb", Boolean(current.hltb))) {
      delete safePatch.hltb;
      delete safePatch.hltb_id;
    }
    if (isJsonLockedField("youtube_embed", Boolean(current.youtube_embed))) delete safePatch.youtube_embed;
    if (isJsonLockedField("screenshots", Boolean(current.screenshots?.length))) delete safePatch.screenshots;

    current = {
      ...current,
      ...safePatch,
      attempted_sections: { ...(current.attempted_sections || {}), ...(safePatch.attempted_sections || {}) },
      cached_at: new Date().toISOString(),
    };
    onPartialUpdate?.(current);
  };

  const markAttempted = (secKey, statusVal) => {
    current.attempted_sections = { ...(current.attempted_sections || {}), [secKey]: statusVal };
  };

  const needWd = runMetadata || runScreenshots || runCover || runScores;
  const wdPromise = needWd ? resolveWikidataGameIds(title, releaseText) : Promise.resolve(null);

  await Promise.allSettled([
    runVideo
      ? fetchYoutube(title)
          .then((yt) => {
            markAttempted("video", yt?.youtube_embed ? "ok" : "empty");
            if (yt) applyPatch(yt);
          })
          .catch(() => markAttempted("video", "empty"))
      : Promise.resolve(),
    needWd
      ? wdPromise.then(async (wdInfo) => {
          if (wdInfo?.englishTitle && !current.english_title) {
            applyPatch({ english_title: wdInfo.englishTitle });
          }
          await Promise.allSettled([
            runMetadata
              ? resolveMissingGameMetadata(
                  bypassJsonProtection && isExplicitManual
                    ? { ...current, platform: "", developer: "", publisher: "", release: "", voices_languages: "", text_languages: "" }
                    : current,
                  wdInfo,
                  {
                    allowAi: allowAiForMetadata && (!current.attempted_sections?.metadata_ai || manualAi || wantAllExplicit || bypassJsonProtection),
                  },
                )
                  .then((metaFields) => {
                    markAttempted("metadata", "done");
                    if (allowAiForMetadata) markAttempted("metadata_ai", "done");
                    if (metaFields && Object.keys(metaFields).length > 0) {
                      applyPatch(metaFields);
                    }
                  })
                  .catch(() => {
                    markAttempted("metadata", "empty");
                    if (allowAiForMetadata) markAttempted("metadata_ai", "empty");
                  })
              : Promise.resolve(),
            runScreenshots
              ? resolveGameplayScreenshots(current, wdInfo, 9)
                  .then((screenshots) => {
                    markAttempted("screenshots", screenshots?.length ? "ok" : "empty");
                    if (screenshots?.length) {
                      applyPatch({ screenshots });
                    }
                  })
                  .catch(() => markAttempted("screenshots", "empty"))
              : Promise.resolve(),
            runCover
              ? (baseGame.custom_cover_art
                  ? Promise.resolve(baseGame.custom_cover_art)
                  : resolveGameCoverArt(current, wdInfo)
                )
                  .then((coverArt) => {
                    markAttempted("cover", coverArt ? "ok" : "empty");
                    if (coverArt) {
                      applyPatch({ cover_art: coverArt });
                    }
                  })
                  .catch(() => markAttempted("cover", "empty"))
              : Promise.resolve(),
            runScores
              ? Promise.allSettled([
                  (baseGame.custom_metacritic_query
                    ? resolveMetacriticByCustomInput(baseGame.custom_metacritic_query)
                    : resolveMetacriticData(title, releaseText, wdInfo)
                  ).then((meta) => {
                    if (meta && (meta.metacritic_score != null || meta.metacritic_link || meta.metacritic_title)) {
                      applyPatch(meta);
                    }
                  }),
                  (baseGame.custom_hltb_query || baseGame.hltb_id
                    ? resolveHltbByCustomInput(baseGame.custom_hltb_query || String(baseGame.hltb_id)).then((r) => r?.hltb || null)
                    : resolveHltbData(title, releaseText, wdInfo)
                  ).then((hltb) => {
                    if (hltb) {
                      const code = hltb.hltbId || baseGame.hltb_id || null;
                      applyPatch({
                        hltb: code ? { ...hltb, hltbId: String(code) } : hltb,
                        ...(code ? { hltb_id: String(code) } : {}),
                      });
                    }
                  }),
                ]).then(() => markAttempted("scores", "done"))
              : Promise.resolve(),
          ]);
        })
      : Promise.resolve(),
  ]);

  current = {
    ...current,
    original_title: current.original_title || baseGame.title,
    extras_loaded: true,
    extras_version: 11,
    cached_at: new Date().toISOString(),
  };
  await saveCachedGame(current);
  recordRecentGame(current).catch(() => {});
  const bestCover = current.custom_cover_art || current.cover_art || current.cover || current.banner || null;
  getFavorite(current.url)
    .then((fav) => {
      if (fav) {
        return saveFavorite({
          ...fav,
          name: current.title || fav.name,
          cover: bestCover || fav.cover,
          platform: current.platform || fav.platform,
          release: current.release || fav.release || null,
          metacritic_score: current.metacritic_score ?? fav.metacritic_score,
          hltb_main: current.hltb?.main ?? fav.hltb_main,
        });
      }
      return null;
    })
    .catch(() => {});
  getPlaying(current.url)
    .then((play) => {
      if (play) {
        return savePlaying({
          ...play,
          name: current.title || play.name,
          cover: bestCover || play.cover,
          platform: current.platform || play.platform,
          release: current.release || play.release || null,
          metacritic_score: current.metacritic_score ?? play.metacritic_score,
          hltb_main: current.hltb?.main ?? play.hltb_main,
        });
      }
      return null;
    })
    .catch(() => {});
  scheduleAutoCloudSync();
  onPartialUpdate?.(current);
  return current;
}

export async function getOrCreateSectionPdf(url, filename, { gameTitle = "", gameUrl = "", forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = await getCachedPdf(url);
    if (cached?.pdfBytes && cached.layoutVersion === PDF_LAYOUT_VERSION) {
      return {
        bytes: cached.pdfBytes instanceof Uint8Array ? cached.pdfBytes : new Uint8Array(cached.pdfBytes),
        filename: safeFilename(filename || cached.filename || "seccion"),
        pageCount: cached.pageCount || 1,
        wordCount: cached.wordCount || 0,
        hasUnavailableText: !!cached.hasUnavailableText,
        isNonTextResource: !!cached.isNonTextResource,
      };
    }
  }

  const cleanName = safeFilename(filename || "seccion");
  if (forceRefresh) await deleteCachedPdf(url).catch(() => {});
  const rendered = await renderSectionPdfBytes(url, cleanName, gameTitle, forceRefresh);
  await saveCachedPdf(url, {
    gameUrl,
    layoutVersion: PDF_LAYOUT_VERSION,
    filename: cleanName,
    pdfBytes: rendered.pdfBytes,
    plainText: rendered.plainText || "",
    pageCount: rendered.pageCount,
    wordCount: rendered.wordCount,
    hasUnavailableText: rendered.hasUnavailableText,
    isNonTextResource: !!rendered.isNonTextResource,
  });

  return {
    bytes: rendered.pdfBytes,
    filename: cleanName,
    pageCount: rendered.pageCount,
    wordCount: rendered.wordCount,
    hasUnavailableText: rendered.hasUnavailableText,
    isNonTextResource: !!rendered.isNonTextResource,
  };
}

export async function fetchPdfBlob(url, name, _inline = false, gameTitle = "", gameUrl = "") {
  const { bytes } = await getOrCreateSectionPdf(url, name, { gameTitle, gameUrl });
  return new Blob([bytes], { type: "application/pdf" });
}

export async function generateSelectedSectionPdfs(items, gameTitle, onProgress, { forceRefreshUrls = null, gameUrl = "" } = {}) {
  const results = new Array(items.length);
  const failedMap = new Map();
  let done = 0;
  let cursor = 0;

  // Paso 1: Generación controlada (concurrencia 2 para máxima estabilidad en guías de 25-60 apartados)
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      const name = safeFilename(item.filename || item.name || `${idx + 1} - Seccion`);
      const mustForce = forceRefreshUrls ? forceRefreshUrls.has(item.url) : false;
      onProgress?.({ phase: "generating", current: name, done, total: items.length });
      try {
        let res = await getOrCreateSectionPdf(item.url, name, { gameTitle, gameUrl, forceRefresh: mustForce });
        // Si el PDF venía de caché o salió con incidencia (< 60 palabras / "Contenido no disponible" / 0 págs), regenerarlo automáticamente desde cero
        if (!mustForce && !res.isNonTextResource && (res.pageCount === 0 || res.hasUnavailableText || (res.wordCount > 0 && res.wordCount < 60))) {
          onProgress?.({ phase: "healing", current: `Regenerando ${name}…`, done, total: items.length });
          res = await getOrCreateSectionPdf(item.url, name, { gameTitle, gameUrl, forceRefresh: true });
        }
        results[idx] = { index: item.index, url: item.url, filename: `${name}.pdf`, bytes: res.bytes, item };
      } catch (err) {
        failedMap.set(idx, { idx, item, name, reason: err?.message || "Error de descarga" });
      } finally {
        done += 1;
        onProgress?.({ phase: "generating", current: name, done, total: items.length });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(2, items.length) }, () => worker()));

  // Paso 2: Si algún apartado falló en la primera pasada, volver a crear automáticamente los PDFs con problemas (hasta 2 rondas secuenciales con pausa)
  for (let attempt = 1; attempt <= 2 && failedMap.size > 0; attempt += 1) {
    resetProxyCooldowns();
    await new Promise((r) => setTimeout(r, 700 * attempt));
    const pendingEntries = Array.from(failedMap.values());
    let fixedInPass = 0;

    for (let k = 0; k < pendingEntries.length; k += 1) {
      const { idx, item, name } = pendingEntries[k];
      onProgress?.({
        phase: "healing",
        current: `Reintentando (${attempt}/2): ${name}…`,
        done: items.length - failedMap.size + fixedInPass,
        total: items.length,
      });
      try {
        const res = await getOrCreateSectionPdf(item.url, name, { gameTitle, gameUrl, forceRefresh: true });
        results[idx] = { index: item.index, url: item.url, filename: `${name}.pdf`, bytes: res.bytes, item };
        failedMap.delete(idx);
        fixedInPass += 1;
      } catch (err) {
        failedMap.set(idx, { idx, item, name, reason: err?.message || "Error al regenerar PDF" });
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  }

  const failed = Array.from(failedMap.values()).map((f) => ({
    filename: `${f.name}.pdf`,
    url: f.item.url,
    index: f.item.index,
    reason: f.reason,
  }));

  return { pdfs: results.filter(Boolean), failed };
}

export async function buildIndividualZipBlob(pdfEntries, onProgress) {
  const zip = new JSZip();
  const used = new Set();

  for (const entry of pdfEntries) {
    const base = safeFilename(entry.filename.replace(/\.pdf$/i, ""));
    let finalName = `${base}.pdf`;
    let suffix = 2;
    while (used.has(finalName.toLowerCase())) finalName = `${base} (${suffix++}).pdf`;
    used.add(finalName.toLowerCase());
    zip.file(finalName, entry.bytes);
  }

  return zip.generateAsync(
    { type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } },
    (meta) => {
      onProgress?.({
        phase: "zipping",
        current: `Comprimiendo ZIP (${Math.round(meta.percent)}%)…`,
        done: pdfEntries.length,
        total: pdfEntries.length,
      });
    },
  );
}

export function triggerDownload(href, filename) {
  const a = document.createElement("a");
  a.href = href;
  if (filename !== undefined) a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  triggerDownload(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 45000);
}

export function apiErrorMessage(err) {
  return err?.message || "Error inesperado";
}


/**
 * Comprime el PDF único unido dentro de un archivo .zip cuando supera el umbral de tamaño.
 */
export async function buildSinglePdfZipBlob(pdfFilename, pdfBytes, onProgress) {
  const zip = new JSZip();
  const cleanName = pdfFilename.toLowerCase().endsWith(".pdf") ? pdfFilename : `${pdfFilename}.pdf`;
  zip.file(cleanName, pdfBytes);
  return zip.generateAsync(
    { type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } },
    (meta) => {
      onProgress?.({
        phase: "zipping",
        current: `Comprimiendo PDF único en ZIP (${Math.round(meta.percent)}%)…`,
        done: 1,
        total: 1,
      });
    },
  );
}

/**
 * Si el archivo .zip supera maxPartMb, divide el propio ZIP en partes multivolumen estándar
 * (.zip.001, .zip.002, ...) compatibles con 7-Zip, WinRAR, PeaZip, Bandizip, Keka, etc.
 */
export function splitZipBlobIntoParts(zipBlob, baseZipName, maxPartMb = 50) {
  const cleanZip = baseZipName.toLowerCase().endsWith(".zip") ? baseZipName : `${baseZipName}.zip`;
  const maxBytes = Math.floor(maxPartMb * 1024 * 1024);
  if (!maxPartMb || maxPartMb <= 0 || zipBlob.size <= maxBytes) {
    return [
      {
        filename: cleanZip,
        blob: zipBlob,
        sizeMb: Number((zipBlob.size / (1024 * 1024)).toFixed(2)),
      },
    ];
  }

  const parts = [];
  let offset = 0;
  let partNum = 1;
  while (offset < zipBlob.size) {
    const end = Math.min(zipBlob.size, offset + maxBytes);
    const slice = zipBlob.slice(offset, end, "application/octet-stream");
    const ext = String(partNum).padStart(3, "0");
    parts.push({
      filename: `${cleanZip}.${ext}`,
      blob: slice,
      sizeMb: Number((slice.size / (1024 * 1024)).toFixed(2)),
    });
    offset = end;
    partNum += 1;
  }
  return parts;
}


// ------------------------------------------------ Trofeos PS5 / PS4 (LaPS4.com <-> GamerBase.net)
/**
 * Obtiene o completa progresivamente los trofeos del juego:
 *  - mode = "cached" (por defecto al abrir ficha): devuelve caché local si existe; si está incompleta o vacía, carga por lotes.
 *  - mode = "missing_only" (botón Actualizar de la sección Trofeos): NO borra lo que ya está bien; si p. ej. tienes 15 de 53 trofeos,
 *    o falta alguna fila "--" en Datos del Platino, o faltan iconos reales de PlayStation, completa ÚNICAMENTE lo que falte!
 *  - mode = "full_reset" (botón Actualizar de arriba del todo de la ficha): regenera la ficha y trofeos desde cero.
 */
async function persistTrophyAttemptLockOnGame(gameUrl, statusValue) {
  if (!gameUrl) return;
  try {
    const g = await getCachedGame(gameUrl);
    if (!g) return;
    if (g.attempted_sections?.trophies_auto === statusValue) return;
    await saveCachedGame({
      ...g,
      attempted_sections: { ...(g.attempted_sections || {}), trophies_auto: statusValue },
      cached_at: new Date().toISOString(),
    });
  } catch {
    // ignore
  }
}

export async function getOrFetchGameTrophies(
  game,
  modeOrBool = "cached",
  { onPartialData = null, manualAi = false, bypassJsonProtection = false } = {},
) {
  if (!game?.url) return null;
  if (!shouldCheckTrophiesForGame(game) && !game.custom_trophies_query) return null;

  const mode =
    typeof modeOrBool === "boolean" ? (modeOrBool ? "full_reset" : "cached") : modeOrBool || "cached";

  const storedGameForLock = await getCachedGame(game.url).catch(() => null);
  const effectiveGame = storedGameForLock ? { ...storedGameForLock, ...game } : game;

  const cached = mode === "full_reset" ? null : await getCachedTrophies(game.url, effectiveGame);
  const cachedData = cached?.data?.trophies?.length ? cached.data : null;

  // Mostrar SIEMPRE al instante (0 ms) los trofeos guardados en local sin dejar jamás la sección vacía buscando!
  if (cachedData) {
    onPartialData?.(cachedData);
  }

  if (effectiveGame?.ficha_locked) {
    return cachedData;
  }

  const hasAnyLockedManualTrophy = Boolean(
    cachedData?.trophies?.some(
      (t) => t?.iconLocked || t?.nameLocked || (t?.jsonProtectedFields && Object.keys(t.jsonProtectedFields).length > 0),
    ),
  );
  const isManualTrophyList =
    !bypassJsonProtection &&
    Boolean(
      cachedData?.manual_override ||
        cachedData?.auto_locked ||
        effectiveGame?.manual_json_override ||
        (effectiveGame?.json_protected_fields && Object.keys(effectiveGame.json_protected_fields).length > 0) ||
        hasAnyLockedManualTrophy,
    );

  // REGLA SAGRADA: Si los trofeos o la ficha proceden de JSON o tienen iconos/nombres manuales bloqueados,
  // devolver `cachedData` DE INMEDIATO al entrar en la ficha SIN lanzar ninguna búsqueda web ni de IA!
  if (mode === "cached" && isManualTrophyList) {
    return cachedData;
  }

  if (mode === "cached" && cachedData && hasIncompletePlatinumSpecs(cachedData.specs)) {
    try {
      const healedSpecs = await resolveMissingPlatinumSpecs(effectiveGame, cachedData, {
        allowAi: !getManualAiOnlyMode(),
      });
      cachedData.specs = healedSpecs;
      await saveCachedTrophies(game.url, cachedData);
    } catch {
      cachedData.specs = normalizeSpecsObject(
        cachedData.specs || {},
        cachedData.trophies.filter((t) => !t.dlcGroup),
        effectiveGame?.hltb || null,
      );
    }
  }

  const wasInterruptedPartial =
    Boolean(cachedData) &&
    (Boolean(cachedData.partialLoading) ||
      (!cachedData.completedAllBatches &&
        Number(cachedData.expectedTotalTrophies) > cachedData.trophies.length));

  // CERROJO PERMANENTE EN INDEXEDDB + BÓVEDA KV:
  // Si estamos en apertura automática (`mode === "cached"`, `!manualAi`):
  //   1) Si ya hay trofeos guardados (y no era un lote a medias que el usuario esté reanudando con IA permitida), devolver al instante (0 tokens).
  //   2) Si este juego YA se intentó consultar una vez en la historia (`attempted_sections.trophies_auto`) y no tuvo trofeos o falló,
  //      JAMÁS volver a intentarlo automáticamente al entrar en la ficha: solo cuando el usuario pulse manualmente el botón de Trofeos!
  const storedGame = await getCachedGame(game.url).catch(() => null);
  const alreadyAttemptedOnce = Boolean(
    game.attempted_sections?.trophies_auto || storedGame?.attempted_sections?.trophies_auto,
  );

  if (mode === "cached" && !manualAi) {
    if (cachedData && (!wasInterruptedPartial || getManualAiOnlyMode())) {
      return cachedData;
    }
    if (!cachedData && (alreadyAttemptedOnce || isManualTrophyList)) {
      return null;
    }
  }

  if (wasInterruptedPartial && mode === "cached") {
    onPartialData?.(cachedData);
  }

  const effectiveExistingData =
    mode === "missing_only" || (mode === "cached" && wasInterruptedPartial) ? cachedData : null;

  if (mode === "missing_only" && cachedData && !manualAi) {
    const haveCount = cachedData.trophies.length;
    const expected = Number(cachedData.expectedTotalTrophies) || 0;
    const hasMissingSpecs = Object.values(cachedData.specs || {}).some((v) => !v || v === "--");
    const missingTrophyCount = expected > haveCount;

    if (isManualTrophyList || (!missingTrophyCount && !hasMissingSpecs)) {
      const cleanComplete = { ...cachedData, partialLoading: false, completedAllBatches: true };
      if (cachedData.partialLoading) {
        await saveCachedTrophies(game.url, cleanComplete);
      }
      if (!cleanComplete.iconsResolved) {
        const withIcons = await enrichCachedTrophiesIconsInBackground(game, cleanComplete);
        if (withIcons) return withIcons;
      }
      return cleanComplete;
    }
  }

  const allowAiNow = Boolean(manualAi || (mode === "full_reset") || !getManualAiOnlyMode());

  const handlePartial = (partial) => {
    if (partial?.trophies?.length) {
      saveCachedTrophies(game.url, { ...partial, partialLoading: Boolean(partial.partialLoading) }).catch(() => {});
      onPartialData?.(partial);
    }
  };

  let data = null;
  try {
    if (game.custom_trophies_query) {
      data = await fetchTrofeosPsnByCustomInput(game.custom_trophies_query, game.platform || "", {
        hltbData: game.hltb || null,
        gameObj: game,
        existingData: effectiveExistingData,
        onPartialData: handlePartial,
      });
    } else {
      data = await fetchTrofeosPsnGuide(
        game.title || game.name || "",
        game.platform || "",
        game.english_title || "",
        Boolean(game.is_catalog_only),
        {
          hltbData: game.hltb || null,
          gameObj: game,
          existingData: effectiveExistingData,
          onPartialData: handlePartial,
          allowAi: allowAiNow,
        },
      );
    }
  } catch (err) {
    // Sellar cerrojo permanente aunque haya fallado para que nunca entre en bucle al reabrir la ficha
    await persistTrophyAttemptLockOnGame(game.url, "failed_or_empty");
    if (cachedData) {
      const settledFallback = { ...cachedData, partialLoading: false };
      await saveCachedTrophies(game.url, settledFallback).catch(() => {});
      return settledFallback;
    }
    throw err;
  }

  if (data && data.trophies?.length) {
    const preserveJsonFlag = Boolean(
      cachedData?.manual_override ||
        effectiveGame?.manual_json_override ||
        (effectiveGame?.json_protected_fields && Object.keys(effectiveGame.json_protected_fields).length > 0),
    );
    const finalClean = {
      ...data,
      ...(preserveJsonFlag ? { manual_override: true } : {}),
      ...(cachedData?.auto_locked ? { auto_locked: true } : {}),
      ...(cachedData?.json_protected_specs
        ? { json_protected_specs: { ...cachedData.json_protected_specs, ...(data.json_protected_specs || {}) } }
        : {}),
      partialLoading: false,
      completedAllBatches: (Number(data.expectedTotalTrophies) || 0) <= data.trophies.length,
    };
    await saveCachedTrophies(game.url, finalClean);
    await persistTrophyAttemptLockOnGame(game.url, "ok");
    scheduleAutoCloudSync();
    return finalClean;
  }

  // Si no se obtuvieron trofeos (o estamos en Modo IA Solo Manual y no había trofeos web gratuitos), sellar cerrojo permanente
  await persistTrophyAttemptLockOnGame(game.url, allowAiNow ? "empty" : "web_only_checked");

  if (cachedData) {
    const settledFallback = { ...cachedData, partialLoading: false };
    await saveCachedTrophies(game.url, settledFallback).catch(() => {});
    return settledFallback;
  }

  return null;
}

/**
 * Consulta bajo clic manual cómo conseguir un único trofeo y lo guarda permanentemente en IndexedDB + Bóveda KV.
 */
export async function fetchAndSaveSingleTrophyHowTo(
  game,
  currentTrophiesData,
  trophy,
  { expandExistingGuide = false, bypassJsonProtection = false } = {},
) {
  if (!game?.url || !trophy?.id || game?.ficha_locked) return null;
  const freshRec = await getCachedTrophies(game.url).catch(() => null);
  const baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  if (!baseData?.trophies?.length) return null;

  const currentTr = baseData.trophies.find((t) => t.id === trophy.id) || trophy;
  const res = await resolveSingleTrophyHowToOnDemand(game, currentTr, { expandExistingGuide, bypassJsonProtection });
  if (!res || (!res.howTo && !res.aiHowTo)) return null;

  const nextTrophies = baseData.trophies.map((t) => {
    if (t.id !== trophy.id) return t;
    const prevIsGuide = t.howToSource === "guide" || t.howToSource === "both" || Boolean(t.guideHowTo || t.detailUrl);
    const preservedGuide = res.guideHowTo || t.guideHowTo || (prevIsGuide ? t.howTo : "") || "";
    const nextAi = res.aiHowTo || (res.howToSource === "ai" ? res.howTo : t.aiHowTo || "");
    const nextPrimaryHowTo = preservedGuide || nextAi || res.howTo || t.howTo || "";
    const nextSource =
      preservedGuide && nextAi
        ? "both"
        : preservedGuide
          ? "guide"
          : "ai";
    return {
      ...t,
      howTo: nextPrimaryHowTo,
      guideHowTo: preservedGuide,
      aiHowTo: nextAi,
      aiExpandedExplicitly: Boolean(res.aiExpandedExplicitly || t.aiExpandedExplicitly || nextAi),
      howToSource: nextSource,
    };
  });

  const nextData = {
    ...baseData,
    trophies: nextTrophies,
  };
  await saveCachedTrophies(game.url, nextData);
  const savedRec = await getCachedTrophies(game.url).catch(() => null);
  scheduleAutoCloudSync();
  return {
    updatedData: savedRec?.data || nextData,
    howTo: res.howTo,
    aiHowTo: res.aiHowTo || "",
    howToSource: res.howToSource || "ai",
  };
}

/**
 * Acción del botón "Completar con IA" en Trofeos:
 *  1) Si aún no había trofeos o faltaban trofeos/datos del Platino (y la lista no estaba bloqueada por JSON manual), los completa primero.
 *  2) Revisa el "Cómo lograrlo" de TODOS los trofeos de la ficha y los AMPLÍA con consejos verificados de IA sin borrar jamás la parte de Guía,
 *     guardando por separado `guideHowTo` (Guía) y `aiHowTo` (IA).
 */
export async function completeAndExpandTrophiesWithAi(
  game,
  currentTrophiesData,
  {
    onPartialData = null,
    onProgress = null,
    bypassJsonProtection = false,
    tasks = {
      platinumSpecs: true,
      missingTrophies: true,
      icons: false,
      expandHowTo: true,
      verifyNames: true,
    },
  } = {},
) {
  if (!game?.url || game?.ficha_locked) {
    return { updatedData: currentTrophiesData, addedCount: 0, expandedCount: 0, specsFilled: false, iconsAddedCount: 0, nameSuggestions: [] };
  }

  const bpObj = typeof bypassJsonProtection === "object" && bypassJsonProtection !== null ? bypassJsonProtection : null;
  const bpList = bpObj ? Boolean(bpObj.missingTrophies) : Boolean(bypassJsonProtection);
  const bpSpecs = bpObj ? Boolean(bpObj.platinumSpecs) : Boolean(bypassJsonProtection);
  const bpHowTo = bpObj ? Boolean(bpObj.expandHowTo) : Boolean(bypassJsonProtection);
  const bpIcons = bpObj ? Boolean(bpObj.icons) : Boolean(bypassJsonProtection);
  const bpNames = bpObj ? Boolean(bpObj.verifyNames) : Boolean(bypassJsonProtection);

  const freshRec = await getCachedTrophies(game.url, game).catch(() => null);
  let baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  const initialCount = baseData?.trophies?.length || 0;
  const rawIsJsonTrophyList = Boolean(baseData?.manual_override || game?.manual_json_override);
  const isAutoLockedList = Boolean(baseData?.auto_locked);

  let specsUpdatedNow = false;
  let expandedCount = 0;
  let iconsAddedCount = 0;
  let nameSuggestions = [];

  // 1) Buscar / completar lista de trofeos faltantes (SOLO si el usuario lo marcó Y la lista NO procede de un JSON manual ni está auto-bloqueada)
  if (tasks.missingTrophies && (!baseData?.trophies?.length || ((!rawIsJsonTrophyList || bpList) && !isAutoLockedList))) {
    const expectedCount = Number(baseData?.expectedTotalTrophies) || 0;
    const needsMoreTrophies = !baseData?.trophies?.length || expectedCount > baseData.trophies.length;
    if (needsMoreTrophies) {
      const fetched = await getOrFetchGameTrophies(game, "missing_only", {
        manualAi: true,
        bypassJsonProtection: bpList,
        onPartialData: (partial) => {
          if (partial?.trophies?.length) {
            onPartialData?.(partial);
          }
        },
      });
      if (fetched?.trophies?.length) {
        baseData = {
          ...fetched,
          ...(rawIsJsonTrophyList ? { manual_override: true } : {}),
          ...(isAutoLockedList ? { auto_locked: true } : {}),
          ...(baseData?.json_protected_specs
            ? { json_protected_specs: { ...baseData.json_protected_specs, ...(fetched.json_protected_specs || {}) } }
            : {}),
        };
      }
    }
  }

  if (!baseData?.trophies?.length) {
    return { updatedData: null, addedCount: 0, expandedCount: 0, specsFilled: false, iconsAddedCount: 0, nameSuggestions: [] };
  }

  const addedCount = Math.max(0, baseData.trophies.length - initialCount);

  // 2) Completar "Datos del Platino" (SOLO rellena campos que no estén protegidos por JSON)
  if (tasks.platinumSpecs) {
    const jsonSpecsProt = baseData.json_protected_specs || {};
    const allSpecsFromJson =
      !bpSpecs &&
      rawIsJsonTrophyList &&
      !hasIncompletePlatinumSpecs(baseData.specs) &&
      Object.keys(jsonSpecsProt).length >= 6;

    if (!allSpecsFromJson) {
      const completedSpecs = await resolveMissingPlatinumSpecs(game, baseData, { allowAi: true, bypassJsonProtection: bpSpecs });
      baseData = { ...baseData, specs: completedSpecs };
      specsUpdatedNow = true;
      await saveCachedTrophies(game.url, baseData);
      onPartialData?.(baseData);
    }
  }

  // 3) Ampliar "Cómo lograrlo" con IA (respeta intactos los trofeos cuyo howTo fue subido por JSON!)
  if (tasks.expandHowTo) {
    const expRes = await expandAllTrophiesHowToWithAi(game, baseData, {
      skipSpecs: true,
      bypassJsonProtection: bpHowTo,
      onProgress,
      onPartialData: (partialExpanded) => {
        if (partialExpanded?.trophies?.length) {
          saveCachedTrophies(game.url, partialExpanded).catch(() => {});
          onPartialData?.(partialExpanded);
        }
      },
    });
    if (expRes?.updatedData) {
      baseData = expRes.updatedData;
      expandedCount = expRes.expandedCount || 0;
      await saveCachedTrophies(game.url, baseData);
    }
  }

  // 4) Buscar iconos oficiales pendientes (o re-buscar los de JSON si el usuario autorizó salto puntual)
  if (tasks.icons) {
    const iconsBefore = baseData.trophies.filter((t) => Boolean(t.iconUrl)).length;
    if (
      bpIcons ||
      baseData.trophies.some((t) => !t.iconUrl && !t.iconLocked && !t.jsonProtectedFields?.iconUrl)
    ) {
      const withIcons = await enrichCachedTrophiesIconsInBackground(game, baseData, { bypassJsonProtection: bpIcons });
      if (withIcons) {
        baseData = withIcons;
        const iconsAfter = baseData.trophies.filter((t) => Boolean(t.iconUrl)).length;
        iconsAddedCount = Math.max(0, iconsAfter - iconsBefore);
      }
    }
  }

  // 5) Comprobar nombres oficiales de trofeos frente a PSN España (salta automáticamente nombres editados a mano o cargados por JSON salvo salto puntual!)
  if (tasks.verifyNames && (!rawIsJsonTrophyList || bpNames)) {
    try {
      nameSuggestions = await detectMismatchedTrophyNamesWithAi(game, baseData, { bypassJsonProtection: bpNames });
    } catch {
      nameSuggestions = [];
    }
  }

  const savedRec = await getCachedTrophies(game.url).catch(() => null);
  scheduleAutoCloudSync();
  return {
    updatedData: savedRec?.data || baseData,
    addedCount,
    expandedCount,
    specsFilled: specsUpdatedNow,
    iconsAddedCount,
    nameSuggestions,
  };
}

export async function getGuidesCatalogSyncMeta() {
  const [meta, all] = await Promise.all([
    getMeta("guides_index_meta").catch(() => null),
    getAllGuidesIndex().catch(() => []),
  ]);
  return {
    count: all?.length || memoryIndex.size || 0,
    updatedAt: meta?.updated_at || null,
  };
}

export async function bakeManualIconToPermanentDataUrl(rawUrl, targetSize = 112) {
  if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
  const clean = rawUrl.trim();
  if (!clean || clean.startsWith("data:image/")) return clean;
  if (typeof document === "undefined") return clean;

  const tryUrls = [
    `https://wsrv.nl/?url=${encodeURIComponent(clean)}&w=${targetSize}&h=${targetSize}&fit=cover&output=webp&q=90`,
    `https://i0.wp.com/${clean.replace(/^https?:\/\//i, "")}?w=${targetSize}`,
    clean,
  ];

  for (const candidateUrl of tryUrls) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      const res = await fetch(candidateUrl, { signal: ctrl.signal, credentials: "omit" });
      clearTimeout(timer);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob || blob.size < 40) continue;

      const bmp = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = targetSize;
      canvas.height = targetSize;
      const ctx = canvas.getContext("2d");
      const scale = Math.max(targetSize / bmp.width, targetSize / bmp.height);
      const dw = bmp.width * scale;
      const dh = bmp.height * scale;
      ctx.clearRect(0, 0, targetSize, targetSize);
      ctx.drawImage(bmp, (targetSize - dw) / 2, (targetSize - dh) / 2, dw, dh);
      bmp.close();

      const webpData = canvas.toDataURL("image/webp", 0.88);
      if (webpData && webpData.startsWith("data:image/")) return webpData;
      const pngData = canvas.toDataURL("image/png");
      if (pngData && pngData.startsWith("data:image/")) return pngData;
    } catch {
      // probar siguiente pasarela
    }
  }
  return clean;
}

export async function enrichCachedTrophiesIconsInBackground(
  game,
  currentTrophiesData,
  { bypassJsonProtection = false } = {},
) {
  if (!game?.url || game?.ficha_locked) return null;
  const freshRec = await getCachedTrophies(game.url).catch(() => null);
  const baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  if (!baseData?.trophies?.length || (!bypassJsonProtection && baseData.iconsResolved)) return null;

  try {
    const resolved = await resolvePlayStationTrophyIconsInBackground(game, baseData, { bypassJsonProtection });
    if (!resolved) return null;

    const latestRec = await getCachedTrophies(game.url).catch(() => null);
    const latestBase = latestRec?.data?.trophies?.length ? latestRec.data : baseData;
    const resolvedById = new Map(resolved.trophies.map((t) => [t.id, t]));

    let changed = false;
    const safeMerged = latestBase.trophies.map((lt) => {
      const isHumanManualOnly = Boolean(lt.iconLocked && !lt.jsonProtectedFields?.iconUrl && !latestBase?.manual_override);
      if (isHumanManualOnly || (!bypassJsonProtection && (lt.iconLocked || lt.iconUrl))) return lt;
      const cand = resolvedById.get(lt.id);
      if (cand?.iconUrl && cand.iconUrl !== lt.iconUrl) {
        changed = true;
        return { ...lt, iconUrl: cand.iconUrl };
      }
      return lt;
    });

    if (!changed) return latestBase;

    const finalData = {
      ...latestBase,
      trophies: safeMerged,
      iconsResolved: safeMerged.every((t) => Boolean(t.iconUrl)),
    };
    await saveCachedTrophies(game.url, finalData, { allowPreviewBulkOverride: bypassJsonProtection });
    return finalData;
  } catch {
    // silencioso en segundo plano
  }
  return null;
}

export async function reviewMissingTrophyIconsInteractive(game, currentTrophiesData, { customSourceUrl = "", bypassJsonProtection = false } = {}) {
  if (!game?.url) {
    return { updatedData: currentTrophiesData, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  }
  const freshRec = await getCachedTrophies(game.url).catch(() => null);
  const baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  if (!baseData?.trophies?.length) {
    return { updatedData: baseData, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  }

  const res = await resolvePlayStationTrophyIconsWithReview(game, baseData, {
    interactiveReview: true,
    customSourceUrl,
    bypassJsonProtection,
  });
  if (res.autoMatchedCount > 0 && res.updatedData) {
    await saveCachedTrophies(game.url, res.updatedData, { allowPreviewBulkOverride: bypassJsonProtection });
    const savedRec = await getCachedTrophies(game.url).catch(() => null);
    if (savedRec?.data) res.updatedData = savedRec.data;
    scheduleAutoCloudSync();
  }
  return res;
}

export async function saveSingleTrophyIconChoice(
  gameUrl,
  currentTrophiesData,
  trophyId,
  chosenIconUrl,
  { chosenCandidate = null, customName = null, customTags = null } = {},
) {
  if (!gameUrl || !trophyId) return currentTrophiesData;
  const freshRec = await getCachedTrophies(gameUrl).catch(() => null);
  const baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  if (!baseData?.trophies?.length) return currentTrophiesData;

  const prevTarget = baseData.trophies.find((t) => t.id === trophyId) || null;
  const rawCleanIcon = String(chosenIconUrl || "").trim() || null;
  const isUnchangedExistingIcon = Boolean(prevTarget && rawCleanIcon && rawCleanIcon === prevTarget.iconUrl);

  const cleanIcon = rawCleanIcon
    ? isUnchangedExistingIcon
      ? prevTarget.iconUrl
      : await bakeManualIconToPermanentDataUrl(rawCleanIcon, 112)
    : prevTarget?.iconUrl || null;

  const trimmedCustomName = typeof customName === "string" ? customName.replace(/\s+/g, " ").trim() : "";
  const hasCustomTagsArray = Array.isArray(customTags);
  const nowTs = Date.now();
  let targetTrophy = null;
  let iconActuallyChanged = false;
  let tagsActuallyChanged = false;

  const nextTrophies = baseData.trophies.map((t) => {
    if (t.id === trophyId) {
      targetTrophy = t;
      const nameChanged = Boolean(trimmedCustomName && trimmedCustomName !== t.name);
      iconActuallyChanged = Boolean(rawCleanIcon && rawCleanIcon !== t.iconUrl);

      let nextTags = Array.isArray(t.tags) ? t.tags : [];
      if (hasCustomTagsArray) {
        const cleanedTags = Array.from(new Set(customTags.map((x) => String(x || "").trim()).filter(Boolean)));
        tagsActuallyChanged = cleanedTags.join("|") !== nextTags.join("|");
        nextTags = cleanedTags;
      }

      return {
        ...t,
        name: trimmedCustomName || t.name,
        nameLocked: Boolean(nameChanged || t.nameLocked),
        tags: nextTags,
        tagsLocked: Boolean(tagsActuallyChanged || t.tagsLocked),
        iconUrl: cleanIcon,
        iconSourceUrl: iconActuallyChanged ? rawCleanIcon : (t.iconSourceUrl || rawCleanIcon || null),
        iconLocked: iconActuallyChanged ? true : Boolean(t.iconLocked),
        iconUpdatedTs: iconActuallyChanged ? nowTs : (t.iconUpdatedTs || null),
      };
    }
    return t;
  });

  if (targetTrophy && iconActuallyChanged && cleanIcon) {
    learnFromUserIconSelection(
      { ...targetTrophy, name: trimmedCustomName || targetTrophy.name },
      chosenCandidate,
      rawCleanIcon || cleanIcon,
    );
  }

  let nextSpecs = { ...(baseData.specs || {}) };
  if (tagsActuallyChanged) {
    const baseTrophiesOnly = nextTrophies.filter((t) => !t.dlcGroup);
    const listForCount = baseTrophiesOnly.length > 0 ? baseTrophiesOnly : nextTrophies;
    const manualSpecsMap = baseData.manual_specs_fields || {};
    if (!manualSpecsMap.missableTrophies) {
      nextSpecs.missableTrophies = String(
        listForCount.filter((t) => t.tags?.some((tg) => /perdible|missable/i.test(tg))).length,
      );
    }
    if (!manualSpecsMap.onlineTrophies) {
      nextSpecs.onlineTrophies = String(
        listForCount.filter((t) => t.tags?.some((tg) => /online|multijugador/i.test(tg))).length,
      );
    }
  }

  const nextData = {
    ...baseData,
    specs: nextSpecs,
    trophies: nextTrophies,
    iconsResolved: nextTrophies.every((t) => Boolean(t.iconUrl)),
  };
  await saveCachedTrophies(gameUrl, nextData, { explicitManualTrophyId: trophyId });
  const verifiedRec = await getCachedTrophies(gameUrl).catch(() => null);
  scheduleAutoCloudSync();
  return verifiedRec?.data || nextData;
}

export async function saveManualPlatinumSpecs(gameUrl, currentTrophiesData, editedSpecs = {}) {
  if (!gameUrl) return currentTrophiesData;
  const freshRec = await getCachedTrophies(gameUrl).catch(() => null);
  const baseData = freshRec?.data ? freshRec.data : currentTrophiesData;
  if (!baseData) return currentTrophiesData;

  const specKeys = [
    "hours",
    "difficulty",
    "minPlaythroughs",
    "onlineTrophies",
    "missableTrophies",
    "difficultyAffects",
    "cheatsAffect",
    "requiresPsPlus",
  ];

  const nextSpecs = { ...(baseData.specs || {}) };
  const nextManualSpecsFields = { ...(baseData.manual_specs_fields || {}) };
  const nextJsonProtSpecs = { ...(baseData.json_protected_specs || {}) };

  for (const k of specKeys) {
    if (editedSpecs[k] !== undefined) {
      const val = String(editedSpecs[k] || "").trim() || "--";
      nextSpecs[k] = val;
      if (val !== "--") {
        nextManualSpecsFields[k] = true;
        nextJsonProtSpecs[k] = true;
      } else {
        delete nextManualSpecsFields[k];
      }
    }
  }

  const nextData = {
    ...baseData,
    specs: nextSpecs,
    manual_specs_fields: nextManualSpecsFields,
    json_protected_specs: nextJsonProtSpecs,
  };

  await saveCachedTrophies(gameUrl, nextData, { allowPreviewBulkOverride: true });
  const verifiedRec = await getCachedTrophies(gameUrl).catch(() => null);
  scheduleAutoCloudSync(800, { urgent: true });
  return verifiedRec?.data || nextData;
}

export async function applyConfirmedTrophyNameFixes(gameUrl, currentTrophiesData, acceptedRenamesMap = {}) {
  if (!gameUrl || !acceptedRenamesMap || typeof acceptedRenamesMap !== "object") return currentTrophiesData;
  const entries = Object.entries(acceptedRenamesMap).filter(([, newName]) => Boolean(String(newName || "").trim()));
  if (!entries.length) return currentTrophiesData;

  const freshRec = await getCachedTrophies(gameUrl).catch(() => null);
  const baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  if (!baseData?.trophies?.length) return currentTrophiesData;

  const renameLookup = new Map(entries.map(([id, nm]) => [String(id), String(nm).replace(/\s+/g, " ").trim()]));

  const nextTrophies = baseData.trophies.map((t) => {
    const newNm = renameLookup.get(String(t.id));
    if (!newNm || newNm === t.name) return t;
    return {
      ...t,
      name: newNm,
      nameLocked: true,
    };
  });

  const nextData = {
    ...baseData,
    trophies: nextTrophies,
  };
  await saveCachedTrophies(gameUrl, nextData, { allowPreviewBulkOverride: true });
  const verifiedRec = await getCachedTrophies(gameUrl).catch(() => null);
  scheduleAutoCloudSync(800, { urgent: true });
  return verifiedRec?.data || nextData;
}

export async function applyCustomTrophies(game, customInput) {
  if (!game?.url) throw new Error("Juego no válido");
  const clean = customInput !== undefined ? (customInput || "").trim() : (game.custom_trophies_query || "");

  const updatedGame = {
    ...game,
    custom_trophies_query: clean || null,
  };
  await persistUpdatedGameEverywhere(updatedGame);

  let data = null;
  if (clean) {
    data = await fetchTrofeosPsnByCustomInput(clean, updatedGame.platform || "", {
      hltbData: updatedGame.hltb || null,
      gameObj: updatedGame,
    });
  } else {
    data = await fetchTrofeosPsnGuide(
      updatedGame.title || updatedGame.name || "",
      updatedGame.platform || "",
      updatedGame.english_title || "",
      Boolean(updatedGame.is_catalog_only),
      {
        hltbData: updatedGame.hltb || null,
        gameObj: updatedGame,
      },
    );
  }

  await saveCachedTrophies(game.url, data);
  scheduleAutoCloudSync();
  return { updatedGame, trophiesData: data };
}

// ------------------------------------------------ Favoritos (ligeros e instantáneos, sin descargar guías PDF)
export async function saveGameAsFavorite(game) {
  if (!game?.url) throw new Error("Juego no válido");

  const textSections = (game.sections || [])
    .flatMap((g) => g.items || [])
    .filter((i) => i.kind !== "video" && i.kind !== "external_web");

  const favRecord = {
    url: game.url,
    name: game.title || "Juego",
    slug: game.slug || "",
    cover: game.custom_cover_art || game.cover_art || game.cover || game.banner || null,
    platform: game.platform || null,
    release: game.release || null,
    metacritic_score: game.metacritic_score ?? null,
    hltb_main: game.hltb?.main ?? null,
    has_guide: !game.is_catalog_only && textSections.length > 0,
    total_sections: textSections.length,
    offline_ready: false,
  };
  await saveFavorite(favRecord);
  await saveCachedGame(game);
  scheduleAutoCloudSync();
  return favRecord;
}

// ------------------------------------------------ Jugando (descarga todas las guías PDF + guarda trofeos en local)
export async function pinGameToPlaying(game, onProgress) {
  if (!game?.url) throw new Error("Juego no válido");

  const textSections = (game.sections || [])
    .flatMap((g) => g.items || [])
    .filter((i) => i.kind !== "video" && i.kind !== "external_web");

  const initialCached = await countCachedPdfsForGame(game);
  const basePlay = {
    url: game.url,
    name: game.title || "Juego",
    slug: game.slug || "",
    cover: game.custom_cover_art || game.cover_art || game.cover || game.banner || null,
    platform: game.platform || null,
    release: game.release || null,
    metacritic_score: game.metacritic_score ?? null,
    hltb_main: game.hltb?.main ?? null,
    has_guide: !game.is_catalog_only && textSections.length > 0,
    total_sections: textSections.length,
    cached_pdfs: initialCached,
    trophies_cached: false,
    offline_ready: textSections.length === 0 || initialCached >= textSections.length,
  };
  await savePlaying(basePlay);
  await saveCachedGame(game);

  const trophiesTask =
    shouldCheckTrophiesForGame(game) || game.custom_trophies_query
      ? getOrFetchGameTrophies(game, false)
          .then((tr) => Boolean(tr))
          .catch(() => false)
      : Promise.resolve(false);

  const pdfsTask =
    textSections.length > 0
      ? generateSelectedSectionPdfs(
          textSections,
          game.title || "",
          (p) => {
            onProgress?.({
              done: p.done,
              total: p.total,
              current: p.current,
            });
          },
          { gameUrl: game.url },
        )
      : Promise.resolve();

  const [trophiesSaved] = await Promise.all([trophiesTask, pdfsTask]);
  const finalCached = await countCachedPdfsForGame(game);

  const updatedPlay = {
    ...basePlay,
    cached_pdfs: finalCached,
    trophies_cached: trophiesSaved,
    offline_ready: textSections.length === 0 || finalCached >= textSections.length,
  };
  await savePlaying(updatedPlay);
  scheduleAutoCloudSync();
  return updatedPlay;
}

// ------------------------------------------------ Buscador interno en toda la guía (Idea 5)
function buildSnippetAroundMatch(text, normText, firstWord, maxLen = 175) {
  const idx = normText.indexOf(firstWord);
  if (idx === -1) return text.slice(0, maxLen) + (text.length > maxLen ? "…" : "");
  const start = Math.max(0, idx - 55);
  const end = Math.min(text.length, idx + maxLen - 55);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

export async function searchInsideGameGuide(game, rawQuery, onProgress) {
  const term = normalize(rawQuery);
  if (!term || term.length < 2 || !game?.sections?.length) return [];

  const words = term.split(/\s+/).filter(Boolean);
  const allItems = game.sections
    .flatMap((g) => (g.items || []).map((it) => ({ ...it, groupName: g.group })))
    .filter((it) => it.kind !== "video");

  const total = allItems.length;
  let done = 0;
  let cursor = 0;
  const matches = [];

  async function worker() {
    while (cursor < allItems.length) {
      const i = cursor++;
      const item = allItems[i];
      try {
        let plain = "";
        // 1) Mirar primero si el texto ya está indexado en section_texts o dentro del PDF cacheado
        const cachedTxt = await getSectionText(item.url);
        if (cachedTxt?.text) {
          plain = cachedTxt.text;
        } else {
          const cachedPdf = await getCachedPdf(item.url);
          if (cachedPdf?.plainText) {
            plain = cachedPdf.plainText;
          } else if (item.kind !== "external_web") {
            plain = await fetchSectionPlainTextOnly(item.url);
            if (plain) {
              await saveSectionText({
                url: item.url,
                gameUrl: game.url,
                filename: item.filename,
                text: plain,
              });
            }
          }
        }

        const combinedText = `${item.filename} ${plain}`;
        const normCombined = normalize(combinedText);

        if (words.every((w) => normCombined.includes(w))) {
          const inTitle = words.every((w) => normalize(item.filename).includes(w));
          let occurrences = 0;
          let pos = 0;
          while ((pos = normCombined.indexOf(words[0], pos)) !== -1) {
            occurrences += 1;
            pos += words[0].length;
          }
          matches.push({
            item,
            groupName: item.groupName,
            inTitle,
            occurrences,
            snippet: plain ? buildSnippetAroundMatch(plain, normalize(plain), words[0]) : "Coincidencia en el título del apartado.",
          });
        }
      } catch {
        // continuar con el resto de capítulos
      } finally {
        done += 1;
        onProgress?.({ done, total, current: item.filename });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, allItems.length) }, () => worker()));

  matches.sort((a, b) => (b.inTitle ? 1 : 0) - (a.inTitle ? 1 : 0) || b.occurrences - a.occurrences || a.item.index - b.item.index);
  return matches;
}


// ---------------- Sobrescrituras manuales (Metacritic, HLTB y Portada)
async function persistUpdatedGameEverywhere(updatedGame) {
  await saveCachedGame(updatedGame);
  recordRecentGame(updatedGame).catch(() => {});
  const bestCover =
    updatedGame.custom_cover_art || updatedGame.cover_art || updatedGame.cover || updatedGame.banner || null;

  const [fav, play] = await Promise.all([
    getFavorite(updatedGame.url).catch(() => null),
    getPlaying(updatedGame.url).catch(() => null),
  ]);

  if (fav) {
    await saveFavorite({
      ...fav,
      name: updatedGame.title || fav.name,
      cover: bestCover || fav.cover,
      platform: updatedGame.platform || fav.platform,
      release: updatedGame.release || fav.release || null,
      metacritic_score: updatedGame.metacritic_score ?? fav.metacritic_score,
      hltb_main: updatedGame.hltb?.main ?? fav.hltb_main,
    }).catch(() => {});
  }

  if (play) {
    await savePlaying({
      ...play,
      name: updatedGame.title || play.name,
      cover: bestCover || play.cover,
      platform: updatedGame.platform || play.platform,
      release: updatedGame.release || play.release || null,
      metacritic_score: updatedGame.metacritic_score ?? play.metacritic_score,
      hltb_main: updatedGame.hltb?.main ?? play.hltb_main,
    }).catch(() => {});
  }

  scheduleAutoCloudSync();
  return updatedGame;
}

export async function applyCustomMetacritic(game, customInput) {
  if (!game?.url) throw new Error("Juego no válido");
  const clean = (customInput || "").trim();
  let updated;
  if (!clean) {
    const wdInfo = await resolveWikidataGameIds(game.title, game.release || "");
    const autoMeta = await resolveMetacriticData(game.title, game.release || "", wdInfo);
    updated = {
      ...game,
      metacritic_score: autoMeta?.metacritic_score ?? null,
      metacritic_link: autoMeta?.metacritic_link ?? null,
      custom_metacritic_query: null,
    };
  } else {
    const res = await resolveMetacriticByCustomInput(clean);
    updated = {
      ...game,
      metacritic_score: res.metacritic_score,
      metacritic_link: res.metacritic_link,
      metacritic_title: res.metacritic_title || game.metacritic_title || null,
      custom_metacritic_query: clean,
    };
  }
  return persistUpdatedGameEverywhere(updated);
}

export async function applyCustomHltb(game, customInput) {
  if (!game?.url) throw new Error("Juego no válido");
  const clean = (customInput || "").trim();
  let updated;
  if (!clean) {
    const wdInfo = await resolveWikidataGameIds(game.title, game.release || "");
    const autoHltb = await resolveHltbData(game.title, game.release || "", wdInfo);
    const autoCode = autoHltb?.hltbId ? String(autoHltb.hltbId) : null;
    updated = {
      ...game,
      hltb: autoHltb,
      hltb_id: autoCode,
      custom_hltb_query: null,
    };
  } else {
    const res = await resolveHltbByCustomInput(clean);
    const resolvedCode = res.hltb_id || res.hltb?.hltbId || (/^\d{2,8}$/.test(clean) ? clean : clean.match(/howlongtobeat\.com\/game\/(\d{1,8})\b/i)?.[1]) || game.hltb_id || null;
    updated = {
      ...game,
      hltb: res.hltb && resolvedCode ? { ...res.hltb, hltbId: String(resolvedCode) } : res.hltb,
      hltb_id: resolvedCode ? String(resolvedCode) : null,
      custom_hltb_query: clean,
    };
  }
  return persistUpdatedGameEverywhere(updated);
}

export async function applyCustomCoverArt(game, coverUrl) {
  if (!game?.url) throw new Error("Juego no válido");
  const clean = (coverUrl || "").trim();
  let updated;
  if (!clean) {
    const wdInfo = await resolveWikidataGameIds(game.title, game.release || "");
    const autoCover = await resolveGameCoverArt(game, wdInfo);
    updated = {
      ...game,
      custom_cover_art: null,
      cover_art: autoCover || null,
    };
  } else {
    updated = {
      ...game,
      custom_cover_art: clean,
      cover_art: clean,
    };
  }
  return persistUpdatedGameEverywhere(updated);
}

export async function applyCustomScreenshots(game, nextScreenshots) {
  if (!game?.url) throw new Error("Juego no válido");
  if (game.ficha_locked) throw new Error("La ficha está bloqueada con el candado.");

  if (nextScreenshots === null) {
    // Restaurar capturas automáticas
    const wdInfo = await resolveWikidataGameIds(game.title, game.release || "");
    const autoShots = await resolveGameplayScreenshots(game, wdInfo, 9);
    const nextProtected = { ...(game.json_protected_fields || {}) };
    delete nextProtected.screenshots;
    const updated = {
      ...game,
      screenshots: Array.isArray(autoShots) ? autoShots.slice(0, 9) : [],
      custom_screenshots: false,
      json_protected_fields: nextProtected,
      cached_at: new Date().toISOString(),
      updated_ts: Date.now(),
    };
    return persistUpdatedGameEverywhere(updated);
  }

  const cleaned = [];
  const seen = new Set();
  for (const item of Array.isArray(nextScreenshots) ? nextScreenshots : []) {
    const s = String(item || "").trim();
    if (!s || (!/^https?:\/\//i.test(s) && !s.startsWith("data:image/"))) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    cleaned.push(s);
    if (cleaned.length >= 9) break;
  }

  const updated = {
    ...game,
    screenshots: cleaned,
    custom_screenshots: true,
    json_protected_fields: {
      ...(game.json_protected_fields || {}),
      screenshots: cleaned.length > 0,
    },
    cached_at: new Date().toISOString(),
    updated_ts: Date.now(),
  };
  return persistUpdatedGameEverywhere(updated);
}

export async function fetchGameplayScreenshotCandidates(game, maxCount = 18) {
  if (!game?.title) return [];
  const wdInfo = await resolveWikidataGameIds(game.title, game.release || "").catch(() => null);
  const found = await resolveGameplayScreenshots(game, wdInfo, maxCount).catch(() => []);
  const combined = [];
  const seen = new Set();
  for (const u of [...(game.screenshots || []), ...(found || [])]) {
    const s = String(u || "").trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    combined.push(s);
  }
  return combined.slice(0, maxCount);
}


/**
 * Permite actualizar el nombre del juego manualmente, usar exactamente el nombre oficial de Metacritic,
 * o restaurar el nombre original si se pasa cadena vacía.
 */
export async function applyCustomGameTitle(game, manualTitle = "", { useMetacritic = false } = {}) {
  if (!game?.url) throw new Error("Juego no válido");
  const originalTitle = game.original_title || game.title;

  let targetTitle = (manualTitle || "").trim();
  let resolvedMcTitle = game.metacritic_title || null;

  if (useMetacritic) {
    const mcName = await resolveOfficialMetacriticTitle(game);
    if (!mcName) {
      throw new Error(
        "No se pudo detectar automáticamente el título en Metacritic. Indica primero el nombre o URL en el bloque de Metacritic o escríbelo manualmente.",
      );
    }
    targetTitle = mcName;
    resolvedMcTitle = mcName;
  }

  const isReset = !useMetacritic && !targetTitle;
  const finalTitle = isReset ? originalTitle : targetTitle;

  const updated = {
    ...game,
    original_title: originalTitle,
    custom_title: isReset ? null : finalTitle,
    title: finalTitle,
    metacritic_title: resolvedMcTitle,
    updated_ts: Date.now(),
  };

  return persistUpdatedGameEverywhere(updated);
}

/**
 * Permite editar manualmente desde un único panel unificado tanto el nombre del juego
 * como cualquiera de los 6 campos del recuadro técnico (Plataforma, Desarrollador,
 * Distribuidor, Lanzamiento, Voces y Texto), blindando los campos editados frente a recargas automáticas.
 */
export async function applyCustomGameFichaFields(game, fields = {}) {
  if (!game?.url) throw new Error("Juego no válido");
  if (game.ficha_locked) throw new Error("La ficha está bloqueada con el candado.");

  const originalTitle = game.original_title || game.title;
  const nextTitleRaw = fields.title !== undefined ? String(fields.title || "").trim() : game.title;
  const finalTitle = nextTitleRaw || originalTitle;
  const isCustomTitle = finalTitle !== originalTitle;

  const cleanOrNull = (v) => {
    const s = String(v ?? "").trim();
    return !s || s === "—" || s === "--" ? null : s;
  };

  const nextPlatform =
    fields.platform !== undefined ? unifyPlatformDisplay(cleanOrNull(fields.platform)) : game.platform;
  const nextDeveloper = fields.developer !== undefined ? cleanOrNull(fields.developer) : game.developer;
  const nextPublisher = fields.publisher !== undefined ? cleanOrNull(fields.publisher) : game.publisher;
  const nextRelease =
    fields.release !== undefined ? unifyReleaseDateDisplay(cleanOrNull(fields.release)) : game.release;
  const nextVoices =
    fields.voices_languages !== undefined
      ? unifyLanguagesDisplay(cleanOrNull(fields.voices_languages), { isVoices: true })
      : game.voices_languages;
  const nextText =
    fields.text_languages !== undefined
      ? unifyLanguagesDisplay(cleanOrNull(fields.text_languages), { isVoices: false })
      : game.text_languages;

  const nextProtected = { ...(game.json_protected_fields || {}) };
  const markIfChanged = (key, prevVal, nextVal) => {
    if (String(prevVal || "") !== String(nextVal || "")) {
      if (nextVal) nextProtected[key] = true;
      else delete nextProtected[key];
    }
  };

  markIfChanged("title", game.title, finalTitle);
  markIfChanged("platform", game.platform, nextPlatform);
  markIfChanged("developer", game.developer, nextDeveloper);
  markIfChanged("publisher", game.publisher, nextPublisher);
  markIfChanged("release", game.release, nextRelease);
  markIfChanged("voices_languages", game.voices_languages, nextVoices);
  markIfChanged("text_languages", game.text_languages, nextText);

  const updated = {
    ...game,
    original_title: originalTitle,
    custom_title: isCustomTitle ? finalTitle : null,
    title: finalTitle,
    platform: nextPlatform || null,
    developer: nextDeveloper || null,
    publisher: nextPublisher || null,
    release: nextRelease || null,
    voices_languages: nextVoices || null,
    text_languages: nextText || null,
    json_protected_fields: nextProtected,
    cached_at: new Date().toISOString(),
    updated_ts: Date.now(),
  };

  return persistUpdatedGameEverywhere(updated);
}

function normKeyForIconMatch(str = "") {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function tallyGradeCountsSimple(list = []) {
  const counts = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
  for (const t of list) {
    if (t?.grade in counts) counts[t.grade] += 1;
  }
  return counts;
}

/**
 * Aplica un JSON de trofeos/iconos (Opción 1 subida por archivo o Opción 2 extraída desde URL de LaPS4 / Exophase)
 * sobre el juego actual:
 *  - Si el juego ya tenía trofeos (con guías "Cómo lograrlo" o etiquetas Perdible), relaciona cada trofeo por nombre exacto/similar
 *    conservando sus IDs, explicaciones y progreso, actualizando y bloqueando sus iconos reales (y añadiendo trofeos/DLCs que faltaran).
 *  - Si el juego aún no tenía trofeos, carga directamente la lista completa con todos sus iconos bloqueados.
 */
export async function applyImportedTrophyIconsPayload(game, currentTrophiesData, rawJson) {
  if (!game?.url) throw new Error("Juego no válido.");

  let incomingList = [];
  let sourceUrl = "";
  let consoleBadge = "";

  if (Array.isArray(rawJson)) {
    incomingList = rawJson;
  } else if (rawJson && typeof rawJson === "object") {
    if (Array.isArray(rawJson.trophies)) {
      incomingList = rawJson.trophies;
      sourceUrl = rawJson.sourceUrl || "";
      consoleBadge = rawJson.console || rawJson.consoleBadge || "";
    } else if (Array.isArray(rawJson.game?.trophiesData?.trophies)) {
      incomingList = rawJson.game.trophiesData.trophies;
      consoleBadge = rawJson.game.trophiesData.consoleBadge || "";
    } else if (Array.isArray(rawJson.trophiesData?.trophies)) {
      incomingList = rawJson.trophiesData.trophies;
      consoleBadge = rawJson.trophiesData.consoleBadge || "";
    } else {
      // Soportar también diccionario simple { "Nombre del trofeo": "https://...png" }
      const entries = Object.entries(rawJson).filter(
        ([k, v]) => !k.startsWith("_") && typeof v === "string" && /^https?:\/\//i.test(v.trim()),
      );
      if (entries.length > 0) {
        incomingList = entries.map(([name, iconUrl]) => ({ name, iconUrl }));
      }
    }
  }

  const validIncoming = incomingList
    .map((item, idx) => {
      const name = String(item?.name || item?.title || item?.nombre || "").trim();
      const icon = String(item?.iconUrl || item?.icon || item?.icono || "").trim();
      let req = String(item?.requirement || item?.description || item?.descripcion || "").trim();
      let inlineDlc = null;
      const dlcM = req.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i);
      if (dlcM) {
        inlineDlc = (dlcM[1] || "DLC").trim();
        req = req.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim();
      }
      const rawDlc = item?.dlcGroup ?? item?.dlc ?? inlineDlc ?? null;
      const dlcGroup =
        rawDlc && typeof rawDlc === "string" && rawDlc.trim() && !/^(?:null|none|base|juego base)$/i.test(rawDlc.trim())
          ? rawDlc.trim()
          : null;
      const gradeRaw = String(item?.grade || item?.type || "").toLowerCase();
      const grade =
        /plat/i.test(gradeRaw)
          ? "platinum"
          : /gold|oro/i.test(gradeRaw)
            ? "gold"
            : /silv|plat[ae]/i.test(gradeRaw)
              ? "silver"
              : /bron/i.test(gradeRaw)
                ? "bronze"
                : idx === 0 && !dlcGroup
                  ? "platinum"
                  : "bronze";
      const rawTags = Array.isArray(item?.tags) ? item.tags.filter(Boolean) : [];
      return {
        name,
        enName: String(item?.enName || "").trim(),
        grade,
        iconUrl: /^https?:\/\/|^data:image\//i.test(icon) ? icon : null,
        requirement: req,
        howTo: String(item?.howTo || "").trim(),
        tags: rawTags,
        dlcGroup,
      };
    })
    .filter((x) => x.name.length >= 1);

  if (!validIncoming.length) {
    throw new Error("El archivo JSON no contiene trofeos válidos con nombre.");
  }

  const freshRec = await getCachedTrophies(game.url).catch(() => null);
  const existingData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  const existingTrophies = Array.isArray(existingData?.trophies) ? existingData.trophies : [];

  // Pre-hornear iconos externos a WebP permanente en lotes de 8 para que carguen en 0ms y nunca caduquen
  const bakedUrlMap = new Map();
  const urlsToBake = Array.from(new Set(validIncoming.map((x) => x.iconUrl).filter(Boolean)));
  for (let i = 0; i < urlsToBake.length; i += 8) {
    await Promise.all(
      urlsToBake.slice(i, i + 8).map(async (u) => {
        const baked = await bakeManualIconToPermanentDataUrl(u, 112);
        bakedUrlMap.set(u, baked || u);
      }),
    );
  }

  const nowTs = Date.now();
  let matchedCount = 0;
  let addedCount = 0;
  let finalTrophies = [];

  if (existingTrophies.length > 0) {
    const incomingByKey = new Map();
    const usedIncomingIndices = new Set();
    validIncoming.forEach((inc, idx) => {
      const k = normKeyForIconMatch(inc.name);
      if (k && !incomingByKey.has(k)) incomingByKey.set(k, { inc, idx });
      const ek = normKeyForIconMatch(inc.enName);
      if (ek && !incomingByKey.has(ek)) incomingByKey.set(ek, { inc, idx });
    });

    const sameLength = existingTrophies.length === validIncoming.length;

    finalTrophies = existingTrophies.map((et, eIdx) => {
      const ek = normKeyForIconMatch(et.name);
      const eenk = normKeyForIconMatch(et.enName);
      let hit = (ek && incomingByKey.get(ek)) || (eenk && incomingByKey.get(eenk)) || null;

      // Búsqueda flexible por inclusión si algún signo difiere
      if (!hit && ek.length >= 5) {
        for (let j = 0; j < validIncoming.length; j += 1) {
          if (usedIncomingIndices.has(j)) continue;
          const candK = normKeyForIconMatch(validIncoming[j].name);
          if (candK.length >= 5 && (candK.includes(ek) || ek.includes(candK))) {
            hit = { inc: validIncoming[j], idx: j };
            break;
          }
        }
      }

      if (!hit && sameLength && !usedIncomingIndices.has(eIdx)) {
        hit = { inc: validIncoming[eIdx], idx: eIdx };
      }

      if (!hit) return et;
      usedIncomingIndices.add(hit.idx);
      const inc = hit.inc;
      const finalIcon = inc.iconUrl ? bakedUrlMap.get(inc.iconUrl) || inc.iconUrl : et.iconUrl;
      if (inc.iconUrl) matchedCount += 1;

      const mergedTags = Array.from(new Set([...(et.tags || []), ...(inc.tags || [])]));
      return {
        ...et,
        grade: inc.grade || et.grade,
        iconUrl: finalIcon || et.iconUrl || null,
        iconSourceUrl: inc.iconUrl || et.iconSourceUrl || null,
        iconLocked: Boolean(finalIcon || et.iconLocked),
        iconUpdatedTs: nowTs,
        requirement: et.requirement || inc.requirement || "",
        howTo: et.howTo || inc.howTo || "",
        howToSource: et.howToSource || (inc.howTo ? "guide" : null),
        tags: mergedTags,
        dlcGroup: inc.dlcGroup || et.dlcGroup || null,
      };
    });

    // Si el JSON/LaPS4 trae trofeos adicionales (por ejemplo DLCs nuevos o trofeos que faltaban), añadirlos al final
    validIncoming.forEach((inc, idx) => {
      if (usedIncomingIndices.has(idx)) return;
      const existsAlready = finalTrophies.some((ft) => normKeyForIconMatch(ft.name) === normKeyForIconMatch(inc.name));
      if (existsAlready) return;
      const finalIcon = inc.iconUrl ? bakedUrlMap.get(inc.iconUrl) || inc.iconUrl : null;
      addedCount += 1;
      if (finalIcon) matchedCount += 1;
      finalTrophies.push({
        id: `${normKeyForIconMatch(inc.name).slice(0, 42)}-${finalTrophies.length + 1}`,
        name: inc.name,
        enName: inc.enName || "",
        grade: inc.grade,
        iconUrl: finalIcon,
        iconSourceUrl: inc.iconUrl || null,
        iconLocked: Boolean(finalIcon),
        iconUpdatedTs: nowTs,
        requirement: inc.requirement || "",
        howTo: inc.howTo || "",
        howToSource: inc.howTo ? "guide" : null,
        detailUrl: null,
        tags: inc.tags || [],
        dlcGroup: inc.dlcGroup || null,
      });
    });
  } else {
    // El juego no tenía trofeos todavía: crear la ficha completa de trofeos desde este JSON / LaPS4!
    finalTrophies = validIncoming.map((inc, idx) => {
      const finalIcon = inc.iconUrl ? bakedUrlMap.get(inc.iconUrl) || inc.iconUrl : null;
      if (finalIcon) matchedCount += 1;
      addedCount += 1;
      return {
        id: `${normKeyForIconMatch(inc.name).slice(0, 42)}-${idx + 1}`,
        name: inc.name,
        enName: inc.enName || "",
        grade: inc.grade,
        iconUrl: finalIcon,
        iconSourceUrl: inc.iconUrl || null,
        iconLocked: Boolean(finalIcon),
        iconUpdatedTs: nowTs,
        requirement: inc.requirement || "",
        howTo: inc.howTo || "",
        howToSource: inc.howTo ? "guide" : null,
        detailUrl: null,
        tags: inc.tags || [],
        dlcGroup: inc.dlcGroup || null,
      };
    });
  }

  const baseForCounts = finalTrophies.filter((t) => !t.dlcGroup);
  const incomingRawSpecs =
    (rawJson && typeof rawJson === "object" && (rawJson.specs || rawJson.game?.trophiesData?.specs || rawJson.trophiesData?.specs)) ||
    {};
  const mergedInputSpecs = {
    ...(existingData?.specs || {}),
    ...Object.fromEntries(
      Object.entries(incomingRawSpecs).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "--"),
    ),
  };

  let resolvedSpecs = mergedInputSpecs;
  if (hasIncompletePlatinumSpecs(mergedInputSpecs)) {
    try {
      resolvedSpecs = await resolveMissingPlatinumSpecs(
        game,
        { ...(existingData || {}), specs: mergedInputSpecs, trophies: finalTrophies },
        { allowAi: !getManualAiOnlyMode() },
      );
    } catch {
      resolvedSpecs = normalizeSpecsObject(
        mergedInputSpecs,
        baseForCounts.length ? baseForCounts : finalTrophies,
        game?.hltb || null,
      );
    }
  } else {
    resolvedSpecs = normalizeSpecsObject(
      mergedInputSpecs,
      baseForCounts.length ? baseForCounts : finalTrophies,
      game?.hltb || null,
    );
  }

  const nextData = {
    ...(existingData || {}),
    consoleBadge: consoleBadge || existingData?.consoleBadge || "PS5",
    sourceUrl: sourceUrl || existingData?.sourceUrl || null,
    counts: tallyGradeCountsSimple(baseForCounts.length ? baseForCounts : finalTrophies),
    specs: resolvedSpecs,
    trophies: finalTrophies,
    iconsResolved: finalTrophies.length > 0 && finalTrophies.every((t) => Boolean(t.iconUrl)),
  };

  await saveCachedTrophies(game.url, nextData);
  const savedRec = await getCachedTrophies(game.url).catch(() => null);
  scheduleAutoCloudSync();
  return {
    updatedData: savedRec?.data || nextData,
    matchedCount,
    addedCount,
    totalCount: finalTrophies.length,
  };
}

/**
 * OPCIÓN 2 completa: Extrae desde una URL de LaPS4 / Exophase (o HTML pegado), genera el JSON descargable
 * y, si `applyToGame` es true, relaciona y bloquea todos los trofeos/iconos en la ficha actual.
 */
export async function extractAndApplyTrophiesFromSourceUrl(
  game,
  currentTrophiesData,
  urlOrHtml,
  { applyToGame = true, preferredConsole = "PS5" } = {},
) {
  const jsonPayload = await extractStructuredTrophiesFromUrlOrHtml(urlOrHtml, {
    gameTitle: game?.title || "",
    preferredConsole,
  });

  if (!applyToGame) {
    return { jsonPayload, updatedData: currentTrophiesData, matchedCount: 0, addedCount: 0 };
  }

  const applied = await applyImportedTrophyIconsPayload(game, currentTrophiesData, jsonPayload);
  return {
    jsonPayload,
    updatedData: applied.updatedData,
    matchedCount: applied.matchedCount,
    addedCount: applied.addedCount,
    totalCount: applied.totalCount,
  };
}

/**
 * Bloquea (o desbloquea) los trofeos e iconos detectados automáticamente en un juego para que la app
 * NUNCA los actualice ni modifique por su cuenta (a partir de ese momento solo se pueden cambiar manualmente).
 */
export async function toggleLockDetectedGameTrophies(gameUrl, currentTrophiesData, lockState = true) {
  if (!gameUrl) return currentTrophiesData;
  const freshRec = await getCachedTrophies(gameUrl).catch(() => null);
  const baseData = freshRec?.data?.trophies?.length ? freshRec.data : currentTrophiesData;
  if (!baseData?.trophies?.length) return currentTrophiesData;

  const nowTs = Date.now();
  const nextTrophies = baseData.trophies.map((t) => ({
    ...t,
    iconLocked: lockState ? Boolean(t.iconUrl || t.iconLocked) : Boolean(t.iconLocked),
    iconUpdatedTs: lockState && t.iconUrl ? (t.iconUpdatedTs || nowTs) : t.iconUpdatedTs,
  }));

  const nextData = {
    ...baseData,
    auto_locked: Boolean(lockState),
    trophies: nextTrophies,
    iconsResolved: lockState ? true : nextTrophies.every((t) => Boolean(t.iconUrl)),
  };

  await saveCachedTrophies(gameUrl, nextData);
  const savedRec = await getCachedTrophies(gameUrl).catch(() => null);
  scheduleAutoCloudSync();
  return savedRec?.data || nextData;
}

export async function removeFavorite(url) {
  await dbRemoveFavorite(url);
  scheduleAutoCloudSync(900, { urgent: true });
}

export async function removePlaying(url) {
  await dbRemovePlaying(url);
  scheduleAutoCloudSync(900, { urgent: true });
}

export async function removeRecentGame(url) {
  await dbRemoveRecentGame(url);
  scheduleAutoCloudSync(900, { urgent: true });
}

export async function saveGameProgress(gameUrl, progressPatch) {
  const res = await dbSaveGameProgress(gameUrl, progressPatch);
  scheduleAutoCloudSync(1400);
  return res;
}

export async function toggleGameFichaLock(game, lockState) {
  if (!game?.url) throw new Error("Juego no válido.");
  const stored = (await getCachedGame(game.url).catch(() => null)) || game;
  const nextLocked = Boolean(lockState);
  const nowTs = Date.now();
  const updatedGame = {
    ...stored,
    ...game,
    ficha_locked: nextLocked,
    ficha_locked_ts: nowTs,
    updated_ts: nowTs,
  };
  await persistUpdatedGameEverywhere(updatedGame);
  return updatedGame;
}

export { buildFallbackTrophySiteUrls, resolveDirectTrophySiteUrls };
