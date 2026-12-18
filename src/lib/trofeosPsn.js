/**
 * Motor Ágil de Trofeos PlayStation en Español (v22 — Sin LaPS4 ni GamerBase):
 *   1. Google AI Studio (Gemini API local con Google Search Grounding): obtiene en una sola consulta rápida
 *      las 8 filas de Datos del Platino, el listado completo de trofeos en español, grados (Platino, Oro, Plata, Bronce),
 *      etiquetas ("Perdible", "Online", "Historia") y el "Cómo lograrlo" explicado en castellano.
 *   2. Eliteguías Sección de Logros y Trofeos (cuando la guía incluye apartados de Trofeos/Logros o existe /logros/<slug>.php):
 *      extrae directamente sus explicaciones e iconos propios sin coste de tokens y los combina con Gemini AI
 *      (o sirve de respaldo completo si el usuario aún no ha puesto su API Key).
 *   3. Steam Community Achievements en Español: en juegos multiplataforma aporta iconos gráficos oficiales HD 64x64
 *      de cada trofeo en paralelo sin bloqueos anti-bots (con copa metálica inmediata de respaldo si falta alguno).
 */
import { fetchExternalResource, fetchText, repairMojibake } from "./http";
import { fetchTrophiesViaGeminiAi, hasGeminiApiKey } from "./geminiAi";
import { ELITEGUIAS_BASE, parseHtml } from "./scrapers";
import { extractNumeralTokens, normalize } from "./utils";

export function detectPlayStationPlatform(platformText = "") {
  const norm = normalize(platformText);
  if (!norm) return null;
  if (/\b(?:ps5|playstation\s*5|ps\s*vr2|psvr2)\b/.test(norm)) return "PS5";
  if (/\b(?:ps4|playstation\s*4|ps\s*vr|psvr)\b/.test(norm)) return "PS4";
  return null;
}

export function shouldCheckTrophiesForGame(game) {
  if (!game) return false;
  if (detectPlayStationPlatform(game.platform || "")) return true;

  const hasTrophySectionInGuide = (game.sections || []).some(
    (g) =>
      /\btrofeos?\b|\bplatino\b/i.test(g.group || "") ||
      (g.items || []).some((it) => /\btrofeos?\b|\bplatino\b/i.test(it.name || "")),
  );
  if (hasTrophySectionInGuide) return true;

  if (game.is_catalog_only) {
    const normPlat = normalize(game.platform || "");
    if (!normPlat) return true;
    const hasNintendoOnly =
      /\b(?:nintendo|switch|wii|3ds|game\s*boy|ds)\b/.test(normPlat) &&
      !/\b(?:pc|windows|ps4|ps5|playstation|xbox)\b/.test(normPlat);
    if (hasNintendoOnly) return false;
    return true;
  }
  return false;
}

export function cleanGameNameForTrophyLookup(rawTitle = "") {
  const clean = repairMojibake(rawTitle || "")
    .replace(/^\s*gu[ií]a\s+(?:completa\s+(?:de\s+)?)?/i, "")
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*\((?:PS5|PS4|PS3|PlayStation[^)]*|PC|Xbox[^)]*|Switch[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const withoutAcronymParens = clean.replace(/\s*\([A-Z0-9\s:&-]{2,14}\)\s*$/, "").trim();
  return withoutAcronymParens.length >= 2 ? withoutAcronymParens : clean;
}

function cleanText(str) {
  return repairMojibake(str || "").replace(/\s+/g, " ").trim();
}

function trophyKey(name = "") {
  return normalize(name)
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function createEmptySpecs() {
  return {
    hours: "--",
    difficulty: "--",
    minPlaythroughs: "--",
    onlineTrophies: "--",
    missableTrophies: "--",
    difficultyAffects: "--",
    cheatsAffect: "--",
    requiresPsPlus: "--",
  };
}

function normalizeGrade(rawGrade = "", fallback = "bronze") {
  const g = String(rawGrade || "").toLowerCase();
  if (/platino|platinum/.test(g)) return "platinum";
  if (/\boro\b|gold/.test(g)) return "gold";
  if (/\bplata\b|silver/.test(g)) return "silver";
  if (/\bbronce\b|bronze/.test(g)) return "bronze";
  return fallback;
}

function normalizeSpecsObject(rawSpecs = {}, trophies = [], hltbData = null) {
  const specs = createEmptySpecs();

  const cleanField = (val, type = "") => {
    if (val === undefined || val === null) return "--";
    let s = cleanText(String(val));
    if (!s || s === "--" || /^null|undefined|n\/a$/i.test(s)) return "--";
    if (type === "difficulty") {
      s = s.replace(/\s+sobre\s+10/i, "/10").replace(/\s*\/\s*10/, "/10");
      if (/^\d+(?:[.,]\d+)?$/.test(s)) s = `${s}/10`;
    } else if (type === "hours") {
      s = s.replace(/\s*(?:horas?|hours?|hrs?)\b/gi, "h");
      if (/^\d+(?:\s*[-–]\s*\d+)?$/.test(s)) s = `${s}h`;
    } else if (type === "bool") {
      if (/^(?:s[íi]|yes|true)$/i.test(s)) return "SI";
      if (/^(?:no|false|ninguno|none|no\s+hay\s+trucos)$/i.test(s)) return "NO";
    } else if (type === "count") {
      if (/^(?:ninguno|none|no|0)$/i.test(s)) return "0";
    }
    return s;
  };

  specs.hours = cleanField(rawSpecs.hours, "hours");
  specs.difficulty = cleanField(rawSpecs.difficulty, "difficulty");
  specs.minPlaythroughs = cleanField(rawSpecs.minPlaythroughs);
  specs.onlineTrophies = cleanField(rawSpecs.onlineTrophies, "count");
  specs.missableTrophies = cleanField(rawSpecs.missableTrophies, "count");
  specs.difficultyAffects = cleanField(rawSpecs.difficultyAffects, "bool");
  specs.cheatsAffect = cleanField(rawSpecs.cheatsAffect, "bool");
  specs.requiresPsPlus = cleanField(rawSpecs.requiresPsPlus, "bool");

  if (specs.missableTrophies === "--" && trophies.length > 0) {
    specs.missableTrophies = String(trophies.filter((t) => t.tags?.includes("Perdible")).length);
  }
  if (specs.onlineTrophies === "--" && trophies.length > 0) {
    specs.onlineTrophies = String(trophies.filter((t) => t.tags?.includes("Online")).length);
  }
  if (specs.requiresPsPlus === "--") {
    if (specs.onlineTrophies === "0") specs.requiresPsPlus = "NO";
    else if (/^\d+$/.test(specs.onlineTrophies) && Number(specs.onlineTrophies) > 0) specs.requiresPsPlus = "SI";
  }
  if (specs.difficultyAffects === "--" && trophies.length > 0) {
    const hasDiff = trophies.some((t) =>
      /\b(?:dificultad|modo\s+dif[íi]cil|marcha\s+de\s+la\s+muerte|aplastante|pesadilla|extremo|superviviente)\b/i.test(
        `${t.name} ${t.requirement}`,
      ),
    );
    specs.difficultyAffects = hasDiff ? "SI" : "NO";
  }
  if (specs.cheatsAffect === "--" && trophies.length > 0) {
    specs.cheatsAffect = "NO";
  }
  if (specs.minPlaythroughs === "--" && trophies.length > 0) {
    const ngPlus = trophies.some((t) => /nueva\s+partida\s*\+|new\s+game\s*\+/i.test(`${t.name} ${t.requirement} ${t.howTo}`));
    specs.minPlaythroughs = ngPlus ? "2" : "1";
  }
  if (specs.hours === "--" && hltbData) {
    const est = hltbData.completionist || hltbData.main_extra || hltbData.main;
    if (typeof est === "number" && est > 0) specs.hours = `~${Math.round(est)}h`;
  }
  if (specs.difficulty === "--" && trophies.length > 0) {
    specs.difficulty = specs.difficultyAffects === "SI" ? "6/10" : "4/10";
  }

  return specs;
}

function tallyCounts(trophies = []) {
  const counts = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
  for (const t of trophies) {
    if (t.grade in counts) counts[t.grade] += 1;
  }
  return counts;
}

function finalizeTrophyArray(rawList = [], iconMap = new Map(), eliteHowToMap = new Map()) {
  const seen = new Set();
  const out = [];

  for (const raw of rawList) {
    const cleanName = cleanText(raw?.name || "")
      .replace(/^Trofeo\s+(?:de\s+)?(?:Platino|Oro|Plata|Bronce)\s*[:\-–]?\s*/i, "")
      .trim();
    if (!cleanName || cleanName.length < 2) continue;

    const key = trophyKey(cleanName);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const eliteEntry = eliteHowToMap.get(key);
    const matchedIcon = raw.iconUrl || eliteEntry?.iconUrl || iconMap.get(key) || null;

    const req = cleanText(raw.requirement || eliteEntry?.requirement || "");
    let howTo = cleanText(raw.howTo || "");
    if (eliteEntry?.howTo && eliteEntry.howTo.length > howTo.length) {
      howTo = eliteEntry.howTo;
    }
    if (howTo && normalize(howTo) === normalize(req)) howTo = "";

    const rawTags = Array.isArray(raw.tags) ? raw.tags : [];
    const ctx = `${cleanName} ${req} ${howTo} ${rawTags.join(" ")} ${(eliteEntry?.tags || []).join(" ")}`;
    const tags = [];
    if (
      rawTags.some((t) => /perdible|missable/i.test(t)) ||
      eliteEntry?.tags?.includes("Perdible") ||
      (/\bperdible\b/i.test(ctx) && !/\bno\s+es\s+perdible\b|\bimposible\s+de\s+perder\b/i.test(ctx))
    ) {
      tags.push("Perdible");
    }
    if (
      rawTags.some((t) => /online|multijugador/i.test(t)) ||
      (/\b(?:online|multijugador|cooperativo\s+en\s+l[íi]nea)\b/i.test(ctx) && !/\bsin\s+online\b/i.test(ctx))
    ) {
      tags.push("Online");
    }
    if (!tags.includes("Perdible") && (rawTags.some((t) => /historia|story/i.test(t)) || /\bhistoria\b/i.test(rawTags.join(" ")))) {
      tags.push("Historia");
    }

    out.push({
      id: `${key.replace(/\s+/g, "-").slice(0, 46)}-${out.length + 1}`,
      name: cleanName,
      grade: normalizeGrade(raw.grade || eliteEntry?.grade, out.length === 0 ? "platinum" : "bronze"),
      iconUrl: matchedIcon,
      requirement: req,
      howTo,
      detailUrl: eliteEntry?.detailUrl || raw.detailUrl || null,
      tags,
    });
  }

  const platIndices = out.map((t, i) => (t.grade === "platinum" ? i : -1)).filter((i) => i !== -1);
  if (platIndices.length > 1) {
    for (const idx of platIndices.slice(1)) out[idx].grade = "gold";
  }
  const firstPlat = out.findIndex((t) => t.grade === "platinum");
  if (firstPlat > 0) {
    const [p] = out.splice(firstPlat, 1);
    out.unshift(p);
  }

  return out;
}

async function fetchSteamSpanishAchievementIcons(gameTitle, steamAppIdHint = null) {
  const iconMap = new Map();
  try {
    let appId = steamAppIdHint;
    const cleanName = cleanGameNameForTrophyLookup(gameTitle);

    if (!appId && cleanName) {
      const searchUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
        cleanName,
      )}&l=spanish&cc=ES`;
      const raw = await fetchExternalResource(searchUrl, { timeoutMs: 4500, allowShort: true });
      const data = JSON.parse(raw);
      const targetNums = extractNumeralTokens(cleanName);
      const hit = (data?.items || []).find((it) => {
        const iNums = extractNumeralTokens(it?.name || "");
        return targetNums.length === iNums.length && targetNums.every((n) => iNums.includes(n));
      });
      if (hit?.id) appId = String(hit.id);
    }

    if (!appId) return iconMap;

    const achUrl = `https://steamcommunity.com/stats/${appId}/achievements/?l=spanish`;
    const html = await fetchExternalResource(achUrl, { timeoutMs: 5500, allowShort: false });
    const doc = parseHtml(repairMojibake(html));

    for (const row of doc.querySelectorAll(".achieveRow")) {
      const titleEl = row.querySelector("h3");
      const imgEl = row.querySelector(".achieveImgHolder img, img");
      const name = cleanText(titleEl?.textContent || "");
      const src = imgEl?.getAttribute("src") || "";
      if (name && src && /^https?:\/\//i.test(src)) {
        iconMap.set(trophyKey(name), src);
      }
    }
  } catch {
    // opcional
  }
  return iconMap;
}

async function fetchEliteguiasTrophiesForGame(game, cleanTitle) {
  const mapByKey = new Map();
  const list = [];
  let sourceUrl = null;

  const parseSingleEliteTrophyHtml = (html, pageUrl) => {
    const doc = parseHtml(repairMojibake(html));
    const root = doc.querySelector("#guias") || doc.body;
    if (!root) return;

    const rows = Array.from(root.querySelectorAll("tr, div.logro, div.trofeo, li"));
    for (const r of rows) {
      if (r.querySelectorAll("tr").length >= 2) continue;
      const b = r.querySelector("strong, b, a[href*='/logros/'], h3, h4");
      if (!b) continue;
      const tName = cleanText(b.textContent || "");
      if (!tName || tName.length < 2 || tName.length > 85) continue;
      if (/^(?:plataforma|desarrollador|distribuidor|lanzamiento|trofeos|logros)$/i.test(tName)) continue;

      const fullTxt = cleanText(r.textContent || "");
      const grade = /\bplatino\b/i.test(fullTxt)
        ? "platinum"
        : /\boro\b/i.test(fullTxt)
          ? "gold"
          : /\bplata\b/i.test(fullTxt)
            ? "silver"
            : /\bbronce\b/i.test(fullTxt)
              ? "bronze"
              : null;

      const img = r.querySelector("img[src]");
      let iconUrl = null;
      if (img) {
        try {
          const u = new URL(img.getAttribute("src"), pageUrl).href;
          if (!/portada|logo|banner/i.test(u)) iconUrl = u;
        } catch {
          iconUrl = null;
        }
      }

      const detailHref = r.querySelector("a[href]")?.getAttribute("href");
      let detailUrl = null;
      if (detailHref) {
        try {
          detailUrl = new URL(detailHref, pageUrl).href;
        } catch {
          detailUrl = null;
        }
      }

      const desc = cleanText(fullTxt.replace(tName, "").replace(/^[:\-–\s]+/, ""));
      if (!grade && !iconUrl && !/logros|trofeos/i.test(pageUrl)) continue;

      const entry = {
        name: tName,
        grade: grade || "bronze",
        iconUrl,
        requirement: desc.slice(0, 180),
        howTo: desc.length > 180 ? desc : "",
        detailUrl,
        tags: /\bperdible\b/i.test(fullTxt) ? ["Perdible"] : [],
      };
      const k = trophyKey(tName);
      if (k && !mapByKey.has(k)) {
        mapByKey.set(k, entry);
        list.push(entry);
      }
    }
  };

  try {
    const trophyGroups = (game?.sections || []).filter((g) => /\b(?:trofeos?|logros?)\b/i.test(g.group || ""));
    if (trophyGroups.length > 0) {
      const items = trophyGroups.flatMap((g) => g.items || []);
      if (items.length >= 5) {
        sourceUrl = items[0].url;
        for (const it of items) {
          const cleanItName = it.name.replace(/^Trofeo\s+/i, "").trim();
          if (/^(?:trofeos|logros|introducci[óo]n)$/i.test(cleanItName)) continue;
          const k = trophyKey(cleanItName);
          if (k && !mapByKey.has(k)) {
            const entry = {
              name: cleanItName,
              grade: "bronze",
              iconUrl: null,
              requirement: "",
              howTo: "",
              detailUrl: it.url,
              tags: [],
            };
            mapByKey.set(k, entry);
            list.push(entry);
          }
        }
      } else if (items.length >= 1) {
        sourceUrl = items[0].url;
        const html = await fetchText(items[0].url, { timeoutMs: 6500 });
        parseSingleEliteTrophyHtml(html, items[0].url);
      }
    }

    const slug = game?.slug || normalize(cleanTitle).replace(/\s+/g, "-");
    if (slug && list.length < 5) {
      const logrosUrl = `${ELITEGUIAS_BASE}/logros/${slug}.php`;
      try {
        const html = await fetchText(logrosUrl, { timeoutMs: 5500 });
        if (html && !/error 404|no se ha encontrado/i.test(html.slice(0, 2000))) {
          sourceUrl = logrosUrl;
          parseSingleEliteTrophyHtml(html, logrosUrl);
        }
      } catch {
        // continuar
      }
    }
  } catch {
    // opcional
  }

  return { list, mapByKey, sourceUrl };
}

export async function fetchTrofeosPsnGuide(
  rawTitle,
  platformText = "",
  englishTitle = "",
  isCatalogOnly = false,
  { hltbData = null, gameObj = null } = {},
) {
  const explicitPs = detectPlayStationPlatform(platformText);
  if (!explicitPs && !isCatalogOnly && !shouldCheckTrophiesForGame(gameObj)) return null;

  const cleanEsTitle = cleanGameNameForTrophyLookup(rawTitle);
  const cleanEnTitle = cleanGameNameForTrophyLookup(englishTitle || "");
  const lookupTitle = cleanEsTitle || cleanEnTitle;
  if (!lookupTitle) return null;

  const [eliteData, steamIcons] = await Promise.all([
    fetchEliteguiasTrophiesForGame(gameObj, lookupTitle),
    fetchSteamSpanishAchievementIcons(cleanEnTitle || lookupTitle, gameObj?.steamAppId || null),
  ]);

  const partialNames = eliteData.list.map((t) => t.name);

  if (hasGeminiApiKey()) {
    const aiRes = await fetchTrophiesViaGeminiAi(
      cleanEnTitle && cleanEnTitle.toLowerCase() !== lookupTitle.toLowerCase()
        ? `${lookupTitle} (${cleanEnTitle})`
        : lookupTitle,
      explicitPs || "PS5",
      partialNames,
    );

    if (aiRes && aiRes.trophies?.length >= 3) {
      const mergedTrophies = finalizeTrophyArray(aiRes.trophies, steamIcons, eliteData.mapByKey);
      const specs = normalizeSpecsObject(aiRes.specs, mergedTrophies, hltbData);
      const counts = tallyCounts(mergedTrophies);

      return {
        sourceId: "gemini_ai",
        sourceName: eliteData.list.length > 0 ? "Google AI + Eliteguías" : "Google AI Studio",
        sourceUrl: eliteData.sourceUrl || null,
        consoleBadge: explicitPs || aiRes.consoleBadge || "PS5",
        specs,
        counts,
        trophies: mergedTrophies,
        roadmap: [],
      };
    }
  }

  if (eliteData.list.length >= 4) {
    const mergedTrophies = finalizeTrophyArray(eliteData.list, steamIcons, eliteData.mapByKey);
    const specs = normalizeSpecsObject({}, mergedTrophies, hltbData);
    const counts = tallyCounts(mergedTrophies);

    return {
      sourceId: "eliteguias",
      sourceName: "Eliteguías",
      sourceUrl: eliteData.sourceUrl,
      consoleBadge: explicitPs || "PS5",
      specs,
      counts,
      trophies: mergedTrophies,
      roadmap: [],
    };
  }

  return null;
}

export async function fetchTrofeosPsnByCustomInput(
  customInput,
  platformText = "",
  { hltbData = null, gameObj = null } = {},
) {
  const input = (customInput || "").trim();
  if (!input) return null;
  const explicitPs = detectPlayStationPlatform(platformText) || "PS5";

  if (/^https?:\/\//i.test(input)) {
    const fakeGame = { ...(gameObj || {}), sections: [] };
    const html = await fetchExternalResource(input, { timeoutMs: 9000, allowShort: false });
    const doc = parseHtml(repairMojibake(html));
    const h1 = cleanText(doc.querySelector("h1")?.textContent || doc.title || gameObj?.title || "Trofeos");
    const eliteRes = await fetchEliteguiasTrophiesForGame(
      { ...fakeGame, sections: [{ group: "Trofeos", items: [{ index: 1, name: "Trofeos", url: input }] }] },
      h1,
    );
    if (eliteRes.list.length > 0) {
      const icons = await fetchSteamSpanishAchievementIcons(h1);
      const trophies = finalizeTrophyArray(eliteRes.list, icons, eliteRes.mapByKey);
      return {
        sourceId: "custom_url",
        sourceName: new URL(input).hostname.replace(/^www\./i, ""),
        sourceUrl: input,
        consoleBadge: explicitPs,
        specs: normalizeSpecsObject({}, trophies, hltbData),
        counts: tallyCounts(trophies),
        trophies,
        roadmap: [],
      };
    }
  }

  return fetchTrofeosPsnGuide(input, explicitPs, input, true, { hltbData, gameObj });
}

export async function fetchSingleTrophyHowTo(detailUrl, trophyName = "") {
  if (!detailUrl) return null;
  const html = await fetchText(detailUrl, { timeoutMs: 7500 });
  const doc = parseHtml(repairMojibake(html));
  const root = doc.querySelector("#guias, main, article") || doc.body;
  for (const el of root.querySelectorAll("script, style, nav, footer, header")) el.remove();

  const lines = [];
  const normName = normalize(trophyName);
  for (const node of root.querySelectorAll("p, li, blockquote")) {
    if (node.querySelector("p, li")) continue;
    const t = cleanText(node.textContent || "");
    if (!t || t.length < 5) continue;
    if (normalize(t) === normName) continue;
    if (!lines.includes(t)) lines.push(t);
  }
  return lines.slice(0, 14).join("\n\n") || null;
}
