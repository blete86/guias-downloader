/**
 * Motor Ágil de Trofeos PlayStation en Español + Enriquecedor en 2.º plano de Iconos Oficiales de PlayStation (v25):
 *  - Fase 1 (Instantánea/Rápida): Carga el listado completo de trofeos en español y las 8 filas de Datos del Platino,
 *    mostrando al instante las copas vectoriales PlayStation por defecto (Platino, Oro, Plata, Bronce).
 *  - Fase 2 (Segundo plano no bloqueante): Busca únicamente iconos auténticos de PlayStation (`i.psnprofiles.com`,
 *    `image.api.playstation.com`, `obj.prod.dl.playstation.net`, `psnobj.prod.dl.playstation.net`, `laps4.com/trofeos`,
 *    `truetrophies.com`, `exophase.com` o Eliteguías PlayStation) — NUNCA iconos de Steam — y conforme los obtiene
 *    actualiza los trofeos en vivo y los guarda en IndexedDB para que en próximas visitas aparezcan al instante.
 */
import { fetchExternalResource, fetchText, repairMojibake } from "./http";
import {
  buildFlexibleTitleAliases,
  fetchSingleTrophyHowToViaAi,
  fetchTrophiesProgressiveMultiAi,
  getManualAiOnlyMode,
  hasGeminiApiKey,
} from "./geminiAi";
import { ELITEGUIAS_BASE, parseHtml } from "./scrapers";
import { extractNumeralTokens, normalize, tokenizeGameTitle } from "./utils";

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

function isGenericGradeCupFilename(imgUrl = "") {
  const fileName = (imgUrl || "").toLowerCase().split("/").pop()?.split("?")[0] || "";
  return /^(?:icon[-_]?)?(?:platino|platinum|oro|gold|plata|silver|bronce|bronze)(?:[-_]?\d*|[-_]?trophy|[-_]?cup|[-_]?icon|[-_]?sm|[-_]?lg)?\.(?:png|gif|svg|webp|jpg)$/i.test(
    fileName,
  );
}

function finalizeTrophyArray(rawList = [], eliteHowToMap = new Map()) {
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
    const matchedIcon = raw.iconUrl || eliteEntry?.iconUrl || null;

    const req = cleanText(raw.requirement || eliteEntry?.requirement || "");
    let howTo = cleanText(raw.howTo || "");
    let howToSource = raw.howToSource || (howTo ? "guide" : null);
    if (eliteEntry?.howTo && eliteEntry.howTo.length > howTo.length) {
      howTo = eliteEntry.howTo;
      howToSource = "guide";
    }
    if (howTo && normalize(howTo) === normalize(req)) {
      howTo = "";
      howToSource = null;
    }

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
      enName: cleanText(raw?.enName || ""),
      grade: normalizeGrade(raw.grade || eliteEntry?.grade, out.length === 0 ? "platinum" : "bronze"),
      iconUrl: matchedIcon && !isGenericGradeCupFilename(matchedIcon) ? matchedIcon : null,
      requirement: req,
      howTo,
      howToSource: howTo ? howToSource : (eliteEntry?.detailUrl || raw.detailUrl ? "guide" : null),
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

// ------------------------------------------------ Extractor de Trofeos de Eliteguías (solo iconos si la ficha es de PlayStation, no Xbox/Steam)
async function fetchEliteguiasTrophiesForGame(game, cleanTitle) {
  const mapByKey = new Map();
  const list = [];
  let sourceUrl = null;

  const parseSingleEliteTrophyHtml = (html, pageUrl) => {
    const doc = parseHtml(repairMojibake(html));
    const root = doc.querySelector("#guias") || doc.body;
    if (!root) return;

    const pageTextSample = cleanText(root.textContent || "").slice(0, 1200);
    const isPlayStationTrophyPage = /\b(?:platino|trofeos?|ps4|ps5|playstation)\b/i.test(pageTextSample);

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

      let iconUrl = null;
      if (isPlayStationTrophyPage) {
        const img = r.querySelector("img[src]");
        if (img) {
          try {
            const u = new URL(img.getAttribute("src"), pageUrl).href;
            if (!/portada|logo|banner/i.test(u) && !isGenericGradeCupFilename(u)) iconUrl = u;
          } catch {
            iconUrl = null;
          }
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
        howToSource: desc.length > 180 ? "guide" : null,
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

function extractYearFromText(str = "") {
  const m = String(str).match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

const ROADMAP_OR_NAV_GARBAGE_TITLE_RE =
  /^(?:gu[íi]as?\s+platino|datos\s+del\s+platino|hoja\s+de\s+ruta|gu[íi]a\s+(?:de\s+)?trofeos|primera\s+partida|paso\s+\d+|fase\s+\d+|etapa\s+\d+|introducci[óo]n|consejos|limpieza\s+de\s+trofeos|coleccionables|preguntas\s+frecuentes|inicio|men[úu]|blog|noticias|platino|oro|plata|bronce|trophies|trofeos|leaderboard|forum|prices|dlc)$/i;

function isRoadmapOrNavSentence(title = "", req = "") {
  const t = cleanText(title);
  if (!t || t.length < 2 || t.length > 78) return true;
  if (ROADMAP_OR_NAV_GARBAGE_TITLE_RE.test(t)) return true;
  // Descartar etiquetas de menú o frases de hoja de ruta de TrofeosPSN que llevan ":" al final o hablan de los propios trofeos/trucos
  if (/:$/.test(t)) return true;
  if (
    /no\s+cuentan\s+para\s+el\s+platino|los\s+trucos\s+desactivan|medallas\s+de\s+oro\s+en\s+|gu[íi]as\s+ps\s*plus|m[áa]s\s+f[áa]ciles.*m[áa]s\s+dif[íi]ciles|en\s+construcci[óo]n|comprar\s+en\s+amazon/i.test(
      `${t} ${req}`,
    )
  ) {
    return true;
  }
  return false;
}

function parseOfficialSpanishWebTrophyDocument(rawPayload, pageUrl, targetVariants) {
  const text = repairMojibake(rawPayload || "");
  if (!text || text.length < 600) return null;
  if (/error 404|page not found|p[áa]gina no encontrada|404 not found/i.test(text.slice(0, 2200))) {
    return null;
  }

  const trophies = [];
  const seenKeys = new Set();
  const rawSpecs = {};

  // Extraer Datos del Platino reales de la cabecera de TrofeosPSN si están presentes
  const diffM = text.match(/(?:Dificultad(?:\s+del\s+Platino)?|platino)\s*[:\-–]?\s*(\d+(?:[.,]\d+)?\s*\/\s*10)/i);
  if (diffM) rawSpecs.difficulty = diffM[1].replace(/\s+/g, "");
  const hoursM = text.match(/(?:Horas\s+del\s+Platino|Duraci[óo]n|Tiempo\s+estimado|en\s+unas)\s*[:\-–]?\s*(\d+(?:\s*[-–]\s*\d+)?\s*(?:horas|h))/i);
  if (hoursM) rawSpecs.hours = hoursM[1].replace(/\s*horas?/i, "h").trim();
  const playM = text.match(/M[íi]nimo\s+de\s+partidas[^:\d]{0,20}[:\-–]?\s*(\d+)/i);
  if (playM) rawSpecs.minPlaythroughs = playM[1];
  const onlineM = text.match(/Trofeos\s+Online\s*[:\-–]?\s*(\d+|No|Ninguno)/i);
  if (onlineM) rawSpecs.onlineTrophies = /^\d+$/.test(onlineM[1]) ? onlineM[1] : "0";
  const missM = text.match(/Trofeos\s+Perdibles\s*[:\-–]?\s*(\d+|No|Ninguno)/i);
  if (missM) rawSpecs.missableTrophies = /^\d+$/.test(missM[1]) ? missM[1] : "0";
  if (/sin\s+online\s+ni\s+perdibles/i.test(text)) {
    rawSpecs.onlineTrophies = "0";
    rawSpecs.missableTrophies = "0";
    rawSpecs.requiresPsPlus = "NO";
  }
  if (/los\s+trucos\s+desactivan\s+los\s+trofeos/i.test(text)) {
    rawSpecs.cheatsAffect = "SI";
  }

  const pushValidTrophy = (entry) => {
    if (!entry?.name || isRoadmapOrNavSentence(entry.name, entry.requirement)) return;
    const k = trophyKey(entry.name);
    if (!k || seenKeys.has(k)) return;
    seenKeys.add(k);
    trophies.push(entry);
  };

  // Caso A: HTML directo (TrofeosPSN o Exophase)
  if (/<(?:html|body|article|main|ul|table)\b/i.test(text)) {
    const doc = parseHtml(text);
    const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
    if (heading && !titleMatchesGameLoosely(targetVariants, heading) && !titleMatchesGameLoosely(targetVariants, pageUrl.replace(/-/g, " "))) {
      return null;
    }

    // MUY IMPORTANTE: Eliminar header, nav, footer, aside y menús antes de buscar trofeos para jamás capturar "Guías Platino -> Últimas / Más Fáciles..."
    for (const junk of doc.querySelectorAll("header, nav, footer, aside, script, style, noscript, [class*='menu'], [class*='navbar'], [id*='menu'], [id*='nav']")) {
      junk.remove();
    }

    const basePath = (() => {
      try {
        return new URL(pageUrl).pathname.replace(/\/+$/, "");
      } catch {
        return "";
      }
    })();

    // Estrategia A1 (Específica para TrofeosPSN /guia-platino/<game-slug>/):
    // En TrofeosPSN cada trofeo real tiene su sub-enlace `/guia-platino/<game-slug>/<trophy-slug>/` o bloque con insignia Platino/Oro/Plata/Bronce + icono!
    if (/trofeospsn\.com/i.test(pageUrl) && basePath) {
      const subLinks = Array.from(doc.querySelectorAll(`a[href*='${basePath}/']`));
      for (const a of subLinks) {
        let fullHref = "";
        try {
          fullHref = new URL(a.getAttribute("href") || "", pageUrl).href;
        } catch {
          continue;
        }
        const subPath = new URL(fullHref).pathname.replace(/\/+$/, "");
        // Debe ser exactamente un hijo directo `/guia-platino/<juego>/<trofeo>`
        if (subPath === basePath || !subPath.startsWith(`${basePath}/`)) continue;
        const relSegs = subPath.slice(basePath.length + 1).split("/").filter(Boolean);
        if (relSegs.length !== 1) continue;

        // Encontrar la tarjeta contenedora individual de ese trofeo (sin abarcar varios trofeos distintos)
        let card = a;
        let cur = a.parentElement;
        let steps = 0;
        while (cur && cur !== doc.body && steps < 5) {
          const distinctHrefs = new Set(
            Array.from(cur.querySelectorAll(`a[href*='${basePath}/']`))
              .map((el) => el.getAttribute("href") || "")
              .filter((h) => h && !h.endsWith(`${basePath}/`)),
          );
          if (distinctHrefs.size > 1) break;
          card = cur;
          cur = cur.parentElement;
          steps += 1;
        }

        const titleNode = card.querySelector("h2, h3, h4, strong") || a;
        const tName = cleanText(titleNode.textContent || "");
        if (!tName || isRoadmapOrNavSentence(tName)) continue;

        let iconUrl = null;
        for (const img of card.querySelectorAll("img")) {
          const src =
            img.getAttribute("data-src") ||
            img.getAttribute("data-lazy-src") ||
            (img.getAttribute("srcset") || "").split(",")[0]?.trim().split(/\s+/)[0] ||
            img.getAttribute("src") ||
            "";
          if (!src || src.startsWith("data:")) continue;
          try {
            const full = new URL(src.startsWith("//") ? `https:${src}` : src, pageUrl).href;
            if (isAuthenticPlayStationTrophyIcon(full)) {
              iconUrl = full;
              break;
            }
          } catch {
            // ignore
          }
        }

        const cardTxt = cleanText(card.textContent || "");
        const gradeMatch = cardTxt.match(/\b(Platino|Oro|Plata|Bronce)\b/i);
        const grade = gradeMatch ? normalizeGrade(gradeMatch[1], "bronze") : trophies.length === 0 ? "platinum" : "bronze";

        // Limpiar porcentaje de rareza ("57.1 %") y extraer requisito oficial + explicación si aparece en la tarjeta
        const paragraphs = Array.from(card.querySelectorAll("p, div"))
          .filter((el) => !el.querySelector("p, div, h2, h3, h4"))
          .map((el) => cleanText(el.textContent || ""))
          .filter(
            (t) =>
              t &&
              t !== tName &&
              !/^(?:Platino|Oro|Plata|Bronce)$/i.test(t) &&
              !/^\d+(?:[.,]\d+)?\s*%?$/.test(t),
          );

        const req = paragraphs[0] || "";
        const howTo = paragraphs.slice(1).join(" ").trim();

        pushValidTrophy({
          name: tName,
          grade,
          iconUrl,
          requirement: req.slice(0, 240),
          howTo: howTo.length > 10 ? howTo : "",
          howToSource: howTo.length > 10 ? "guide" : null,
          detailUrl: fullHref,
          tags:
            /\bperdible\b/i.test(cardTxt) && !/imposible\s+de\s+perder|sin\s+perdibles|no\s+es\s+perdible/i.test(cardTxt)
              ? ["Perdible"]
              : /imposible\s+de\s+perder|historia/i.test(cardTxt)
                ? ["Historia"]
                : [],
        });
      }
    }

    // Estrategia A2 (Exophase HTML directo: `li.award` — nunca usar `li` o `strong` genéricos de artículos!)
    if (trophies.length < 8) {
      for (const node of doc.querySelectorAll("li.award, tr[class*='trophy'], div[class*='trophy-item'], div[class*='trofeo-item']")) {
        // Cortar si llegamos a un bloque DLC (Exophase agrupa DLCs separados; queremos solo el juego base con el Platino)
        const prevHeader = node.closest("ul, table")?.previousElementSibling;
        if (prevHeader && /\bDLC\b|\[/i.test(prevHeader.textContent || "") && trophies.length >= 10) {
          continue;
        }

        const titleEl = node.querySelector(".award-title a, .award-title, a.title, h3, h4");
        if (!titleEl) continue;
        const tName = cleanText(titleEl.textContent || "");
        if (!tName) continue;

        let iconUrl = null;
        for (const img of node.querySelectorAll("img")) {
          const src =
            img.getAttribute("data-src") ||
            img.getAttribute("data-lazy-src") ||
            (img.getAttribute("srcset") || "").split(",")[0]?.trim().split(/\s+/)[0] ||
            img.getAttribute("src") ||
            "";
          if (!src || src.startsWith("data:")) continue;
          try {
            const full = new URL(src.startsWith("//") ? `https:${src}` : src, pageUrl).href;
            if (isAuthenticPlayStationTrophyIcon(full)) {
              iconUrl = full;
              break;
            }
          } catch {
            // ignore
          }
        }

        const clsBlob = `${node.className || ""} ${Array.from(node.querySelectorAll("span, i, div"))
          .map((el) => el.className || "")
          .join(" ")}`;
        const grade = /exo-platinum|platinum|platino/i.test(clsBlob)
          ? "platinum"
          : /exo-gold|gold|\boro\b/i.test(clsBlob)
            ? "gold"
            : /exo-silver|silver|\bplata\b/i.test(clsBlob)
              ? "silver"
              : "bronze";

        const descEl = node.querySelector(".award-description, p");
        const req = cleanText(descEl?.textContent || "");

        pushValidTrophy({
          name: tName,
          grade,
          iconUrl,
          requirement: req,
          howTo: "",
          detailUrl: null,
          tags: [],
        });
      }
    }
  }

  // Caso B: Markdown limpio devuelto por Jina Reader (Exophase ES / PSNProfiles ES)
  if (trophies.length < 8) {
    const titleLine = (text.match(/^Title:\s*(.+)$/im)?.[1] || "").trim();
    if (titleLine && !titleMatchesGameLoosely(targetVariants, titleLine) && !titleMatchesGameLoosely(targetVariants, pageUrl.replace(/-/g, " "))) {
      return Object.keys(rawSpecs).length > 0 ? { trophies: [], specs: rawSpecs, sourceUrl: pageUrl } : null;
    }

    const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < rawLines.length; i += 1) {
      // Detener antes de expansiones / DLCs en Exophase (ej. "ASTRO BOT [STELLAR SPEEDWAY] Trophies")
      if (trophies.length >= 12 && /\[.+\]\s*(?:Trophies|Trofeos)|DLC\s+Pack/i.test(rawLines[i])) {
        break;
      }

      const imgMatch = rawLines[i].match(
        /!\[([^\]]*)\]\((https?:\/\/[^)\s]+(?:exophase\.com|psnprofiles\.com|playstation\.net|playstation\.com|trofeospsn\.com|truetrophies\.com)[^)\s]*)\)/i,
      );
      if (!imgMatch) continue;
      const iconUrl = imgMatch[2];
      if (!isAuthenticPlayStationTrophyIcon(iconUrl)) continue;

      let tName = "";
      let req = "";
      let grade = null;

      for (let j = i; j <= Math.min(rawLines.length - 1, i + 5); j += 1) {
        const cleanedLine = rawLines[j]
          .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/^[*#\->|\s]+|[*_]+$/g, "")
          .replace(/\*\*/g, "")
          .trim();
        if (!cleanedLine || /^\d+(?:[.,]\d+)?\s*%?$/.test(cleanedLine)) continue;
        if (/^(?:platino|platinum|oro|gold|plata|silver|bronce|bronze)$/i.test(cleanedLine)) {
          grade = normalizeGrade(cleanedLine, grade || "bronze");
          continue;
        }
        if (!tName) {
          tName = cleanedLine;
        } else if (!req && cleanedLine !== tName) {
          req = cleanedLine;
          break;
        }
      }

      if (!tName || isRoadmapOrNavSentence(tName, req)) continue;

      pushValidTrophy({
        name: tName,
        grade: grade || (trophies.length === 0 ? "platinum" : "bronze"),
        iconUrl,
        requirement: req,
        howTo: "",
        detailUrl: null,
        tags: [],
      });
    }
  }

  // REGLA DE SEGURIDAD ESTRICTA: Un juego real de PlayStation con Platino tiene como mínimo 10-12 trofeos.
  // Si una web solo devolvió 2 o 4 bloques (ej. guía en construcción o solo hoja de ruta), NO aceptarla como lista de trofeos
  // (aunque sí devolvemos sus specs del Platino si las tenía para enriquecer a la IA / Exophase).
  if (trophies.length < 10) {
    return Object.keys(rawSpecs).length > 0 ? { trophies: [], specs: rawSpecs, sourceUrl: pageUrl } : null;
  }

  return { trophies, specs: rawSpecs, sourceUrl: pageUrl };
}

async function fetchOfficialPsnSpanishWebSpine(titleVariants = []) {
  const slugs = buildFlexibleSlugs(titleVariants).slice(0, 3);
  if (!slugs.length) return null;

  const candidates = [];
  for (const s of slugs) {
    // Priorizar Exophase ES (sincronización directa con los servidores oficiales de Sony PSN España: nombres + iconos PNG 100% reales)
    // y TrofeosPSN (que además aporta Datos del Platino y explicaciones en español)
    candidates.push(
      { url: `https://www.exophase.com/game/${s}-psn/trophies/es/`, jina: true },
      { url: `https://www.exophase.com/game/${s}-ps5/trophies/es/`, jina: true },
      { url: `https://www.exophase.com/game/${s}-ps4/trophies/es/`, jina: true },
      { url: `https://trofeospsn.com/guia-platino/${s}/`, jina: false },
    );
  }

  const settled = await Promise.allSettled(
    candidates.slice(0, 6).map(async (c) => {
      const targetUrl = c.jina ? `https://r.jina.ai/${c.url}` : c.url;
      const raw = await fetchExternalResource(targetUrl, {
        timeoutMs: 8000,
        allowShort: false,
        preferJinaReader: c.jina,
      });
      const parsed = parseOfficialSpanishWebTrophyDocument(raw, c.url, titleVariants);
      if (!parsed) throw new Error("sin datos");
      return parsed;
    }),
  );

  let bestTrophiesDoc = null;
  let combinedSpecs = {};

  for (const s of settled) {
    if (s.status === "fulfilled" && s.value) {
      if (s.value.specs && Object.keys(s.value.specs).length > 0) {
        combinedSpecs = { ...s.value.specs, ...combinedSpecs };
      }
      if (s.value.trophies?.length >= 10) {
        // Preferir la lista que tenga más iconos reales de PSN y trofeos completos del juego base
        const curScore = s.value.trophies.length + s.value.trophies.filter((t) => Boolean(t.iconUrl)).length;
        const bestScore = bestTrophiesDoc
          ? bestTrophiesDoc.trophies.length + bestTrophiesDoc.trophies.filter((t) => Boolean(t.iconUrl)).length
          : 0;
        if (curScore > bestScore) {
          bestTrophiesDoc = s.value;
        }
      }
    }
  }

  if (bestTrophiesDoc) {
    return {
      ...bestTrophiesDoc,
      specs: { ...combinedSpecs, ...(bestTrophiesDoc.specs || {}) },
    };
  }

  return Object.keys(combinedSpecs).length > 0 ? { trophies: [], specs: combinedSpecs, sourceUrl: null } : null;
}

async function fetchVerifiedEnglishGuideSnippets(titleVariants = []) {
  const slugs = buildFlexibleSlugs(titleVariants).slice(0, 2);
  for (const s of slugs) {
    const ppyxUrl = `https://www.powerpyx.com/${s}-trophy-guide-roadmap/`;
    try {
      const md = await fetchExternalResource(`https://r.jina.ai/${ppyxUrl}`, {
        timeoutMs: 7500,
        allowShort: false,
        preferJinaReader: true,
      });
      if (md && md.length > 1200 && !/error 404|page not found/i.test(md.slice(0, 1800))) {
        return md.slice(0, 14000);
      }
    } catch {
      // continuar
    }
  }
  return "";
}

export async function fetchTrofeosPsnGuide(
  rawTitle,
  platformText = "",
  englishTitle = "",
  isCatalogOnly = false,
  {
    hltbData = null,
    gameObj = null,
    existingData = null,
    onPartialData = null,
    allowAi = !getManualAiOnlyMode(),
  } = {},
) {
  const explicitPs = detectPlayStationPlatform(platformText);
  if (!explicitPs && !isCatalogOnly && !shouldCheckTrophiesForGame(gameObj)) return null;

  const cleanEsTitle = cleanGameNameForTrophyLookup(rawTitle);
  const cleanEnTitle = cleanGameNameForTrophyLookup(englishTitle || "");
  const lookupTitle = cleanEsTitle || cleanEnTitle;
  if (!lookupTitle) return null;

  const titleVariants = Array.from(new Set([cleanEnTitle, cleanEsTitle, rawTitle].filter(Boolean)));
  const releaseYear = extractYearFromText(gameObj?.release || rawTitle || "");
  const canUseAi = Boolean(allowAi && hasGeminiApiKey());

  const [eliteData, officialWebSpine] = await Promise.all([
    fetchEliteguiasTrophiesForGame(gameObj, lookupTitle),
    existingData?.trophies?.length ? Promise.resolve(null) : fetchOfficialPsnSpanishWebSpine(titleVariants),
  ]);

  const existingMapByKey = new Map(eliteData.mapByKey);
  if (officialWebSpine?.trophies?.length) {
    for (const wt of officialWebSpine.trophies) {
      const k = trophyKey(wt.name);
      if (k) existingMapByKey.set(k, { ...(existingMapByKey.get(k) || {}), ...wt });
    }
  }
  for (const prevT of existingData?.trophies || []) {
    const k = trophyKey(prevT?.name || "");
    if (k) existingMapByKey.set(k, prevT);
  }

  if (officialWebSpine?.trophies?.length >= 10 && !existingData?.trophies?.length) {
    const spineFinal = finalizeTrophyArray(officialWebSpine.trophies, existingMapByKey);
    const spineSpecs = normalizeSpecsObject(officialWebSpine.specs || {}, spineFinal, hltbData);
    const allHaveGuideHowTo = spineFinal.every((t) => Boolean(t.howTo || t.detailUrl));

    const spineResult = {
      sourceId: "psn_official_es",
      psnEnglishTitle: cleanEnTitle || lookupTitle,
      sourceUrl: eliteData.sourceUrl || officialWebSpine.sourceUrl || null,
      consoleBadge: explicitPs || "PS5",
      expectedTotalTrophies: spineFinal.length,
      partialLoading: canUseAi && !allHaveGuideHowTo,
      specs: spineSpecs,
      counts: tallyCounts(spineFinal),
      trophies: spineFinal,
      iconsResolved: spineFinal.every((t) => Boolean(t.iconUrl)),
      roadmap: [],
    };
    onPartialData?.(spineResult);

    if (canUseAi && !allHaveGuideHowTo) {
      try {
        const verifiedSnippets = await fetchVerifiedEnglishGuideSnippets(titleVariants);
        const officialNames = spineFinal.map((t) => t.name);
        const aiEnrich = await fetchTrophiesProgressiveMultiAi(lookupTitle, {
          gameKey: gameObj?.url || lookupTitle.toLowerCase(),
          platformHint: explicitPs || "PS5",
          releaseYearHint: releaseYear,
          existingPartialNames: officialNames,
          verifiedGuideSnippets: verifiedSnippets,
        });

        if (aiEnrich?.trophies?.length) {
          const aiByKey = new Map();
          for (const at of aiEnrich.trophies) {
            const ak = trophyKey(at?.name || "");
            if (ak) aiByKey.set(ak, at);
          }

          const enrichedOfficial = spineFinal.map((ot) => {
            const matchAi = aiByKey.get(trophyKey(ot.name));
            if (!matchAi) return ot;
            const keepGuideHowTo = Boolean(ot.howTo);
            const nextHowTo = keepGuideHowTo ? ot.howTo : cleanText(matchAi.howTo || "");
            return {
              ...ot,
              grade: ot.grade !== "bronze" ? ot.grade : normalizeGrade(matchAi.grade, ot.grade),
              howTo: nextHowTo,
              howToSource: keepGuideHowTo
                ? "guide"
                : nextHowTo
                  ? (verifiedSnippets ? "guide" : "ai")
                  : ot.howToSource || null,
              tags: Array.from(new Set([...(ot.tags || []), ...(Array.isArray(matchAi.tags) ? matchAi.tags : [])])),
            };
          });

          const mergedSpecs = normalizeSpecsObject(
            {
              ...(aiEnrich.specs || {}),
              ...Object.fromEntries(Object.entries(officialWebSpine.specs || {}).filter(([, v]) => v && v !== "--")),
            },
            enrichedOfficial,
            hltbData,
          );

          return {
            ...spineResult,
            partialLoading: false,
            specs: mergedSpecs,
            counts: tallyCounts(enrichedOfficial),
            trophies: finalizeTrophyArray(enrichedOfficial, existingMapByKey),
          };
        }
      } catch {
        // Conservar lista oficial de Sony PSN España sin inventar nada
      }
    }

    return { ...spineResult, partialLoading: false };
  }

  const partialNames = eliteData.list.map((t) => t.name);

  const buildFormattedResult = (aiPayload, isPartial = false) => {
    const mergedTrophies = finalizeTrophyArray(aiPayload.trophies || [], existingMapByKey);
    const specs = normalizeSpecsObject(
      { ...(officialWebSpine?.specs || {}), ...(aiPayload.specs || {}) },
      mergedTrophies,
      hltbData,
    );
    const counts = tallyCounts(mergedTrophies);
    return {
      sourceId: "psn_verified",
      psnEnglishTitle: aiPayload.psnEnglishTitle || cleanEnTitle || lookupTitle,
      sourceUrl: eliteData.sourceUrl || null,
      consoleBadge: explicitPs || aiPayload.consoleBadge || "PS5",
      expectedTotalTrophies: aiPayload.expectedTotalTrophies || mergedTrophies.length,
      partialLoading: isPartial,
      specs,
      counts,
      trophies: mergedTrophies,
      iconsResolved: mergedTrophies.length > 0 && mergedTrophies.every((t) => Boolean(t.iconUrl)),
      roadmap: [],
    };
  };

  if (canUseAi) {
    const verifiedSnippets = await fetchVerifiedEnglishGuideSnippets(titleVariants);
    const aiRes = await fetchTrophiesProgressiveMultiAi(
      cleanEnTitle && cleanEnTitle.toLowerCase() !== lookupTitle.toLowerCase()
        ? `${lookupTitle} (${cleanEnTitle})`
        : lookupTitle,
      {
        gameKey: gameObj?.url || lookupTitle.toLowerCase(),
        platformHint: explicitPs || "PS5",
        releaseYearHint: releaseYear,
        existingPartialNames: partialNames,
        verifiedGuideSnippets: verifiedSnippets,
        existingData,
        onBatchProgress: (partialAi) => {
          if (onPartialData && partialAi?.trophies?.length) {
            onPartialData(buildFormattedResult(partialAi, Boolean(partialAi.partialLoading)));
          }
        },
      },
    );

    if (aiRes && aiRes.trophies?.length >= 3) {
      return buildFormattedResult(aiRes, false);
    }
  }

  if (eliteData.list.length >= 4) {
    const trophies = finalizeTrophyArray(eliteData.list, eliteData.mapByKey);
    return {
      sourceId: "eliteguias",
      psnEnglishTitle: cleanEnTitle || lookupTitle,
      sourceUrl: eliteData.sourceUrl,
      consoleBadge: explicitPs || "PS5",
      specs: normalizeSpecsObject(officialWebSpine?.specs || {}, trophies, hltbData),
      counts: tallyCounts(trophies),
      trophies,
      iconsResolved: trophies.every((t) => Boolean(t.iconUrl)),
      roadmap: [],
    };
  }

  return null;
}

export async function resolveSingleTrophyHowToOnDemand(game, trophy) {
  if (!game || !trophy?.name) return null;
  const titleVariants = Array.from(
    new Set([game.english_title, cleanGameNameForTrophyLookup(game.title || ""), game.title].filter(Boolean)),
  );
  const releaseYear = extractYearFromText(game.release || game.title || "");

  if (trophy.detailUrl) {
    try {
      const guideTxt = await fetchSingleTrophyHowTo(trophy.detailUrl, trophy.name);
      if (guideTxt) return { howTo: guideTxt, howToSource: "guide" };
    } catch {
      // continuar
    }
  }

  const enSnippets = await fetchVerifiedEnglishGuideSnippets(titleVariants);
  let relevantExcerpt = "";
  if (enSnippets) {
    const searchName = (trophy.enName || trophy.name || "").trim();
    const pos = enSnippets.toLowerCase().indexOf(searchName.toLowerCase());
    relevantExcerpt = pos !== -1 ? enSnippets.slice(Math.max(0, pos - 120), pos + 1400) : "";
  }

  return fetchSingleTrophyHowToViaAi(
    titleVariants[0] || game.title,
    trophy.name,
    trophy.requirement || "",
    {
      releaseYear,
      englishGuideExcerpt: relevantExcerpt,
    },
  );
}

export async function fetchTrofeosPsnByCustomInput(
  customInput,
  platformText = "",
  { hltbData = null, gameObj = null, existingData = null, onPartialData = null } = {},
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
      const trophies = finalizeTrophyArray(eliteRes.list, eliteRes.mapByKey);
      return {
        sourceId: "custom_url",
        psnEnglishTitle: h1,
        sourceUrl: input,
        consoleBadge: explicitPs,
        specs: normalizeSpecsObject({}, trophies, hltbData),
        counts: tallyCounts(trophies),
        trophies,
        iconsResolved: trophies.every((t) => Boolean(t.iconUrl)),
        roadmap: [],
      };
    }
  }

  return fetchTrofeosPsnGuide(input, explicitPs, input, true, { hltbData, gameObj, existingData, onPartialData });
}

// ============================================================================
// ENRIQUECEDOR EN 2.º PLANO DE ICONOS REALES DE PLAYSTATION (CERO STEAM / CERO BLOQUEO)
// ============================================================================

const AUTHENTIC_PS_ICON_HOST_RE =
  /(?:psnprofiles\.com|playstation\.com|playstation\.net|truetrophies\.com|exophase\.com|laps4\.com|trofeospsn\.com|powerpyx\.com)/i;

function isAuthenticPlayStationTrophyIcon(url = "") {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (/steamstatic\.com|steamcommunity\.com|xboxlive\.com|trueachievements\.com/i.test(url)) return false;
  if (isGenericGradeCupFilename(url)) return false;
  if (/avatar|banner|logo|cover|header|smilies|flag|pegi|esrb|favicon|apple-touch-icon|cropped-|site-icon/i.test(url)) return false;
  return AUTHENTIC_PS_ICON_HOST_RE.test(url) || /\/trophy\/|\/trophies\/|\/trofeos\//i.test(url);
}

function buildFlexibleSlugs(titleVariants = []) {
  const slugs = new Set();
  for (const variant of titleVariants) {
    for (const alias of buildFlexibleTitleAliases(variant)) {
      const s = alias
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/['’`.]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (s.length >= 2) slugs.add(s);

      const sNoAnd = s.replace(/-and-/g, "-");
      if (sNoAnd.length >= 2) slugs.add(sNoAnd);
    }
  }
  return Array.from(slugs).slice(0, 5);
}

function titleMatchesGameLoosely(targetVariants, candidateHeading) {
  const candNums = extractNumeralTokens(candidateHeading);
  for (const tv of targetVariants) {
    const tNums = extractNumeralTokens(tv);
    if (tNums.length !== candNums.length || !tNums.every((n) => candNums.includes(n))) continue;
    const baseToks = tokenizeGameTitle(tv, { dropConnectors: true }).filter((t) => !/^\d+$/.test(t));
    const candToks = tokenizeGameTitle(candidateHeading, { dropConnectors: true });
    if (!baseToks.length) continue;
    const hits = baseToks.filter((bt) =>
      candToks.some((ct) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
    );
    if (hits.length >= Math.ceil(baseToks.length * 0.7)) return true;
  }
  return false;
}

function extractNameAndPsIconPairsFromHtml(rawHtml, pageUrl) {
  const pairs = [];
  const cleanHtml = repairMojibake(rawHtml || "");
  const doc = parseHtml(cleanHtml);

  // Recorrer filas de trofeos (PSNProfiles tr, TrueTrophies, LaPS4, PowerPyx, Exophase)
  for (const img of doc.querySelectorAll("img")) {
    const rawSrc =
      img.getAttribute("data-src") ||
      img.getAttribute("data-lazy-src") ||
      (img.getAttribute("srcset") || "").split(",")[0]?.trim().split(/\s+/)[0] ||
      img.getAttribute("src") ||
      "";
    if (!rawSrc || rawSrc.startsWith("data:")) continue;

    let fullIcon = "";
    try {
      fullIcon = new URL(rawSrc.startsWith("//") ? `https:${rawSrc}` : rawSrc, pageUrl).href;
    } catch {
      continue;
    }
    const w = parseInt(img.getAttribute("width") || "0", 10);
    const h = parseInt(img.getAttribute("height") || "0", 10);
    if ((w > 0 && w <= 24) || (h > 0 && h <= 24)) continue;
    if (w > 280 && h > 0 && w > h * 1.35) continue;
    if (!isAuthenticPlayStationTrophyIcon(fullIcon)) continue;

    // Buscar el contenedor individual de este trofeo
    let card = img.closest("tr, li.award, [class*='trophy'], [class*='trofeo'], li");
    if (!card) {
      let cur = img.parentElement;
      let steps = 0;
      while (cur && cur !== doc.body && steps < 4) {
        if (cur.querySelectorAll("img").length > 2) break;
        card = cur;
        cur = cur.parentElement;
        steps += 1;
      }
    }
    if (!card) continue;

    const titleEl = card.querySelector("a.title, .award-title, h3, h4, strong, b, a[href*='/trophy/'], a[href*='trofeo']");
    const rawName = cleanText(titleEl?.textContent || img.getAttribute("alt") || "");
    if (!rawName || rawName.length < 2 || rawName.length > 90) continue;
    if (/^(?:bronce|plata|oro|platino|bronze|silver|gold|platinum)$/i.test(rawName)) continue;

    pairs.push({ name: rawName, key: trophyKey(rawName), iconUrl: fullIcon });
  }

  if (pairs.length < 4) {
    const parsedDoc = parseOfficialSpanishWebTrophyDocument(cleanHtml, pageUrl, [pageUrl]);
    if (parsedDoc?.trophies?.length) {
      for (const pt of parsedDoc.trophies) {
        if (pt.iconUrl) pairs.push({ name: pt.name, key: trophyKey(pt.name), iconUrl: pt.iconUrl });
      }
    }
  }

  if (pairs.length < 4) {
    const mdMatches = [
      ...cleanHtml.matchAll(
        /!\[([^\]]*)\]\((https?:\/\/[^)\s]+(?:psnprofiles\.com\/games\/[^)\s]+\/trophies\/|playstation\.net\/[^)\s]+|playstation\.com\/[^)\s]+|truetrophies\.com\/[^)\s]+|exophase\.com\/[^)\s]+))\)/gi,
      ),
    ];
    for (const m of mdMatches) {
      const altName = cleanText(m[1] || "");
      const iconUrl = m[2];
      if (!isAuthenticPlayStationTrophyIcon(iconUrl)) continue;
      pairs.push({ name: altName, key: trophyKey(altName), iconUrl });
    }
  }

  return pairs;
}

/**
 * Resuelve en segundo plano los iconos reales de PlayStation (PS5/PS4) para un bloque de trofeos ya cargado.
 * Prueba páginas reales de trofeos PlayStation (LaPS4 /trofeos/, PSNProfiles ?lang=es / vía Jina Reader, PowerPyx y Bing Images PSN)
 * con emparejamiento flexible por nombre en español, nombre en inglés (`enName`) y orden canónico del listado PSN.
 */
const BILINGUAL_TROPHY_SYNONYMS = {
  king: ["rey"],
  queen: ["reina"],
  master: ["maestro", "maestra", "amo"],
  legend: ["leyenda"],
  hero: ["heroe"],
  god: ["dios"],
  hunter: ["cazador", "cazadora"],
  slayer: ["asesino", "matador", "exterminador"],
  killer: ["asesino"],
  warrior: ["guerrero", "guerrera"],
  knight: ["caballero"],
  shadow: ["sombra", "sombras"],
  light: ["luz"],
  dark: ["oscuro", "oscuridad", "tinieblas"],
  fire: ["fuego", "llamas"],
  ice: ["hielo", "frio"],
  blood: ["sangre"],
  gold: ["oro", "dorado"],
  silver: ["plata", "plateado"],
  first: ["primero", "primer", "primera"],
  last: ["ultimo", "ultima", "final"],
  all: ["todo", "todos", "todas"],
  collect: ["colecciona", "reune", "consigue", "recoge"],
  collector: ["coleccionista"],
  complete: ["completa", "completado", "termina"],
  defeat: ["derrota", "vence"],
  win: ["gana", "victoria"],
  escape: ["escapa", "fuga", "huida"],
  secret: ["secreto", "secreta", "oculto"],
  hidden: ["oculto", "oculta", "escondido"],
  time: ["tiempo", "reloj"],
  speed: ["velocidad", "rapido"],
  death: ["muerte", "mortal"],
  life: ["vida"],
  world: ["mundo"],
  home: ["casa", "hogar"],
  welcome: ["bienvenido", "bienvenida"],
  begin: ["comienzo", "inicio", "empieza"],
  end: ["fin", "final"],
  friend: ["amigo", "amigos"],
  boss: ["jefe"],
  sword: ["espada"],
  shield: ["escudo"],
  dragon: ["dragon"],
  wolf: ["lobo"],
  witcher: ["brujo"],
  bot: ["bot", "bots", "robot"],
  ship: ["nave", "barco"],
  memory: ["memoria", "recuerdo"],
  cover: ["cubierto", "cubierta"],
  cool: ["frio", "fria"],
  performance: ["rendimiento"],
};

function expandBilingualTokens(text = "") {
  const toks = tokenizeGameTitle(text, { dropConnectors: true });
  const out = new Set(toks);
  for (const [enW, esList] of Object.entries(BILINGUAL_TROPHY_SYNONYMS)) {
    if (out.has(enW)) {
      for (const esW of esList) out.add(esW);
    }
    if (esList.some((esW) => out.has(esW))) {
      out.add(enW);
    }
  }
  return Array.from(out);
}

function diceBigramSimilarity(a = "", b = "") {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigramsA = new Map();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const c = bigramsA.get(bg) || 0;
    if (c > 0) {
      bigramsA.set(bg, c - 1);
      inter += 1;
    }
  }
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

function scoreTrophyCandidateSimilarity(trophy, idx, totalLocal, cand, candIdx, totalCand, sameCountCanonical) {
  const esK = trophyKey(trophy.name || "");
  const enK = trophy.enName ? trophyKey(trophy.enName) : "";
  const reqK = trophyKey(trophy.requirement || "");
  const cK = cand.key || trophyKey(cand.name || "");
  const cReqK = trophyKey(cand.requirement || "");

  if (!cK) return { score: 0, reason: "" };

  if (esK && cK === esK) return { score: 1.0, reason: "Nombre exacto en español" };
  if (enK && cK === enK) return { score: 0.99, reason: "Nombre exacto en inglés" };

  let bestScore = 0;
  let reason = "Icono del catálogo PSN de este juego";

  if (trophy.grade === "platinum" && candIdx === 0) {
    bestScore = 0.96;
    reason = "Trofeo de Platino (#1 de la lista PSN)";
  }

  if (esK.length >= 4 && cK.length >= 4 && (cK.includes(esK) || esK.includes(cK))) {
    const ratio = Math.min(esK.length, cK.length) / Math.max(esK.length, cK.length);
    const s = 0.78 + ratio * 0.18;
    if (s > bestScore) {
      bestScore = s;
      reason = "Nombre muy similar";
    }
  }
  if (enK.length >= 4 && cK.length >= 4 && (cK.includes(enK) || enK.includes(cK))) {
    const ratio = Math.min(enK.length, cK.length) / Math.max(enK.length, cK.length);
    const s = 0.78 + ratio * 0.18;
    if (s > bestScore) {
      bestScore = s;
      reason = "Nombre en inglés muy similar";
    }
  }

  const diceEs = esK ? diceBigramSimilarity(esK, cK) : 0;
  const diceEn = enK ? diceBigramSimilarity(enK, cK) : 0;
  const maxDice = Math.max(diceEs, diceEn);
  if (maxDice >= 0.48 && maxDice * 0.92 > bestScore) {
    bestScore = maxDice * 0.92;
    reason = diceEn > diceEs ? "Semejanza con título en inglés" : "Semejanza de nombre";
  }

  const localTokens = expandBilingualTokens(`${trophy.name || ""} ${trophy.enName || ""}`);
  const candTokens = expandBilingualTokens(cand.name || "");
  if (localTokens.length > 0 && candTokens.length > 0) {
    const hits = candTokens.filter((ct) =>
      localTokens.some((lt) => lt === ct || (lt.length >= 4 && ct.length >= 4 && (lt.startsWith(ct) || ct.startsWith(lt)))),
    );
    if (hits.length > 0) {
      const tokScore = 0.45 + (hits.length / Math.max(1, Math.min(localTokens.length, candTokens.length))) * 0.42;
      if (tokScore > bestScore) {
        bestScore = tokScore;
        reason = "Palabras / traducción coincidente";
      }
    }
  }

  if (reqK.length >= 8 && cReqK.length >= 8) {
    const reqDice = diceBigramSimilarity(reqK, cReqK);
    if (reqDice >= 0.55) {
      const rqScore = Math.min(0.89, 0.42 + reqDice * 0.48);
      if (rqScore > bestScore) {
        bestScore = rqScore;
        reason = "Descripción de requisito coincidente";
      }
    }
  }

  if (sameCountCanonical && idx === candIdx) {
    if (bestScore < 0.72) {
      bestScore = 0.72;
      reason = `Misma posición oficial en la lista PSN (#${idx + 1})`;
    } else {
      bestScore = Math.min(0.95, bestScore + 0.08);
    }
  } else if (totalLocal > 5 && totalCand > 5) {
    const relDiff = Math.abs(idx / totalLocal - candIdx / totalCand);
    if (relDiff <= 0.06 && bestScore < 0.38) {
      bestScore = 0.38 - relDiff;
      reason = `Posición cercana en el listado PSN (#${candIdx + 1})`;
    }
  }

  return { score: Number(bestScore.toFixed(3)), reason };
}

export async function fetchAllCandidatePsnIconsPool(game, trophiesData) {
  const titleVariants = Array.from(
    new Set(
      [
        trophiesData?.psnEnglishTitle,
        game?.english_title,
        cleanGameNameForTrophyLookup(game?.title || ""),
        game?.title,
      ].filter(Boolean),
    ),
  );
  if (!titleVariants.length) return [];

  const slugs = buildFlexibleSlugs(titleVariants);
  const candidatePages = [];

  for (const s of slugs.slice(0, 3)) {
    candidatePages.push(
      `https://www.exophase.com/game/${s}-psn/trophies/es/`,
      `https://www.exophase.com/game/${s}-ps5/trophies/es/`,
      `https://www.exophase.com/game/${s}-ps4/trophies/es/`,
      `https://trofeospsn.com/guia-platino/${s}/`,
      `https://www.exophase.com/game/${s}-psn/trophies/`,
      `https://www.exophase.com/game/${s}-ps5/trophies/`,
      `https://www.laps4.com/trofeos/${s}-ps5/`,
      `https://www.laps4.com/trofeos/${s}-ps4/`,
    );
  }

  const primarySearchName = buildFlexibleTitleAliases(titleVariants[0])[0] || titleVariants[0];
  try {
    const yHtml = await fetchExternalResource(
      `https://es.search.yahoo.com/search?p=${encodeURIComponent(`"${primarySearchName}" site:psnprofiles.com/trophies`)}`,
      { timeoutMs: 5500, allowShort: false },
    );
    for (const m of yHtml.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
      try {
        const u = decodeURIComponent(m[1]).split("?")[0];
        if (/psnprofiles\.com\/trophies\//i.test(u)) {
          candidatePages.unshift(`${u}?lang=es`, u);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // continuar
  }

  let richestSourcePairs = [];
  const extraMergedByUrl = new Map();

  for (const pageUrl of Array.from(new Set(candidatePages)).slice(0, 7)) {
    try {
      const needsJina = /psnprofiles\.com|exophase\.com/i.test(pageUrl);
      let html = "";
      try {
        html = await fetchExternalResource(pageUrl, {
          timeoutMs: 7500,
          allowShort: false,
          preferJinaReader: needsJina,
        });
      } catch {
        if (!needsJina) continue;
        html = await fetchExternalResource(`https://r.jina.ai/${pageUrl}`, {
          timeoutMs: 8500,
          allowShort: false,
          preferJinaReader: true,
        });
      }

      if (!html || /error 404|not found|no encontrada/i.test(html.slice(0, 2200))) continue;
      const doc = parseHtml(repairMojibake(html));
      const heading = cleanText(doc.querySelector("h1, .page h3")?.textContent || doc.title || pageUrl);
      if (
        !titleMatchesGameLoosely(titleVariants, heading) &&
        !titleMatchesGameLoosely(titleVariants, pageUrl.replace(/-/g, " "))
      ) {
        continue;
      }

      const pairs = extractNameAndPsIconPairsFromHtml(html, pageUrl);
      if (pairs.length > richestSourcePairs.length) {
        richestSourcePairs = pairs;
      }
      for (const p of pairs) {
        if (p.iconUrl && !extraMergedByUrl.has(p.iconUrl)) {
          extraMergedByUrl.set(p.iconUrl, p);
        }
      }

      if (richestSourcePairs.length >= Math.max(10, (trophiesData?.trophies?.length || 12) * 0.85)) {
        break;
      }
    } catch {
      // probar siguiente página
    }
  }

  if (richestSourcePairs.length === 0) return Array.from(extraMergedByUrl.values());

  const seenUrls = new Set(richestSourcePairs.map((p) => p.iconUrl));
  const combined = [...richestSourcePairs];
  for (const [u, p] of extraMergedByUrl.entries()) {
    if (!seenUrls.has(u)) {
      seenUrls.add(u);
      combined.push(p);
    }
  }
  return combined;
}

export async function resolvePlayStationTrophyIconsWithReview(
  game,
  trophiesData,
  { interactiveReview = false } = {},
) {
  if (!trophiesData?.trophies?.length) return { updatedData: null, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  const currentList = trophiesData.trophies;
  if (currentList.every((t) => Boolean(t.iconUrl))) {
    return { updatedData: trophiesData, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  }

  const pool = await fetchAllCandidatePsnIconsPool(game, trophiesData);
  if (!pool.length) {
    return { updatedData: null, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  }

  const sameCountCanonical = Math.abs(pool.length - currentList.length) <= 1;
  const usedIconUrls = new Set(currentList.map((t) => t.iconUrl).filter(Boolean));
  let autoMatchedCount = 0;

  const autoThreshold = interactiveReview ? 0.93 : 0.88;

  const updatedTrophies = currentList.map((t, idx) => {
    if (t.iconUrl) return t;

    let bestCand = null;
    let bestScore = 0;
    for (let cIdx = 0; cIdx < pool.length; cIdx += 1) {
      const cand = pool[cIdx];
      const { score } = scoreTrophyCandidateSimilarity(
        t,
        idx,
        currentList.length,
        cand,
        cIdx,
        pool.length,
        sameCountCanonical,
      );
      if (score > bestScore) {
        bestScore = score;
        bestCand = cand;
      }
    }

    if (bestCand && bestScore >= autoThreshold) {
      autoMatchedCount += 1;
      usedIconUrls.add(bestCand.iconUrl);
      return { ...t, iconUrl: bestCand.iconUrl };
    }

    return t;
  });

  const ambiguousQueue = [];
  if (interactiveReview) {
    updatedTrophies.forEach((t, idx) => {
      if (t.iconUrl) return;

      const scoredCandidates = pool.map((cand, cIdx) => {
        const { score, reason } = scoreTrophyCandidateSimilarity(
          t,
          idx,
          updatedTrophies.length,
          cand,
          cIdx,
          pool.length,
          sameCountCanonical,
        );
        const unusedBonus = usedIconUrls.has(cand.iconUrl) ? 0 : 0.04;
        return {
          name: cand.name || `Icono #${cIdx + 1}`,
          iconUrl: cand.iconUrl,
          score: Number(Math.min(0.99, score + unusedBonus).toFixed(3)),
          reason,
          alreadyUsed: usedIconUrls.has(cand.iconUrl),
        };
      });

      scoredCandidates.sort((a, b) => b.score - a.score);

      const uniqueCands = [];
      const seenU = new Set();
      for (const sc of scoredCandidates) {
        if (!sc.iconUrl || seenU.has(sc.iconUrl)) continue;
        seenU.add(sc.iconUrl);
        uniqueCands.push(sc);
      }

      if (uniqueCands.length > 0) {
        ambiguousQueue.push({
          trophyId: t.id,
          trophyIndex: idx + 1,
          trophyName: t.name,
          trophyEnName: t.enName || "",
          trophyGrade: t.grade,
          trophyRequirement: t.requirement || "",
          suggestions: uniqueCands.slice(0, 6),
        });
      }
    });
  }

  const nextData = {
    ...trophiesData,
    trophies: updatedTrophies,
    iconsResolved: updatedTrophies.every((t) => Boolean(t.iconUrl)),
  };

  const allPoolIcons = [];
  const seenAll = new Set();
  for (const p of pool) {
    if (p.iconUrl && !seenAll.has(p.iconUrl)) {
      seenAll.add(p.iconUrl);
      allPoolIcons.push({ name: p.name || "", iconUrl: p.iconUrl });
    }
  }

  return {
    updatedData: autoMatchedCount > 0 ? nextData : trophiesData,
    autoMatchedCount,
    ambiguousQueue,
    allPoolIcons,
  };
}

export async function resolvePlayStationTrophyIconsInBackground(game, trophiesData) {
  const { updatedData, autoMatchedCount } = await resolvePlayStationTrophyIconsWithReview(game, trophiesData, {
    interactiveReview: false,
  });
  return autoMatchedCount > 0 ? updatedData : null;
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
