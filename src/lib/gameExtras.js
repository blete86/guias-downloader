/**
 * Motor multi-fuente sin servidor para Metacritic, HowLongToBeat (HLTB),
 * Carátulas Oficiales HD y Catálogo Universal (con protección estricta para Remakes / Reimagined / HD-2D).
 */
import { fetchExternalResource, getCustomProxy, repairMojibake } from "./http";
import { autoResolveCoverViaSteamGridDb } from "./steamGridDb";
import { fetchMissingMetadataViaGeminiAi, getManualAiOnlyMode, hasGeminiApiKey } from "./geminiAi";
import {
  EDITION_KEYWORDS,
  extractEditionTokens,
  extractNumeralTokens,
  hasNintendoPlatform,
  isNintendoExclusiveGame,
  normalize,
  tokenizeGameTitle,
  unifyLanguagesDisplay,
  unifyReleaseDateDisplay,
} from "./utils";


export function parseSteamSupportedLanguages(rawSupportedHtml) {
  if (!rawSupportedHtml || typeof rawSupportedHtml !== "string") {
    return { voicesLanguages: null, textLanguages: null };
  }

  const hasAudioLegend =
    /idiomas\s+con\s+localizaci[oó]n\s+de\s+audio|languages\s+with\s+full\s+audio\s+support/i.test(
      rawSupportedHtml,
    );
  const mainPart = rawSupportedHtml
    .split(/<br\s*\/?>/i)[0]
    .replace(/\*\s*idiomas\s+con\s+localizaci[oó]n\s+de\s+audio.*$/i, "")
    .replace(/\*\s*languages\s+with\s+full\s+audio\s+support.*$/i, "")
    .trim();

  if (!mainPart) return { voicesLanguages: null, textLanguages: null };

  const chunks = mainPart.split(/,|;/).map((c) => c.trim()).filter(Boolean);
  const rawVoices = [];
  const rawTexts = [];

  for (const chunk of chunks) {
    const hasStar = /\*/.test(chunk) && !/solo\s+texto|text\s+only/i.test(chunk);
    const cleanName = chunk
      .replace(/<[^>]+>/g, " ")
      .replace(/\*+/g, "")
      .replace(/\((?:solo\s+texto|text\s+only|audio\s+completo|full\s+audio)\)/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleanName) continue;
    rawTexts.push(cleanName);
    if (hasStar) rawVoices.push(cleanName);
  }

  const textLanguages = rawTexts.length ? unifyLanguagesDisplay(rawTexts, { isVoices: false }) : null;
  let voicesLanguages = rawVoices.length ? unifyLanguagesDisplay(rawVoices, { isVoices: true }) : null;

  if (!voicesLanguages && textLanguages && !hasAudioLegend && !/\*/.test(rawSupportedHtml)) {
    voicesLanguages = "Sin voces";
  }

  return { voicesLanguages, textLanguages };
}

const VIDEO_GAME_QIDS = new Set([
  "Q7889",     // video game
  "Q4393107",  // video game remake
  "Q65963104", // video game remaster
  "Q209163",   // expansion pack
  "Q61475894", // downloadable content
  "Q1066707",  // video game edition
  "Q16070115", // video game compilation
]);

const STRONG_EDITION_MARKERS = new Set([
  "reimagined",
  "remake",
  "hd2d",
  "rebirth",
  "reload",
  "reloaded",
  "remaster",
  "remastered",
  "delta",
  "resurrected",
  "reforged",
  "pixel",
  "royal",
  "vengeance",
]);

const DLC_NOISE_RE =
  /\b(?:soundtrack|ost|artbook|art\s+book|season\s+pass|upgrade\s+pack|deluxe\s+upgrade|costume\s+pack|conjunto|conjuntos\s+adicionales|pack\s+de\s+objetos|demo|playtest|server\s+slam|beta\s+test|traje\s+de|bonus\s+pack)\b/i;

export function extractYear(text) {
  const matches = [...String(text || "").matchAll(/\b(19[89]\d|20[0-3]\d)\b/g)].map((m) => parseInt(m[1], 10));
  if (!matches.length) return null;
  // Si hay varios años en un texto corto de lanzamiento, preferir el más reciente válido
  return matches[matches.length - 1];
}

export function cleanGameTitleVariants(rawTitle) {
  const original = repairMojibake(rawTitle || "")
    .replace(/^\s*(?:gu[ií]a|guÃ[^\s]*a)\s+(?:completa\s+(?:de\s+)?)?/i, "")
    .replace(/\s+/g, " ")
    .trim();

  const strippedPlatform = original
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*\((?:PC|PS\d|PlayStation[^)]*|Xbox[^)]*|Switch[^)]*|Nintendo[^)]*)\)\s*/gi, " ")
    .replace(/\s*\([A-Z0-9\s:&-]{2,14}\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

  const hd2dHyphenated = strippedPlatform.replace(/\bHD\s+2D\b/gi, "HD-2D");
  const ampToAnd = hd2dHyphenated.replace(/\s*&\s*/g, " and ");

  return Array.from(new Set([hd2dHyphenated, strippedPlatform, ampToAnd, original].filter(Boolean)));
}

export function buildMetacriticSlug(title) {
  const clean = (title || "").replace(/\bHD\s+2D\b/gi, "HD-2D");
  return clean
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getStrongEditions(title) {
  return extractEditionTokens(title).filter((t) => STRONG_EDITION_MARKERS.has(t));
}

function sameNumeralSignature(titleA, titleB) {
  const numsA = extractNumeralTokens(titleA);
  const numsB = extractNumeralTokens(titleB);
  if (numsA.length === 0 && numsB.length === 0) return true;
  if (numsA.length !== numsB.length) return false;
  return numsA.every((n) => numsB.includes(n));
}

/**
 * Valida estrictamente que un candidato (de Wikidata, Steam o Wikipedia) corresponda
 * a la misma edición/remake/reimagined y época que el juego buscado, evitando confundir
 * lanzamientos actuales (2024-2026) con sus originales clásicos (1986-2015).
 */
export function isCompatibleGameEdition(rawTitle, targetYear, candidateTitle, candidateYears = [], { allowVerifiedYearOverride = false } = {}) {
  if (!candidateTitle) return false;

  // 1) Los números de entrega deben coincidir exactamente (ej. "I & II" != "I" != "III"; "VII" == "7" != "VIII")
  if (!sameNumeralSignature(rawTitle, candidateTitle)) {
    return false;
  }

  // 2) Comprobar palabras base de la franquicia (excluyendo números y etiquetas de edición)
  const baseTarget = tokenizeGameTitle(rawTitle, { dropConnectors: true }).filter(
    (t) => !EDITION_KEYWORDS.has(t) && !/^\d+$/.test(t) && t !== "hd" && t !== "2d",
  );
  const baseCand = tokenizeGameTitle(candidateTitle, { dropConnectors: true });
  if (baseTarget.length > 0) {
    const matchedBase = baseTarget.filter((w) => baseCand.some((cw) => cw === w || (w.length >= 4 && cw.startsWith(w))));
    if (matchedBase.length < Math.ceil(baseTarget.length * 0.75)) {
      return false;
    }
  }

  // 3) Si conocemos el año de lanzamiento de la guía (ej. 2026 o 2025) y el candidato tiene año(s), rechazar si difiere >= 3 años
  const validCandYears = (candidateYears || []).filter((y) => typeof y === "number" && y > 1970);
  let yearConfirmedClose = false;
  if (targetYear && validCandYears.length > 0) {
    const minDiff = Math.min(...validCandYears.map((y) => Math.abs(y - targetYear)));
    if (minDiff >= 3) return false;
    if (minDiff <= 1) yearConfirmedClose = true;
  }

  // 4) Protección de palabras clave de Remake / Reimagined / HD-2D / Rebirth / Reload
  const targetStrong = getStrongEditions(rawTitle);
  const candStrong = getStrongEditions(candidateTitle);

  if (targetStrong.length > 0) {
    const sharesStrongMarker = targetStrong.some((m) => candStrong.includes(m));
    // Si el título pide explícitamente "Reimagined" (ej. Dragon Quest VII Reimagined), exigir "reimagined" o año confirmado idéntico
    if (targetStrong.includes("reimagined") && !candStrong.includes("reimagined") && !yearConfirmedClose) {
      return false;
    }
    if (!sharesStrongMarker && !(allowVerifiedYearOverride && yearConfirmedClose)) {
      return false;
    }
  } else if (candStrong.length > 0 && targetYear && targetYear < 2018) {
    // Si buscamos un clásico antiguo (< 2018) sin etiqueta remake, no devolver un remake moderno
    return false;
  }

  return true;
}

function claimFirstString(entity, prop) {
  const list = entity?.claims?.[prop];
  if (!Array.isArray(list)) return null;
  const sorted = [...list].sort((a, b) => (b.rank === "preferred" ? 1 : 0) - (a.rank === "preferred" ? 1 : 0));
  for (const c of sorted) {
    const val = c?.mainsnak?.datavalue?.value;
    if (typeof val === "string" || typeof val === "number") return String(val).trim();
  }
  return null;
}

function claimAllEntityIds(entity, prop) {
  const list = entity?.claims?.[prop];
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const c of list) {
    const id = c?.mainsnak?.datavalue?.value?.id;
    if (id) out.push(id);
  }
  return out;
}

function claimPublicationYears(entity) {
  const list = entity?.claims?.P577;
  if (!Array.isArray(list)) return [];
  const years = [];
  for (const c of list) {
    const timeStr = c?.mainsnak?.datavalue?.value?.time;
    const m = String(timeStr || "").match(/\b(19[789]\d|20[0-3]\d)\b/);
    if (m) years.push(parseInt(m[1], 10));
  }
  return years;
}

function extractWikidataMetascore(entity) {
  const list = entity?.claims?.P444;
  if (!Array.isArray(list)) return null;
  for (const c of list) {
    const rawVal = c?.mainsnak?.datavalue?.value;
    if (typeof rawVal !== "string") continue;
    const quals = c?.qualifiers || {};
    const detIds = [
      ...(quals.P447 || []),
      ...(quals.P459 || []),
      ...(c?.references || []).flatMap((ref) => ref?.snaks?.P248 || []),
    ].map((snak) => snak?.datavalue?.value?.id);

    if (detIds.includes("Q150248")) {
      const m = rawVal.match(/^\s*(\d{1,3})(?:\s*\/\s*100)?\s*$/);
      if (m) {
        const sc = parseInt(m[1], 10);
        if (sc > 0 && sc <= 100) return sc;
      }
    }
  }
  return null;
}

function isVideoGameEntity(entity) {
  const p31 = claimAllEntityIds(entity, "P31");
  if (p31.some((id) => VIDEO_GAME_QIDS.has(id))) return true;
  if (entity?.claims?.P2816 || entity?.claims?.P1733 || entity?.claims?.P2864 || entity?.claims?.P400) {
    return true;
  }
  const desc = `${entity?.descriptions?.en?.value || ""} ${entity?.descriptions?.es?.value || ""}`.toLowerCase();
  return desc.includes("video game") || desc.includes("videojuego");
}

// =================================================== STEAM VERIFIED RESOLVER

const steamVerifiedCache = new Map();

/**
 * Busca y verifica un juego en la API oficial de Steam Store comprobando números de entrega,
 * indicadores de edición (Remake, Reimagined, HD-2D, etc.) y año de lanzamiento real.
 * Devuelve carátula vertical oficial HD 600×900, Metascore, capturas, plataformas y fecha.
 */
export async function findVerifiedSteamGame(rawTitle, targetYear = null) {
  const variants = cleanGameTitleVariants(rawTitle);
  const primaryQuery = variants[0] || rawTitle;
  if (!primaryQuery) return null;

  const cacheKey = `${normalize(primaryQuery)}::${targetYear || ""}`;
  if (steamVerifiedCache.has(cacheKey)) {
    return steamVerifiedCache.get(cacheKey);
  }

  const job = (async () => {
    try {
      const wantsDlc = DLC_NOISE_RE.test(primaryQuery);
      const searchQueries = Array.from(
        new Set([
          primaryQuery,
          primaryQuery.replace(/\s*&\s*/g, " "),
        ]),
      ).slice(0, 2);

      const candidateItems = [];
      const seenIds = new Set();

      for (const sq of searchQueries) {
        const searchUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
          sq,
        )}&l=spanish&cc=ES`;
        try {
          const raw = await fetchExternalResource(searchUrl, { timeoutMs: 7500, allowShort: true });
          const json = JSON.parse(raw);
          for (const it of json?.items || []) {
            if (!it?.id || seenIds.has(it.id)) continue;
            if (!wantsDlc && DLC_NOISE_RE.test(it.name || "")) continue;
            seenIds.add(it.id);
            candidateItems.push(it);
          }
        } catch {
          // intentar siguiente variante
        }
        if (candidateItems.length >= 5) break;
      }

      if (!candidateItems.length) return null;

      // Pre-filtrar candidatos que respeten numeración ("I & II" vs "III", "VII" vs "VIII")
      const prefiltered = candidateItems.filter((it) => sameNumeralSignature(primaryQuery, it.name || ""));
      const pool = (prefiltered.length > 0 ? prefiltered : candidateItems).slice(0, 4);

      for (const cand of pool) {
        const appId = String(cand.id);
        try {
          const detailsUrl = `https://store.steampowered.com/api/appdetails?appids=${appId}&l=spanish`;
          const rawDet = await fetchExternalResource(detailsUrl, { timeoutMs: 8000, allowShort: true });
          const detJson = JSON.parse(rawDet);
          const data = detJson?.[appId]?.data;
          if (!data) continue;
          if (data.type && data.type !== "game" && !wantsDlc) continue;

          const steamName = data.name || cand.name || "";
          const releaseDateStr = data.release_date?.date || "";
          const steamYear = extractYear(releaseDateStr);
          const yearsArr = steamYear ? [steamYear] : [];

          if (
            !isCompatibleGameEdition(primaryQuery, targetYear, steamName, yearsArr, {
              allowVerifiedYearOverride: true,
            })
          ) {
            continue;
          }

          const platforms = [];
          if (data.platforms?.windows) platforms.push("PC");
          if (data.platforms?.mac) platforms.push("macOS");
          if (data.platforms?.linux) platforms.push("Linux");

          return {
            appId,
            name: steamName,
            releaseDate: releaseDateStr || null,
            releaseYear: steamYear,
            metacriticScore: typeof data.metacritic?.score === "number" ? Math.round(data.metacritic.score) : null,
            metacriticUrl: data.metacritic?.url ? data.metacritic.url.split("?")[0] : null,
            developers: Array.isArray(data.developers) ? data.developers.join(", ") : null,
            publishers: Array.isArray(data.publishers) ? data.publishers.join(", ") : null,
            platforms: platforms.join(", ") || "PC",
            ...(() => {
              const sl = parseSteamSupportedLanguages(data.supported_languages || "");
              return { voicesLanguages: sl.voicesLanguages, textLanguages: sl.textLanguages };
            })(),
            headerImage: data.header_image || null,
            comingSoon: Boolean(data.release_date?.coming_soon),
            screenshots: (data.screenshots || [])
              .slice(0, 20)
              .map((s) => s.path_full || s.path_thumbnail)
              .filter(Boolean),
            coverCandidates: [
              `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`,
              `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`,
              `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900.jpg`,
              `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`,
            ],
          };
        } catch {
          // probar siguiente candidato
        }
      }
      return null;
    } catch {
      return null;
    }
  })();

  steamVerifiedCache.set(cacheKey, job);
  return job;
}

// ================================================================== WIKIDATA

export async function resolveWikidataGameIds(rawTitle, releaseText = "") {
  const targetYear = extractYear(rawTitle) || extractYear(releaseText);
  const variants = cleanGameTitleVariants(rawTitle);
  const searchQuery = variants[0] || rawTitle;
  if (!searchQuery) return null;

  try {
    const wbSearch = (q, lang) =>
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        q,
      )}&language=${lang}&uselang=${lang}&limit=6&format=json&origin=*`;

    // CirrusSearch full-text en Wikidata: encuentra títulos aunque varíen guiones o símbolos ("HD 2D" vs "HD-2D", "&" vs "and")
    const fullTextSearch = (q) =>
      `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        q,
      )}&srlimit=8&format=json&origin=*`;

    const settled = await Promise.allSettled([
      fetch(wbSearch(searchQuery, "es"), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
      fetch(wbSearch(searchQuery, "en"), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
      fetch(fullTextSearch(`${searchQuery} video game`), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
      fetch(fullTextSearch(searchQuery), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
    ]);

    const qids = [];
    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value) continue;
      if (Array.isArray(s.value.search)) {
        for (const item of s.value.search) {
          if (item?.id && !qids.includes(item.id)) qids.push(item.id);
        }
      }
      if (Array.isArray(s.value.query?.search)) {
        for (const item of s.value.query.search) {
          if (item?.title && /^Q\d+$/.test(item.title) && !qids.includes(item.title)) {
            qids.push(item.title);
          }
        }
      }
    }

    if (!qids.length) return null;

    const entitiesUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qids
      .slice(0, 14)
      .join("|")}&props=labels|aliases|descriptions|claims|sitelinks&sitefilter=enwiki|eswiki&languages=es|en&format=json&origin=*`;

    const entRes = await fetch(entitiesUrl, { signal: AbortSignal.timeout(6000) });
    if (!entRes.ok) return null;
    const entData = await entRes.json();
    const entities = Object.values(entData?.entities || {}).filter(isVideoGameEntity);
    if (!entities.length) return null;

    const targetTokens = tokenizeGameTitle(searchQuery, { dropConnectors: true });
    const targetStrong = getStrongEditions(searchQuery);

    let best = null;
    let bestScore = -Infinity;

    for (const ent of entities) {
      const esLabel = ent?.labels?.es?.value || "";
      const enLabel = ent?.labels?.en?.value || "";
      const aliases = [
        ...(ent?.aliases?.en || []).map((a) => a.value),
        ...(ent?.aliases?.es || []).map((a) => a.value),
      ];
      const allLabels = [enLabel, esLabel, ...aliases].filter(Boolean);

      const pubYears = claimPublicationYears(ent);
      const descYear = extractYear(`${ent?.descriptions?.en?.value || ""} ${ent?.descriptions?.es?.value || ""}`);
      const entityYears = pubYears.length > 0 ? pubYears : descYear ? [descYear] : [];

      // Verificar compatibilidad estricta de edición/remake y año con al menos una etiqueta/alias de la entidad
      const matchingLabel = allLabels.find((lbl) =>
        isCompatibleGameEdition(searchQuery, targetYear, lbl, entityYears, {
          allowVerifiedYearOverride: true,
        }),
      );
      if (!matchingLabel) continue;

      // Si el juego buscado es moderno (>= 2022) o tiene marcador Remake/Reimagined, y la entidad no tiene año ninguno ni el marcador en su nombre, descartar por seguridad
      if (targetStrong.length > 0 && entityYears.length === 0) {
        const anyLabelHasStrong = allLabels.some((lbl) =>
          targetStrong.some((m) => getStrongEditions(lbl).includes(m)),
        );
        if (!anyLabelHasStrong) continue;
      }

      let score = 0;
      const candToks = tokenizeGameTitle(matchingLabel, { dropConnectors: true });
      if (candToks.join(" ") === targetTokens.join(" ")) {
        score += 70;
      } else {
        const overlap = targetTokens.filter((t) => candToks.includes(t)).length;
        score += Math.round((overlap / Math.max(1, targetTokens.length)) * 50);
      }

      if (targetYear && entityYears.length > 0) {
        const minDiff = Math.min(...entityYears.map((y) => Math.abs(y - targetYear)));
        if (minDiff === 0) score += 65;
        else if (minDiff === 1) score += 40;
        else if (minDiff === 2) score += 15;
      } else if (entityYears.length > 0 && targetStrong.length > 0) {
        const newest = Math.max(...entityYears);
        if (newest >= 2020) score += 30;
      }

      if (targetStrong.length > 0) {
        const candStrong = getStrongEditions(matchingLabel);
        if (targetStrong.every((m) => candStrong.includes(m))) score += 45;
      }

      if (claimFirstString(ent, "P2816")) score += 8;
      if (claimFirstString(ent, "P1712")) score += 6;
      if (claimFirstString(ent, "P1733")) score += 8;

      if (score > bestScore) {
        bestScore = score;
        best = ent;
      }
    }

    // Umbral mínimo estricto: nunca devolver una entidad dudosa de otra época
    if (!best || bestScore < 35) return null;

    let rawMcId = claimFirstString(best, "P1712");
    let cleanMcSlug = null;
    if (rawMcId && !/^(movie|tv|music|person)\//i.test(rawMcId)) {
      const parts = rawMcId.replace(/^\/+|\/+$/g, "").split("/");
      cleanMcSlug = parts[parts.length - 1] || null;
    }

    return {
      qid: best.id,
      englishTitle: best?.labels?.en?.value || null,
      spanishTitle: best?.labels?.es?.value || null,
      enwikiTitle: best?.sitelinks?.enwiki?.title || null,
      eswikiTitle: best?.sitelinks?.eswiki?.title || null,
      commonsImage: claimFirstString(best, "P18"),
      hltbId: claimFirstString(best, "P2816"),
      metacriticSlug: cleanMcSlug,
      steamAppId: claimFirstString(best, "P1733"),
      psStoreConceptId: claimFirstString(best, "P12332"),
      wikidataMetascore: extractWikidataMetascore(best),
      publicationYears: claimPublicationYears(best),
    };
  } catch {
    return null;
  }
}

// ================================================================== METACRITIC

export function extractMetacriticTitleFromPayload(payload) {
  if (!payload || typeof payload !== "string") return null;

  const ldMatches = payload.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const tag of ldMatches) {
    const inner = tag.replace(/^<script[^>]*>|<\/script>$/gi, "");
    try {
      const parsed = JSON.parse(inner);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of arr) {
        if (typeof item?.name === "string" && item.name.trim().length >= 2) {
          return repairMojibake(item.name)
            .replace(/\s*[-–|]\s*Metacritic.*$/i, "")
            .trim();
        }
      }
    } catch {
      // ignore
    }
  }

  const ogMatch =
    payload.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i) ||
    payload.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (ogMatch && ogMatch[1]) {
    const clean = repairMojibake(ogMatch[1])
      .replace(/\s*(?:Reviews|Critic Reviews|Metascore)?\s*[-–|]\s*Metacritic.*$/i, "")
      .replace(/\s+for\s+(?:PC|PlayStation\s*\d|PS\d|Xbox[^-|]*|Nintendo\s+Switch[^-|]*).*$/i, "")
      .trim();
    if (clean.length >= 2 && !/metacritic/i.test(clean)) return clean;
  }

  return null;
}

export function parseMetacriticScoreFromPayload(payload) {
  if (!payload || typeof payload !== "string") return null;

  const ldMatches = payload.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const tag of ldMatches) {
    const inner = tag.replace(/^<script[^>]*>|<\/script>$/gi, "");
    try {
      const parsed = JSON.parse(inner);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of arr) {
        const rv = item?.aggregateRating?.ratingValue;
        if (rv != null) {
          const n = Math.round(Number(rv));
          if (n > 0 && n <= 100) return n;
        }
      }
    } catch {
      // continuar
    }
  }

  const patterns = [
    /"criticScoreSummary"\s*:\s*\{[^{}]*?"score"\s*:\s*(\d{1,3})\b/i,
    /"criticScoreSummary"\s*:\s*\{[\s\S]{0,260}?"score"\s*:\s*(\d{1,3})\b/i,
    /"metaScore"\s*:\s*(\d{1,3})\b/i,
    /"metascore"\s*:\s*(\d{1,3})\b/i,
    /"ratingValue"\s*:\s*"?(\d{1,3})"?/i,
    /title=["']Metascore\s+(\d{1,3})\s+out\s+of\s+100["']/i,
    /aria-label=["']Metascore\s+(\d{1,3})\b/i,
  ];
  for (const re of patterns) {
    const m = payload.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > 0 && n <= 100) return n;
    }
  }

  const textMatch =
    payload.match(
      /Metascore[\s\S]{0,140}?\b([1-9]\d|100)\b[\s\S]{0,140}?(?:Universal Acclaim|Generally Favorable|Mixed or Average|Generally Unfavorable|Overwhelming Dislike|Based on \d+ Critic)/i,
    ) ||
    payload.match(
      /(?:Universal Acclaim|Generally Favorable|Mixed or Average|Generally Unfavorable)[\s\S]{0,100}?\b([1-9]\d|100)\b[\s\S]{0,100}?Based on \d+ Critic/i,
    );
  if (textMatch) {
    const n = parseInt(textMatch[1], 10);
    if (n > 0 && n <= 100) return n;
  }

  return null;
}

function payloadMatchesTargetYear(payload, targetYear) {
  if (!targetYear || !payload) return true;
  // Verificar si el payload de Metacritic menciona el año esperado (±1) para no leer la nota de un homónimo antiguo
  const years = [targetYear - 1, targetYear, targetYear + 1];
  if (years.some((y) => payload.includes(String(y)))) return true;
  return false;
}

async function fetchMetacriticFromPageSlug(slug, targetYear = null) {
  if (!slug) return null;
  const url = `https://www.metacritic.com/game/${slug}/`;
  try {
    const html = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false });
    if (payloadMatchesTargetYear(html, targetYear)) {
      const score = parseMetacriticScoreFromPayload(html);
      const mcTitle = extractMetacriticTitleFromPayload(html);
      if (score !== null) return { metacritic_score: score, metacritic_link: url, metacritic_title: mcTitle };
    }
  } catch {
    // fallback Jina
  }

  try {
    const txt = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false, preferJinaReader: true });
    if (payloadMatchesTargetYear(txt, targetYear)) {
      const score = parseMetacriticScoreFromPayload(txt);
      const mcTitle = extractMetacriticTitleFromPayload(txt);
      if (score !== null) return { metacritic_score: score, metacritic_link: url, metacritic_title: mcTitle };
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchMetacriticViaSearchPage(queryTitle, targetYear = null) {
  if (!queryTitle) return null;
  const searchUrl = `https://www.metacritic.com/search/${encodeURIComponent(queryTitle)}/?page=1&category=13`;
  try {
    const html = await fetchExternalResource(searchUrl, { timeoutMs: 10000, allowShort: false });
    const slugMatches = [...html.matchAll(/\/game\/([a-z0-9-]+)\/?/gi)]
      .map((m) => m[1].toLowerCase())
      .filter((s) => !["pc", "playstation-5", "playstation-4", "xbox-series-x", "nintendo-switch", "ios"].includes(s));

    const uniqueSlugs = Array.from(new Set(slugMatches));
    for (const slug of uniqueSlugs.slice(0, 3)) {
      if (!isCompatibleGameEdition(queryTitle, targetYear, slug.replace(/-/g, " "), [])) continue;
      const res = await fetchMetacriticFromPageSlug(slug, targetYear);
      if (res) return res;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function resolveMetacriticData(rawTitle, releaseText = "", wdInfo = null) {
  const targetYear = extractYear(rawTitle) || extractYear(releaseText);
  const variants = cleanGameTitleVariants(rawTitle);
  const preferredTitle = wdInfo?.englishTitle || variants[0] || rawTitle;

  const candidateSlugs = Array.from(
    new Set(
      [
        wdInfo?.metacriticSlug,
        buildMetacriticSlug(preferredTitle),
        buildMetacriticSlug((preferredTitle || "").replace(/&/g, " ")),
        ...variants.map(buildMetacriticSlug),
      ].filter(Boolean),
    ),
  );

  const defaultLink = candidateSlugs[0] ? `https://www.metacritic.com/game/${candidateSlugs[0]}/` : null;

  // 1) Consultar juego verificado en Steam (reutiliza caché en memoria de la portada sin petición extra)
  const steamGame = await findVerifiedSteamGame(rawTitle, targetYear);
  if (steamGame?.metacriticScore) {
    return {
      metacritic_score: steamGame.metacriticScore,
      metacritic_link: steamGame.metacriticUrl || defaultLink,
      metacritic_title: steamGame.name || preferredTitle,
    };
  }

  // 2) Probar slugs candidatos directamente en Metacritic verificando el año de edición
  for (const slug of candidateSlugs.slice(0, 3)) {
    const fromPage = await fetchMetacriticFromPageSlug(slug, targetYear);
    if (fromPage?.metacritic_score) return fromPage;
  }

  // 3) Buscador de Metacritic con filtro de edición/año
  const fromMcSearch = await fetchMetacriticViaSearchPage(preferredTitle, targetYear);
  if (fromMcSearch?.metacritic_score) return fromMcSearch;

  // 4) Respaldo de puntuación verificada en Wikidata
  if (wdInfo?.wikidataMetascore) {
    return {
      metacritic_score: wdInfo.wikidataMetascore,
      metacritic_link: defaultLink,
      metacritic_title: wdInfo?.englishTitle || preferredTitle,
    };
  }

  return {
    metacritic_score: null,
    metacritic_link: defaultLink,
    metacritic_title: wdInfo?.englishTitle || null,
  };
}

// ============================================================ HOWLONGTOBEAT

function secondsToHours(sec) {
  const n = Number(sec);
  if (!n || Number.isNaN(n) || n <= 0) return null;
  return Math.round((n / 3600) * 10) / 10;
}

function findHltbGameNode(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return null;
  if (
    ("comp_main" in obj || "comp_plus" in obj || "comp_100" in obj) &&
    (Number(obj.comp_main) > 0 || Number(obj.comp_plus) > 0 || Number(obj.comp_100) > 0)
  ) {
    return obj;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = findHltbGameNode(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.keys(obj)) {
    const hit = findHltbGameNode(obj[key], depth + 1);
    if (hit) return hit;
  }
  return null;
}

function parseTextHoursToken(rawVal, unit) {
  if (!rawVal) return null;
  let cleaned = rawVal.trim().replace(",", ".");
  let addHalf = false;
  if (cleaned.includes("½")) {
    addHalf = true;
    cleaned = cleaned.replace("½", "").trim();
  }
  const base = cleaned ? parseFloat(cleaned) : 0;
  if (Number.isNaN(base)) return null;
  const val = base + (addHalf ? 0.5 : 0);
  if (val <= 0) return null;
  if (/min/i.test(unit || "")) {
    return Math.max(0.1, Math.round((val / 60) * 10) / 10);
  }
  return Math.round(val * 10) / 10;
}

export function parseHltbFromPayload(payload, fallbackTitle = "") {
  if (!payload || typeof payload !== "string") return null;
  if (/<title>\s*Client Challenge\s*<\/title>/i.test(payload)) return null;

  let detectedName = fallbackTitle;
  const titleMatch =
    payload.match(/How long is\s+([^?|\n<]+?)\s*\?\s*\|\s*HowLongToBeat/i) ||
    payload.match(/Title:\s*How long is\s+([^?|\n]+?)\s*\?/i);
  if (titleMatch && titleMatch[1]) {
    detectedName = titleMatch[1].trim();
  }

  const urlIdMatch = payload.match(/howlongtobeat\.com\/game\/(\d{1,8})\b/i);
  const fallbackId = urlIdMatch ? String(urlIdMatch[1]) : null;

  const nextMatch = payload.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch) {
    try {
      const nextJson = JSON.parse(nextMatch[1]);
      const directGame = nextJson?.props?.pageProps?.game?.data?.game?.[0];
      const node = directGame || findHltbGameNode(nextJson);
      if (node) {
        const gid = node.game_id ? String(node.game_id) : fallbackId;
        const res = {
          main: secondsToHours(node.comp_main),
          main_extra: secondsToHours(node.comp_plus),
          completionist: secondsToHours(node.comp_100),
          name: node.game_name || detectedName || fallbackTitle,
          hltbId: gid,
          hltbUrl: gid ? `https://howlongtobeat.com/game/${gid}` : null,
        };
        if (res.main || res.main_extra || res.completionist || res.hltbId) return res;
      }
    } catch {
      // continuar
    }
  }

  const mId = payload.match(/"game_id"\s*:\s*(\d+)/);
  const mName = payload.match(/"game_name"\s*:\s*"([^"]+)"/);
  const mMain = payload.match(/"comp_main"\s*:\s*(\d+)/);
  const mPlus = payload.match(/"comp_plus"\s*:\s*(\d+)/);
  const m100 = payload.match(/"comp_100"\s*:\s*(\d+)/);
  if (mMain || mPlus || m100) {
    const gid = mId ? String(mId[1]) : fallbackId;
    const res = {
      main: mMain ? secondsToHours(mMain[1]) : null,
      main_extra: mPlus ? secondsToHours(mPlus[1]) : null,
      completionist: m100 ? secondsToHours(m100[1]) : null,
      name: (mName && mName[1]) || detectedName || fallbackTitle,
      hltbId: gid,
      hltbUrl: gid ? `https://howlongtobeat.com/game/${gid}` : null,
    };
    if (res.main || res.main_extra || res.completionist) return res;
  }

  const plain = payload
    .replace(/<[^>]+>/g, " ")
    .replace(/&#189;|&frac12;/gi, "½")
    .replace(/\s+/g, " ");

  const extractCategory = (labelRegex) => {
    const re = new RegExp(`${labelRegex}[\\s:|\-–]*([0-9]+(?:[.,][0-9]+)?\\s*½?|½)\\s*(Hours?|Hrs?|Mins?|Minutes?|h\\b)`, "i");
    const m = plain.match(re);
    if (!m) return null;
    return parseTextHoursToken(m[1], m[2]);
  };

  let main = extractCategory("Main\\s+Story");
  const mainExtra = extractCategory("Main\\s*\\+\\s*(?:Sides|Extras?)");
  const completionist = extractCategory("Completionist");

  // En fichas con tabla Markdown/Jina ("| Main Story | 34 | 41h 22m | ...") o formato "41h 22m"
  if (!main) {
    const tblMain = plain.match(/Main\s+Story\s+\d+\s+(\d+)h(?:\s*(\d+)m)?/i);
    if (tblMain) {
      main = Math.round((Number(tblMain[1]) + Number(tblMain[2] || 0) / 60) * 10) / 10;
    }
  }
  if (!main && !mainExtra && !completionist) {
    const solo = extractCategory("All\\s+Styles") ?? extractCategory("Co-Op") ?? extractCategory("Vs\\.");
    if (solo) main = solo;
  }

  if (main || mainExtra || completionist) {
    return {
      main,
      main_extra: mainExtra,
      completionist,
      name: detectedName || fallbackTitle,
      hltbId: fallbackId,
      hltbUrl: fallbackId ? `https://howlongtobeat.com/game/${fallbackId}` : null,
    };
  }

  if (titleMatch && fallbackId) {
    return {
      main: null,
      main_extra: null,
      completionist: null,
      name: detectedName,
      hltbId: fallbackId,
      hltbUrl: `https://howlongtobeat.com/game/${fallbackId}`,
    };
  }

  return null;
}

async function fetchHltbById(hltbId, title) {
  const cleanId = String(hltbId || "").replace(/\D+/g, "");
  if (!cleanId) return null;
  const gameUrl = `https://howlongtobeat.com/game/${cleanId}`;

  // 0) Si hay Worker v8 configurado, usar ?hltb_id= directo desde el Edge
  const rawWorker = getCustomProxy();
  if (rawWorker) {
    try {
      const baseWorker = rawWorker.replace(/\{url\}/gi, "").replace(/[?&]url=$/i, "").replace(/\?$/, "").replace(/\/+$/, "");
      const res = await fetch(`${baseWorker}?hltb_id=${encodeURIComponent(cleanId)}`, {
        signal: AbortSignal.timeout(5500),
      });
      if (res.ok) {
        const data = await res.json();
        const hit = data?.result || (Array.isArray(data?.results) ? data.results[0] : null);
        if (hit && (hit.main != null || hit.main_extra != null || hit.completionist != null || hit.hltbId)) {
          return {
            main: hit.main ?? null,
            main_extra: hit.main_extra ?? null,
            completionist: hit.completionist ?? null,
            name: hit.name || title,
            hltbId: String(hit.hltbId || cleanId),
            hltbUrl: gameUrl,
          };
        }
      }
    } catch {
      // continuar con Jina / proxy
    }
  }

  // 1) Priorizar Jina Reader porque evita el Fastly "Client Challenge" de howlongtobeat.com y devuelve horas y título limpios
  try {
    const rendered = await fetchExternalResource(gameUrl, { timeoutMs: 10500, allowShort: false, preferJinaReader: true });
    const parsed = parseHltbFromPayload(rendered, title);
    if (parsed && (parsed.main != null || parsed.main_extra != null || parsed.completionist != null || parsed.name)) {
      return { ...parsed, hltbId: cleanId, hltbUrl: gameUrl };
    }
  } catch {
    // probar HTML crudo
  }

  // 2) Respaldo HTML crudo por proxies estándar
  try {
    const html = await fetchExternalResource(gameUrl, { timeoutMs: 9500, allowShort: false, preferJinaReader: false });
    const parsed = parseHltbFromPayload(html, title);
    if (parsed) return { ...parsed, hltbId: cleanId, hltbUrl: gameUrl };
  } catch {
    // ignore
  }

  return null;
}

function extractHltbIdsFromSearchBlob(rawText) {
  if (!rawText || typeof rawText !== "string") return [];
  const ids = [];
  const push = (id) => {
    const clean = String(id || "").replace(/\D+/g, "");
    if (clean && !ids.includes(clean)) ids.push(clean);
  };
  for (const m of rawText.matchAll(/howlongtobeat\.com(?:%2F|\/|\\\/)game(?:%2F|\/|\\\/)(\d{1,8})\b/gi)) {
    push(m[1]);
  }
  try {
    const dec = decodeURIComponent(rawText.replace(/\+/g, " "));
    for (const m of dec.matchAll(/howlongtobeat\.com\/game\/(\d{1,8})\b/gi)) {
      push(m[1]);
    }
  } catch {
    // ignore URI malformed
  }
  return ids;
}

async function discoverHltbCandidateIdsByWebSearch(queryTitle, targetYear = null) {
  if (!queryTitle) return [];
  const candidates = [];
  const addAll = (arr) => {
    for (const id of arr) {
      if (!candidates.includes(id)) candidates.push(id);
    }
  };

  const qExact = `site:howlongtobeat.com/game "${queryTitle}"`;
  const qBroad = `site:howlongtobeat.com/game ${queryTitle}${targetYear ? ` ${targetYear}` : ""}`;
  const qPlain = `howlongtobeat "${queryTitle}" game`;

  // Lanzar Yahoo + Brave + DuckDuckGo en paralelo para máxima velocidad y tolerancia a bloqueos
  await Promise.allSettled([
    (async () => {
      const yahooUrl = `https://search.yahoo.com/search?p=${encodeURIComponent(qExact)}`;
      const html = await fetchExternalResource(yahooUrl, { timeoutMs: 8500, allowShort: false });
      addAll(extractHltbIdsFromSearchBlob(html));
    })(),
    (async () => {
      const braveUrl = `https://search.brave.com/search?q=${encodeURIComponent(qPlain)}`;
      const html = await fetchExternalResource(braveUrl, { timeoutMs: 8500, allowShort: false, preferJinaReader: true });
      addAll(extractHltbIdsFromSearchBlob(html));
    })(),
    (async () => {
      const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(qBroad)}`;
      const html = await fetchExternalResource(ddgUrl, { timeoutMs: 8500, allowShort: false });
      addAll(extractHltbIdsFromSearchBlob(html));
    })(),
  ]);

  if (candidates.length === 0) {
    try {
      const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(`howlongtobeat.com/game ${queryTitle}`)}`;
      const html = await fetchExternalResource(bingUrl, { timeoutMs: 9500, allowShort: false, preferJinaReader: true });
      addAll(extractHltbIdsFromSearchBlob(html));
    } catch {
      // ignore
    }
  }

  return candidates.slice(0, 5);
}

function titleMatchesHltbCandidate(expectedTitle, candidateName) {
  if (!expectedTitle || !candidateName) return true;
  const norm = (s) =>
    String(s)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const a = norm(expectedTitle);
  const b = norm(candidateName);
  if (!a || !b) return true;
  if (a === b || b.includes(a) || a.includes(b)) return true;
  const stop = new Set(["the", "of", "and", "edition", "remake", "remastered", "hd", "deluxe", "complete"]);
  const tokA = a.split(" ").filter((w) => w.length > 1 && !stop.has(w));
  const tokB = new Set(b.split(" ").filter((w) => w.length > 1));
  if (!tokA.length) return true;
  const hits = tokA.filter((w) => tokB.has(w)).length;
  return hits >= Math.max(1, Math.ceil(tokA.length * 0.6));
}

export async function resolveHltbData(rawTitle, releaseText = "", wdInfo = null) {
  const targetYear = extractYear(rawTitle) || extractYear(releaseText);
  const variants = cleanGameTitleVariants(rawTitle);
  const preferredTitle = wdInfo?.englishTitle || variants[0] || rawTitle;

  // 0) Si hay un Cloudflare Worker activo, usar su endpoint directo ?hltb= (con Token+Honeypot 2026 en Worker v8)
  const rawWorker = getCustomProxy();
  if (rawWorker) {
    const queryTitles = [...new Set([preferredTitle, variants[0], rawTitle].filter(Boolean))];
    const baseWorker = rawWorker.replace(/\{url\}/gi, "").replace(/[?&]url=$/i, "").replace(/\?$/, "").replace(/\/+$/, "");
    for (const qTitle of queryTitles) {
      try {
        const res = await fetch(`${baseWorker}?hltb=${encodeURIComponent(qTitle)}`, {
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (data?.ok && Array.isArray(data.results) && data.results.length > 0) {
          const valid =
            data.results.find((r) =>
              isCompatibleGameEdition(
                qTitle,
                targetYear,
                r.name || "",
                r.releaseYear ? [Number(String(r.releaseYear).slice(0, 4))] : [],
                { allowVerifiedYearOverride: true },
              ),
            ) ||
            data.results.find((r) => titleMatchesHltbCandidate(qTitle, r.name || "")) ||
            data.results[0];

          if (valid && (valid.main != null || valid.main_extra != null || valid.completionist != null || valid.hltbId)) {
            const validId = valid.hltbId ? String(valid.hltbId) : null;
            // Si la búsqueda devolvió ID pero aún no desglosó horas, entrar directamente a /game/<id>
            if (validId && valid.main == null && valid.main_extra == null && valid.completionist == null) {
              const fullFiche = await fetchHltbById(validId, valid.name || qTitle);
              if (fullFiche) return fullFiche;
            }
            return {
              main: valid.main ?? null,
              main_extra: valid.main_extra ?? null,
              completionist: valid.completionist ?? null,
              name: valid.name || qTitle,
              hltbId: validId,
              hltbUrl: validId ? `https://howlongtobeat.com/game/${validId}` : null,
            };
          }
        }
      } catch {
        // continuar con resolución estándar
      }
    }
  }

  // 1) Wikidata P2816 si existe
  if (wdInfo?.hltbId) {
    const direct = await fetchHltbById(wdInfo.hltbId, preferredTitle);
    if (direct && (direct.main != null || direct.main_extra != null || direct.completionist != null || direct.hltbId)) {
      return direct;
    }
  }

  // 2) Descubrimiento multi-buscador de fichas howlongtobeat.com/game/<id> y entrada automática a la ficha
  const searchTitles = [...new Set([preferredTitle, variants[0], rawTitle].filter(Boolean))];
  for (const sTitle of searchTitles) {
    const candidateIds = await discoverHltbCandidateIdsByWebSearch(sTitle, null);
    for (const cid of candidateIds) {
      if (cid === wdInfo?.hltbId) continue;
      const fiche = await fetchHltbById(cid, sTitle);
      if (!fiche) continue;
      if (titleMatchesHltbCandidate(sTitle, fiche.name || "") || candidateIds.length === 1) {
        return fiche;
      }
    }
  }

  return null;
}

// ========================================================= CARÁTULA / PORTADA

function probeImageDimensions(url, timeoutMs = 4500) {
  if (!url || typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      clearTimeout(timer);
      if (img.naturalWidth >= 120 && img.naturalHeight >= 140) {
        finish({ url, width: img.naturalWidth, height: img.naturalHeight });
      } else {
        finish(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = url;
  });
}

/**
 * Comprueba que un artículo de Wikipedia realmente trate sobre la edición/año buscado
 * y NO sobre el juego original clásico (p. ej. rechaza el artículo "Dragon Quest VII" de 2000
 * cuando buscamos "Dragon Quest VII Reimagined" de 2026).
 */
function wikipediaSummaryMatchesEdition(summaryData, rawTitle, targetYear) {
  if (!summaryData) return false;
  const pageTitle = summaryData.title || "";
  const description = summaryData.description || "";
  const firstSentence = (summaryData.extract || "").split(/\.\s+/)[0] || "";

  // Extraer el año principal del sujeto del artículo (en el título, descripción o primera frase)
  const leadYears = [
    ...`${pageTitle} ${description} ${firstSentence}`.matchAll(/\b(19[789]\d|20[0-3]\d)\b/g),
  ].map((m) => parseInt(m[1], 10));

  if (targetYear && leadYears.length > 0) {
    const minDiff = Math.min(...leadYears.map((y) => Math.abs(y - targetYear)));
    if (minDiff >= 3) {
      return false;
    }
  }

  const targetStrong = getStrongEditions(rawTitle);
  if (targetStrong.length > 0) {
    const titleStrong = getStrongEditions(pageTitle);
    const sharesStrongInTitle = targetStrong.some((m) => titleStrong.includes(m));
    const yearMatchesTarget =
      targetYear && leadYears.length > 0 && Math.min(...leadYears.map((y) => Math.abs(y - targetYear))) <= 1;

    if (!sharesStrongInTitle && !yearMatchesTarget) {
      return false;
    }
  }

  return sameNumeralSignature(rawTitle, pageTitle.replace(/\([^)]*\)/g, "").trim() || pageTitle);
}

async function fetchWikiSummaryImage(lang, pageTitle, rawTitle, targetYear) {
  if (!pageTitle) return null;
  try {
    const api = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      pageTitle.replace(/ /g, "_"),
    )}`;
    const res = await fetch(api, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json();

    if (!wikipediaSummaryMatchesEdition(data, rawTitle, targetYear)) {
      return null;
    }

    const thumb = data?.thumbnail?.source || null;
    const orig = data?.originalimage?.source || null;
    if (thumb) {
      const hiThumb = thumb.replace(/\/\d+px-/, "/600px-");
      const probed = await probeImageDimensions(hiThumb);
      if (probed && probed.height >= probed.width * 0.85) return probed.url;
    }
    if (orig && !/\.svg$/i.test(orig)) {
      const probed = await probeImageDimensions(orig);
      if (probed && probed.height >= probed.width * 0.85) return probed.url;
    }
    return null;
  } catch {
    return null;
  }
}

async function searchWikiCoverByTitle(lang, searchTitle, rawTitle, targetYear) {
  if (!searchTitle) return null;
  try {
    const yearHint = targetYear ? ` ${targetYear}` : "";
    const q = lang === "es" ? `${searchTitle}${yearHint} videojuego` : `${searchTitle}${yearHint} video game`;
    const searchApi = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      q,
    )}&srlimit=4&format=json&origin=*`;
    const res = await fetch(searchApi, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json();
    const hits = data?.query?.search || [];
    for (const h of hits) {
      if (!h?.title) continue;
      const img = await fetchWikiSummaryImage(lang, h.title, rawTitle, targetYear);
      if (img) return img;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function resolveGameCoverArt(baseGame, wdInfo = null) {
  const rawTitle = baseGame?.title || "";
  const targetYear = extractYear(rawTitle) || extractYear(baseGame?.release || "");
  const variants = cleanGameTitleVariants(rawTitle);
  const preferredEn = wdInfo?.englishTitle || variants[0] || rawTitle;

  // 0) Si el usuario configuró su API Key local de SteamGridDB, priorizar sus portadas verticales 600x900 verificadas
  const sgdbCover = await autoResolveCoverViaSteamGridDb(
    preferredEn,
    targetYear,
    wdInfo?.steamAppId || baseGame?.steamAppId || null,
  );
  if (sgdbCover) {
    const probedSgdb = await probeImageDimensions(sgdbCover, 3800);
    if (probedSgdb) return probedSgdb.url;
  }

  // 1) Portada vertical propia de Eliteguías (/img/portada/<slug>.jpg) si existe para este slug exacto
  if (baseGame?.cover) {
    const eliteCover = await probeImageDimensions(baseGame.cover, 3200);
    if (eliteCover && eliteCover.height >= eliteCover.width * 0.85) {
      return eliteCover.url;
    }
  }

  // 2) Carátula vertical oficial HD 600×900 de Steam (vía Wikidata validado o búsqueda verificada por título+año+edición en Steam Store)
  const steamAppIds = [];
  if (wdInfo?.steamAppId) steamAppIds.push(wdInfo.steamAppId);

  const verifiedSteam = await findVerifiedSteamGame(rawTitle, targetYear);
  if (verifiedSteam?.appId && !steamAppIds.includes(verifiedSteam.appId)) {
    steamAppIds.push(verifiedSteam.appId);
  }

  for (const appId of steamAppIds) {
    for (const candidate of [
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`,
      `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`,
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900.jpg`,
      `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`,
    ]) {
      const ok = await probeImageDimensions(candidate, 3500);
      if (ok) return ok.url;
    }
  }

  // 3) Carátula oficial de Wikipedia EN / ES (con guardia estricta de año y edición para no mostrar portadas antiguas en remakes/reimagined)
  if (wdInfo?.enwikiTitle) {
    const enImg = await fetchWikiSummaryImage("en", wdInfo.enwikiTitle, rawTitle, targetYear);
    if (enImg) return enImg;
  }
  if (wdInfo?.eswikiTitle) {
    const esImg = await fetchWikiSummaryImage("es", wdInfo.eswikiTitle, rawTitle, targetYear);
    if (esImg) return esImg;
  }

  const searchedEn = await searchWikiCoverByTitle("en", preferredEn, rawTitle, targetYear);
  if (searchedEn) return searchedEn;

  const searchedEs = await searchWikiCoverByTitle("es", variants[0] || rawTitle, rawTitle, targetYear);
  if (searchedEs) return searchedEs;

  // 4) Wikimedia Commons P18 (solo si wdInfo superó la validación estricta de año y edición)
  if (wdInfo?.commonsImage) {
    const commonsUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(
      wdInfo.commonsImage,
    )}?width=600`;
    const ok = await probeImageDimensions(commonsUrl, 4000);
    if (ok) return ok.url;
  }

  // 5) Cabecera oficial de Steam del juego verificado si existiera solo en formato horizontal
  if (verifiedSteam?.headerImage) {
    const ok = await probeImageDimensions(verifiedSteam.headerImage, 3500);
    if (ok) return ok.url;
  }

  return null;
}

// ============================================ CATÁLOGO UNIVERSAL (SIN GUÍA)

function claimAllLabelsFromIds(entitiesMap, ids) {
  const out = [];
  for (const id of ids) {
    const ent = entitiesMap?.[id];
    const lbl = ent?.labels?.es?.value || ent?.labels?.en?.value;
    if (lbl && !out.includes(lbl)) out.push(lbl);
  }
  return out;
}

function canonicalTitleSignature(name) {
  return tokenizeGameTitle(name, { dropConnectors: true }).join(" ");
}

/**
 * Busca videojuegos en tiempo real combinando:
 *  - Steam Store Search API (detecta al instante lanzamientos recientes 2024-2026, remakes, packs "I & II", HD-2D, Reimagined)
 *  - Wikidata CirrusSearch + wbsearchentities (cubre exclusivos de Nintendo Switch / Switch 2 / PS5 / clásicos)
 */
export async function searchUniversalGamesCatalog(queryText, existingSignaturesSet = new Set()) {
  const q = (queryText || "").trim();
  if (q.length < 2) return [];

  const normalizedQuery = q.replace(/\bHD\s+2D\b/gi, "HD-2D");
  const queryTokens = tokenizeGameTitle(normalizedQuery, { dropConnectors: true });
  const queryStrong = getStrongEditions(normalizedQuery);
  const wantsDlc = DLC_NOISE_RE.test(normalizedQuery);

  const steamPromise = (async () => {
    try {
      const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
        normalizedQuery,
      )}&l=spanish&cc=ES`;
      const raw = await fetchExternalResource(url, { timeoutMs: 5500, allowShort: true });
      const data = JSON.parse(raw);
      const out = [];
      for (const it of data?.items || []) {
        if (!it?.id || !it?.name) continue;
        if (!wantsDlc && DLC_NOISE_RE.test(it.name)) continue;
        out.push({
          name: it.name,
          url: `catalog://steam/${it.id}`,
          slug: buildMetacriticSlug(it.name) || `steam-${it.id}`,
          steamAppId: String(it.id),
          year: extractYear(it.name) || null,
          hasGuide: false,
          source: "steam",
        });
      }
      return out;
    } catch {
      return [];
    }
  })();

  const wikidataPromise = (async () => {
    try {
      const wbUrl = (lang) =>
        `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
          normalizedQuery,
        )}&language=${lang}&uselang=${lang}&limit=6&format=json&origin=*`;
      const ftUrl = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        `${normalizedQuery} video game`,
      )}&srlimit=8&format=json&origin=*`;

      const settled = await Promise.allSettled([
        fetch(wbUrl("es"), { signal: AbortSignal.timeout(4500) }).then((r) => r.json()),
        fetch(wbUrl("en"), { signal: AbortSignal.timeout(4500) }).then((r) => r.json()),
        fetch(ftUrl, { signal: AbortSignal.timeout(4500) }).then((r) => r.json()),
      ]);

      const qids = [];
      for (const s of settled) {
        if (s.status !== "fulfilled" || !s.value) continue;
        for (const it of s.value.search || []) {
          if (it?.id && !qids.includes(it.id)) qids.push(it.id);
        }
        for (const it of s.value.query?.search || []) {
          if (it?.title && /^Q\d+$/.test(it.title) && !qids.includes(it.title)) qids.push(it.title);
        }
      }
      if (!qids.length) return [];

      const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qids
        .slice(0, 12)
        .join("|")}&props=labels|descriptions|claims&languages=es|en&format=json&origin=*`;
      const entData = await fetch(entUrl, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
      const entities = Object.values(entData?.entities || {}).filter(isVideoGameEntity);

      const out = [];
      for (const ent of entities) {
        const name = ent?.labels?.es?.value || ent?.labels?.en?.value;
        if (!name) continue;
        const years = claimPublicationYears(ent);
        const year = years.length ? Math.max(...years) : null;
        out.push({
          name,
          url: `catalog://wikidata/${ent.id}`,
          slug: buildMetacriticSlug(name) || ent.id.toLowerCase(),
          qid: ent.id,
          year,
          hasGuide: false,
          source: "wikidata",
        });
      }
      return out;
    } catch {
      return [];
    }
  })();

  const [steamList, wdList] = await Promise.all([steamPromise, wikidataPromise]);
  const combined = [...steamList, ...wdList];
  const results = [];

  for (const cand of combined) {
    const sig = canonicalTitleSignature(cand.name);
    if (!sig || existingSignaturesSet.has(sig) || existingSignaturesSet.has(normalize(cand.name))) {
      continue;
    }

    const candTokens = tokenizeGameTitle(cand.name, { dropConnectors: true });
    const matchedCount = queryTokens.filter((qt) =>
      candTokens.some((ct) => ct === qt || (qt.length >= 3 && ct.startsWith(qt))),
    ).length;
    if (queryTokens.length > 0 && matchedCount < Math.max(1, Math.ceil(queryTokens.length * 0.6))) {
      continue;
    }

    let rankScore = (matchedCount / Math.max(1, queryTokens.length)) * 60;
    if (sameNumeralSignature(normalizedQuery, cand.name)) rankScore += 35;
    if (queryStrong.length > 0) {
      const candStrong = getStrongEditions(cand.name);
      if (queryStrong.every((m) => candStrong.includes(m))) rankScore += 50;
      else if (queryStrong.some((m) => candStrong.includes(m))) rankScore += 25;
      else rankScore -= 30;
    }
    if (cand.year && cand.year >= 2023) rankScore += 18;
    else if (cand.source === "steam") rankScore += 12;

    existingSignaturesSet.add(sig);
    existingSignaturesSet.add(normalize(cand.name));
    results.push({ ...cand, _score: rankScore });
  }

  results.sort((a, b) => b._score - a._score || (b.year || 0) - (a.year || 0));
  return results.slice(0, 8).map(({ _score, ...clean }) => clean);
}

/**
 * Construye la ficha base completa de un juego del catálogo universal (desde Steam Store o Wikidata).
 */
export async function buildCatalogOnlyGame(catalogUrl, fallbackName = "") {
  const steamMatch = String(catalogUrl || "").match(/^catalog:\/\/steam\/(\d+)/i);
  if (steamMatch) {
    const appId = steamMatch[1];
    const detailsUrl = `https://store.steampowered.com/api/appdetails?appids=${appId}&l=spanish`;
    const rawDet = await fetchExternalResource(detailsUrl, { timeoutMs: 8500, allowShort: true });
    const detJson = JSON.parse(rawDet);
    const data = detJson?.[appId]?.data;
    if (!data) throw new Error("No se pudo cargar la ficha del juego desde Steam.");

    const title = data.name || fallbackName || `App ${appId}`;
    const platforms = [];
    if (data.platforms?.windows) platforms.push("PC");
    if (data.platforms?.mac) platforms.push("macOS");
    if (data.platforms?.linux) platforms.push("Linux");

    // Cruzar con Wikidata por Steam App ID / título para enriquecer plataformas de consola (PS5, PS4, Switch, Xbox)
    try {
      const wd = await resolveWikidataGameIds(title, data.release_date?.date || "");
      if (wd?.qid) {
        const entRes = await fetch(
          `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${wd.qid}&props=claims&format=json&origin=*`,
          { signal: AbortSignal.timeout(4500) },
        ).then((r) => r.json());
        const pIds = claimAllEntityIds(entRes?.entities?.[wd.qid], "P400").slice(0, 15);
        if (pIds.length > 0) {
          const lblData = await fetch(
            `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${pIds.join("|")}&props=labels&languages=es|en&format=json&origin=*`,
            { signal: AbortSignal.timeout(4500) },
          ).then((r) => r.json());
          for (const lbl of claimAllLabelsFromIds(lblData?.entities || {}, pIds)) {
            if (!platforms.some((p) => normalize(p) === normalize(lbl))) platforms.push(lbl);
          }
        }
      }
    } catch {
      // opcional
    }

    const screenshots = (data.screenshots || [])
      .slice(0, 9)
      .map((s) => s.path_full || s.path_thumbnail)
      .filter(Boolean);

    const coverArt = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`;
    const slug = buildMetacriticSlug(title) || `steam-${appId}`;

    return {
      url: `catalog://steam/${appId}`,
      steamAppId: appId,
      slug,
      title,
      platform: platforms.join(", ") || "PC",
      developer: Array.isArray(data.developers) ? data.developers.join(", ") : null,
      publisher: Array.isArray(data.publishers) ? data.publishers.join(", ") : null,
      release: data.release_date?.date || null,
      ...(() => {
        const sl = parseSteamSupportedLanguages(data.supported_languages || "");
        return { voices_languages: sl.voicesLanguages, text_languages: sl.textLanguages };
      })(),
      banner: data.header_image || null,
      cover: coverArt,
      cover_art: coverArt,
      sections: [],
      has_text_guide: false,
      is_catalog_only: true,
      metacritic_score: typeof data.metacritic?.score === "number" ? Math.round(data.metacritic.score) : null,
      metacritic_link: data.metacritic?.url ? data.metacritic.url.split("?")[0] : null,
      youtube_embed: null,
      youtube_link: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} gameplay español`)}`,
      hltb: null,
      screenshots,
      extras_loaded: false,
      cached_at: new Date().toISOString(),
    };
  }

  const qidMatch = String(catalogUrl || "").match(/wikidata\/(Q\d+)/i);
  const qid = qidMatch ? qidMatch[1].toUpperCase() : null;
  if (!qid) {
    throw new Error("Identificador de juego no válido.");
  }

  const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=labels|descriptions|claims|sitelinks&sitefilter=enwiki|eswiki&languages=es|en&format=json&origin=*`;
  const entData = await fetch(entUrl, { signal: AbortSignal.timeout(6000) }).then((r) => r.json());
  const ent = entData?.entities?.[qid];
  if (!ent) throw new Error("No se pudo cargar la ficha del juego.");

  const title = ent?.labels?.es?.value || ent?.labels?.en?.value || fallbackName || qid;
  const platformIds = claimAllEntityIds(ent, "P400");
  const devIds = claimAllEntityIds(ent, "P178");
  const pubIds = claimAllEntityIds(ent, "P123");
  const linkedIds = Array.from(new Set([...platformIds, ...devIds, ...pubIds])).slice(0, 35);

  let linkedEntities = {};
  if (linkedIds.length > 0) {
    try {
      const lblUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${linkedIds.join(
        "|",
      )}&props=labels&languages=es|en&format=json&origin=*`;
      const lblData = await fetch(lblUrl, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
      linkedEntities = lblData?.entities || {};
    } catch {
      // opcional
    }
  }

  const platforms = claimAllLabelsFromIds(linkedEntities, platformIds);
  const developers = claimAllLabelsFromIds(linkedEntities, devIds);
  const publishers = claimAllLabelsFromIds(linkedEntities, pubIds);
  const fullWdDate = formatWikidataClaimDateEs(ent);
  const years = claimPublicationYears(ent);
  const releaseYear = fullWdDate || (years.length ? String(Math.max(...years)) : null);

  let screenshots = [];
  const steamAppId = claimFirstString(ent, "P1733");
  if (steamAppId) {
    try {
      const stRaw = await fetchExternalResource(
        `https://store.steampowered.com/api/appdetails?appids=${steamAppId}&filters=screenshots`,
        { timeoutMs: 7000, allowShort: true },
      );
      const stJson = JSON.parse(stRaw);
      const shots = stJson?.[steamAppId]?.data?.screenshots || [];
      screenshots = shots.slice(0, 9).map((s) => s.path_full || s.path_thumbnail).filter(Boolean);
    } catch {
      // opcional
    }
  }

  const slug = buildMetacriticSlug(title) || qid.toLowerCase();
  return {
    url: `catalog://wikidata/${qid}`,
    qid,
    slug,
    title,
    platform: platforms.join(", ") || null,
    developer: developers.join(", ") || null,
    publisher: publishers.join(", ") || null,
    release: releaseYear,
    banner: null,
    cover: null,
    cover_art: null,
    sections: [],
    has_text_guide: false,
    is_catalog_only: true,
    metacritic_score: null,
    metacritic_link: null,
    youtube_embed: null,
    youtube_link: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} gameplay español`)}`,
    hltb: null,
    screenshots,
    extras_loaded: false,
    cached_at: new Date().toISOString(),
  };
}


// =================== BÚSQUEDA MANUAL POR NOMBRE O URL (METACRITIC / HLTB)

/**
 * Permite al usuario indicar manualmente un nombre alternativo (ej. "Dragon Quest I & II HD-2D Remake")
 * o pegar directamente la URL de Metacritic (ej. "https://www.metacritic.com/game/dragon-quest-i-and-ii-hd-2d-remake/").
 */
export async function resolveMetacriticByCustomInput(customInput) {
  const input = (customInput || "").trim();
  if (!input) throw new Error("Escribe un nombre de juego o pega una URL de Metacritic.");

  // Caso A: El usuario pegó directamente una URL de Metacritic
  if (/^https?:\/\//i.test(input) || /metacritic\.com\/game\//i.test(input)) {
    const normalizedUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    const slugMatch = normalizedUrl.match(/metacritic\.com\/game\/([a-z0-9-]+)\/?/i);
    const cleanUrl = slugMatch
      ? `https://www.metacritic.com/game/${slugMatch[1].toLowerCase()}/`
      : normalizedUrl.split("?")[0];

    let score = null;
    let mcTitle = null;
    try {
      const html = await fetchExternalResource(cleanUrl, { timeoutMs: 11000, allowShort: false });
      score = parseMetacriticScoreFromPayload(html);
      mcTitle = extractMetacriticTitleFromPayload(html);
    } catch {
      // probar vía Jina Reader
    }
    if (score === null) {
      try {
        const txt = await fetchExternalResource(cleanUrl, {
          timeoutMs: 11000,
          allowShort: false,
          preferJinaReader: true,
        });
        score = parseMetacriticScoreFromPayload(txt);
        mcTitle = mcTitle || extractMetacriticTitleFromPayload(txt);
      } catch {
        // ignore
      }
    }

    return {
      metacritic_score: score,
      metacritic_link: cleanUrl,
      metacritic_title: mcTitle,
      custom_metacritic_query: input,
    };
  }

  // Caso B: El usuario indicó el nombre con el que figura en Metacritic (ej. "Dragon Quest I & II HD-2D Remake")
  const wdInfo = await resolveWikidataGameIds(input, "");
  const resolved = await resolveMetacriticData(input, "", wdInfo);
  if (resolved?.metacritic_score != null) {
    return {
      ...resolved,
      custom_metacritic_query: input,
    };
  }

  // Último intento directo con el slug construido sin restricción de año
  const directSlug = buildMetacriticSlug(input);
  if (directSlug) {
    const direct = await fetchMetacriticFromPageSlug(directSlug, null);
    if (direct?.metacritic_score != null) {
      return {
        ...direct,
        custom_metacritic_query: input,
      };
    }
  }

  return {
    metacritic_score: resolved?.metacritic_score ?? null,
    metacritic_link:
      resolved?.metacritic_link ||
      (directSlug ? `https://www.metacritic.com/game/${directSlug}/` : null),
    custom_metacritic_query: input,
  };
}

/**
 * Permite al usuario indicar manualmente un nombre alternativo (ej. "Dragon Quest I & II HD-2D Remake"),
 * un ID numérico o directamente la URL de HowLongToBeat (ej. "https://howlongtobeat.com/game/152384").
 */
export async function resolveHltbByCustomInput(customInput) {
  const input = (customInput || "").trim();
  if (!input) throw new Error("Escribe un nombre de juego o pega una URL de HowLongToBeat.");

  // Caso A: URL directa de HowLongToBeat o ID numérico directo
  const idFromUrl = input.match(/howlongtobeat\.com\/game\/(\d{1,8})\b/i)?.[1];
  const pureId = /^\d{2,8}$/.test(input) ? input : null;
  const directId = idFromUrl || pureId;

  if (directId) {
    const data = await fetchHltbById(directId, `HLTB #${directId}`);
    const cleanId = String(directId);
    return {
      hltb: data ? { ...data, hltbId: cleanId, hltbUrl: `https://howlongtobeat.com/game/${cleanId}` } : null,
      hltb_id: cleanId,
      hltb_url: `https://howlongtobeat.com/game/${cleanId}`,
      custom_hltb_query: input,
    };
  }

  // Caso B: Nombre personalizado indicado por el usuario
  const wdInfo = await resolveWikidataGameIds(input, "");
  const data = await resolveHltbData(input, "", wdInfo);
  return {
    hltb: data,
    hltb_id: data?.hltbId ? String(data.hltbId) : null,
    hltb_url: data?.hltbId ? `https://howlongtobeat.com/game/${data.hltbId}` : null,
    custom_hltb_query: input,
  };
}


// =================== 9 IMÁGENES DE GAMEPLAY REALES Y VERIFICADAS DEL JUEGO

const NON_GAMEPLAY_IMAGE_RE =
  /(?:ytimg\.com|youtube\.com|youtu\.be|dailymotion\.com|twitch\.tv|tiktok\.com|pinterest\.|shutterstock\.|freepik\.|unsplash\.|pexels\.|pixabay\.|istockphoto\.|gettyimages\.|wikimedia\.org\/wikipedia\/commons\/thumb\/[^/]+\/[^/]+\/(?:Logo|Icon)|maxresdefault|hqdefault|hq720|sddefault|mqdefault|\bthumb(?:nail)?s?\b|\bcover\b|box[-_]?art|packshot|capsule|header\.jpg|library_600x900|library_hero|logo|icon|avatar|banner|poster|key[-_]?art|wallpaper|promo|promotional|caratula|portada|merch|edition|preorder|pre-order|soundtrack|\bost\b|amazon\.|ebay\.|walmart\.|gamestop\.|todocoleccion|vinted|wallapop|eliteguias\.com|esrb|pegi|usk[-_])/i;

const BAD_TITLE_OVERLAY_RE =
  /(?:youtube|youtuber|part\s*\d+|parte\s*\d+|#\s*\d+|ep\.?\s*\d+|episodio|episode|full\s*game|juego\s*completo|walkthrough|playthrough|let'?s\s*play|directo|stream|reacci[óo]n|reaction|box\s*art|cover\s*art|official\s*cover|portada|car[áa]tula|logo|wallpaper|fondo\s+de\s+pantalla|poster|unboxing|merch|thumbnail|miniatura|chatgpt|ai\s+generated|google\s+images|seo|stock\s+photo)/i;

// Dominios de prensa y portales de videojuegos de alta fiabilidad para priorizar capturas reales de partida
const TRUSTED_GAMING_MEDIA_RE =
  /(?:playstation\.com|xbox\.com|nintendo\.com|steampowered\.com|steamstatic\.com|gog\.com|gog-statics\.com|rockstargames\.com|ign\.com|IGNimgs\.com|eurogamer\.|gamer-network\.net|vandal\.elespanol\.com|3djuegos\.com|hobbyconsolas\.com|meristation\.com|gamespot\.com|polygon\.com|kotaku\.com|pushsquare\.com|purexbox\.com|nintendolife\.com|gematsu\.com|gamerant\.com|ScreenRant\.com|pcgamer\.com|gamesradar\.com|mos\.cms\.futurecdn\.net|destructoid\.com|siliconera\.com|rpgsite\.net|wccftech\.com|dsogaming\.com|videogameschronicle\.com|mp1st\.com)/i;

function isCleanGameplayUrl(url, titleHint = "") {
  if (!url || typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  if (/\.(?:svg|gif)(?:\?|$)/i.test(url)) return false;
  if (NON_GAMEPLAY_IMAGE_RE.test(url)) return false;
  if (titleHint && BAD_TITLE_OVERLAY_RE.test(titleHint)) return false;
  return true;
}

/**
 * Verifica rigurosamente que una imagen encontrada en la web pertenezca DE VERDAD al videojuego buscado
 * (evitando imágenes genéricas de Bing como "ChatGPT Images", paisajes o de otro juego distinto como "Astro's Playroom" en vez de "Astro Bot").
 */
function imageContextMatchesTargetGame(gameTitleVariants, contextText) {
  const normCtx = normalize(contextText || "");
  if (!normCtx || normCtx.length < 3) return false;
  const ctxTokens = tokenizeGameTitle(contextText, { dropConnectors: true });

  for (const variant of gameTitleVariants) {
    const reqNums = extractNumeralTokens(variant);
    const candNums = extractNumeralTokens(contextText);
    // Si el juego tiene un número de entrega (ej. GTA VI = 6, Witcher 3 = 3), exigir que ese número esté presente en el contexto de la imagen!
    if (reqNums.length > 0 && !reqNums.every((n) => candNums.includes(n))) {
      continue;
    }

    const baseToks = tokenizeGameTitle(variant, { dropConnectors: true }).filter((t) => !/^\d+$/.test(t));
    if (baseToks.length === 0) continue;

    // Evitar confusión conocida "Astro Bot" vs "Astro's Playroom"
    if (baseToks.includes("astro") && baseToks.includes("bot") && !baseToks.includes("playroom")) {
      if (ctxTokens.includes("playroom")) continue;
    }

    const matched = baseToks.filter((bt) =>
      ctxTokens.some((ct) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
    );
    if (matched.length >= Math.ceil(baseToks.length * 0.75)) {
      return true;
    }
  }
  return false;
}

function canonicalImageKey(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./i, "")}${u.pathname}`.toLowerCase();
  } catch {
    return (url || "").toLowerCase();
  }
}

async function fetchGogGameplayScreenshots(queryTitle, targetYear) {
  if (!queryTitle) return [];
  try {
    const gogUrl = `https://catalog.gog.com/v1/catalog?query=${encodeURIComponent(queryTitle)}&limit=5`;
    const raw = await fetchExternalResource(gogUrl, { timeoutMs: 7000, allowShort: true });
    const data = JSON.parse(raw);
    const products = data?.products || [];
    for (const prod of products) {
      const pYear = extractYear(prod.releaseDate || "");
      if (
        !isCompatibleGameEdition(queryTitle, targetYear, prod.title || "", pYear ? [pYear] : [], {
          allowVerifiedYearOverride: true,
        })
      ) {
        continue;
      }
      const shots = (prod.screenshots || [])
        .map((s) => (typeof s === "string" ? (s.includes("{formatter}") ? s.replace("{formatter}", "ggvgl_2x") : s) : ""))
        .filter((u) => isCleanGameplayUrl(u));
      if (shots.length > 0) return shots;
    }
  } catch {
    // opcional
  }
  return [];
}

/**
 * Extrae imágenes horizontales de partida directamente de los artículos de Wikipedia (EN/ES) del juego si existen.
 */
async function fetchWikipediaArticleScreenshots(wdInfo) {
  const out = [];
  const candidates = [
    wdInfo?.enwikiTitle ? ["en", wdInfo.enwikiTitle] : null,
    wdInfo?.eswikiTitle ? ["es", wdInfo.eswikiTitle] : null,
  ].filter(Boolean);

  for (const [lang, title] of candidates) {
    try {
      const apiUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(
        title,
      )}&prop=images&imlimit=20&format=json&origin=*`;
      const res = await fetch(apiUrl, { signal: AbortSignal.timeout(4500) });
      if (!res.ok) continue;
      const data = await res.json();
      const pages = Object.values(data?.query?.pages || {});
      const imgTitles = (pages[0]?.images || [])
        .map((im) => im?.title || "")
        .filter(
          (t) =>
            /\.(?:jpg|jpeg|png|webp)$/i.test(t) &&
            !/\b(?:logo|cover|box|packshot|icon|symbol|flag|commons-logo|wiki|folder|star|padlock|question)\b/i.test(t),
        );

      if (!imgTitles.length) continue;

      const infoUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(
        imgTitles.slice(0, 12).join("|"),
      )}&prop=imageinfo&iiprop=url|size&format=json&origin=*`;
      const infoRes = await fetch(infoUrl, { signal: AbortSignal.timeout(4500) });
      if (!infoRes.ok) continue;
      const infoData = await infoRes.json();
      for (const p of Object.values(infoData?.query?.pages || {})) {
        const ii = p?.imageinfo?.[0];
        if (!ii?.url) continue;
        // Exigir formato horizontal panorámico real (ancho > alto * 1.25 y ancho >= 500px)
        if ((ii.width || 0) >= 500 && (ii.height || 0) > 0 && ii.width > ii.height * 1.25) {
          if (isCleanGameplayUrl(ii.url, p?.title || "")) {
            out.push(ii.url);
          }
        }
      }
    } catch {
      // opcional
    }
  }
  return out;
}

async function fetchVerifiedBingGameplayScreenshots(searchQuery, validTitleVariants) {
  if (!searchQuery) return [];
  const trusted = [];
  const general = [];

  try {
    const bingUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(
      searchQuery,
    )}&qft=+filterui:aspect-wide+filterui:imagesize-large&form=IRFLTR`;
    const html = await fetchExternalResource(bingUrl, { timeoutMs: 8500, allowShort: false });
    const doc = new DOMParser().parseFromString(html, "text/html");

    for (const a of doc.querySelectorAll("a.iusc[m]")) {
      try {
        const meta = JSON.parse(a.getAttribute("m") || "{}");
        const murl = meta.murl || "";
        const turl = meta.turl || "";
        const purl = meta.purl || "";
        const titleHint = `${meta.t || ""} ${meta.desc || ""}`;

        // 1) Descartar miniaturas de YouTube, portadas, logos o SEO basura
        if (!isCleanGameplayUrl(murl, `${titleHint} ${purl}`)) continue;

        // 2) VERIFICACIÓN OBLIGATORIA DE JUEGO: el título/URL de la página o imagen DEBE coincidir con el juego buscado!
        if (!imageContextMatchesTargetGame(validTitleVariants, `${titleHint} ${purl} ${murl}`)) {
          continue;
        }

        const safeFull = turl
          ? `https://wsrv.nl/?url=${encodeURIComponent(murl)}&w=1280&output=webp&q=86&default=${encodeURIComponent(turl)}`
          : `https://wsrv.nl/?url=${encodeURIComponent(murl)}&w=1280&output=webp&q=86`;

        const entry = { key: canonicalImageKey(murl), url: safeFull };
        if (TRUSTED_GAMING_MEDIA_RE.test(`${murl} ${purl}`)) {
          trusted.push(entry);
        } else {
          general.push(entry);
        }
      } catch {
        // continuar
      }
      if (trusted.length >= 12) break;
    }
  } catch {
    // ignore
  }

  // Respaldo con Yahoo Images SSR (`li.ld` con atributo JSON `data` que contiene `iurl` original y `rurl` de la página)
  if (trusted.length + general.length < 4) {
    try {
      const yImgUrl = `https://images.search.yahoo.com/search/images?p=${encodeURIComponent(
        searchQuery,
      )}&imgsz=large`;
      const yHtml = await fetchExternalResource(yImgUrl, { timeoutMs: 7500, allowShort: false });
      const yDoc = new DOMParser().parseFromString(yHtml, "text/html");
      for (const li of yDoc.querySelectorAll("li.ld[data], a[data]")) {
        try {
          const meta = JSON.parse(li.getAttribute("data") || "{}");
          const murl = meta.iurl || meta.ou || "";
          const purl = meta.rurl || meta.ru || "";
          const w = Number(meta.w) || 0;
          const h = Number(meta.h) || 0;
          if (w > 0 && h > 0 && w < h * 1.2) continue; // exigir formato horizontal
          const titleHint = `${meta.alt || ""} ${meta.tit || ""} ${li.textContent || ""}`;
          if (!isCleanGameplayUrl(murl, `${titleHint} ${purl}`)) continue;
          if (!imageContextMatchesTargetGame(validTitleVariants, `${titleHint} ${purl} ${murl}`)) continue;
          const safeFull = `https://wsrv.nl/?url=${encodeURIComponent(murl)}&w=1280&output=webp&q=86`;
          const entry = { key: canonicalImageKey(murl), url: safeFull };
          if (TRUSTED_GAMING_MEDIA_RE.test(`${murl} ${purl}`)) trusted.push(entry);
          else general.push(entry);
        } catch {
          // ignore
        }
        if (trusted.length >= 12) break;
      }
    } catch {
      // ignore
    }
  }

  return [...trusted, ...general];
}

/**
 * Obtiene hasta 9 imágenes horizontales reales del juego en acción para cualquier título (con o sin guía),
 * verificando siempre la correspondencia exacta con el juego y excluyendo YouTube, portadas y resultados ajenos.
 */

/**
 * Motor específico de capturas horizontales 16:9 in-game para juegos de Nintendo (Nintendo eShop España/Europa,
 * Nintendo Store US y galería de prensa Nintendo), evitando preguntar en vano a Steam, GOG o PlayStation Store.
 */
async function fetchNintendoLifeGameMetaAndScreenshots(validTitleVariants, targetYear, maxCount = 14) {
  const screenshots = [];
  let releaseDate = null;
  const seen = new Set();

  const slugifyNl = (str) =>
    String(str || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/['’`:.]/g, "")
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const nlUrls = [];
  const platText = normalize(validTitleVariants.join(" "));
  for (const v of validTitleVariants.slice(0, 3)) {
    const sl = slugifyNl(v);
    if (sl.length < 2) continue;
    nlUrls.push(
      `https://www.nintendolife.com/games/nintendo-switch-2/${sl}`,
      `https://www.nintendolife.com/games/nintendo-switch/${sl}`,
      `https://www.nintendolife.com/games/switch-eshop/${sl}`,
    );
    if (/wii|3ds|ds|gamecube|64/i.test(platText)) {
      nlUrls.push(
        `https://www.nintendolife.com/games/wiiu/${sl}`,
        `https://www.nintendolife.com/games/3ds/${sl}`,
      );
    }
  }

  // También buscar en Yahoo el enlace exacto de nintendolife.com/games/ por si el slug oficial difiere
  try {
    const primary = validTitleVariants[0] || "";
    if (primary) {
      const yHtml = await fetchExternalResource(
        `https://search.yahoo.com/search?p=${encodeURIComponent(`"${primary}" site:nintendolife.com/games`)}`,
        { timeoutMs: 5000, allowShort: false },
      );
      for (const m of String(yHtml || "").matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          const dec = decodeURIComponent(m[1]).split("?")[0].replace(/\/+$/, "");
          if (/nintendolife\.com\/games\/[^/]+\/[^/]+$/i.test(dec)) {
            nlUrls.unshift(dec);
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // continuar con rutas directas
  }

  const uniqueNl = Array.from(new Set(nlUrls)).slice(0, 5);
  for (const pageUrl of uniqueNl) {
    if (screenshots.length >= maxCount && releaseDate) break;
    try {
      const html = await fetchExternalResource(pageUrl, { timeoutMs: 7500, allowShort: false });
      if (!html || /error 404|page not found/i.test(html.slice(0, 2000))) continue;

      const rawTitle = (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || "")
        .replace(/\s*\([^)]*\)\s*-\s*News.*$/i, "")
        .replace(/\s*[|-]\s*Nintendo\s*Life.*$/i, "")
        .trim();
      if (
        rawTitle &&
        !validTitleVariants.some((tv) =>
          isCompatibleGameEdition(tv, targetYear, rawTitle, [], { allowVerifiedYearOverride: true }),
        )
      ) {
        continue;
      }

      // Extraer fecha exacta EU / US ("EU 20th Nov 2025" o "US 20th Nov 2025")
      if (!releaseDate) {
        const plain = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        const dm =
          plain.match(/\bEU\s+(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,10}\s+(?:19|20)\d{2})\b/i) ||
          plain.match(/\bUS\s+(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,10}\s+(?:19|20)\d{2})\b/i);
        if (dm && dm[1]) {
          const unified = unifyReleaseDateDisplay(dm[1]);
          if (unified && !/^\d{4}$/.test(unified)) releaseDate = unified;
        }
      }

      // Extraer todas las capturas oficiales 16:9 de la galería `images.nintendolife.com/screenshots/<id>/...`
      for (const m of html.matchAll(
        /https?:\/\/images\.nintendolife\.com\/screenshots\/(\d+)\/[A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|webp)/gi,
      )) {
        const shotId = m[1];
        if (seen.has(shotId)) continue;
        seen.add(shotId);
        screenshots.push(`https://images.nintendolife.com/screenshots/${shotId}/large.jpg`);
        if (screenshots.length >= maxCount) break;
      }
    } catch {
      // probar siguiente variante
    }
  }

  return { screenshots, releaseDate };
}

async function fetchNintendoOfficialGameplayScreenshots(baseGame, validTitleVariants, targetYear, maxCount = 12) {
  const results = [];
  const seen = new Set();
  const pushShot = (rawUrl) => {
    if (!rawUrl || results.length >= maxCount) return;
    const cleanUrl = String(rawUrl).replace(/\\u002F/gi, "/").replace(/&amp;/g, "&").trim();
    if (!/^https?:\/\//i.test(cleanUrl)) return;
    if (
      /packshot|boxart|box[-_]?art|SQ_|_SQ|portrait|vertical|amiibo|icon|logo|pegi|esrb|usk|cero|banner[-_]?mobile|square|1x1|2x3|rating|controller|joy-?con|2x1|hero|header/i.test(
        cleanUrl,
      )
    ) {
      return;
    }
    const key = canonicalImageKey(cleanUrl);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(cleanUrl);
  };

  const primaryName = validTitleVariants[0] || baseGame?.title || "";
  const esName = baseGame?.title || primaryName;
  if (!primaryName) return results;

  // 1) Galería verificada de capturas en Nintendo Life (`/games/nintendo-switch-2/...` y `/games/nintendo-switch/...`)
  const nlData = await fetchNintendoLifeGameMetaAndScreenshots(validTitleVariants, targetYear, maxCount);
  for (const s of nlData.screenshots) {
    pushShot(s);
  }
  if (results.length >= maxCount) return results;

  // 2) API oficial pública de Nintendo Europa (`searching.nintendo-europe.com/es/select`) + Nintendo Store US / ES
  const candidatePages = [];
  try {
    const solrUrl = `https://searching.nintendo-europe.com/es/select?q=${encodeURIComponent(
      esName,
    )}&fq=type:GAME&rows=5&wt=json`;
    const solrRaw = await fetchExternalResource(solrUrl, { timeoutMs: 5500, allowShort: true });
    const solrJson = JSON.parse(solrRaw);
    for (const doc of solrJson?.response?.docs || []) {
      const docTitle = doc.title || "";
      if (
        docTitle &&
        validTitleVariants.some((tv) =>
          isCompatibleGameEdition(tv, targetYear, docTitle, [], { allowVerifiedYearOverride: true }),
        ) &&
        doc.url
      ) {
        candidatePages.push(`https://www.nintendo.com${doc.url.startsWith("/") ? doc.url : `/${doc.url}`}`);
      }
    }
  } catch {
    // opcional
  }

  const slugifyNint = (str) =>
    String(str || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/['’`:.]/g, "")
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  for (const v of validTitleVariants.slice(0, 3)) {
    const sl = slugifyNint(v);
    if (sl.length >= 3) {
      candidatePages.push(`https://www.nintendo.com/us/store/products/${sl}-switch-2/`);
      candidatePages.push(`https://www.nintendo.com/us/store/products/${sl}-switch/`);
    }
  }

  try {
    const [yEs, yUs] = await Promise.allSettled([
      fetchExternalResource(
        `https://es.search.yahoo.com/search?p=${encodeURIComponent(`"${esName}" site:nintendo.com`)}`,
        { timeoutMs: 5000, allowShort: false },
      ),
      fetchExternalResource(
        `https://search.yahoo.com/search?p=${encodeURIComponent(`"${primaryName}" site:nintendo.com`)}`,
        { timeoutMs: 5000, allowShort: false },
      ),
    ]);

    const extractYahooNintendoUrls = (html) => {
      const urls = [];
      for (const m of String(html || "").matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          const dec = decodeURIComponent(m[1]).split("?")[0];
          if (
            /nintendo\.(?:com|es)\/(?:es-es\/Juegos\/|us\/store\/products\/|en-gb\/Games\/)/i.test(dec) &&
            !/(?:music\.nintendo|amiibo)/i.test(dec)
          ) {
            urls.push(dec);
          }
        } catch {
          // ignore
        }
      }
      return urls;
    };

    if (yEs.status === "fulfilled") candidatePages.unshift(...extractYahooNintendoUrls(yEs.value));
    if (yUs.status === "fulfilled") candidatePages.unshift(...extractYahooNintendoUrls(yUs.value));
  } catch {
    // continuar con slugs directos
  }

  const uniquePages = Array.from(new Set(candidatePages)).slice(0, 5);
  for (const pUrl of uniquePages) {
    if (results.length >= maxCount) break;
    try {
      const html = await fetchExternalResource(pUrl, { timeoutMs: 8000, allowShort: false });
      if (!html || /error 404|page not found|no se ha encontrado/i.test(html.slice(0, 2500))) continue;

      const pageTitle = (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || "")
        .replace(/\s*[|\-–]\s*Nintendo.*$/i, "")
        .trim();
      if (
        pageTitle &&
        !validTitleVariants.some((tv) =>
          isCompatibleGameEdition(tv, targetYear, pageTitle, [], { allowVerifiedYearOverride: true }),
        )
      ) {
        continue;
      }

      // A) Capturas CDN Nintendo Europa (tanto `/eu/media/images/` actual como `/media/images/` clásico)
      for (const m of html.matchAll(
        /https?:\/\/(?:fs-prod-cdn\.nintendo-europe\.com|www\.nintendo\.com)\/(?:eu\/)?media\/images\/[A-Za-z0-9/_.-]+\.(?:jpg|jpeg|png|webp)/gi,
      )) {
        const u = m[0];
        if (/06_screenshots|scrn|screenshot|gallery|16x9|1280|1920|switch|wiiu|3ds/i.test(u)) {
          pushShot(u);
        }
      }

      // B) Capturas Cloudinary en `__NEXT_DATA__` de Nintendo Store US (`"publicId":"ncom/..."` incluso con espacios)
      for (const m of html.matchAll(/"publicId"\s*:\s*"(ncom\/[^"]+)"/gi)) {
        const pubId = m[1].replace(/\\u002F/gi, "/").trim();
        if (
          /(?:screenshot|gallery|screen|media)/i.test(pubId) &&
          !/(?:hero|packshot|boxart|portrait|square|icon|logo|rating|tile)/i.test(pubId)
        ) {
          const encodedPath = pubId
            .split("/")
            .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
            .join("/");
          pushShot(`https://assets.nintendo.com/image/upload/f_auto,q_auto,w_1280/${encodedPath}`);
        }
      }

      // C) URLs completas directas de `assets.nintendo.com/image/upload/...`
      for (const m of html.matchAll(
        /https?:\/\/assets\.nintendo\.com\/image\/upload\/(?:[^"'\s<>)]*?)?(?:v\d+\/)?(ncom\/[^"'<>)]+)/gi,
      )) {
        const assetPath = m[1].replace(/["',)\s]+$/, "");
        if (
          /(?:screenshot|gallery|screen|media)/i.test(assetPath) &&
          !/(?:hero|packshot|boxart|portrait|square|icon|logo|rating)/i.test(assetPath)
        ) {
          pushShot(`https://assets.nintendo.com/image/upload/f_auto,q_auto,w_1280/${assetPath}`);
        }
      }
    } catch {
      // probar siguiente ficha oficial
    }
  }

  // 3) Si el juego tiene guía propia en Eliteguías y aún faltan capturas hasta 9, extraer capturas horizontales in-game de sus primeros capítulos
  if (results.length < maxCount && !baseGame?.is_catalog_only && Array.isArray(baseGame?.sections)) {
    const guideChapters = baseGame.sections
      .flatMap((g) => g.items || [])
      .filter((it) => it.kind === "guide" && /^https?:\/\/(?:www\.)?eliteguias\.com\//i.test(it.url || ""))
      .slice(0, 3);

    for (const ch of guideChapters) {
      if (results.length >= maxCount) break;
      try {
        const chHtml = await fetchExternalResource(ch.url, { timeoutMs: 6500, allowShort: false });
        for (const im of String(chHtml || "").matchAll(
          /(?:https?:\/\/www\.eliteguias\.com)?(\/img\/juegos\/[^"'\s<>)]+\.(?:jpg|jpeg|png|webp))/gi,
        )) {
          const fullEliteImg = `https://www.eliteguias.com${im[1]}`;
          if (!/portada|caratula|logo|icono|trofeo|logro|medalla/i.test(fullEliteImg)) {
            pushShot(fullEliteImg);
            if (results.length >= maxCount) break;
          }
        }
      } catch {
        // ignore
      }
    }
  }

  return results;
}

export async function resolveGameplayScreenshots(baseGame, wdInfo = null, targetCount = 9) {
  const rawTitle = baseGame?.title || "";
  const targetYear = extractYear(rawTitle) || extractYear(baseGame?.release || "");
  const variants = cleanGameTitleVariants(rawTitle);
  const preferredEn = wdInfo?.englishTitle || variants[0] || rawTitle;

  // Incluir también siglas reconocidas si el título original las traía entre paréntesis, ej. "Grand Theft Auto VI (GTA VI)" -> "GTA 6" / "GTA VI"
  const acronymMatch = rawTitle.match(/\(([A-Z0-9\s]{3,12})\)/);
  const enVariants = wdInfo?.englishTitle ? cleanGameTitleVariants(wdInfo.englishTitle) : [];
  const gameEnVariants = baseGame?.english_title ? cleanGameTitleVariants(baseGame.english_title) : [];
  const mcVariants = baseGame?.metacritic_title ? cleanGameTitleVariants(baseGame.metacritic_title) : [];
  const validTitleVariants = Array.from(
    new Set(
      [
        preferredEn,
        ...enVariants,
        ...gameEnVariants,
        ...mcVariants,
        ...variants,
        acronymMatch ? acronymMatch[1].trim() : "",
      ].filter(Boolean),
    ),
  );

  const collected = [];
  const seenKeys = new Set();

  const addCandidate = (url, explicitKey = null) => {
    if (!url || collected.length >= targetCount) return;
    if (!explicitKey && !isCleanGameplayUrl(url)) return;
    const key = explicitKey || canonicalImageKey(url);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    collected.push(url);
  };

  const nintendoExclusive = isNintendoExclusiveGame(baseGame);
  const onNintendoConsole = nintendoExclusive || hasNintendoPlatform(baseGame?.platform || "");

  // 0) Si es exclusivo de Nintendo, consultar PRIMERO los servidores oficiales de Nintendo y NO perder tiempo en Steam, GOG ni PS Store
  if (nintendoExclusive) {
    const nintShots = await fetchNintendoOfficialGameplayScreenshots(
      baseGame,
      validTitleVariants,
      targetYear,
      Math.max(targetCount, 12),
    );
    for (const ns of nintShots) {
      addCandidate(ns, canonicalImageKey(ns));
    }
    if (collected.length >= targetCount) return collected.slice(0, targetCount);
  }

  // 1) Capturas in-game oficiales de Steam Store (omitido en exclusivos de Nintendo)
  if (!nintendoExclusive) {
    const verifiedSteam = await findVerifiedSteamGame(rawTitle, targetYear);
    if (verifiedSteam?.screenshots?.length) {
      for (const s of verifiedSteam.screenshots) {
        addCandidate(s);
      }
    } else if (wdInfo?.steamAppId || baseGame?.steamAppId) {
      const appId = wdInfo?.steamAppId || baseGame?.steamAppId;
      try {
        const stRaw = await fetchExternalResource(
          `https://store.steampowered.com/api/appdetails?appids=${appId}&filters=screenshots`,
          { timeoutMs: 7500, allowShort: true },
        );
        const stJson = JSON.parse(stRaw);
        for (const s of stJson?.[appId]?.data?.screenshots || []) {
          addCandidate(s.path_full || s.path_thumbnail);
        }
      } catch {
        // continuar
      }
    }

    if (collected.length >= targetCount) return collected.slice(0, targetCount);

    // 2) Capturas in-game del catálogo de GOG
    const gogShots = await fetchGogGameplayScreenshots(preferredEn, targetYear);
    for (const s of gogShots) {
      addCandidate(s);
    }

    if (collected.length >= targetCount) return collected.slice(0, targetCount);
  }

  // 3) Galería oficial de PlayStation (omitido en exclusivos de Nintendo)
  if (!nintendoExclusive) try {
    const psSlugs = Array.from(
      new Set(
        validTitleVariants
          .map((t) =>
            t
              .normalize("NFKD")
              .replace(/[\u0300-\u036f]/g, "")
              .toLowerCase()
              .replace(/['’`.]/g, "")
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, ""),
          )
          .filter((s) => s.length >= 3),
      ),
    ).slice(0, 3);

    const directPsPages = [
      wdInfo?.psStoreConceptId ? `https://store.playstation.com/es-es/concept/${wdInfo.psStoreConceptId}` : null,
      ...psSlugs.flatMap((s) => [
        `https://www.playstation.com/es-es/games/${s}/`,
        `https://www.playstation.com/en-us/games/${s}/`,
      ]),
    ].filter(Boolean);

    for (const pUrl of Array.from(new Set(directPsPages)).slice(0, 4)) {
      if (collected.length >= targetCount) break;
      try {
        const pHtml = await fetchExternalResource(pUrl, { timeoutMs: 7500, allowShort: false });
        if (!pHtml || /error 404|page not found|no se encuentra/i.test(pHtml.slice(0, 2500))) continue;

        const docTitle = (pHtml.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || "").trim();
        if (
          docTitle &&
          !validTitleVariants.some((tv) =>
            isCompatibleGameEdition(tv, targetYear, docTitle.replace(/\s*[-|].*$/, ""), [], {
              allowVerifiedYearOverride: true,
            }),
          )
        ) {
          continue;
        }

        const mediaBlocks = [
          ...pHtml.matchAll(
            /"role"\s*:\s*"SCREENSHOT"[\s\S]{0,280}?"url"\s*:\s*"(https?:\/\/(?:image\.api\.playstation\.com|gmedia\.playstation\.com)\/[^"]+)"/gi,
          ),
          ...pHtml.matchAll(
            /"url"\s*:\s*"(https?:\/\/(?:image\.api\.playstation\.com|gmedia\.playstation\.com)\/[^"]+)"[\s\S]{0,200}?"role"\s*:\s*"SCREENSHOT"/gi,
          ),
        ];
        for (const mb of mediaBlocks) {
          addCandidate(mb[1].replace(/\\u002F/gi, "/"));
          if (collected.length >= targetCount) break;
        }

        if (collected.length < targetCount && /www\.playstation\.com\//i.test(pUrl)) {
          const gmediaMatches = [
            ...pHtml.matchAll(
              /https?:\/\/(?:gmedia\.playstation\.com\/is\/image\/SIEPDC|image\.api\.playstation\.com\/vulcan\/ap\/rnd)\/[A-Za-z0-9/_-]+(?:\.(?:jpg|jpeg|png|webp))?/gi,
            ),
          ];
          for (const gm of gmediaMatches) {
            const rawImg = gm[0];
            if (
              /logo|icon|packshot|boxart|keyart|portrait|vertical|avatar|controller|dualsense|console|ps5-pro-badge|rating|pegi|esrb|hero-banner-mobile|thumb/i.test(
                rawImg,
              )
            ) {
              continue;
            }
            if (/screenshot|screen[-_]?\d|gallery|media|gameplay|combat|world|exploration|16x9/i.test(rawImg)) {
              const fullImg = rawImg.includes("gmedia.playstation.com") && !rawImg.includes("$")
                ? `${rawImg}?$1600px$`
                : rawImg;
              addCandidate(fullImg);
              if (collected.length >= targetCount) break;
            }
          }
        }
      } catch {
        // continuar con siguiente URL oficial
      }
    }
  } catch {
    // continuar
  }

  if (collected.length >= targetCount) return collected.slice(0, targetCount);

  // 4) Capturas in-game verificadas del artículo de Wikipedia (EN/ES)
  const wikiShots = await fetchWikipediaArticleScreenshots(wdInfo);
  for (const ws of wikiShots) {
    addCandidate(ws);
  }

  if (collected.length >= targetCount) return collected.slice(0, targetCount);

  if (!nintendoExclusive && onNintendoConsole && collected.length < targetCount) {
    const nintExtra = await fetchNintendoOfficialGameplayScreenshots(
      baseGame,
      validTitleVariants,
      targetYear,
      targetCount,
    );
    for (const ns of nintExtra) {
      addCandidate(ns, canonicalImageKey(ns));
    }
    if (collected.length >= targetCount) return collected.slice(0, targetCount);
  }

  // 5) Búsqueda limpia en prensa de videojuegos adaptada a la consola del juego (Nintendo Switch vs general/PS5)
  const yearTag = targetYear ? ` ${targetYear}` : "";
  const primarySearchName = wdInfo?.englishTitle || baseGame?.english_title || preferredEn;
  const cleanBingQueries = Array.from(
    new Set(
      (nintendoExclusive
        ? [
            `"${primarySearchName}" nintendo switch gameplay screenshot`,
            `"${primarySearchName}" review screenshots nintendolife ign eurogamer vandal`,
            `"${primarySearchName}"${yearTag} gameplay screenshot`,
            rawTitle && normalize(rawTitle) !== normalize(primarySearchName)
              ? `"${variants[0] || rawTitle}" nintendo switch gameplay captura`
              : "",
          ]
        : [
            `"${primarySearchName}"${yearTag} video game gameplay screenshot`,
            `"${primarySearchName}" review screenshots ign eurogamer vandal gamespot`,
            `"${primarySearchName}" ps5 gameplay screenshot`,
            rawTitle && normalize(rawTitle) !== normalize(primarySearchName)
              ? `"${variants[0] || rawTitle}" gameplay captura pantalla`
              : "",
          ]
      ).filter(Boolean),
    ),
  );

  for (const q of cleanBingQueries) {
    if (collected.length >= targetCount) break;
    const bingShots = await fetchVerifiedBingGameplayScreenshots(q, validTitleVariants);
    for (const item of bingShots) {
      addCandidate(item.url, item.key);
      if (collected.length >= targetCount) break;
    }
  }

  return collected.slice(0, targetCount);
}

// =================== RELLENO DE DATOS TÉCNICOS FALTANTES (CON PROTECCIÓN TBA)

const MONTHS_ES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

const UNRELEASED_TBA_RE =
  /^(?:coming\s+soon|to\s+be\s+announced|tba|tbd|pr[óo]ximamente|por\s+confirmar|por\s+anunciar|sin\s+fecha|unreleased)$/i;

function formatWikidataClaimDateEs(entity) {
  const list = entity?.claims?.P577;
  if (!Array.isArray(list) || !list.length) return null;

  const parsedDates = [];
  for (const c of list) {
    const val = c?.mainsnak?.datavalue?.value;
    if (!val?.time) continue;
    const precision = Number(val.precision) || 9;
    const m = String(val.time).match(/([+-]?\d{4,})-(\d{2})-(\d{2})/);
    if (!m) continue;
    const year = Math.abs(parseInt(m[1], 10));
    const month = parseInt(m[2], 10);
    const day = parseInt(m[3], 10);
    if (year < 1970 || year > 2035) continue;
    const hasFullDay = precision >= 11 && month >= 1 && month <= 12 && day >= 1;
    const hasMonth = precision >= 10 && month >= 1 && month <= 12;
    parsedDates.push({ year, month, day, precision, hasFullDay, hasMonth });
  }

  if (!parsedDates.length) return null;
  // Priorizar SIEMPRE fechas completas (Día + Mes + Año) frente a entradas provisionales que solo tenían el año
  parsedDates.sort(
    (a, b) =>
      Number(b.hasFullDay) - Number(a.hasFullDay) ||
      Number(b.hasMonth) - Number(a.hasMonth) ||
      a.year - b.year ||
      b.precision - a.precision,
  );
  const best = parsedDates[0];

  if (best.hasFullDay) {
    return `${best.day} ${MONTHS_ES[best.month - 1]} ${best.year}`;
  }
  if (best.hasMonth) {
    return `${MONTHS_ES[best.month - 1]} ${best.year}`;
  }
  return String(best.year);
}

function cleanWikiMarkupValue(raw) {
  if (!raw) return null;
  let txt = raw
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "")
    .replace(/<ref[^/]*\/>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{(?:ubl|plainlist|flatlist|hlist|unbulleted list|lista|collapsible list)\s*\|/gi, "")
    .replace(/\{\{(?:start\s+date|release\s+date|launch\s+date)(?:\s+and\s+age)?\s*\|\s*(?:df=yes\|\s*|mf=yes\|\s*)?(\d{4})\s*\|\s*(\d{1,2})\s*\|\s*(\d{1,2})[^}]*\}\}/gi, "$3/$2/$1")
    .replace(/\{\{(?:fecha(?:\s+de\s+inicio|\s+de\s+lanzamiento)?)\s*\|\s*(\d{1,2})\s*\|\s*([^|}]+)\s*\|\s*(\d{4})[^}]*\}\}/gi, "$1 $2 $3")
    .replace(/\{\{(?:vgrelease|video game release)(?:\s+new)?\s*\|([^}]*)\}\}/gi, "$1")
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1")
    .replace(/\{\{[^{}]*\}\}/g, " ")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<[^>]+>/g, " ")
    .replace(/'''|''/g, "")
    .replace(/\|\s*[A-Z]{2,4}\s*=/g, " ")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,|•*-]+|[\s,|•*-]+$/g, "")
    .trim();

  if (!txt || txt.length < 2) return null;
  return txt;
}

async function fetchWikipediaInfoboxFields(lang, pageTitle) {
  if (!pageTitle) return null;
  try {
    const url = `https://${lang}.wikipedia.org/w/api.php?action=query&prop=revisions&rvprop=content&rvsection=0&rvslots=main&titles=${encodeURIComponent(
      pageTitle,
    )}&format=json&origin=*`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    const wikitext = pages[0]?.revisions?.[0]?.slots?.main?.["*"] || pages[0]?.revisions?.[0]?.["*"] || "";
    if (!wikitext) return null;

    const extractParam = (names) => {
      for (const nm of names) {
        const re = new RegExp(`^\\s*\\|\\s*${nm}\\s*=\\s*(.+)$`, "im");
        const m = wikitext.match(re);
        if (m && m[1]) {
          const cleaned = cleanWikiMarkupValue(m[1]);
          if (cleaned) return cleaned;
        }
      }
      return null;
    };

    return {
      developer: extractParam(["developer", "desarrollador", "desarrolladora"]),
      publisher: extractParam(["publisher", "distribuidor", "distribuidora", "editor"]),
      platform: extractParam(["platforms", "platform", "plataforma", "plataformas"]),
      release: extractParam(["released", "release", "lanzamiento", "fecha"]),
    };
  } catch {
    return null;
  }
}

function isMissingField(val) {
  if (!val) return true;
  const t = String(val).trim();
  return !t || t === "—" || t === "--";
}

export function isYearOnlyReleaseDate(val) {
  if (!val) return false;
  return /^\s*(?:19|20)\d{2}\s*$/.test(String(val));
}

function isFullerReleaseDate(candidate, existing) {
  if (!candidate) return false;
  const unified = unifyReleaseDateDisplay(candidate);
  if (!unified || UNRELEASED_TBA_RE.test(unified)) return false;
  if (isMissingField(existing)) return true;
  if (isYearOnlyReleaseDate(existing) && !isYearOnlyReleaseDate(unified)) return true;
  return false;
}

/**
 * Busca y completa Plataforma, Desarrollador, Distribuidor y Lanzamiento cuando la fuente
 * principal no los incluye, respetando juegos que aún no han salido y no tienen fecha anunciada.
 */
async function fetchPcGamingWikiLanguages(rawTitle, pcgwSlugHint = "", englishTitleHint = "") {
  const queries = Array.from(
    new Set(
      [pcgwSlugHint ? pcgwSlugHint.replace(/_/g, " ") : "", englishTitleHint, rawTitle]
        .map((s) => String(s || "").trim())
        .filter(Boolean),
    ),
  );
  if (!queries.length) return null;

  for (const q of queries.slice(0, 2)) {
    try {
      let pageTitle = "";
      if (pcgwSlugHint && q === pcgwSlugHint.replace(/_/g, " ")) {
        pageTitle = pcgwSlugHint;
      } else {
        const searchUrl = `https://www.pcgamingwiki.com/w/api.php?action=opensearch&search=${encodeURIComponent(
          q,
        )}&limit=4&namespace=0&format=json&origin=*`;
        const sJson = await fetch(searchUrl, { signal: AbortSignal.timeout(4800) }).then((r) => r.json());
        const titles = Array.isArray(sJson?.[1]) ? sJson[1] : [];
        pageTitle =
          titles.find((t) => sameNumeralSignature(q, t) && isCompatibleGameEdition(q, null, t, [])) || titles[0] || "";
      }
      if (!pageTitle) continue;

      const revUrl = `https://www.pcgamingwiki.com/w/api.php?action=query&prop=revisions&titles=${encodeURIComponent(
        pageTitle,
      )}&rvprop=content&rvslots=main&format=json&origin=*`;
      const revJson = await fetch(revUrl, { signal: AbortSignal.timeout(5500) }).then((r) => r.json());
      const pagesObj = revJson?.query?.pages || {};
      const firstPage = Object.values(pagesObj)[0];
      const wikitext =
        firstPage?.revisions?.[0]?.slots?.main?.["*"] || firstPage?.revisions?.[0]?.["*"] || "";
      if (!wikitext || !wikitext.includes("L10n/row")) continue;

      const voicesRaw = [];
      const textsRaw = [];
      const rowMatches = wikitext.matchAll(/\{\{L10n\/row\b([\s\S]*?)\}\}/gi);
      for (const rm of rowMatches) {
        const body = rm[1] || "";
        const getParam = (pName) => {
          const m = body.match(new RegExp(`\|\s*${pName}\s*=\s*([^|\n}]+)`, "i"));
          return m ? m[1].trim() : "";
        };
        const lang = getParam("language") || body.split("|").map((s) => s.trim()).filter(Boolean)[0] || "";
        if (!lang || lang.includes("=")) continue;

        const ui = getParam("interface").toLowerCase();
        const aud = getParam("audio").toLowerCase();
        const sub = getParam("subtitles").toLowerCase();
        const isTrue = (v) => v === "true" || v === "hackable" || v === "limited";

        if (isTrue(ui) || isTrue(sub)) textsRaw.push(lang);
        if (isTrue(aud)) voicesRaw.push(lang);
      }

      if (textsRaw.length > 0 || voicesRaw.length > 0) {
        return {
          voicesLanguages: voicesRaw.length
            ? unifyLanguagesDisplay(voicesRaw, { isVoices: true })
            : textsRaw.length
              ? "Sin voces"
              : null,
          textLanguages: textsRaw.length ? unifyLanguagesDisplay(textsRaw, { isVoices: false }) : null,
        };
      }
    } catch {
      // probar siguiente variante
    }
  }
  return null;
}

async function fetchPlayStationStoreEsLanguages(rawTitle, englishTitleHint = "") {
  const queryName = (rawTitle || englishTitleHint || "").trim();
  if (!queryName) return null;

  try {
    const yahooQ = `"${queryName}" site:store.playstation.com/es-es/`;
    const searchHtml = await fetchExternalResource(
      `https://es.search.yahoo.com/search?p=${encodeURIComponent(yahooQ)}`,
      { timeoutMs: 5500, allowShort: false },
    );
    let psStoreUrl = "";
    for (const m of String(searchHtml || "").matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
      try {
        const u = decodeURIComponent(m[1]).split("?")[0];
        if (/store\.playstation\.com\/es-es\/(?:product|concept)\//i.test(u)) {
          psStoreUrl = u;
          break;
        }
      } catch {
        // ignore
      }
    }
    if (!psStoreUrl) return null;

    const pagePayload = await fetchExternalResource(psStoreUrl, {
      timeoutMs: 8500,
      allowShort: false,
      preferJinaReader: true,
    });
    if (!pagePayload) return null;

    let voicesRaw = null;
    let textsRaw = null;

    const spokenJsonM = pagePayload.match(/"spokenLanguages"\s*:\s*\[([^\]]+)\]/i);
    const screenJsonM = pagePayload.match(/"screenLanguages"\s*:\s*\[([^\]]+)\]/i);
    if (spokenJsonM) voicesRaw = spokenJsonM[1].replace(/"/g, "");
    if (screenJsonM) textsRaw = screenJsonM[1].replace(/"/g, "");

    const plain = pagePayload.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    if (!voicesRaw) {
      const vm = plain.match(
        /(?:Voz|Audio|Voces)\s*:\s*([^.|\n]+?)(?=\s+(?:Idiomas\s+de\s+pantalla|Subt[ií]tulos|Texto|Aviso|Privacidad)|$)/i,
      );
      if (vm && vm[1] && vm[1].length <= 240) voicesRaw = vm[1].trim();
    }
    if (!textsRaw) {
      const tm = plain.match(
        /(?:Idiomas\s+de\s+pantalla|Subt[ií]tulos(?:\s+y\s+texto)?)\s*:\s*([^.|\n]+?)(?=\s+(?:Voz|Audio|Para\s+jugar|Aviso|Privacidad)|$)/i,
      );
      if (tm && tm[1] && tm[1].length <= 280) textsRaw = tm[1].trim();
    }

    const voicesLanguages = voicesRaw ? unifyLanguagesDisplay(voicesRaw, { isVoices: true }) : null;
    const textLanguages = textsRaw ? unifyLanguagesDisplay(textsRaw, { isVoices: false }) : null;
    if (voicesLanguages || textLanguages) {
      return { voicesLanguages, textLanguages };
    }
  } catch {
    // ignore
  }
  return null;
}

export async function resolveMissingGameMetadata(baseGame, wdInfo = null, { allowAi = !getManualAiOnlyMode() } = {}) {
  const needPlatform = isMissingField(baseGame?.platform);
  const needDeveloper = isMissingField(baseGame?.developer);
  const needPublisher = isMissingField(baseGame?.publisher);
  const existingRelease = baseGame?.release || "";
  const needRelease = isMissingField(existingRelease) || isYearOnlyReleaseDate(existingRelease);
  const needVoices = isMissingField(baseGame?.voices_languages);
  const needText = isMissingField(baseGame?.text_languages);

  if (!needPlatform && !needDeveloper && !needPublisher && !needRelease && !needVoices && !needText) {
    return {};
  }

  const patch = {};
  const rawTitle = baseGame?.title || "";
  const targetYear = extractYear(rawTitle) || extractYear(baseGame?.release || "");

  let isConfirmedUnreleasedNoDate = false;
  let pcgwSlugHint = "";

  if (wdInfo?.qid) {
    try {
      const entRes = await fetch(
        `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${wdInfo.qid}&props=descriptions|claims&languages=es|en&format=json&origin=*`,
        { signal: AbortSignal.timeout(5000) },
      ).then((r) => r.json());
      const ent = entRes?.entities?.[wdInfo.qid];

      if (ent) {
        pcgwSlugHint = claimFirstString(ent, "P6337") || "";
        const desc = `${ent?.descriptions?.en?.value || ""} ${ent?.descriptions?.es?.value || ""}`.toLowerCase();
        const wdDateStr = formatWikidataClaimDateEs(ent);
        if (!wdDateStr && /upcoming|unreleased|pr[óo]ximo|futuro|en\s+desarrollo/.test(desc)) {
          isConfirmedUnreleasedNoDate = true;
        }

        const pIds = needPlatform ? claimAllEntityIds(ent, "P400") : [];
        const dIds = needDeveloper ? claimAllEntityIds(ent, "P178") : [];
        const pubIds = needPublisher ? claimAllEntityIds(ent, "P123") : [];
        const allIds = Array.from(new Set([...pIds, ...dIds, ...pubIds])).slice(0, 35);

        if (allIds.length > 0) {
          const lblRes = await fetch(
            `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${allIds.join("|")}&props=labels&languages=es|en&format=json&origin=*`,
            { signal: AbortSignal.timeout(5000) },
          ).then((r) => r.json());
          const map = lblRes?.entities || {};

          if (needPlatform && pIds.length) {
            const plats = claimAllLabelsFromIds(map, pIds);
            if (plats.length) patch.platform = plats.join(", ");
          }
          if (needDeveloper && dIds.length) {
            const devs = claimAllLabelsFromIds(map, dIds);
            if (devs.length) patch.developer = devs.join(", ");
          }
          if (needPublisher && pubIds.length) {
            const pubs = claimAllLabelsFromIds(map, pubIds);
            if (pubs.length) patch.publisher = pubs.join(", ");
          }
        }

        if (needRelease && wdDateStr && isFullerReleaseDate(wdDateStr, existingRelease)) {
          patch.release = unifyReleaseDateDisplay(wdDateStr);
        }
      }
    } catch {
      // continuar con Steam / PCGamingWiki / Wikipedia
    }
  }

  if (
    (needPlatform && !patch.platform) ||
    (needDeveloper && !patch.developer) ||
    (needPublisher && !patch.publisher) ||
    (needRelease && !patch.release) ||
    (needVoices && !patch.voices_languages) ||
    (needText && !patch.text_languages)
  ) {
    const steam = await findVerifiedSteamGame(rawTitle, targetYear);
    if (steam) {
      if (needPlatform && !patch.platform && steam.platforms) patch.platform = steam.platforms;
      if (needDeveloper && !patch.developer && steam.developers) patch.developer = steam.developers;
      if (needPublisher && !patch.publisher && steam.publishers) patch.publisher = steam.publishers;
      if (needVoices && !patch.voices_languages && steam.voicesLanguages) {
        patch.voices_languages = steam.voicesLanguages;
      }
      if (needText && !patch.text_languages && steam.textLanguages) {
        patch.text_languages = steam.textLanguages;
      }

      if (needRelease && !patch.release) {
        const rDate = (steam.releaseDate || "").trim();
        if (steam.comingSoon && (!rDate || UNRELEASED_TBA_RE.test(rDate))) {
          isConfirmedUnreleasedNoDate = true;
        } else if (rDate && !UNRELEASED_TBA_RE.test(rDate) && isFullerReleaseDate(rDate, existingRelease)) {
          patch.release = unifyReleaseDateDisplay(rDate);
        }
      }
    }
  }

  if ((needVoices && !patch.voices_languages) || (needText && !patch.text_languages)) {
    const engHint = wdInfo?.englishTitle || baseGame?.english_title || "";
    const pcgwLangs = await fetchPcGamingWikiLanguages(rawTitle, pcgwSlugHint, engHint);
    if (pcgwLangs) {
      if (needVoices && !patch.voices_languages && pcgwLangs.voicesLanguages) {
        patch.voices_languages = pcgwLangs.voicesLanguages;
      }
      if (needText && !patch.text_languages && pcgwLangs.textLanguages) {
        patch.text_languages = pcgwLangs.textLanguages;
      }
    }

    if ((needVoices && !patch.voices_languages) || (needText && !patch.text_languages)) {
      const psLangs = await fetchPlayStationStoreEsLanguages(rawTitle, engHint);
      if (psLangs) {
        if (needVoices && !patch.voices_languages && psLangs.voicesLanguages) {
          patch.voices_languages = psLangs.voicesLanguages;
        }
        if (needText && !patch.text_languages && psLangs.textLanguages) {
          patch.text_languages = psLangs.textLanguages;
        }
      }
    }
  }

  if (
    (needPlatform && !patch.platform) ||
    (needDeveloper && !patch.developer) ||
    (needPublisher && !patch.publisher) ||
    (needRelease && !patch.release && !isConfirmedUnreleasedNoDate)
  ) {
    const wikiCandidates = [
      wdInfo?.eswikiTitle ? ["es", wdInfo.eswikiTitle] : null,
      wdInfo?.enwikiTitle ? ["en", wdInfo.enwikiTitle] : null,
    ].filter(Boolean);

    for (const [lang, wTitle] of wikiCandidates) {
      const info = await fetchWikipediaInfoboxFields(lang, wTitle);
      if (!info) continue;
      if (needPlatform && !patch.platform && info.platform) patch.platform = info.platform;
      if (needDeveloper && !patch.developer && info.developer) patch.developer = info.developer;
      if (needPublisher && !patch.publisher && info.publisher) patch.publisher = info.publisher;
      if (needRelease && !patch.release && !isConfirmedUnreleasedNoDate && info.release) {
        if (
          !UNRELEASED_TBA_RE.test(info.release) &&
          !/\b(?:tba|tbd|unreleased|por anunciar)\b/i.test(info.release) &&
          isFullerReleaseDate(info.release, existingRelease)
        ) {
          patch.release = unifyReleaseDateDisplay(info.release);
        }
      }
    }
  }

  // 3.B) Si sigue faltando el día y mes exacto de lanzamiento en un juego de Nintendo (ej. Wikidata solo tenía "2025"), consultar Nintendo Europa / Nintendo Life (0 IA)
  if (needRelease && !patch.release && !isConfirmedUnreleasedNoDate && (isNintendoExclusiveGame(baseGame) || hasNintendoPlatform(baseGame?.platform || patch.platform || ""))) {
    try {
      const variants = Array.from(
        new Set([wdInfo?.englishTitle, baseGame?.english_title, ...cleanGameTitleVariants(rawTitle)].filter(Boolean)),
      );
      const nlInfo = await fetchNintendoLifeGameMetaAndScreenshots(variants, targetYear, 1);
      if (nlInfo?.releaseDate && isFullerReleaseDate(nlInfo.releaseDate, existingRelease)) {
        patch.release = nlInfo.releaseDate;
      }
      if (!patch.release) {
        const solrUrl = `https://searching.nintendo-europe.com/es/select?q=${encodeURIComponent(
          rawTitle,
        )}&fq=type:GAME&rows=4&wt=json`;
        const solrRaw = await fetchExternalResource(solrUrl, { timeoutMs: 5000, allowShort: true });
        const solrJson = JSON.parse(solrRaw);
        for (const doc of solrJson?.response?.docs || []) {
          if (
            doc?.title &&
            variants.some((tv) =>
              isCompatibleGameEdition(tv, targetYear, doc.title, [], { allowVerifiedYearOverride: true }),
            )
          ) {
            const isoRel = Array.isArray(doc.dates_released_dts) ? doc.dates_released_dts[0] : doc.date_from;
            if (isoRel && isFullerReleaseDate(String(isoRel).slice(0, 10), existingRelease)) {
              patch.release = unifyReleaseDateDisplay(String(isoRel).slice(0, 10));
              break;
            }
          }
        }
      }
    } catch {
      // continuar
    }
  }

  if (
    allowAi &&
    hasGeminiApiKey() &&
    ((needPlatform && !patch.platform) ||
      (needDeveloper && !patch.developer) ||
      (needPublisher && !patch.publisher) ||
      (needRelease && !patch.release && !isConfirmedUnreleasedNoDate) ||
      (needVoices && !patch.voices_languages) ||
      (needText && !patch.text_languages))
  ) {
    const aiFields = await fetchMissingMetadataViaGeminiAi(rawTitle);
    if (aiFields) {
      if (needPlatform && !patch.platform && aiFields.platform) patch.platform = String(aiFields.platform).trim();
      if (needDeveloper && !patch.developer && aiFields.developer) patch.developer = String(aiFields.developer).trim();
      if (needPublisher && !patch.publisher && aiFields.publisher) patch.publisher = String(aiFields.publisher).trim();
      if (
        needRelease &&
        !patch.release &&
        !isConfirmedUnreleasedNoDate &&
        aiFields.release &&
        String(aiFields.release).toLowerCase() !== "null" &&
        !UNRELEASED_TBA_RE.test(String(aiFields.release)) &&
        isFullerReleaseDate(String(aiFields.release).trim(), existingRelease)
      ) {
        patch.release = unifyReleaseDateDisplay(String(aiFields.release).trim());
      }
      if (needVoices && !patch.voices_languages && (aiFields.voices_languages || aiFields.voices)) {
        const vUnif = unifyLanguagesDisplay(aiFields.voices_languages || aiFields.voices, { isVoices: true });
        if (vUnif) patch.voices_languages = vUnif;
      }
      if (needText && !patch.text_languages && (aiFields.text_languages || aiFields.text)) {
        const tUnif = unifyLanguagesDisplay(aiFields.text_languages || aiFields.text, { isVoices: false });
        if (tUnif) patch.text_languages = tUnif;
      }
      if (aiFields.englishTitle && !baseGame?.english_title) {
        patch.english_title = String(aiFields.englishTitle).trim();
      }
    }
  }

  return patch;
}

/**
 * Obtiene el título oficial con el que figura el juego en Metacritic para el botón "Usar nombre de Metacritic".
 */
export async function resolveOfficialMetacriticTitle(game) {
  if (!game) return null;
  if (game.metacritic_title && game.metacritic_title.trim().length >= 2) {
    return game.metacritic_title.trim();
  }

  // 1) Si ya hay enlace de Metacritic en la ficha, leer el título oficial de esa URL
  if (game.metacritic_link) {
    try {
      const html = await fetchExternalResource(game.metacritic_link, { timeoutMs: 9500, allowShort: false });
      const title = extractMetacriticTitleFromPayload(html);
      if (title) return title;
    } catch {
      // continuar
    }
  }

  // 2) Si el usuario definió una consulta manual de Metacritic que es un nombre (no URL), usar o consultar esa
  const baseSearch = game.custom_metacritic_query || game.original_title || game.title || "";
  const res = await resolveMetacriticByCustomInput(baseSearch);
  if (res?.metacritic_title) return res.metacritic_title;

  const wd = await resolveWikidataGameIds(baseSearch, game.release || "");
  if (wd?.englishTitle) return wd.englishTitle;

  return null;
}
