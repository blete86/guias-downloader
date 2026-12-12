import JSZip from "jszip";
import {
  countGuidesIndex,
  getAllGuidesIndex,
  getCachedGame,
  getCachedPdf,
  getMeta,
  saveCachedGame,
  saveCachedPdf,
  saveGuidesIndex,
} from "./db";
import { fetchText } from "./http";
import { renderSectionPdfBytes } from "./pdfRender";
import {
  fetchHltb,
  fetchMetacritic,
  fetchYoutube,
  isGuideUrl,
  letterPageUrls,
  parseGamePage,
  parseLetterPage,
  parseSectionImages,
} from "./scrapers";
import { normalize, safeFilename } from "./utils";

const INDEX_TTL_MS = 168 * 3600 * 1000;
const SEARCH_LIMIT = 30;
let indexBuildPromise = null;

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

export async function buildLiveGuidesIndex(onProgress) {
  const urls = letterPageUrls();
  const map = new Map();
  const concurrency = 4;

  for (let i = 0; i < urls.length; i += concurrency) {
    const slice = urls.slice(i, i + concurrency);
    const settled = await Promise.allSettled(
      slice.map(async (u) => parseLetterPage(await fetchText(u), u)),
    );
    for (const r of settled) {
      if (r.status === "fulfilled") {
        for (const item of r.value) map.set(item.url, item);
      }
    }
    onProgress?.(Math.min(urls.length, i + concurrency), urls.length);
  }

  const list = Array.from(map.values());
  if (!list.length) throw new Error("No se pudo descargar el índice de guías.");
  await saveGuidesIndex(list);
  return list;
}

export async function ensureGuidesIndex() {
  const currentCount = await countGuidesIndex();
  const meta = await getMeta("guides_index");

  if (currentCount > 0) {
    const age = meta?.updated_at ? Date.now() - Date.parse(meta.updated_at) : Infinity;
    if (age >= INDEX_TTL_MS && !indexBuildPromise) {
      indexBuildPromise = (async () => {
        const prebuilt = await fetchStaticPrebuiltIndex();
        if (prebuilt) await saveGuidesIndex(prebuilt);
        else await buildLiveGuidesIndex();
      })().catch(() => {}).finally(() => { indexBuildPromise = null; });
    }
    return;
  }

  if (!indexBuildPromise) {
    indexBuildPromise = (async () => {
      const prebuilt = await fetchStaticPrebuiltIndex();
      if (prebuilt) {
        await saveGuidesIndex(prebuilt);
        return;
      }
      await buildLiveGuidesIndex();
    })().finally(() => { indexBuildPromise = null; });
  }
  await indexBuildPromise;
}

export async function searchGames(q) {
  const term = normalize(q);
  if (!term) return [];
  await ensureGuidesIndex();

  const words = term.split(/\s+/).filter(Boolean);
  const all = await getAllGuidesIndex();
  const matches = [];

  for (const doc of all) {
    const norm = doc.norm || normalize(doc.name);
    if (words.every((w) => norm.includes(w))) {
      let rank = 2;
      if (norm === term) rank = 0;
      else if (norm.startsWith(term)) rank = 1;
      matches.push({ rank, len: norm.length, name: doc.name, url: doc.url, slug: doc.slug });
    }
  }

  matches.sort((a, b) => a.rank - b.rank || a.len - b.len || a.name.localeCompare(b.name, "es"));
  return matches.slice(0, SEARCH_LIMIT).map(({ name, url, slug }) => ({ name, url, slug }));
}

async function fetchScreenshotsFromFirstSection(sections) {
  for (const group of sections || []) {
    for (const item of group.items || []) {
      if (item.url.includes("eliteguias.com")) {
        try {
          return parseSectionImages(await fetchText(item.url), item.url, 8);
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

export async function getGame(url, refresh = false) {
  const cleanUrl = (url || "").trim();
  if (!isGuideUrl(cleanUrl)) throw new Error("La URL debe pertenecer a una guía válida de eliteguias.com");

  if (!refresh) {
    const cached = await getCachedGame(cleanUrl);
    if (cached) return cached;
  }

  const html = await fetchText(cleanUrl);
  const game = parseGamePage(html, cleanUrl);
  const title = game.title || game.slug.replace(/-/g, " ");

  const [screenshots, meta, hltb, yt] = await Promise.all([
    fetchScreenshotsFromFirstSection(game.sections),
    fetchMetacritic(title),
    fetchHltb(title),
    fetchYoutube(title),
  ]);

  const fullGame = {
    ...game,
    ...meta,
    ...yt,
    hltb,
    screenshots,
    cached_at: new Date().toISOString(),
  };

  await saveCachedGame(fullGame);
  return fullGame;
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
  const rendered = await renderSectionPdfBytes(url, cleanName, gameTitle);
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

export async function generateSelectedSectionPdfs(items, gameTitle, onProgress) {
  const results = new Array(items.length);
  const failed = [];
  let done = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      const name = safeFilename(item.filename || item.name || `${idx + 1} - Seccion`);
      onProgress?.({ phase: "generating", current: name, done, total: items.length });
      try {
        const res = await getOrCreateSectionPdf(item.url, name, { gameTitle });
        results[idx] = { index: item.index, url: item.url, filename: `${name}.pdf`, bytes: res.bytes };
      } catch (err) {
        failed.push({ filename: name, reason: err?.message || "Error de descarga" });
      } finally {
        done += 1;
        onProgress?.({ phase: "generating", current: name, done, total: items.length });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, items.length) }, () => worker()));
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
