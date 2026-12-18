/**
 * Motor multi-fuente sin servidor para Metacritic, HowLongToBeat (HLTB),
 * Carátulas Oficiales HD y Catálogo Universal (con protección estricta para Remakes / Reimagined / HD-2D).
 */
import { fetchExternalResource, repairMojibake } from "./http";
import { autoResolveCoverViaSteamGridDb } from "./steamGridDb";
import {
  EDITION_KEYWORDS,
  extractEditionTokens,
  extractNumeralTokens,
  normalize,
  tokenizeGameTitle,
} from "./utils";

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

  // Quitar solo paréntesis de plataforma o año, CONSERVANDO SIEMPRE "Remake", "Reimagined", "HD-2D", etc.
  const strippedPlatform = original
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*\((?:PC|PS\d|PlayStation[^)]*|Xbox[^)]*|Switch[^)]*|Nintendo[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Variante normalizando "HD 2D" -> "HD-2D" (formato oficial de Square Enix en Steam/Wikidata/Metacritic)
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
            headerImage: data.header_image || null,
            screenshots: (data.screenshots || [])
              .slice(0, 6)
              .map((s) => s.path_thumbnail || s.path_full)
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
      wikidataMetascore: extractWikidataMetascore(best),
      publicationYears: claimPublicationYears(best),
    };
  } catch {
    return null;
  }
}

// ================================================================== METACRITIC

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
      if (score !== null) return { metacritic_score: score, metacritic_link: url };
    }
  } catch {
    // fallback Jina
  }

  try {
    const txt = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false, preferJinaReader: true });
    if (payloadMatchesTargetYear(txt, targetYear)) {
      const score = parseMetacriticScoreFromPayload(txt);
      if (score !== null) return { metacritic_score: score, metacritic_link: url };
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
    };
  }

  return {
    metacritic_score: null,
    metacritic_link: defaultLink,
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

  const nextMatch = payload.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch) {
    try {
      const nextJson = JSON.parse(nextMatch[1]);
      const node = findHltbGameNode(nextJson);
      if (node) {
        const res = {
          main: secondsToHours(node.comp_main),
          main_extra: secondsToHours(node.comp_plus),
          completionist: secondsToHours(node.comp_100),
          name: node.game_name || fallbackTitle,
        };
        if (res.main || res.main_extra || res.completionist) return res;
      }
    } catch {
      // continuar
    }
  }

  const mMain = payload.match(/"comp_main"\s*:\s*(\d+)/);
  const mPlus = payload.match(/"comp_plus"\s*:\s*(\d+)/);
  const m100 = payload.match(/"comp_100"\s*:\s*(\d+)/);
  if (mMain || mPlus || m100) {
    const res = {
      main: mMain ? secondsToHours(mMain[1]) : null,
      main_extra: mPlus ? secondsToHours(mPlus[1]) : null,
      completionist: m100 ? secondsToHours(m100[1]) : null,
      name: fallbackTitle,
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

  const main = extractCategory("Main\\s+Story");
  const mainExtra = extractCategory("Main\\s*\\+\\s*(?:Sides|Extras?)");
  const completionist = extractCategory("Completionist");

  if (main || mainExtra || completionist) {
    return { main, main_extra: mainExtra, completionist, name: fallbackTitle };
  }

  return null;
}

async function fetchHltbById(hltbId, title) {
  if (!hltbId) return null;
  const gameUrl = `https://howlongtobeat.com/game/${hltbId}`;

  try {
    const html = await fetchExternalResource(gameUrl, { timeoutMs: 9500, allowShort: false, preferJinaReader: false });
    const parsed = parseHltbFromPayload(html, title);
    if (parsed) return parsed;
  } catch {
    // fallback Jina
  }

  try {
    const rendered = await fetchExternalResource(gameUrl, { timeoutMs: 11000, allowShort: false, preferJinaReader: true });
    const parsed = parseHltbFromPayload(rendered, title);
    if (parsed) return parsed;
  } catch {
    // ignore
  }

  return null;
}

async function discoverHltbIdByWebSearch(queryTitle, targetYear) {
  if (!queryTitle) return null;
  const q = `site:howlongtobeat.com/game "${queryTitle}"${targetYear ? ` ${targetYear}` : ""}`;

  const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
  try {
    const html = await fetchExternalResource(ddgUrl, { timeoutMs: 9000, allowShort: false });
    const decoded = decodeURIComponent(html.replace(/\+/g, " "));
    const matches = [...decoded.matchAll(/howlongtobeat\.com\/game\/(\d{1,7})\b/gi)];
    if (matches.length > 0) return matches[0][1];
  } catch {
    // probar Bing
  }

  const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(q)}`;
  try {
    const html = await fetchExternalResource(bingUrl, { timeoutMs: 9500, allowShort: false, preferJinaReader: true });
    const matches = [...html.matchAll(/howlongtobeat\.com\/game\/(\d{1,7})\b/gi)];
    if (matches.length > 0) return matches[0][1];
  } catch {
    // ignore
  }

  return null;
}

export async function resolveHltbData(rawTitle, releaseText = "", wdInfo = null) {
  const targetYear = extractYear(rawTitle) || extractYear(releaseText);
  const variants = cleanGameTitleVariants(rawTitle);
  const preferredTitle = wdInfo?.englishTitle || variants[0] || rawTitle;

  if (wdInfo?.hltbId) {
    const direct = await fetchHltbById(wdInfo.hltbId, preferredTitle);
    if (direct) return direct;
  }

  const discoveredId =
    (await discoverHltbIdByWebSearch(preferredTitle, targetYear)) ||
    (targetYear ? await discoverHltbIdByWebSearch(preferredTitle, null) : null) ||
    (variants[0] !== preferredTitle ? await discoverHltbIdByWebSearch(variants[0], targetYear) : null);

  if (discoveredId && discoveredId !== wdInfo?.hltbId) {
    const fromDiscovered = await fetchHltbById(discoveredId, preferredTitle);
    if (fromDiscovered) return fromDiscovered;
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
      .slice(0, 6)
      .map((s) => s.path_thumbnail || s.path_full)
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
  const years = claimPublicationYears(ent);
  const releaseYear = years.length ? String(Math.max(...years)) : null;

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
      screenshots = shots.slice(0, 6).map((s) => s.path_thumbnail || s.path_full).filter(Boolean);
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
    try {
      const html = await fetchExternalResource(cleanUrl, { timeoutMs: 11000, allowShort: false });
      score = parseMetacriticScoreFromPayload(html);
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
      } catch {
        // ignore
      }
    }

    return {
      metacritic_score: score,
      metacritic_link: cleanUrl,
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
    return {
      hltb: data,
      hltb_url: `https://howlongtobeat.com/game/${directId}`,
      custom_hltb_query: input,
    };
  }

  // Caso B: Nombre personalizado indicado por el usuario
  const wdInfo = await resolveWikidataGameIds(input, "");
  const data = await resolveHltbData(input, "", wdInfo);
  return {
    hltb: data,
    custom_hltb_query: input,
  };
}
