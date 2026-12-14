/**
 * Motor multi-fuente sin servidor para Metacritic y HowLongToBeat (HLTB).
 *
 * Combina:
 *  1. Wikidata API directa (CORS nativo origin=*, 0 proxies): resuelve títulos en español -> inglés,
 *     desempata por año de lanzamiento (remakes/reboots) y obtiene HowLongToBeat ID (P2816),
 *     Metacritic ID (P1712), Steam App ID (P1733) y puntuación P444 de respaldo.
 *  2. Metacritic Multi-Canal: Steam Store API oficial (JSON directo con metacritic.score) +
 *     ficha oficial de Metacritic (JSON-LD + estado Nuxt/Fandom criticScoreSummary + DOM + texto) +
 *     buscador de Metacritic (/search/<q>/?category=13).
 *  3. HowLongToBeat Multi-Canal: ficha SSR https://howlongtobeat.com/game/<id> (__NEXT_DATA__ JSON +
 *     lector visual Jina/HTML de "Main Story" / "Main + Sides" / "Completionist") + descubrimiento
 *     automático del ID de juego cuando aún no figura en Wikidata.
 */
import { fetchExternalResource, repairMojibake } from "./http";
import { normalize } from "./utils";

const VIDEO_GAME_QIDS = new Set([
  "Q7889",     // video game
  "Q4393107",  // video game remake
  "Q65963104", // video game remaster
  "Q209163",   // expansion pack
  "Q61475894", // downloadable content
  "Q1066707",  // video game edition
  "Q16070115", // video game compilation
  "Q7058673",  // video game series
]);

export function extractYear(text) {
  const m = String(text || "").match(/\b(19[89]\d|20[0-3]\d)\b/);
  return m ? parseInt(m[1], 10) : null;
}

export function cleanGameTitleVariants(rawTitle) {
  const original = repairMojibake(rawTitle || "").replace(/^\s*(?:gu[ií]a|guÃ[^\s]*a)\s+/i, "").replace(/\s+/g, " ").trim();
  const strippedParens = original
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*\((?:PC|PS\d|PlayStation[^)]*|Xbox[^)]*|Switch|Nintendo[^)]*|Remake|Remastered)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const strippedRemake = strippedParens.replace(/\s+[-–:]?\s*remake$/i, "").trim();

  return Array.from(new Set([strippedParens, strippedRemake, original].filter(Boolean)));
}

export function buildMetacriticSlug(title) {
  return (title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function claimFirstString(entity, prop) {
  const list = entity?.claims?.[prop];
  if (!Array.isArray(list)) return null;
  // Preferir rango "preferred" si existe, si no "normal"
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
    const y = extractYear(timeStr);
    if (y) years.push(y);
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

    // Q150248 = Metacritic en Wikidata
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

/**
 * Paso 1: Consulta directa a Wikidata (CORS nativo origin=*, sin proxies).
 */
export async function resolveWikidataGameIds(rawTitle, releaseText = "") {
  const targetYear = extractYear(rawTitle) || extractYear(releaseText);
  const variants = cleanGameTitleVariants(rawTitle);
  const searchQuery = variants[0] || rawTitle;
  if (!searchQuery) return null;

  try {
    const searchEndpoint = (q, lang) =>
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        q,
      )}&language=${lang}&uselang=${lang}&limit=7&format=json&origin=*`;

    const searches = [
      fetch(searchEndpoint(searchQuery, "es"), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
      fetch(searchEndpoint(searchQuery, "en"), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
    ];
    if (variants[1] && variants[1] !== searchQuery) {
      searches.push(
        fetch(searchEndpoint(variants[1], "en"), { signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
      );
    }

    const settled = await Promise.allSettled(searches);
    const qids = [];
    for (const s of settled) {
      if (s.status === "fulfilled" && Array.isArray(s.value?.search)) {
        for (const item of s.value.search) {
          if (item?.id && !qids.includes(item.id)) qids.push(item.id);
        }
      }
    }

    if (!qids.length) return null;

    const entitiesUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qids
      .slice(0, 12)
      .join("|")}&props=labels|descriptions|claims|sitelinks&sitefilter=enwiki|eswiki&languages=es|en&format=json&origin=*`;

    const entRes = await fetch(entitiesUrl, { signal: AbortSignal.timeout(6000) });
    if (!entRes.ok) return null;
    const entData = await entRes.json();
    const entities = Object.values(entData?.entities || {}).filter(isVideoGameEntity);
    if (!entities.length) return null;

    const normTargets = variants.map(normalize).filter(Boolean);

    let best = null;
    let bestScore = -Infinity;

    for (const ent of entities) {
      let score = 0;
      const esLabel = ent?.labels?.es?.value || "";
      const enLabel = ent?.labels?.en?.value || "";
      const normEs = normalize(esLabel);
      const normEn = normalize(enLabel);

      if (normTargets.some((t) => t === normEs || t === normEn)) {
        score += 55;
      } else if (normTargets.some((t) => (normEn && normEn.startsWith(t)) || (normEs && normEs.startsWith(t)))) {
        score += 28;
      } else if (normTargets.some((t) => (normEn && t.startsWith(normEn)) || (normEs && t.startsWith(normEs)))) {
        score += 18;
      }

      const pubYears = claimPublicationYears(ent);
      if (targetYear && pubYears.length > 0) {
        const minDiff = Math.min(...pubYears.map((y) => Math.abs(y - targetYear)));
        if (minDiff === 0) score += 65;
        else if (minDiff === 1) score += 35;
        else if (minDiff >= 4) score -= 50;
      } else if (targetYear) {
        const descYear = extractYear(`${ent?.descriptions?.en?.value || ""} ${ent?.descriptions?.es?.value || ""}`);
        if (descYear) {
          const diff = Math.abs(descYear - targetYear);
          if (diff === 0) score += 55;
          else if (diff >= 4) score -= 45;
        }
      }

      if (claimFirstString(ent, "P2816")) score += 10;
      if (claimFirstString(ent, "P1712")) score += 8;
      if (claimFirstString(ent, "P1733")) score += 8;

      if (score > bestScore) {
        bestScore = score;
        best = ent;
      }
    }

    if (!best) return null;

    let rawMcId = claimFirstString(best, "P1712");
    let cleanMcSlug = null;
    if (rawMcId) {
      // Ignorar si la propiedad P1712 apunta a película/serie en vez de juego
      if (!/^(movie|tv|music|person)\//i.test(rawMcId)) {
        const parts = rawMcId.replace(/^\/+|\/+$/g, "").split("/");
        cleanMcSlug = parts[parts.length - 1] || null;
      }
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
    };
  } catch {
    return null;
  }
}

// ================================================================== METACRITIC

export function parseMetacriticScoreFromPayload(payload) {
  if (!payload || typeof payload !== "string") return null;

  // 1) JSON-LD aggregateRating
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

  // 2) Nuevo estado Nuxt / Fandom de Metacritic: criticScoreSummary: { ..., score: 88 }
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

  // 3) Formato texto/Markdown (Jina Reader)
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

async function fetchMetacriticViaSteam(steamAppId, searchTitle, targetYear) {
  try {
    let appId = steamAppId;

    if (!appId && searchTitle) {
      const searchUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
        searchTitle,
      )}&l=english&cc=US`;
      const rawSearch = await fetchExternalResource(searchUrl, { timeoutMs: 8000, allowShort: true });
      const searchData = JSON.parse(rawSearch);
      const items = searchData?.items || [];
      if (items.length > 0) {
        const normTarget = normalize(searchTitle);
        const match =
          items.find((it) => normalize(it.name) === normTarget) ||
          items.find((it) => normalize(it.name).includes(normTarget) || normTarget.includes(normalize(it.name))) ||
          items[0];
        if (match?.id) appId = String(match.id);
      }
    }

    if (!appId) return null;

    const detailsUrl = `https://store.steampowered.com/api/appdetails?appids=${appId}&filters=basic,metacritic,release_date`;
    const rawDetails = await fetchExternalResource(detailsUrl, { timeoutMs: 8500, allowShort: true });
    const detailsJson = JSON.parse(rawDetails);
    const entry = detailsJson?.[appId]?.data;
    if (!entry) return null;

    // Si hay año objetivo y Steam indica otro año muy distinto (ej. juego original vs reboot), descartar
    if (targetYear && !steamAppId && entry.release_date?.date) {
      const steamYear = extractYear(entry.release_date.date);
      if (steamYear && Math.abs(steamYear - targetYear) >= 4) {
        return null;
      }
    }

    const mc = entry.metacritic;
    if (mc && typeof mc.score === "number" && mc.score > 0) {
      const cleanUrl = (mc.url || "").split("?")[0] || null;
      return {
        metacritic_score: Math.round(mc.score),
        metacritic_link: cleanUrl,
      };
    }
  } catch {
    // silencioso
  }
  return null;
}

async function fetchMetacriticFromPageSlug(slug) {
  if (!slug) return null;
  const url = `https://www.metacritic.com/game/${slug}/`;
  try {
    const html = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false });
    const score = parseMetacriticScoreFromPayload(html);
    if (score !== null) {
      return { metacritic_score: score, metacritic_link: url };
    }
  } catch {
    // intentar con Jina Reader por si Metacritic filtró el proxy
  }

  try {
    const txt = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false, preferJinaReader: true });
    const score = parseMetacriticScoreFromPayload(txt);
    if (score !== null) {
      return { metacritic_score: score, metacritic_link: url };
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchMetacriticViaSearchPage(queryTitle) {
  if (!queryTitle) return null;
  const searchUrl = `https://www.metacritic.com/search/${encodeURIComponent(queryTitle)}/?page=1&category=13`;
  try {
    const html = await fetchExternalResource(searchUrl, { timeoutMs: 10000, allowShort: false });
    // Buscar primer slug /game/<slug>/ en los resultados de búsqueda de Metacritic
    const slugMatches = [...html.matchAll(/\/game\/([a-z0-9-]+)\/?/gi)]
      .map((m) => m[1].toLowerCase())
      .filter((s) => !["pc", "playstation-5", "playstation-4", "xbox-series-x", "nintendo-switch", "ios"].includes(s));

    const uniqueSlugs = Array.from(new Set(slugMatches));
    if (uniqueSlugs.length > 0) {
      const res = await fetchMetacriticFromPageSlug(uniqueSlugs[0]);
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
        ...variants.map(buildMetacriticSlug),
      ].filter(Boolean),
    ),
  );

  const defaultLink = candidateSlugs[0] ? `https://www.metacritic.com/game/${candidateSlugs[0]}/` : null;

  // 1) Si tenemos Steam App ID confirmado en Wikidata, Steam API JSON es casi instantáneo y oficial
  if (wdInfo?.steamAppId) {
    const fromSteamDirect = await fetchMetacriticViaSteam(wdInfo.steamAppId, preferredTitle, targetYear);
    if (fromSteamDirect?.metacritic_score) {
      return {
        metacritic_score: fromSteamDirect.metacritic_score,
        metacritic_link: fromSteamDirect.metacritic_link || defaultLink,
      };
    }
  }

  // 2) Probar los slugs candidatos directamente en Metacritic (ficha oficial)
  for (const slug of candidateSlugs.slice(0, 2)) {
    const fromPage = await fetchMetacriticFromPageSlug(slug);
    if (fromPage?.metacritic_score) return fromPage;
  }

  // 3) Probar búsqueda en Steam Store API por título (para juegos multiplataforma PC/Consola)
  const fromSteamSearch = await fetchMetacriticViaSteam(null, preferredTitle, targetYear);
  if (fromSteamSearch?.metacritic_score) {
    return {
      metacritic_score: fromSteamSearch.metacritic_score,
      metacritic_link: fromSteamSearch.metacritic_link || defaultLink,
    };
  }

  // 4) Probar buscador de juegos de Metacritic (para exclusivos de consola cuyo slug varía)
  const fromMcSearch = await fetchMetacriticViaSearchPage(preferredTitle);
  if (fromMcSearch?.metacritic_score) return fromMcSearch;

  // 5) Respaldo de puntuación verificada en Wikidata (P444 calificada por Metacritic Q150248)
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

  // 1) Extraer desde <script id="__NEXT_DATA__">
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

  // 2) Regex directa sobre JSON hidratado en el HTML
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

  // 3) Extraer del texto/HTML visible (SSR o Jina Reader: "Main Story 60½ Hours", "Main + Sides 101 Hours", "Completionist 136 Hours")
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
    return {
      main,
      main_extra: mainExtra,
      completionist,
      name: fallbackTitle,
    };
  }

  return null;
}

async function fetchHltbById(hltbId, title) {
  if (!hltbId) return null;
  const gameUrl = `https://howlongtobeat.com/game/${hltbId}`;

  // Intento 1: HTML directo vía pasarelas CORS (contiene __NEXT_DATA__ con precisión al segundo)
  try {
    const html = await fetchExternalResource(gameUrl, { timeoutMs: 9500, allowShort: false, preferJinaReader: false });
    const parsed = parseHltbFromPayload(html, title);
    if (parsed) return parsed;
  } catch {
    // fallback a Jina Reader
  }

  // Intento 2: Jina Reader (atraviesa la protección anti-bot de HLTB y entrega los tiempos renderizados)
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

  // Vía 1: DuckDuckGo HTML
  const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
  try {
    const html = await fetchExternalResource(ddgUrl, { timeoutMs: 9000, allowShort: false });
    const decoded = decodeURIComponent(html.replace(/\+/g, " "));
    const matches = [...decoded.matchAll(/howlongtobeat\.com\/game\/(\d{1,7})\b/gi)];
    if (matches.length > 0) return matches[0][1];
  } catch {
    // probar Bing
  }

  // Vía 2: Bing Web Search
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

  // 1) Si Wikidata nos dio el HowLongToBeat ID (P2816), ir directo a la ficha oficial
  if (wdInfo?.hltbId) {
    const direct = await fetchHltbById(wdInfo.hltbId, preferredTitle);
    if (direct) return direct;
  }

  // 2) Descubrir el ID de la ficha en HowLongToBeat por búsqueda web y leer su página
  const discoveredId =
    (await discoverHltbIdByWebSearch(preferredTitle, targetYear)) ||
    (targetYear ? await discoverHltbIdByWebSearch(preferredTitle, null) : null) ||
    (variants[0] !== preferredTitle ? await discoverHltbIdByWebSearch(variants[0], null) : null);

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

async function fetchWikiSummaryImage(lang, pageTitle) {
  if (!pageTitle) return null;
  try {
    const api = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle.replace(/ /g, "_"))}`;
    const res = await fetch(api, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json();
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
    return orig || thumb || null;
  } catch {
    return null;
  }
}

async function searchWikiCoverByTitle(lang, gameTitle) {
  if (!gameTitle) return null;
  try {
    const q = lang === "es" ? `${gameTitle} videojuego` : `${gameTitle} video game`;
    const searchApi = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      q,
    )}&srlimit=3&format=json&origin=*`;
    const res = await fetch(searchApi, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json();
    const hits = data?.query?.search || [];
    const normTarget = normalize(gameTitle);
    for (const h of hits) {
      if (!h?.title) continue;
      const normHit = normalize(h.title.replace(/\([^)]*\)/g, ""));
      if (normHit.includes(normTarget) || normTarget.includes(normHit)) {
        const img = await fetchWikiSummaryImage(lang, h.title);
        if (img) return img;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function resolveGameCoverArt(baseGame, wdInfo = null) {
  const rawTitle = baseGame?.title || "";
  const variants = cleanGameTitleVariants(rawTitle);
  const preferredEn = wdInfo?.englishTitle || variants[0] || rawTitle;

  // 1) Portada vertical propia de Eliteguías (/img/portada/<slug>.jpg) si existe
  if (baseGame?.cover) {
    const eliteCover = await probeImageDimensions(baseGame.cover, 3500);
    if (eliteCover && eliteCover.height >= eliteCover.width * 0.85) {
      return eliteCover.url;
    }
  }

  // 2) Carátula vertical 600x900 de Steam CDN si tiene Steam App ID
  if (wdInfo?.steamAppId) {
    const appId = wdInfo.steamAppId;
    for (const candidate of [
      `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`,
      `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`,
      `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`,
    ]) {
      const ok = await probeImageDimensions(candidate, 3500);
      if (ok) return ok.url;
    }
  }

  // 3) Carátula oficial de Wikipedia EN / ES (API REST directa con CORS nativo, cubre exclusivos Nintendo/PS/Xbox)
  if (wdInfo?.enwikiTitle) {
    const enImg = await fetchWikiSummaryImage("en", wdInfo.enwikiTitle);
    if (enImg) return enImg;
  }
  if (wdInfo?.eswikiTitle) {
    const esImg = await fetchWikiSummaryImage("es", wdInfo.eswikiTitle);
    if (esImg) return esImg;
  }

  const searchedWiki = await searchWikiCoverByTitle("en", preferredEn);
  if (searchedWiki) return searchedWiki;

  if (wdInfo?.commonsImage) {
    const commonsUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(
      wdInfo.commonsImage,
    )}?width=600`;
    const ok = await probeImageDimensions(commonsUrl, 4000);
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

/**
 * Busca videojuegos en el catálogo universal (Wikidata API directa con CORS nativo origin=*, ~150 ms)
 * para mostrar resultados en el buscador de inicio incluso cuando el juego NO tiene guía en Eliteguías
 * (ej. lanzamientos nuevos, indies o juegos con trofeos en trofeospsn.com pero sin guía escrita).
 */
export async function searchUniversalGamesCatalog(queryText, existingNamesSet = new Set()) {
  const q = (queryText || "").trim();
  if (q.length < 2) return [];

  try {
    const searchEndpoint = (lang) =>
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        q,
      )}&language=${lang}&uselang=${lang}&limit=8&format=json&origin=*`;

    const [esRes, enRes] = await Promise.allSettled([
      fetch(searchEndpoint("es"), { signal: AbortSignal.timeout(4500) }).then((r) => r.json()),
      fetch(searchEndpoint("en"), { signal: AbortSignal.timeout(4500) }).then((r) => r.json()),
    ]);

    const qids = [];
    for (const r of [esRes, enRes]) {
      if (r.status === "fulfilled" && Array.isArray(r.value?.search)) {
        for (const it of r.value.search) {
          if (it?.id && !qids.includes(it.id)) qids.push(it.id);
        }
      }
    }
    if (!qids.length) return [];

    const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qids
      .slice(0, 10)
      .join("|")}&props=labels|descriptions|claims&languages=es|en&format=json&origin=*`;
    const entData = await fetch(entUrl, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    const entities = Object.values(entData?.entities || {}).filter(isVideoGameEntity);

    const results = [];
    for (const ent of entities) {
      const name = ent?.labels?.es?.value || ent?.labels?.en?.value;
      if (!name) continue;
      const normName = normalize(name);
      if (existingNamesSet.has(normName)) continue;
      existingNamesSet.add(normName);

      const years = claimPublicationYears(ent);
      const year = years.length ? Math.min(...years) : null;
      results.push({
        name,
        url: `catalog://wikidata/${ent.id}`,
        slug: buildMetacriticSlug(name) || ent.id.toLowerCase(),
        qid: ent.id,
        year,
        hasGuide: false,
      });
    }
    return results.slice(0, 8);
  } catch {
    return [];
  }
}

/**
 * Construye la ficha base completa de un juego del catálogo universal que no está en Eliteguías,
 * resolviendo plataforma, desarrollador, distribuidor y fecha de lanzamiento desde Wikidata.
 */
export async function buildCatalogOnlyGame(catalogUrl, fallbackName = "") {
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
  const releaseYear = years.length ? String(Math.min(...years)) : null;

  // Buscar capturas en Steam si tiene Steam App ID (P1733)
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
    youtube_link: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} trailer español`)}`,
    hltb: null,
    screenshots,
    extras_loaded: false,
    cached_at: new Date().toISOString(),
  };
}
