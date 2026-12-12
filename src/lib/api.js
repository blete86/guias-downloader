import JSZip from "jszip";
import {
  getAllGuidesIndex,
  getCachedGame,
  getCachedPdf,
  getMeta,
  saveCachedGame,
  deleteCachedPdf,
  saveCachedPdf,
  saveGuidesIndex,
  upsertGuidesEntries,
} from "./db";
import { fetchText, hasMojibake, resetProxyCooldowns } from "./http";
import { fetchSectionHtmlCached, preloadPdfFonts, renderSectionPdfBytes } from "./pdfRender";
export { preloadPdfFonts };
import {
  resolveGameCoverArt,
  resolveHltbData,
  resolveMetacriticData,
  resolveWikidataGameIds,
} from "./gameExtras";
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
import { normalize, safeFilename } from "./utils";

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

function populateMemory(entries) {
  for (const e of entries) {
    if (e && e.url && e.name) {
      memoryIndex.set(e.url, {
        name: e.name,
        url: e.url,
        slug: e.slug,
        norm: e.norm || normalize(e.name),
      });
    }
  }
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

function queryMatches(words, term, doc) {
  const norm = doc.norm || normalize(doc.name);
  if (!words.every((w) => norm.includes(w))) return null;

  let rank = 3;
  if (norm === term) rank = 0;
  else if (norm.startsWith(term)) rank = 1;
  else if (norm.split(" ").some((tok) => tok.startsWith(words[0]))) rank = 2;

  return { rank, len: norm.length, name: doc.name, url: doc.url, slug: doc.slug };
}

function filterMemoryIndex(term) {
  const words = term.split(/\s+/).filter(Boolean);
  if (!words.length) return [];

  const matches = [];
  for (const doc of memoryIndex.values()) {
    const m = queryMatches(words, term, doc);
    if (m) matches.push(m);
  }

  matches.sort((a, b) => a.rank - b.rank || a.len - b.len || a.name.localeCompare(b.name, "es"));
  return matches.slice(0, SEARCH_LIMIT).map(({ name, url, slug }) => ({ name, url, slug }));
}

export async function searchGames(q) {
  const term = normalize(q);
  if (!term) return [];

  await initMemoryIndex();

  // Si el índice completo aún no está descargado, descargar AL INSTANTE la letra exacta que busca el usuario (1 petición en <0.5s)
  if (!isIndexComplete) {
    const firstChar = term[0];
    const primaryLetter = /^[a-z]$/.test(firstChar) ? firstChar : "0";
    const needed = [];

    if (!fetchedLetters.has(primaryLetter)) {
      needed.push(primaryLetter);
    }
    // Muchos juegos se listan bajo "The ..." (ej. "zelda" -> "The Legend of Zelda", "witcher" -> "The Witcher")
    if (
      term.length >= 3 &&
      !term.startsWith("the ") &&
      primaryLetter !== "t" &&
      !fetchedLetters.has("t")
    ) {
      needed.push("t");
    }

    if (needed.length > 0) {
      const settled = await Promise.allSettled(needed.map((l) => ensureLetterFetched(l)));
      // Si fallaron todas las letras pedidas y no tenemos nada en memoria, propagar el error para mostrarlo en la UI
      if (memoryIndex.size === 0 && settled.every((r) => r.status === "rejected")) {
        throw settled[0].reason || new Error("No se pudo consultar el catálogo de guías.");
      }
    }

    startBackgroundIndexSync();
  }

  return filterMemoryIndex(term);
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
export async function getGame(url, refresh = false) {
  const cleanUrl = (url || "").trim();
  if (!isGuideUrl(cleanUrl)) throw new Error("La URL debe pertenecer a una guía válida de eliteguias.com");

  if (!refresh) {
    const cached = await getCachedGame(cleanUrl);
    if (cached && !hasMojibake(cached.title)) return cached;
  }

  const html = await fetchText(cleanUrl, { timeoutMs: 8000 });
  const game = parseGamePage(html, cleanUrl);
  const baseGame = {
    ...game,
    metacritic_score: null,
    metacritic_link: null,
    youtube_embed: null,
    youtube_link: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${game.title} trailer español`)}`,
    hltb: null,
    screenshots: [],
    extras_loaded: false,
    cached_at: new Date().toISOString(),
  };

  await saveCachedGame(baseGame);
  return baseGame;
}

/**
 * Enriquecimiento no bloqueante en segundo plano: Metacritic, HLTB, YouTube y capturas
 * van apareciendo conforme responde cada servicio sin frenar la navegación ni la descarga de PDFs.
 */
export async function enrichGameExtras(baseGame, onPartialUpdate) {
  if (!baseGame || !baseGame.url) return baseGame;
  const title = baseGame.title || baseGame.slug.replace(/-/g, " ");
  const releaseText = baseGame.release || "";
  let current = { ...baseGame };

  const applyPatch = (patch) => {
    current = { ...current, ...patch, cached_at: new Date().toISOString() };
    onPartialUpdate?.(current);
  };

  // Resolver IDs universales en Wikidata (CORS nativo directo, ~120 ms, sin proxies) en paralelo con tráiler y capturas
  const wdPromise = resolveWikidataGameIds(title, releaseText);

  await Promise.allSettled([
    fetchYoutube(title).then((yt) => {
      if (yt) applyPatch(yt);
    }),
    fetchScreenshotsFromFirstSection(baseGame.sections).then((screenshots) => {
      if (screenshots?.length) applyPatch({ screenshots });
    }),
    wdPromise.then(async (wdInfo) => {
      await Promise.allSettled([
        resolveGameCoverArt(baseGame, wdInfo).then((coverArt) => {
          if (coverArt) {
            applyPatch({ cover_art: coverArt });
          }
        }),
        resolveMetacriticData(title, releaseText, wdInfo).then((meta) => {
          if (meta && (meta.metacritic_score != null || meta.metacritic_link)) {
            applyPatch(meta);
          }
        }),
        resolveHltbData(title, releaseText, wdInfo).then((hltb) => {
          if (hltb) {
            applyPatch({ hltb });
          }
        }),
      ]);
    }),
  ]);

  current = {
    ...current,
    extras_loaded: true,
    extras_version: 3,
    cached_at: new Date().toISOString(),
  };
  await saveCachedGame(current);
  onPartialUpdate?.(current);
  return current;
}

export async function getOrCreateSectionPdf(url, filename, { gameTitle = "", forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = await getCachedPdf(url);
    if (cached?.pdfBytes) {
      return {
        bytes: cached.pdfBytes instanceof Uint8Array ? cached.pdfBytes : new Uint8Array(cached.pdfBytes),
        filename: safeFilename(filename || cached.filename || "seccion"),
        pageCount: cached.pageCount || 1,
        wordCount: cached.wordCount || 0,
        hasUnavailableText: !!cached.hasUnavailableText,
      };
    }
  }

  const cleanName = safeFilename(filename || "seccion");
  if (forceRefresh) await deleteCachedPdf(url).catch(() => {});
  const rendered = await renderSectionPdfBytes(url, cleanName, gameTitle, forceRefresh);
  await saveCachedPdf(url, {
    filename: cleanName,
    pdfBytes: rendered.pdfBytes,
    pageCount: rendered.pageCount,
    wordCount: rendered.wordCount,
    hasUnavailableText: rendered.hasUnavailableText,
  });

  return {
    bytes: rendered.pdfBytes,
    filename: cleanName,
    pageCount: rendered.pageCount,
    wordCount: rendered.wordCount,
    hasUnavailableText: rendered.hasUnavailableText,
  };
}

export async function fetchPdfBlob(url, name, _inline = false, gameTitle = "") {
  const { bytes } = await getOrCreateSectionPdf(url, name, { gameTitle });
  return new Blob([bytes], { type: "application/pdf" });
}

export async function generateSelectedSectionPdfs(items, gameTitle, onProgress, { forceRefreshUrls = null } = {}) {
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
        let res = await getOrCreateSectionPdf(item.url, name, { gameTitle, forceRefresh: mustForce });
        // Si el PDF venía de caché o salió con incidencia (< 60 palabras / "Contenido no disponible" / 0 págs), regenerarlo automáticamente desde cero
        if (!mustForce && (res.pageCount === 0 || res.hasUnavailableText || (res.wordCount > 0 && res.wordCount < 60))) {
          onProgress?.({ phase: "healing", current: `Regenerando ${name}…`, done, total: items.length });
          res = await getOrCreateSectionPdf(item.url, name, { gameTitle, forceRefresh: true });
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
        const res = await getOrCreateSectionPdf(item.url, name, { gameTitle, forceRefresh: true });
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
