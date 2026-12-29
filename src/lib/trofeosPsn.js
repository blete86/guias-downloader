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
import { computeLearnedIconAffinityBonus, loadLearnedIconBrain } from "./appLogger";
import {
  buildFlexibleTitleAliases,
  expandTrophiesHowToBatchViaAi,
  fetchPlatinumSpecsViaAi,
  fetchSingleTrophyHowToViaAi,
  verifyTrophyNamesBatchViaAi,
  fetchTrophiesProgressiveMultiAi,
  getManualAiOnlyMode,
  hasGeminiApiKey,
} from "./geminiAi";
import { ELITEGUIAS_BASE, parseHtml } from "./scrapers";
import { extractNumeralTokens, isNintendoExclusiveGame, normalize, tokenizeGameTitle } from "./utils";

export function detectPlayStationPlatform(platformText = "") {
  const norm = normalize(platformText);
  if (!norm) return null;
  if (/\b(?:ps5|playstation\s*5|ps\s*vr2|psvr2)\b/.test(norm)) return "PS5";
  if (/\b(?:ps4|playstation\s*4|ps\s*vr|psvr)\b/.test(norm)) return "PS4";
  return null;
}

export function shouldCheckTrophiesForGame(game) {
  if (!game) return false;
  if (isNintendoExclusiveGame(game)) return false;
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

export function extractSpecsFromText(rawInput = "") {
  const text = cleanText(String(rawInput || "").replace(/<[^>]+>/g, " "));
  const rawSpecs = {};
  if (!text) return rawSpecs;

  // Español (TrofeosPSN / Eliteguías / Vandal / LaPS4) + Inglés (PowerPyx / PSNProfiles)
  const diffM =
    text.match(/(?:Dificultad(?:\s+del\s+Platino)?|Estimated\s+trophy\s+difficulty|Trophy\s+Difficulty)\s*[:\-–]?\s*(\d+(?:[.,]\d+)?\s*\/\s*10)/i) ||
    text.match(/\b(\d+(?:[.,]\d+)?)\s*\/\s*10\s*(?:de\s+dificultad|difficulty)/i);
  if (diffM) rawSpecs.difficulty = `${diffM[1].replace(/\s+/g, "").replace(",", ".").replace(/\/10$/i, "")}/10`;

  const hoursM =
    text.match(/(?:Horas\s+del\s+Platino|Duraci[óo]n(?:\s+estimada)?|Tiempo\s+estimado|Approximate\s+amount\s+of\s+time\s+to\s+platinum|Time\s+to\s+Platinum)\s*[:\-–]?\s*(\d+(?:\s*[-–]\s*\d+)?\s*(?:horas?|hours?|hrs?|h\b))/i);
  if (hoursM) {
    rawSpecs.hours = hoursM[1]
      .replace(/\s*(?:horas?|hours?|hrs?)\b/gi, "h")
      .replace(/\s+/g, "")
      .trim();
  }

  const playM =
    text.match(/(?:M[íi]nimo\s+de\s+partidas|Minimum\s+number\s+of\s+playthroughs|Number\s+of\s+playthroughs)[^:\d]{0,28}[:\-–]?\s*(\d+)/i);
  if (playM) rawSpecs.minPlaythroughs = playM[1];

  const onlineM =
    text.match(/(?:Trofeos\s+Online|Online\s+Trophies)\s*[:\-–]?\s*(\d+|No|Ninguno|None)/i);
  if (onlineM) rawSpecs.onlineTrophies = /^\d+$/.test(onlineM[1]) ? onlineM[1] : "0";

  const missM =
    text.match(/(?:Trofeos\s+Perdibles|Number\s+of\s+missable\s+trophies|Missable\s+Trophies)\s*[:\-–]?\s*(\d+|No|Ninguno|None)/i);
  if (missM) rawSpecs.missableTrophies = /^\d+$/.test(missM[1]) ? missM[1] : "0";

  const diffAffM =
    text.match(/(?:Influye\s+la\s+dificultad|Does\s+difficulty\s+affect\s+trophies)\??\s*[:\-–]?\s*(S[íi]|No|Yes)/i);
  if (diffAffM) rawSpecs.difficultyAffects = /^(?:s[íi]|yes)$/i.test(diffAffM[1]) ? "SI" : "NO";

  const cheatsM =
    text.match(/(?:Activar\s+los\s+trucos\s+afecta|Do\s+cheats\s+disable\s+trophies)\??\s*[:\-–]?\s*(S[íi]|No|Yes)/i);
  if (cheatsM) rawSpecs.cheatsAffect = /^(?:s[íi]|yes)$/i.test(cheatsM[1]) ? "SI" : "NO";

  const plusM =
    text.match(/(?:Requiere\s+PS\s*Plus|PS\s*Plus\s+required)\??\s*[:\-–]?\s*(S[íi]|No|Yes)/i);
  if (plusM) rawSpecs.requiresPsPlus = /^(?:s[íi]|yes)$/i.test(plusM[1]) ? "SI" : "NO";

  if (/sin\s+online\s+ni\s+perdibles/i.test(text)) {
    if (!rawSpecs.onlineTrophies) rawSpecs.onlineTrophies = "0";
    if (!rawSpecs.missableTrophies) rawSpecs.missableTrophies = "0";
    if (!rawSpecs.requiresPsPlus) rawSpecs.requiresPsPlus = "NO";
  }
  if (/los\s+trucos\s+desactivan\s+los\s+trofeos/i.test(text)) {
    rawSpecs.cheatsAffect = "SI";
  }
  return rawSpecs;
}

export function hasIncompletePlatinumSpecs(specs) {
  if (!specs || typeof specs !== "object") return true;
  const keys = [
    "hours",
    "difficulty",
    "minPlaythroughs",
    "onlineTrophies",
    "missableTrophies",
    "difficultyAffects",
    "cheatsAffect",
    "requiresPsPlus",
  ];
  return keys.some((k) => !specs[k] || String(specs[k]).trim() === "--");
}

export function normalizeSpecsObject(rawSpecs = {}, trophies = [], hltbData = null) {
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
    const isLockedManual = Boolean(raw.iconLocked || eliteEntry?.iconLocked);
    const matchedIcon = raw.iconLocked
      ? raw.iconUrl
      : eliteEntry?.iconLocked
        ? eliteEntry.iconUrl
        : raw.iconUrl || eliteEntry?.iconUrl || null;

    let req = cleanText(raw.requirement || eliteEntry?.requirement || "");
    let howTo = cleanText(raw.howTo || "");
    let inlineDlcGroup = null;
    const inlineDlcMatch =
      req.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i) ||
      howTo.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i);
    if (inlineDlcMatch) {
      inlineDlcGroup = cleanText(inlineDlcMatch[1] || "Contenido descargable");
      req = req.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim();
      howTo = howTo.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim();
    }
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
      nameLocked: Boolean(raw?.nameLocked || eliteEntry?.nameLocked),
      enName: cleanText(raw?.enName || ""),
      grade: normalizeGrade(raw.grade || eliteEntry?.grade, out.length === 0 ? "platinum" : "bronze"),
      iconUrl:
        matchedIcon && (isLockedManual || !isGenericGradeCupFilename(matchedIcon)) ? matchedIcon : null,
      iconSourceUrl: raw.iconSourceUrl || eliteEntry?.iconSourceUrl || null,
      iconLocked: isLockedManual && Boolean(matchedIcon),
      iconUpdatedTs: raw.iconUpdatedTs || eliteEntry?.iconUpdatedTs || null,
      requirement: req,
      howTo,
      guideHowTo: cleanText(
        raw.guideHowTo ||
          eliteEntry?.guideHowTo ||
          (howTo && (howToSource === "guide" || eliteEntry?.howTo) ? howTo : ""),
      ),
      aiHowTo: cleanText(raw.aiHowTo || eliteEntry?.aiHowTo || ""),
      aiExpandedExplicitly: Boolean(raw.aiExpandedExplicitly || eliteEntry?.aiExpandedExplicitly),
      howToSource:
        cleanText(raw.aiHowTo || eliteEntry?.aiHowTo || "") &&
        (howToSource === "guide" || Boolean(eliteEntry?.howTo || raw.guideHowTo))
          ? "both"
          : howTo
            ? howToSource
            : eliteEntry?.detailUrl || raw.detailUrl
              ? "guide"
              : null,
      detailUrl: eliteEntry?.detailUrl || raw.detailUrl || null,
      tags,
      dlcGroup: raw.dlcGroup || eliteEntry?.dlcGroup || inlineDlcGroup || null,
      jsonProtectedFields: raw.jsonProtectedFields || eliteEntry?.jsonProtectedFields || null,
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
  const laps4Direct = parseLaps4PsnPluginHtml(rawPayload, pageUrl);
  if (laps4Direct?.trophies?.length >= 5) {
    if (
      !targetVariants?.length ||
      titleMatchesGameLoosely(targetVariants, laps4Direct.gameTitle) ||
      titleMatchesGameLoosely(targetVariants, pageUrl.replace(/-/g, " "))
    ) {
      return {
        trophies: laps4Direct.trophies,
        specs: extractSpecsFromText(repairMojibake(rawPayload || "")),
        sourceUrl: pageUrl,
      };
    }
  }
  const text = repairMojibake(unwrapViewSourceHtmlIfNeeded(rawPayload || ""));
  if (!text || text.length < 600) return null;
  if (/error 404|page not found|p[áa]gina no encontrada|404 not found/i.test(text.slice(0, 2200))) {
    return null;
  }

  const trophies = [];
  const seenKeys = new Set();
  const rawSpecs = extractSpecsFromText(text);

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
        let dlcGroup = null;
        const prevHeader = node.closest("ul, table")?.previousElementSibling;
        const hdrTxt = cleanText(prevHeader?.textContent || "");
        if (hdrTxt && trophies.length >= 10) {
          const bracketM = hdrTxt.match(/\[([^\]]+)\]/);
          if (bracketM) {
            dlcGroup = cleanText(bracketM[1]).replace(/^DLC\s*[:\-–]?\s*/i, "");
          } else if (/\bDLC\b|Expansi[óo]n|Update|Pack/i.test(hdrTxt)) {
            dlcGroup = hdrTxt
              .replace(/^(?:DLC\s*Pack\s*\d*\s*[:\-–]?|Trofeos\s+(?:de\s+)?|Trophies\s*[:\-–]?)\s*/i, "")
              .replace(/\s*(?:Trophies|Trofeos)$/i, "")
              .trim() || "Contenido descargable";
          }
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
          dlcGroup,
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

    let currentMdDlcGroup = null;
    const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < rawLines.length; i += 1) {
      if (trophies.length >= 10) {
        const bracketDlc = rawLines[i].match(/\[([^\]]{2,70})\]\s*(?:Trophies|Trofeos)/i);
        const packDlc = rawLines[i].match(/^(?:#+\s*)?(?:DLC(?:\s+Pack\s*\d*)?|Expansi[óo]n)\s*[:\-–]\s*(.{2,70})$/i);
        if (bracketDlc) {
          currentMdDlcGroup = cleanText(bracketDlc[1]);
          continue;
        }
        if (packDlc) {
          currentMdDlcGroup = cleanText(packDlc[1]).replace(/\s*(?:Trophies|Trofeos)$/i, "");
          continue;
        }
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
        grade: grade || (trophies.length === 0 && !currentMdDlcGroup ? "platinum" : "bronze"),
        iconUrl,
        requirement: req,
        howTo: "",
        detailUrl: null,
        tags: [],
        dlcGroup: currentMdDlcGroup,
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
      { url: `https://www.laps4.com/trofeos/${s}/`, jina: false },
      { url: `https://www.laps4.com/trofeos/${s}-ps5/`, jina: false },
      { url: `https://www.exophase.com/game/${s}-psn/trophies/es/`, jina: true },
      { url: `https://www.exophase.com/game/${s}-ps5/trophies/es/`, jina: true },
      { url: `https://www.exophase.com/game/${s}-ps4/trophies/es/`, jina: true },
      { url: `https://trofeospsn.com/guia-platino/${s}/`, jina: false },
    );
  }

  const settled = await Promise.allSettled(
    candidates.slice(0, 8).map(async (c) => {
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
            const aiExtra = cleanText(matchAi.howTo || "");
            const isDistinctAi = keepGuideHowTo && aiExtra && normalize(aiExtra) !== normalize(ot.howTo);
            const nextHowTo = keepGuideHowTo ? ot.howTo : aiExtra;
            return {
              ...ot,
              grade: ot.grade !== "bronze" ? ot.grade : normalizeGrade(matchAi.grade, ot.grade),
              howTo: nextHowTo,
              guideHowTo: keepGuideHowTo ? ot.howTo : (verifiedSnippets && aiExtra ? aiExtra : ""),
              aiHowTo: isDistinctAi ? aiExtra : (!keepGuideHowTo && !verifiedSnippets ? aiExtra : (ot.aiHowTo || "")),
              howToSource:
                keepGuideHowTo && isDistinctAi
                  ? "both"
                  : keepGuideHowTo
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

export async function resolveSingleTrophyHowToOnDemand(
  game,
  trophy,
  { expandExistingGuide = false, bypassJsonProtection = false } = {},
) {
  if (!game || !trophy?.name) return null;
  if (!bypassJsonProtection && trophy.jsonProtectedFields?.howTo) {
    throw new Error("Este «Cómo lograrlo» fue cargado desde un JSON y está protegido frente a IA.");
  }
  const titleVariants = Array.from(
    new Set([game.english_title, cleanGameNameForTrophyLookup(game.title || ""), game.title].filter(Boolean)),
  );
  const releaseYear = extractYearFromText(game.release || game.title || "");

  const isLegacyPureAi = trophy.howToSource === "ai" && !trophy.guideHowTo && !trophy.detailUrl;
  let existingGuideTxt = cleanText(
    trophy.guideHowTo || (!isLegacyPureAi ? trophy.howTo : "") || "",
  );
  const existingAiTxt = cleanText(
    trophy.aiHowTo || (isLegacyPureAi ? trophy.howTo : "") || "",
  );

  if (!existingGuideTxt && trophy.detailUrl) {
    try {
      const guideTxt = await fetchSingleTrophyHowTo(trophy.detailUrl, trophy.name);
      if (guideTxt) {
        existingGuideTxt = cleanText(guideTxt);
        if (!expandExistingGuide) {
          return {
            howTo: existingGuideTxt,
            guideHowTo: existingGuideTxt,
            aiHowTo: existingAiTxt,
            aiExpandedExplicitly: Boolean(trophy.aiExpandedExplicitly),
            howToSource: existingAiTxt ? "both" : "guide",
          };
        }
      }
    } catch {
      // continuar
    }
  }

  // Intentar traer contexto verificado adicional sin bloquear si tarda o falla
  let relevantExcerpt = "";
  try {
    const enSnippets = await Promise.race([
      fetchVerifiedEnglishGuideSnippets(titleVariants),
      new Promise((resolve) => setTimeout(() => resolve(""), 5500)),
    ]);
    if (enSnippets) {
      const searchName = (trophy.enName || trophy.name || "").trim();
      const pos = enSnippets.toLowerCase().indexOf(searchName.toLowerCase());
      relevantExcerpt = pos !== -1 ? enSnippets.slice(Math.max(0, pos - 120), pos + 1400) : "";
    }
  } catch {
    relevantExcerpt = "";
  }

  const aiRes = await fetchSingleTrophyHowToViaAi(
    titleVariants[0] || game.title,
    trophy.name,
    trophy.requirement || "",
    {
      releaseYear,
      englishGuideExcerpt: relevantExcerpt,
      existingGuideText: existingGuideTxt,
      existingAiText: expandExistingGuide ? existingAiTxt : "",
    },
  );

  const newAiText = cleanText(aiRes?.howTo || "");
  if (!newAiText) {
    if (existingGuideTxt || existingAiTxt) {
      return {
        howTo: existingGuideTxt || existingAiTxt,
        guideHowTo: existingGuideTxt,
        aiHowTo: existingAiTxt,
        aiExpandedExplicitly: Boolean(trophy.aiExpandedExplicitly),
        howToSource: existingGuideTxt && existingAiTxt ? "both" : existingGuideTxt ? "guide" : "ai",
      };
    }
    return null;
  }

  if (existingGuideTxt) {
    return {
      howTo: existingGuideTxt,
      guideHowTo: existingGuideTxt,
      aiHowTo: newAiText,
      aiExpandedExplicitly: true,
      howToSource: "both",
    };
  }

  // Si ya tenía un texto corto solo de IA y pidió "Ampliar más con IA", combinar o actualizar con la versión ampliada
  const combinedAi =
    expandExistingGuide && existingAiTxt && !newAiText.toLowerCase().includes(existingAiTxt.slice(0, 32).toLowerCase())
      ? `${existingAiTxt}

${newAiText}`
      : newAiText;

  return {
    howTo: combinedAi,
    guideHowTo: "",
    aiHowTo: combinedAi,
    aiExpandedExplicitly: true,
    howToSource: "ai",
  };
}

/**
 * Revisa en lotes todos los trofeos del juego para ampliar su sección "Cómo lograrlo" con IA:
 *  - Conserva SIEMPRE intacto `guideHowTo` ("Parte de Guía") y guarda la ampliación complementaria en `aiHowTo` ("Ampliación IA").
 *  - Informa del progreso en vivo lote a lote y propaga errores reales de red/API si ningún proveedor responde.
 */
export async function resolveMissingPlatinumSpecs(game, trophiesData, { allowAi = true, bypassJsonProtection = false } = {}) {
  const list = trophiesData?.trophies || [];
  const baseList = list.filter((t) => !t.dlcGroup);
  const currentSpecs = trophiesData?.specs || {};
  const keptSpecs = bypassJsonProtection
    ? {}
    : Object.fromEntries(
        Object.entries(currentSpecs).filter(([, v]) => v && String(v).trim() !== "--"),
      );

  const lookupTitle = cleanGameNameForTrophyLookup(game?.title || "") || game?.title || "";
  const titleVariants = Array.from(
    new Set([game?.english_title, trophiesData?.psnEnglishTitle, lookupTitle, game?.title].filter(Boolean)),
  );
  const releaseYear = extractYearFromText(game?.release || game?.title || "");

  // 1) Intentar extraer Datos del Platino reales desde guías web (TrofeosPSN / PowerPyx roadmap, 0 tokens IA)
  let webSpecs = {};
  let verifiedSnippets = "";
  const slugs = buildFlexibleSlugs(titleVariants).slice(0, 2);

  try {
    const webTasks = [];
    for (const s of slugs) {
      webTasks.push(
        fetchExternalResource(`https://trofeospsn.com/guia-platino/${s}/`, {
          timeoutMs: 6000,
          allowShort: false,
        }).then((html) => extractSpecsFromText(html)),
      );
    }
    webTasks.push(
      Promise.race([
        fetchVerifiedEnglishGuideSnippets(titleVariants),
        new Promise((resolve) => setTimeout(() => resolve(""), 5500)),
      ]).then((md) => {
        verifiedSnippets = md || "";
        return extractSpecsFromText(verifiedSnippets);
      }),
    );

    const settledWeb = await Promise.allSettled(webTasks);
    for (const sw of settledWeb) {
      if (sw.status === "fulfilled" && sw.value) {
        webSpecs = { ...sw.value, ...webSpecs };
      }
    }
  } catch {
    // continuar
  }

  let combinedRaw = { ...webSpecs, ...keptSpecs };

  // 2) Si el usuario permite IA y aún faltan campos clave reales (ej. horas, dificultad o perdibles), consultarlos a la IA
  const missingKeyFields = !combinedRaw.hours || !combinedRaw.difficulty || !combinedRaw.missableTrophies;
  if (allowAi && hasGeminiApiKey() && missingKeyFields && lookupTitle) {
    try {
      const onlineHint = baseList.filter((t) =>
        t.tags?.some((tg) => /online|multijugador/i.test(tg)),
      ).length;
      const missableHint = baseList.filter((t) =>
        t.tags?.some((tg) => /perdible|missable/i.test(tg)),
      ).length;

      const aiSpecs = await fetchPlatinumSpecsViaAi(lookupTitle, {
        gameKey: game?.url || lookupTitle.toLowerCase(),
        releaseYear,
        verifiedGuideSnippets: verifiedSnippets,
        onlineCountHint: onlineHint,
        missableCountHint: missableHint > 0 ? missableHint : null,
      });
      if (aiSpecs && typeof aiSpecs === "object") {
        // Los datos verificados en web o ya existentes tienen prioridad; la IA rellena todo lo que seguía vacío
        combinedRaw = { ...aiSpecs, ...webSpecs, ...keptSpecs };
      }
    } catch {
      // Si la IA falla, normalizeSpecsObject completará con HLTB y análisis de trofeos
    }
  }

  const normalized = normalizeSpecsObject(combinedRaw, baseList.length ? baseList : list, game?.hltb || null);
  if (!bypassJsonProtection) {
    const jsonProtSpecs = trophiesData?.json_protected_specs || {};
    for (const [sk, isProt] of Object.entries(jsonProtSpecs)) {
      if (isProt && currentSpecs[sk] && currentSpecs[sk] !== "--") {
        normalized[sk] = currentSpecs[sk];
      }
    }
  }
  return normalized;
}

export async function detectMismatchedTrophyNamesWithAi(
  game,
  trophiesData,
  { bypassJsonProtection = false } = {},
) {
  if (!game || !trophiesData?.trophies?.length || !hasGeminiApiKey()) {
    return [];
  }

  const list = trophiesData.trophies;
  const lookupTitle = cleanGameNameForTrophyLookup(game.title || "") || game.title || "";
  const titleVariants = Array.from(
    new Set([game.english_title, trophiesData.psnEnglishTitle, lookupTitle, game.title].filter(Boolean)),
  );
  const releaseYear = extractYearFromText(game.release || game.title || "");

  // Intentar obtener en paralelo rápido (máx 5.5s) la espina oficial de PSN España (LaPS4 / Exophase ES) como referencia exacta
  let officialRef = [];
  try {
    const spine = await Promise.race([
      fetchOfficialPsnSpanishWebSpine(titleVariants),
      new Promise((resolve) => setTimeout(() => resolve(null), 5500)),
    ]);
    if (Array.isArray(spine?.trophies) && spine.trophies.length >= 5) {
      officialRef = spine.trophies;
    }
  } catch {
    officialRef = [];
  }

  const candidatesToVerify = list.filter((t) => {
    if (bypassJsonProtection) {
      // Si se salta puntualmente la protección JSON, revisar también los nombres de JSON (respetando solo nombres editados a mano sin marca JSON)
      const onlyHumanEdited = Boolean(t.nameLocked && !t.jsonProtectedFields?.name && !trophiesData?.manual_override);
      return !onlyHumanEdited;
    }
    return !t.nameLocked && !t.jsonProtectedFields?.name;
  });
  if (!candidatesToVerify.length) return [];

  const suggestions = [];
  const seenIds = new Set();
  const CHUNK_SZ = 40;

  for (let i = 0; i < candidatesToVerify.length; i += CHUNK_SZ) {
    const chunk = candidatesToVerify.slice(i, i + CHUNK_SZ);
    const refSlice =
      officialRef.length > 0 ? officialRef.slice(0, Math.max(officialRef.length, 60)) : [];

    try {
      const rawCorrections = await verifyTrophyNamesBatchViaAi(lookupTitle, chunk, {
        gameKey: game.url || lookupTitle.toLowerCase(),
        releaseYear,
        officialReferenceList: refSlice,
      });

      for (const corr of rawCorrections) {
        const tid = String(corr?.id || "").trim();
        const officialName = cleanText(corr?.officialName || corr?.suggestedName || "");
        if (!tid || !officialName || seenIds.has(tid)) continue;

        const targetIdx = list.findIndex((t) => String(t.id) === tid);
        if (targetIdx === -1) continue;
        const target = list[targetIdx];
        const curName = cleanText(target.name || "");

        if (!curName || curName === officialName) continue;

        seenIds.add(tid);
        suggestions.push({
          trophyId: target.id,
          trophyIndex: targetIdx + 1,
          grade: target.grade || "bronze",
          iconUrl: target.iconUrl || null,
          requirement: target.requirement || "",
          currentName: curName,
          suggestedName: officialName,
          reason: cleanText(corr?.reason || "Nombre oficial detectado en PSN España"),
        });
      }
    } catch {
      // continuar si el lote de verificación de nombres no devuelve discrepancias
    }
  }

  return suggestions;
}

export async function expandAllTrophiesHowToWithAi(
  game,
  trophiesData,
  { onPartialData = null, onProgress = null, skipSpecs = false, bypassJsonProtection = false } = {},
) {
  if (!game || !trophiesData?.trophies?.length || !hasGeminiApiKey()) {
    return { updatedData: trophiesData, expandedCount: 0 };
  }

  const lookupTitle = cleanGameNameForTrophyLookup(game.title || "") || game.title;
  const titleVariants = Array.from(
    new Set([game.english_title, lookupTitle, game.title].filter(Boolean)),
  );
  const releaseYear = extractYearFromText(game.release || game.title || "");

  // 1) Si algunos trofeos aún no tenían texto de guía local, comprobar rápido si Eliteguías tiene guía de trofeos para este juego
  let eliteMap = new Map();
  if (trophiesData.trophies.some((t) => !t.guideHowTo && (t.howToSource === "ai" || !t.howTo))) {
    try {
      const eliteRes = await Promise.race([
        fetchEliteguiasTrophiesForGame(game, lookupTitle),
        new Promise((resolve) => setTimeout(() => resolve({ mapByKey: new Map() }), 4500)),
      ]);
      if (eliteRes?.mapByKey?.size) eliteMap = eliteRes.mapByKey;
    } catch {
      // continuar
    }
  }

  // 2) Normalizar qué parte actual pertenece a Guía vs IA sin perder jamás una sola línea de guía
  let workingList = trophiesData.trophies.map((t) => {
    const isCurrentAiOnly = t.howToSource === "ai" && !t.guideHowTo && !t.detailUrl;
    const eliteHit = eliteMap.get(trophyKey(t.name));
    const guidePart = cleanText(
      t.guideHowTo || (!isCurrentAiOnly ? t.howTo : "") || eliteHit?.howTo || "",
    );
    const aiPart = cleanText(
      t.aiHowTo || (isCurrentAiOnly ? t.howTo : "") || "",
    );
    return {
      ...t,
      guideHowTo: guidePart,
      aiHowTo: aiPart,
      detailUrl: t.detailUrl || eliteHit?.detailUrl || null,
      howTo: guidePart || aiPart || t.howTo || "",
      howToSource: guidePart && aiPart ? "both" : guidePart ? "guide" : aiPart ? "ai" : t.howToSource || null,
    };
  });

  // 3) Si hay trofeos con `detailUrl` de guía cuyo texto aún no se había descargado, traerlo antes de pedir ampliación a la IA
  const needDetailFetch = workingList.filter((t) => !t.guideHowTo && t.detailUrl);
  for (let i = 0; i < needDetailFetch.length; i += 5) {
    await Promise.all(
      needDetailFetch.slice(i, i + 5).map(async (item) => {
        try {
          const fetchedGuide = await fetchSingleTrophyHowTo(item.detailUrl, item.name);
          if (fetchedGuide) {
            item.guideHowTo = cleanText(fetchedGuide);
            item.howTo = item.guideHowTo;
            item.howToSource = item.aiHowTo ? "both" : "guide";
          }
        } catch {
          // continuar
        }
      }),
    );
  }

  // 4) Seleccionar todos los trofeos (salvo el Platino #1) que aún no tengan su ampliación explícita de IA:
  //    - Si tiene `guideHowTo` pero no tiene `aiHowTo` -> ampliar con IA para tener Guía + IA!
  //    - Si aún no fue ampliado expresamente (`!t.aiExpandedExplicitly`) -> ampliar con IA!
  const candidatesToExpand = workingList.filter((t, idx) => {
    if (!bypassJsonProtection) {
      if (t.jsonProtectedFields?.howTo) return false;
      if (trophiesData.manual_override && (t.guideHowTo || t.howTo)) return false;
    }
    if (t.grade === "platinum" && idx === 0 && (t.guideHowTo || t.aiHowTo || t.requirement)) return false;
    if (bypassJsonProtection) return true;
    if (t.guideHowTo && !t.aiHowTo) return true;
    if (!t.aiHowTo) return true;
    if (!t.aiExpandedExplicitly) return true;
    return false;
  });

  let updatedSpecs = trophiesData.specs;
  let specsWereFilled = false;
  if (!skipSpecs && hasIncompletePlatinumSpecs(trophiesData.specs)) {
    updatedSpecs = await resolveMissingPlatinumSpecs(
      game,
      { ...trophiesData, trophies: workingList },
      { allowAi: true },
    );
    specsWereFilled = true;
  }

  if (candidatesToExpand.length === 0) {
    return {
      updatedData: { ...trophiesData, specs: updatedSpecs, trophies: workingList },
      expandedCount: 0,
      specsFilled: specsWereFilled,
    };
  }

  // Intentar obtener extractos verificados de guías externas una sola vez (máx 5s) para enriquecer todos los lotes
  let verifiedSnippets = "";
  try {
    verifiedSnippets = await Promise.race([
      fetchVerifiedEnglishGuideSnippets(titleVariants),
      new Promise((resolve) => setTimeout(() => resolve(""), 5000)),
    ]);
  } catch {
    verifiedSnippets = "";
  }

  let expandedCount = 0;
  let lastBatchError = null;
  const BATCH_SZ = 8;
  onProgress?.({ done: 0, total: candidatesToExpand.length });

  const extractExpansionText = (ex) =>
    cleanText(
      ex?.aiHowTo ||
        ex?.howTo ||
        ex?.ampliacion ||
        ex?.expansion ||
        ex?.consejo ||
        ex?.explanation ||
        ex?.description ||
        ex?.text ||
        "",
    );

  for (let b = 0; b < candidatesToExpand.length; b += BATCH_SZ) {
    const slice = candidatesToExpand.slice(b, b + BATCH_SZ);
    const matchedSliceIds = new Set();

    const applyUpdatesMapToWorkingList = (updatesByIdMap) => {
      if (updatesByIdMap.size === 0) return;
      workingList = workingList.map((wt) => {
        const hit = updatesByIdMap.get(String(wt.id));
        if (!hit) return wt;
        const cleanAi = extractExpansionText(hit);
        if (!cleanAi) return wt;
        if (wt.guideHowTo && normalize(cleanAi) === normalize(wt.guideHowTo)) {
          return wt;
        }

        matchedSliceIds.add(String(wt.id));
        expandedCount += 1;
        const hasGuide = Boolean(wt.guideHowTo);
        const finalAi =
          !hasGuide &&
          wt.aiHowTo &&
          wt.aiHowTo.length < 140 &&
          !cleanAi.toLowerCase().includes(wt.aiHowTo.slice(0, 28).toLowerCase())
            ? `${wt.aiHowTo}

${cleanAi}`
            : cleanAi;

        const mergedTags = Array.from(
          new Set([
            ...(wt.tags || []),
            ...(Array.isArray(hit.tags) && hit.tags.some((tg) => /perdible|missable/i.test(tg)) ? ["Perdible"] : []),
          ]),
        );

        return {
          ...wt,
          howTo: hasGuide ? wt.guideHowTo : finalAi,
          guideHowTo: wt.guideHowTo || "",
          aiHowTo: finalAi,
          aiExpandedExplicitly: true,
          howToSource: hasGuide ? "both" : "ai",
          tags: mergedTags,
        };
      });
    };

    try {
      const expansions = await expandTrophiesHowToBatchViaAi(lookupTitle, slice, {
        gameKey: game.url || lookupTitle.toLowerCase(),
        releaseYear,
        verifiedGuideSnippets: verifiedSnippets,
      });

      if (expansions.length > 0) {
        const sliceById = new Map(slice.map((s) => [String(s.id), s]));
        const sliceByKey = new Map(slice.map((s) => [trophyKey(s.name), s]));
        const updatesById = new Map();

        expansions.forEach((ex, exIdx) => {
          if (!ex || typeof ex !== "object") return;
          let targetSliceItem = null;

          // 1) Coincidencia exacta por ID
          if (ex.id && sliceById.has(String(ex.id))) {
            targetSliceItem = sliceById.get(String(ex.id));
          }
          // 2) Coincidencia por nombre normalizado
          if (!targetSliceItem && ex.name && sliceByKey.has(trophyKey(ex.name))) {
            targetSliceItem = sliceByKey.get(trophyKey(ex.name));
          }
          // 3) Coincidencia por campo "num" (1..N) o si el modelo devolvió "id": "1".."8"
          if (!targetSliceItem) {
            const numCandidate = Number(ex.num ?? (/^\d+$/.test(String(ex.id || "").trim()) ? ex.id : NaN));
            if (Number.isInteger(numCandidate) && numCandidate >= 1 && numCandidate <= slice.length) {
              targetSliceItem = slice[numCandidate - 1];
            }
          }
          // 4) Coincidencia posicional si el array devuelto tiene exactamente la misma longitud que el lote enviado
          if (!targetSliceItem && expansions.length === slice.length && slice[exIdx]) {
            targetSliceItem = slice[exIdx];
          }

          if (targetSliceItem && !updatesById.has(String(targetSliceItem.id))) {
            updatesById.set(String(targetSliceItem.id), ex);
          }
        });

        applyUpdatesMapToWorkingList(updatesById);
      }
    } catch (err) {
      lastBatchError = err;
    }

    // Respaldo automático con la misma consulta individual que usa "Ampliar con IA" si algún trofeo del lote quedó sin respuesta del modelo por lotes
    const missedInSlice = slice.filter((s) => !matchedSliceIds.has(String(s.id)));
    if (missedInSlice.length > 0 && (matchedSliceIds.size > 0 || !lastBatchError || missedInSlice.length <= BATCH_SZ)) {
      const fallbackUpdates = new Map();
      for (let m = 0; m < missedInSlice.length; m += 2) {
        const pair = missedInSlice.slice(m, m + 2);
        await Promise.all(
          pair.map(async (trItem) => {
            try {
              const singleRes = await fetchSingleTrophyHowToViaAi(
                titleVariants[0] || lookupTitle,
                trItem.name,
                trItem.requirement || "",
                {
                  releaseYear,
                  existingGuideText: trItem.guideHowTo || trItem.howTo || "",
                  existingAiText: bypassJsonProtection ? (trItem.aiHowTo || "") : "",
                },
              );
              if (singleRes?.howTo) {
                fallbackUpdates.set(String(trItem.id), { id: trItem.id, aiHowTo: singleRes.howTo });
              }
            } catch (sErr) {
              lastBatchError = sErr;
            }
          }),
        );
      }
      applyUpdatesMapToWorkingList(fallbackUpdates);
    }

    const doneNow = Math.min(candidatesToExpand.length, b + slice.length);
    onProgress?.({ done: doneNow, total: candidatesToExpand.length });

    const partialPayload = {
      ...trophiesData,
      specs: updatedSpecs,
      trophies: workingList,
      partialLoading: b + BATCH_SZ < candidatesToExpand.length,
    };
    onPartialData?.(partialPayload);
  }

  // Si fallaron todos los lotes por error de API/red/cuota, lanzar el error real para que el usuario lo vea claro
  if (expandedCount === 0 && lastBatchError) {
    throw lastBatchError;
  }

  // Re-sincronizar conteo de perdibles/online en specs por si la IA etiquetó nuevos trofeos como "Perdible" durante los lotes
  const finalSpecs = normalizeSpecsObject(updatedSpecs, workingList.filter((t) => !t.dlcGroup), game?.hltb || null);
  const finalData = {
    ...trophiesData,
    specs: finalSpecs,
    trophies: workingList,
    partialLoading: false,
  };
  onPartialData?.(finalData);
  return { updatedData: finalData, expandedCount, specsFilled: specsWereFilled };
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
  /(?:psn\.gg|psnprofiles\.com|playstation\.com|playstation\.net|truetrophies\.com|exophase\.com|laps4\.com|trofeospsn\.com|powerpyx\.com)/i;

function isAuthenticPlayStationTrophyIcon(url = "") {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (/steamstatic\.com|steamcommunity\.com|xboxlive\.com|trueachievements\.com/i.test(url)) return false;
  if (isGenericGradeCupFilename(url)) return false;
  if (
    /avatar|banner|logo|cover|header|smilies|flag|pegi|esrb|favicon|apple-touch-icon|cropped-|site-icon|og-image|social-card/i.test(
      url,
    )
  ) {
    return false;
  }
  return (
    AUTHENTIC_PS_ICON_HOST_RE.test(url) ||
    /\/trophy\/|\/trophies\/|\/trofeos\/|npwr\d+/i.test(url)
  );
}

function unwrapNextImageSrc(rawSrc = "", pageUrl = "") {
  if (!rawSrc) return "";
  let src = rawSrc.trim();
  if (src.startsWith("//")) src = `https:${src}`;
  try {
    const full = new URL(src, pageUrl || "https://psn.gg").href;
    const u = new URL(full);
    if (u.pathname.includes("/_next/image") && u.searchParams.get("url")) {
      const inner = u.searchParams.get("url");
      return new URL(inner, u.origin).href;
    }
    return full;
  } catch {
    return "";
  }
}

function buildFlexibleSlugs(titleVariants = []) {
  const slugs = new Set();
  const arabicToRoman = { "1": "i", "2": "ii", "3": "iii", "4": "iv", "5": "v", "6": "vi", "7": "vii", "8": "viii", "9": "ix", "10": "x" };
  const romanToArabic = Object.fromEntries(Object.entries(arabicToRoman).map(([k, v]) => [v, k]));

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
      if (s.length >= 2) {
        slugs.add(s);
        const sNoAnd = s.replace(/-and-/g, "-");
        if (sNoAnd.length >= 2) slugs.add(sNoAnd);

        // Variantes romanas <-> arábigas al final o medio (ej. grand-theft-auto-6 <-> grand-theft-auto-vi)
        const parts = s.split("-");
        const withRoman = parts.map((p) => arabicToRoman[p] || p).join("-");
        const withArabic = parts.map((p) => romanToArabic[p] || p).join("-");
        slugs.add(withRoman);
        slugs.add(withArabic);
      }
    }
  }
  return Array.from(slugs).slice(0, 7);
}

function titleMatchesGameLoosely(targetVariants, candidateHeading) {
  const cleanCand = String(candidateHeading || "")
    .replace(/^Title:\s*/i, "")
    .replace(/\b(?:PS5|PS4|PS3|PS\s*Vita|PSVR2|PSVR|PSN|Trophy\s+List|Trophies|Trofeos|Gu[íi]a\s+Platino)\b/gi, " ");
  const candNums = extractNumeralTokens(cleanCand);

  for (const tv of targetVariants) {
    const cleanTv = String(tv || "").replace(/\b(?:PS5|PS4|PS3|PSN)\b/gi, " ");
    const tNums = extractNumeralTokens(cleanTv);
    // Si el juego tiene número de entrega (ej. 6 / VI, 3 / III), exigir que esos números estén presentes en el candidato
    if (tNums.length > 0 && !tNums.every((n) => candNums.includes(n))) continue;
    // Si el juego NO lleva número (ej. Astro Bot), rechazar secuelas numeradas (ej. Astro Bot 2)
    if (tNums.length === 0 && candNums.length > 0) continue;

    const baseToks = tokenizeGameTitle(cleanTv, { dropConnectors: true }).filter((t) => !/^\d+$/.test(t));
    const candToks = tokenizeGameTitle(cleanCand, { dropConnectors: true });
    if (!baseToks.length) continue;
    const hits = baseToks.filter((bt) =>
      candToks.some((ct) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
    );
    if (hits.length >= Math.ceil(baseToks.length * 0.65)) return true;
  }
  return false;
}

function detectGradeInSnippet(snippet = "", fallback = null) {
  const low = String(snippet || "").toLowerCase();
  if (/\b(?:platino|platinum)\b/.test(low)) return "platinum";
  if (/\b(?:oro|gold)\b/.test(low)) return "gold";
  if (/\b(?:plata|silver)\b/.test(low)) return "silver";
  if (/\b(?:bronce|bronze)\b/.test(low)) return "bronze";
  return fallback;
}

function unwrapViewSourceHtmlIfNeeded(rawPayload = "") {
  const str = String(rawPayload || "");
  if (str.includes('class="line-content"') && str.includes('class="html-tag"')) {
    try {
      const vsDoc = parseHtml(str);
      const cells = Array.from(vsDoc.querySelectorAll("td.line-content"));
      if (cells.length > 10) {
        return cells.map((c) => c.textContent || "").join("\n");
      }
    } catch {
      // fallback
    }
  }
  return str;
}

function cleanLaps4DlcHeaderName(rawHeader = "", gameTitleHint = "") {
  let txt = cleanText(rawHeader || "")
    .replace(/\(\s*\d+\s*(?:trofeos?)?\s*\)\s*$/i, "")
    .trim();
  if (!txt) return null;
  const colonIdx = txt.lastIndexOf(":");
  if (colonIdx !== -1 && /trofeos\s+dlc|expansi[óo]n|dlc\s+de/i.test(txt.slice(0, colonIdx + 1))) {
    const afterColon = cleanText(txt.slice(colonIdx + 1));
    if (afterColon.length >= 2) return afterColon;
  }
  txt = txt
    .replace(/^Trofeos\s+DLC\s+(?:de\s+)?/i, "")
    .replace(/^DLC\s*\d*\s*[:\-–]\s*/i, "")
    .trim();
  if (gameTitleHint && txt.toLowerCase().startsWith(gameTitleHint.toLowerCase())) {
    const rest = txt.slice(gameTitleHint.length).replace(/^\s*[:\-–]\s*/, "").trim();
    if (rest) return rest;
  }
  return txt || "DLC";
}

export function parseLaps4PsnPluginHtml(rawPayload, pageUrl = "", preferredConsole = "PS5") {
  const unwrapped = repairMojibake(unwrapViewSourceHtmlIfNeeded(rawPayload || ""));
  if (!unwrapped.includes("laps4-psn-trophy")) return null;

  const doc = parseHtml(unwrapped);
  const h1Txt = cleanText(doc.querySelector("h1.laps4-psn-h1, h1")?.textContent || "")
    .replace(/^Trofeos\s+de\s+/i, "")
    .replace(/\s+PS4\s*&\s*PS5$/i, "")
    .trim();

  let hashId = "";
  try {
    if (pageUrl && pageUrl.includes("#")) {
      hashId = pageUrl.split("#")[1].split(/[?&]/)[0].trim().toLowerCase();
    }
  } catch {
    hashId = "";
  }

  const allSets = Array.from(doc.querySelectorAll("section.laps4-psn-set"));
  let targetSet = null;
  if (hashId) {
    targetSet = allSets.find((s) => (s.id || "").toLowerCase() === hashId) || null;
  }
  if (!targetSet && allSets.length > 0) {
    const wantPs4 = /ps4/i.test(preferredConsole) && !/ps5/i.test(preferredConsole);
    targetSet =
      allSets.find((s) => (wantPs4 ? /ps4/i.test(s.id || "") : /ps5/i.test(s.id || ""))) ||
      allSets[0];
  }

  const rootScope = targetSet || doc;
  const detectedConsole = /ps4/i.test(targetSet?.id || "") ? "PS4" : "PS5";
  const items = Array.from(rootScope.querySelectorAll("li.laps4-psn-trophy"));
  if (!items.length) return null;

  const trophies = [];
  for (const li of items) {
    const nameEl = li.querySelector(".laps4-psn-tname");
    const descEl = li.querySelector(".laps4-psn-tdesc");
    const imgEl = li.querySelector(".laps4-psn-icon img, img");

    const tName = cleanText(nameEl?.textContent || "");
    if (!tName) continue;

    const srcsetBest = (imgEl?.getAttribute("srcset") || "")
      .split(",")
      .map((s) => s.trim().split(/\s+/)[0])
      .filter(Boolean)
      .pop();
    const rawIcon =
      imgEl?.getAttribute("data-src") ||
      srcsetBest ||
      imgEl?.getAttribute("src") ||
      "";
    const fullIcon = rawIcon ? unwrapNextImageSrc(rawIcon, pageUrl || "https://www.laps4.com/") : null;

    const gradeAttr = (li.getAttribute("data-type") || "").toLowerCase();
    const grade = ["platinum", "gold", "silver", "bronze"].includes(gradeAttr)
      ? gradeAttr
      : normalizeGrade(li.querySelector(".laps4-psn-type")?.textContent || "", "bronze");

    const req = cleanText(descEl?.textContent || "");

    let dlcGroup = null;
    const grp = li.closest(".laps4-psn-group");
    const grpId = (grp?.getAttribute("id") || "").toLowerCase();
    const isDlcAttr = (li.getAttribute("data-dlc") || "0") !== "0" || (grpId && !grpId.endsWith("-base"));
    if (isDlcAttr) {
      const grpHeading =
        grp?.querySelector("h2, h3, h4, .laps4-psn-gh, .laps4-psn-ghead, .laps4-psn-group-title") ||
        (grp?.previousElementSibling && /h[2-4]|div|p/i.test(grp.previousElementSibling.tagName)
          ? grp.previousElementSibling
          : null);
      dlcGroup = cleanLaps4DlcHeaderName(grpHeading?.textContent || "", h1Txt) || "DLC";
    }

    trophies.push({
      name: tName,
      enName: "",
      grade,
      iconUrl: fullIcon || null,
      requirement: req,
      tags: [],
      dlcGroup,
    });
  }

  if (!trophies.length) return null;
  return {
    gameTitle: h1Txt || "",
    console: detectedConsole,
    sourceUrl: pageUrl || "https://www.laps4.com/",
    trophies,
  };
}

function extractNameAndPsIconPairsFromHtml(rawPayload, pageUrl) {
  const laps4Parsed = parseLaps4PsnPluginHtml(rawPayload, pageUrl);
  if (laps4Parsed?.trophies?.length) {
    return laps4Parsed.trophies
      .filter((t) => t.name && t.iconUrl)
      .map((t) => ({
        name: t.name,
        requirement: t.requirement || "",
        grade: t.grade || null,
        dlcGroup: t.dlcGroup || null,
        key: trophyKey(t.name),
        iconUrl: t.iconUrl,
      }));
  }

  const pairs = [];
  const seenIconName = new Set();
  const cleanPayload = repairMojibake(unwrapViewSourceHtmlIfNeeded(rawPayload || ""));

  const pushPair = (name, iconUrl, requirement = "", grade = null) => {
    const cleanName = cleanText(name || "");
    if (!iconUrl || !isAuthenticPlayStationTrophyIcon(iconUrl)) return;
    if (cleanName && (/^(?:bronce|plata|oro|platino|bronze|silver|gold|platinum|trophies|trofeos)$/i.test(cleanName) || cleanName.length > 95)) {
      return;
    }
    const dedupeK = `${iconUrl}::${trophyKey(cleanName)}`;
    if (seenIconName.has(dedupeK)) return;
    seenIconName.add(dedupeK);
    pairs.push({
      name: cleanName,
      requirement: cleanText(requirement || ""),
      grade,
      key: trophyKey(cleanName),
      iconUrl,
    });
  };

  // 1) Si es HTML real (contiene etiquetas <img>)
  if (/<img\b/i.test(cleanPayload)) {
    const doc = parseHtml(cleanPayload);
    for (const junk of doc.querySelectorAll("header, nav, footer, aside, script, style")) junk.remove();

    for (const img of doc.querySelectorAll("img")) {
      const srcsetBest = (img.getAttribute("srcset") || "")
        .split(",")
        .map((s) => s.trim().split(/\s+/)[0])
        .filter(Boolean)
        .pop();
      const rawSrc =
        img.getAttribute("data-src") ||
        img.getAttribute("data-lazy-src") ||
        srcsetBest ||
        img.getAttribute("src") ||
        "";
      if (!rawSrc || rawSrc.startsWith("data:")) continue;

      const fullIcon = unwrapNextImageSrc(rawSrc, pageUrl);
      if (!fullIcon) continue;

      const w = parseInt(img.getAttribute("width") || "0", 10);
      const h = parseInt(img.getAttribute("height") || "0", 10);
      if ((w > 0 && w <= 24) || (h > 0 && h <= 24)) continue;
      if (w > 320 && h > 0 && w > h * 1.38) continue;
      if (!isAuthenticPlayStationTrophyIcon(fullIcon)) continue;

      let card = img.closest("tr, li.award, article, [class*='trophy'], [class*='trofeo'], li");
      if (!card) {
        let cur = img.parentElement;
        let steps = 0;
        while (cur && cur !== doc.body && steps < 5) {
          if (cur.querySelectorAll("img").length > 3) break;
          card = cur;
          cur = cur.parentElement;
          steps += 1;
        }
      }
      if (!card) continue;

      const titleEl = card.querySelector(
        "a.title, .award-title, h2, h3, h4, strong, b, a[href*='/trophy/'], a[href*='/trophies/'], a[href*='trofeo']",
      );
      const rawName = cleanText(titleEl?.textContent || img.getAttribute("alt") || "");
      if (!rawName || rawName.length < 2) continue;

      const descEl = card.querySelector(".award-description, p, td:nth-child(2), [class*='desc']");
      let req = cleanText(descEl?.textContent || "");
      if (req === rawName) req = "";

      const cardTxt = cleanText(card.textContent || "");
      const grade = detectGradeInSnippet(`${card.className || ""} ${cardTxt.slice(0, 140)}`, null);

      pushPair(rawName, fullIcon, req, grade);
    }
  }

  // 2) Si es Markdown devuelto por Jina Reader (psn.gg, Exophase ES/EN, PSNProfiles ES/EN)
  if (pairs.length < 5) {
    const lines = cleanPayload.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i += 1) {
      // Conservar también iconos de DLCs

      const imgMatches = [...lines[i].matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/gi)];
      if (!imgMatches.length) continue;

      for (const im of imgMatches) {
        const altTxt = cleanText(im[1] || "");
        const unwrappedUrl = unwrapNextImageSrc(im[2], pageUrl);
        if (!isAuthenticPlayStationTrophyIcon(unwrappedUrl)) continue;

        let tName = "";
        let req = "";
        let grade = null;

        // Si el alt de la imagen ya trae el nombre real del trofeo (muy común en psn.gg y PSNProfiles)
        if (
          altTxt &&
          altTxt.length >= 2 &&
          altTxt.length <= 80 &&
          !/^(?:trophy|icon|image|platino|platinum|oro|gold|plata|silver|bronce|bronze)$/i.test(altTxt)
        ) {
          tName = altTxt.replace(/\s+trophy(?:\s+icon)?$/i, "").trim();
        }

        for (let j = i; j <= Math.min(lines.length - 1, i + 6); j += 1) {
          // Si en una línea posterior empieza OTRO icono de trofeo distinto, parar de leer
          if (j > i && /!\[[^\]]*\]\(https?:\/\//i.test(lines[j])) {
            const nextIm = lines[j].match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i);
            if (nextIm && isAuthenticPlayStationTrophyIcon(unwrapNextImageSrc(nextIm[1], pageUrl))) {
              break;
            }
          }

          const cleanedLine = lines[j]
            .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
            .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
            .replace(/^[*#\->|\s]+|[*_]+$/g, "")
            .replace(/\*\*/g, "")
            .trim();

          if (!cleanedLine) continue;
          if (/^\d+(?:[.,]\d+)?\s*%(?:\s+\w+)?$/i.test(cleanedLine)) continue;
          if (/^(?:ultra\s+rare|very\s+rare|rare|uncommon|common|earned|players|points|\d+\s*xp)$/i.test(cleanedLine)) continue;

          if (/^(?:platino|platinum|oro|gold|plata|silver|bronce|bronze)$/i.test(cleanedLine)) {
            grade = normalizeGrade(cleanedLine, grade || "bronze");
            continue;
          }

          if (!tName) {
            tName = cleanedLine;
          } else if (!req && normalize(cleanedLine) !== normalize(tName)) {
            req = cleanedLine;
            if (!grade) grade = detectGradeInSnippet(lines.slice(i, j + 2).join(" "), null);
            break;
          }
        }

        if (!grade) {
          grade = detectGradeInSnippet(lines.slice(i, Math.min(lines.length, i + 5)).join(" "), null);
        }

        if (tName || unwrappedUrl) {
          pushPair(tName || `Trofeo #${pairs.length + 1}`, unwrappedUrl, req, grade);
        }
      }
    }
  }

  return pairs;
}

// ============================================================================
// EMPAREJAMIENTO SEMÁNTICO BILINGÜE ES <-> EN (TÍTULOS + REQUISITOS + NÚMEROS + GRADO + POSICIÓN)
// ============================================================================

const BILINGUAL_TROPHY_SYNONYMS = {
  // Verbos y acciones clave en requisitos de trofeos
  complete: ["completa", "completar", "completado", "termina", "terminar", "acaba", "supera", "superar"],
  finish: ["termina", "terminar", "completa", "finaliza", "acaba"],
  reach: ["alcanza", "alcanzar", "llega", "llegar"],
  earn: ["consigue", "conseguir", "obten", "obtener", "gana", "ganar", "logra"],
  obtain: ["obten", "obtener", "consigue", "conseguir", "logra"],
  unlock: ["desbloquea", "desbloquear"],
  collect: ["colecciona", "reune", "reunir", "consigue", "recoge", "recoger"],
  collector: ["coleccionista"],
  find: ["encuentra", "encontrar", "halla", "descubre", "localiza"],
  discover: ["descubre", "descubrir"],
  defeat: ["derrota", "derrotar", "vence", "vencer", "abatir"],
  kill: ["mata", "matar", "elimina", "eliminar", "asesina"],
  destroy: ["destruye", "destruir"],
  win: ["gana", "ganar", "victoria", "vence"],
  escape: ["escapa", "escapar", "fuga", "huida", "huye"],
  rescue: ["rescata", "rescatar", "salva", "salvar"],
  save: ["salva", "salvar", "guarda", "rescata"],
  recover: ["recupera", "recuperar"],
  buy: ["compra", "comprar", "adquiere"],
  sell: ["vende", "vender"],
  spend: ["gasta", "gastar"],
  upgrade: ["mejora", "mejorar"],
  craft: ["crea", "crear", "fabrica", "fabricar"],
  build: ["construye", "construir"],
  drive: ["conduce", "conducir", "pilota"],
  fly: ["vuela", "volar"],
  swim: ["nada", "nadar"],
  jump: ["salta", "saltar", "salto"],
  steal: ["roba", "robar"],
  shoot: ["dispara", "disparar"],
  hit: ["golpea", "acierta"],
  use: ["usa", "usar", "utiliza"],
  play: ["juega", "jugar", "partida"],
  survive: ["sobrevive", "sobrevivir"],
  explore: ["explora", "explorar"],
  travel: ["viaja", "viajar", "recorre"],

  // Sustantivos frecuentes en trofeos (GTA, RPGs, Acción, Plataformas)
  all: ["todo", "todos", "todas"],
  every: ["cada", "todos", "todas"],
  first: ["primero", "primer", "primera"],
  last: ["ultimo", "ultima", "final"],
  trophy: ["trofeo", "trofeos"],
  trophies: ["trofeos"],
  story: ["historia"],
  chapter: ["capitulo", "episodio"],
  mission: ["mision", "misiones", "encargo"],
  missions: ["misiones"],
  quest: ["mision", "aventura", "encargo"],
  side: ["secundaria", "secundarias", "opcional"],
  level: ["nivel", "niveles"],
  rank: ["rango", "nivel"],
  max: ["maximo", "maxima"],
  maximum: ["maximo", "maxima"],
  money: ["dinero", "efectivo", "dolares"],
  cash: ["dinero", "efectivo"],
  gold: ["oro", "dorado", "medalla"],
  silver: ["plata", "plateado"],
  bronze: ["bronce"],
  medal: ["medalla", "medallas"],
  medals: ["medallas"],
  star: ["estrella", "estrellas"],
  stars: ["estrellas"],
  wanted: ["busqueda", "policia", "buscado"],
  police: ["policia", "policias"],
  cop: ["policia"],
  car: ["coche", "coches", "vehiculo", "auto"],
  cars: ["coches", "vehiculos"],
  vehicle: ["vehiculo", "vehiculos", "coche"],
  vehicles: ["vehiculos", "coches"],
  bike: ["moto", "bicicleta"],
  boat: ["barco", "lancha", "bote"],
  plane: ["avion", "aeronave"],
  helicopter: ["helicoptero"],
  weapon: ["arma", "armas"],
  weapons: ["armas"],
  gun: ["arma", "pistola"],
  headshot: ["cabeza", "tiro"],
  heist: ["golpe", "atraco", "robo"],
  robbery: ["atraco", "robo"],
  race: ["carrera", "carreras"],
  races: ["carreras"],
  challenge: ["desafio", "desafios", "reto"],
  challenges: ["desafios", "retos"],
  stunt: ["acrobacia", "acrobacias", "salto"],
  hidden: ["oculto", "oculta", "escondido", "secreto"],
  secret: ["secreto", "secreta", "oculto"],
  boss: ["jefe", "jefes"],
  enemy: ["enemigo", "enemigos"],
  enemies: ["enemigos"],
  friend: ["amigo", "amigos"],
  online: ["online", "multijugador", "red"],
  crew: ["banda", "equipo", "clan"],
  house: ["casa", "propiedad"],
  property: ["propiedad", "propiedades"],
  city: ["ciudad"],
  vice: ["vice"],
  king: ["rey"],
  queen: ["reina"],
  master: ["maestro", "maestra", "amo"],
  legend: ["leyenda"],
  hero: ["heroe"],
  god: ["dios"],
  hunter: ["cazador", "cazadora", "caza"],
  slayer: ["asesino", "matador", "exterminador"],
  warrior: ["guerrero", "guerrera"],
  knight: ["caballero"],
  shadow: ["sombra", "sombras"],
  light: ["luz"],
  dark: ["oscuro", "oscuridad"],
  fire: ["fuego", "llamas"],
  ice: ["hielo", "frio"],
  blood: ["sangre"],
  time: ["tiempo", "reloj", "horas"],
  speed: ["velocidad", "rapido"],
  death: ["muerte", "mortal"],
  life: ["vida"],
  world: ["mundo"],
  home: ["casa", "hogar"],
  welcome: ["bienvenido", "bienvenida"],
  begin: ["comienzo", "inicio", "empieza"],
  end: ["fin", "final"],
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

function extractExactNumbersList(text = "") {
  const cleaned = String(text || "").replace(/(\d)[.,](\d{3})\b/g, "$1$2");
  return (cleaned.match(/\b\d+\b/g) || []).map((n) => String(parseInt(n, 10)));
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

function scoreTrophyCandidateSimilarity(
  trophy,
  idx,
  totalLocal,
  cand,
  candIdx,
  totalCand,
  sameCountCanonical,
  learnedBrain = null,
) {
  const esK = trophyKey(trophy.name || "");
  const enK = trophy.enName ? trophyKey(trophy.enName) : "";
  const cK = cand.key || trophyKey(cand.name || "");

  if (!cK && !cand.iconUrl) return { score: 0, reason: "" };

  if (esK && cK === esK) return { score: 1.0, reason: "Nombre exacto en español (Exophase / LaPS4)" };
  if (enK && cK === enK) return { score: 0.99, reason: "Nombre exacto en inglés" };

  let bestScore = 0.08;
  let reason = "Icono del catálogo PSN de este juego";

  if (trophy.grade === "platinum" && !trophy.dlcGroup && (cand.grade === "platinum" || candIdx === 0)) {
    bestScore = 0.96;
    reason = "Trofeo de Platino (#1 de la lista PSN)";
  }

  if (esK.length >= 4 && cK.length >= 4 && (cK.includes(esK) || esK.includes(cK))) {
    const ratio = Math.min(esK.length, cK.length) / Math.max(esK.length, cK.length);
    const s = 0.80 + ratio * 0.18;
    if (s > bestScore) {
      bestScore = s;
      reason = "Nombre en español muy similar";
    }
  }
  if (enK.length >= 4 && cK.length >= 4 && (cK.includes(enK) || enK.includes(cK))) {
    const ratio = Math.min(enK.length, cK.length) / Math.max(enK.length, cK.length);
    const s = 0.79 + ratio * 0.18;
    if (s > bestScore) {
      bestScore = s;
      reason = "Nombre en inglés muy similar";
    }
  }

  const diceEs = esK ? diceBigramSimilarity(esK, cK) : 0;
  const diceEn = enK ? diceBigramSimilarity(enK, cK) : 0;
  const maxDice = Math.max(diceEs, diceEn);
  if (maxDice >= 0.45 && maxDice * 0.93 > bestScore) {
    bestScore = maxDice * 0.93;
    reason = diceEn > diceEs ? "Semejanza con título en inglés" : "Semejanza ortográfica en español";
  }

  const localTitleToks = expandBilingualTokens(`${trophy.name || ""} ${trophy.enName || ""}`);
  const candTitleToks = expandBilingualTokens(cand.name || "");
  if (localTitleToks.length > 0 && candTitleToks.length > 0) {
    const titleHits = candTitleToks.filter((ct) =>
      localTitleToks.some((lt) => lt === ct || (lt.length >= 4 && ct.length >= 4 && (lt.startsWith(ct) || ct.startsWith(lt)))),
    );
    if (titleHits.length > 0) {
      const tokScore = 0.46 + (titleHits.length / Math.max(1, Math.min(localTitleToks.length, candTitleToks.length))) * 0.42;
      if (tokScore > bestScore) {
        bestScore = tokScore;
        reason = "Traducción de título coincidente (ES ↔ EN)";
      }
    }
  }

  if (trophy.requirement && cand.requirement) {
    const localReqNums = extractExactNumbersList(trophy.requirement);
    const candReqNums = extractExactNumbersList(cand.requirement);
    let numBonus = 0;
    if (localReqNums.length > 0 && candReqNums.length > 0) {
      if (localReqNums.every((n) => candReqNums.includes(n))) {
        numBonus = 0.28;
      } else {
        numBonus = -0.18;
      }
    }

    const localReqToks = expandBilingualTokens(trophy.requirement);
    const candReqToks = expandBilingualTokens(cand.requirement);
    if (localReqToks.length > 0 && candReqToks.length > 0) {
      const reqHits = candReqToks.filter((ct) =>
        localReqToks.some((lt) => lt === ct || (lt.length >= 5 && ct.length >= 5 && (lt.startsWith(ct) || ct.startsWith(lt)))),
      );
      const overlapRatio = reqHits.length / Math.max(1, Math.min(localReqToks.length, candReqToks.length));
      if (reqHits.length >= 1 || numBonus > 0) {
        const reqBilingualScore = Math.min(0.91, 0.36 + overlapRatio * 0.42 + numBonus);
        if (reqBilingualScore > bestScore) {
          bestScore = reqBilingualScore;
          reason =
            numBonus > 0
              ? `Requisito y cifra coincidentes (${localReqNums.join(", ")})`
              : "Requisito equivalente";
        }
      }
    }
  }

  const sameGrade = Boolean(trophy.grade && cand.grade && trophy.grade === cand.grade);
  if (sameGrade) {
    bestScore = Math.min(0.95, bestScore + 0.06);
  } else if (trophy.grade && cand.grade && trophy.grade !== cand.grade) {
    bestScore = Math.max(0.05, bestScore - 0.12);
  }

  if (sameCountCanonical && idx === candIdx) {
    if (bestScore < 0.75) {
      bestScore = 0.75;
      reason = `Misma posición oficial PSN (#${idx + 1})`;
    } else {
      bestScore = Math.min(0.95, bestScore + 0.08);
    }
  } else if (totalLocal > 5 && totalCand > 5) {
    const relDiff = Math.abs(idx / totalLocal - candIdx / totalCand);
    if (relDiff <= 0.05 && bestScore < 0.42) {
      bestScore = 0.42 - relDiff;
      reason = `Posición cercana en lista PSN (#${candIdx + 1})`;
    }
  }

  if (learnedBrain) {
    const { bonus, learnedReason } = computeLearnedIconAffinityBonus(trophy, cand, learnedBrain);
    if (bonus > 0) {
      bestScore = Math.min(0.98, bestScore + bonus);
      if (learnedReason && (bonus >= 0.25 || bestScore < 0.85)) {
        reason = learnedReason;
      }
    }
  }

  return { score: Number(bestScore.toFixed(3)), reason };
}

export async function fetchAllCandidatePsnIconsPool(game, trophiesData, { customSourceUrl = "" } = {}) {
  const cleanCustomUrl = String(customSourceUrl || "").trim();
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
  if (!titleVariants.length && !cleanCustomUrl) return [];

  if (cleanCustomUrl && /^https?:\/\//i.test(cleanCustomUrl)) {
    try {
      const needsJina = /psn\.gg|psnprofiles\.com|exophase\.com|truetrophies\.com/i.test(cleanCustomUrl);
      let payload = "";
      try {
        payload = await fetchExternalResource(
          needsJina ? `https://r.jina.ai/${cleanCustomUrl}` : cleanCustomUrl,
          { timeoutMs: 10000, allowShort: false, preferJinaReader: needsJina },
        );
      } catch {
        payload = await fetchExternalResource(cleanCustomUrl, { timeoutMs: 9000, allowShort: false });
      }
      const directPairs = extractNameAndPsIconPairsFromHtml(payload, cleanCustomUrl);
      if (directPairs.length > 0) return directPairs;
    } catch {
      // continuar
    }
  }

  const slugs = buildFlexibleSlugs(titleVariants);
  const spanishPriorityPages = [];
  const englishFallbackPages = [];

  for (const s of slugs.slice(0, 4)) {
    spanishPriorityPages.push(
      `https://www.exophase.com/game/${s}-psn/trophies/es/`,
      `https://www.exophase.com/game/${s}-ps5/trophies/es/`,
      `https://www.exophase.com/game/${s}-ps4/trophies/es/`,
      `https://www.laps4.com/trofeos/${s}-ps5/`,
      `https://www.laps4.com/trofeos/${s}-ps4/`,
      `https://www.laps4.com/trofeos/${s}/`,
      `https://trofeospsn.com/guia-platino/${s}/`,
    );
    englishFallbackPages.push(
      `https://psn.gg/games/${s}`,
      `https://www.exophase.com/game/${s}-psn/trophies/`,
      `https://www.exophase.com/game/${s}-ps5/trophies/`,
    );
  }

  const primarySearchName = buildFlexibleTitleAliases(titleVariants[0])[0] || titleVariants[0];
  try {
    const [yExoLaps4, yPsnp, yPsnGg] = await Promise.allSettled([
      fetchExternalResource(
        `https://es.search.yahoo.com/search?p=${encodeURIComponent(`"${primarySearchName}" (site:exophase.com/game OR site:laps4.com/trofeos)`)}`,
        { timeoutMs: 5000, allowShort: false },
      ),
      fetchExternalResource(
        `https://es.search.yahoo.com/search?p=${encodeURIComponent(`"${primarySearchName}" site:psnprofiles.com/trophies`)}`,
        { timeoutMs: 5000, allowShort: false },
      ),
      fetchExternalResource(
        `https://es.search.yahoo.com/search?p=${encodeURIComponent(`"${primarySearchName}" site:psn.gg/games`)}`,
        { timeoutMs: 5000, allowShort: false },
      ),
    ]);

    if (yExoLaps4.status === "fulfilled" && yExoLaps4.value) {
      for (const m of yExoLaps4.value.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          const u = decodeURIComponent(m[1]).split("?")[0];
          if (/exophase\.com\/game\/[^/]+\/(?:trophies|achievements)/i.test(u)) {
            const baseExo = u.replace(/\/(?:trophies|achievements).*$/i, "/trophies/es/");
            if (/-psn|-ps5|-ps4|-ps3/i.test(baseExo)) {
              spanishPriorityPages.unshift(baseExo);
            }
          } else if (/laps4\.com\/trofeos\//i.test(u)) {
            spanishPriorityPages.unshift(u);
          }
        } catch {
          // ignore
        }
      }
    }

    if (yPsnp.status === "fulfilled" && yPsnp.value) {
      for (const m of yPsnp.value.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          const u = decodeURIComponent(m[1]).split("?")[0];
          if (/psnprofiles\.com\/trophies\//i.test(u)) {
            spanishPriorityPages.unshift(`${u}?lang=es`);
            englishFallbackPages.unshift(u);
          }
        } catch {
          // ignore
        }
      }
    }

    if (yPsnGg.status === "fulfilled" && yPsnGg.value) {
      for (const m of yPsnGg.value.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          const u = decodeURIComponent(m[1]).split("?")[0].replace(/\/+$/, "");
          if (/psn\.gg\/games\/[a-z0-9_-]+$/i.test(u)) {
            englishFallbackPages.unshift(u);
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // continuar
  }

  const candidatePages = [...spanishPriorityPages, ...englishFallbackPages];
  let richestSpanishPairs = [];
  let richestAnyPairs = [];
  const extraMergedByUrl = new Map();

  const uniquePages = Array.from(new Set(candidatePages)).slice(0, 15);
  for (let i = 0; i < uniquePages.length; i += 3) {
    const batch = uniquePages.slice(i, i + 3);
    const settled = await Promise.allSettled(
      batch.map(async (pageUrl) => {
        const needsJina = /psn\.gg|psnprofiles\.com|exophase\.com/i.test(pageUrl);
        const isSpanishPage = /\/es\/?$|\?lang=es|laps4\.com|trofeospsn\.com/i.test(pageUrl);
        let payload = "";
        if (needsJina) {
          payload = await fetchExternalResource(`https://r.jina.ai/${pageUrl}`, {
            timeoutMs: 8500,
            allowShort: false,
            preferJinaReader: true,
          });
        } else {
          payload = await fetchExternalResource(pageUrl, {
            timeoutMs: 7500,
            allowShort: false,
            preferJinaReader: false,
          });
        }

        if (!payload || /error 404|page not found|no encontrada|404 not found/i.test(payload.slice(0, 2200))) {
          return { pairs: [], isSpanishPage };
        }

        const mdTitle = (payload.match(/^Title:\s*(.+)$/im)?.[1] || "").trim();
        let heading = mdTitle;
        if (!heading && /<(?:h1|title)\b/i.test(payload)) {
          const doc = parseHtml(repairMojibake(payload));
          heading = cleanText(doc.querySelector("h1, .page h3")?.textContent || doc.title || "");
        }
        const checkStr = heading || pageUrl.replace(/-/g, " ");
        if (!titleMatchesGameLoosely(titleVariants, checkStr) && !titleMatchesGameLoosely(titleVariants, pageUrl.replace(/-/g, " "))) {
          return { pairs: [], isSpanishPage };
        }

        return { pairs: extractNameAndPsIconPairsFromHtml(payload, pageUrl), isSpanishPage };
      }),
    );

    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value?.pairs?.length) continue;
      const { pairs, isSpanishPage } = s.value;
      if (isSpanishPage && pairs.length > richestSpanishPairs.length) {
        richestSpanishPairs = pairs;
      }
      if (pairs.length > richestAnyPairs.length) {
        richestAnyPairs = pairs;
      }
      for (const p of pairs) {
        if (p.iconUrl && !extraMergedByUrl.has(p.iconUrl)) {
          extraMergedByUrl.set(p.iconUrl, p);
        }
      }
    }

    if (richestSpanishPairs.length >= Math.max(8, (trophiesData?.trophies?.length || 12) * 0.8)) {
      break;
    }
  }

  const primaryList = richestSpanishPairs.length >= 6 ? richestSpanishPairs : richestAnyPairs;
  if (primaryList.length === 0) return Array.from(extraMergedByUrl.values());

  const seenUrls = new Set(primaryList.map((p) => p.iconUrl));
  const combined = [...primaryList];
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
  { interactiveReview = false, customSourceUrl = "", bypassJsonProtection = false } = {},
) {
  if (!trophiesData?.trophies?.length) {
    return { updatedData: null, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  }
  const currentList = trophiesData.trophies;
  if (!customSourceUrl && !bypassJsonProtection && currentList.every((t) => Boolean(t.iconUrl))) {
    return { updatedData: trophiesData, autoMatchedCount: 0, ambiguousQueue: [], allPoolIcons: [] };
  }

  const learnedBrain = loadLearnedIconBrain();
  const pool = await fetchAllCandidatePsnIconsPool(game, trophiesData, { customSourceUrl });

  const sameCountCanonical = pool.length > 0 && Math.abs(pool.length - currentList.length) <= 1;
  const usedIconUrls = new Set(currentList.flatMap((t) => [t.iconUrl, t.iconSourceUrl]).filter(Boolean));
  let autoMatchedCount = 0;

  const autoThreshold = interactiveReview ? 0.91 : 0.88;

  const updatedTrophies = currentList.map((t, idx) => {
    const isHumanOnlyIcon = Boolean(t.iconLocked && !t.jsonProtectedFields?.iconUrl && !trophiesData?.manual_override);
    if (!pool.length || isHumanOnlyIcon || (!bypassJsonProtection && (t.iconLocked || t.iconUrl))) return t;

    let bestCand = null;
    let bestScore = 0;
    for (let cIdx = 0; cIdx < pool.length; cIdx += 1) {
      const cand = pool[cIdx];
      if (usedIconUrls.has(cand.iconUrl)) continue;

      const { score } = scoreTrophyCandidateSimilarity(
        t,
        idx,
        currentList.length,
        cand,
        cIdx,
        pool.length,
        sameCountCanonical,
        learnedBrain,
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
      if (t.iconLocked || t.iconUrl) return;

      const availablePool = pool.filter((cand) => cand.iconUrl && !usedIconUrls.has(cand.iconUrl));
      const sourceForScoring = availablePool.length > 0 ? availablePool : pool;

      const scoredCandidates = sourceForScoring.map((cand) => {
        const origIdx = pool.indexOf(cand);
        const { score, reason } = scoreTrophyCandidateSimilarity(
          t,
          idx,
          updatedTrophies.length,
          cand,
          origIdx >= 0 ? origIdx : 0,
          pool.length,
          sameCountCanonical,
          learnedBrain,
        );
        return {
          name: cand.name || "Icono PSN",
          requirement: cand.requirement || "",
          iconUrl: cand.iconUrl,
          score: Number(Math.min(0.99, score).toFixed(3)),
          reason,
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

      ambiguousQueue.push({
        trophyId: t.id,
        trophyIndex: idx + 1,
        trophyName: t.name,
        trophyEnName: t.enName || "",
        trophyGrade: t.grade,
        trophyRequirement: t.requirement || "",
        dlcGroup: t.dlcGroup || null,
        suggestions: uniqueCands.slice(0, 8),
      });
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
      allPoolIcons.push({ name: p.name || "", requirement: p.requirement || "", iconUrl: p.iconUrl });
    }
  }

  return {
    updatedData: autoMatchedCount > 0 ? nextData : trophiesData,
    autoMatchedCount,
    ambiguousQueue,
    allPoolIcons,
  };
}

export async function resolvePlayStationTrophyIconsInBackground(game, trophiesData, { bypassJsonProtection = false } = {}) {
  const { updatedData, autoMatchedCount } = await resolvePlayStationTrophyIconsWithReview(game, trophiesData, {
    interactiveReview: false,
    bypassJsonProtection,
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


export async function extractStructuredTrophiesFromUrlOrHtml(
  inputUrlOrHtml,
  { gameTitle = "", preferredConsole = "PS5" } = {},
) {
  const trimmed = String(inputUrlOrHtml || "").trim();
  if (!trimmed) {
    throw new Error("Introduce una URL válida (ej. https://www.laps4.com/trofeos/...) o pega el código HTML.");
  }

  let payload = "";
  let sourceUrl = "";

  if (/^https?:\/\//i.test(trimmed)) {
    sourceUrl = trimmed;
    const networkUrl = trimmed.split("#")[0];
    const needsJina = /psn\.gg|psnprofiles\.com|exophase\.com|truetrophies\.com/i.test(networkUrl);

    if (/laps4\.com/i.test(networkUrl)) {
      try {
        payload = await fetchExternalResource(networkUrl, {
          timeoutMs: 12000,
          allowShort: false,
          preferJinaReader: false,
        });
      } catch {
        payload = await fetchExternalResource(`https://r.jina.ai/${networkUrl}`, {
          timeoutMs: 12000,
          allowShort: false,
          preferJinaReader: true,
        });
      }
    } else if (needsJina) {
      try {
        payload = await fetchExternalResource(`https://r.jina.ai/${networkUrl}`, {
          timeoutMs: 12000,
          allowShort: false,
          preferJinaReader: true,
        });
      } catch {
        payload = await fetchExternalResource(networkUrl, { timeoutMs: 10000, allowShort: false });
      }
    } else {
      payload = await fetchExternalResource(networkUrl, { timeoutMs: 11000, allowShort: false });
    }
  } else if (trimmed.includes("<") && (trimmed.includes("laps4") || trimmed.includes("<img") || trimmed.includes("html-tag"))) {
    payload = trimmed;
    sourceUrl = "html-manual";
  } else {
    throw new Error("El texto introducido no es una URL https://... ni código fuente HTML.");
  }

  const laps4Res = parseLaps4PsnPluginHtml(payload, sourceUrl, preferredConsole);
  if (laps4Res?.trophies?.length) {
    return {
      schema: "guias-downloader-trophy-icons-v1",
      gameTitle: laps4Res.gameTitle || gameTitle || "Juego",
      console: laps4Res.console || preferredConsole || "PS5",
      sourceUrl,
      totalTrophies: laps4Res.trophies.length,
      trophies: laps4Res.trophies,
    };
  }

  const docRes = parseOfficialSpanishWebTrophyDocument(payload, sourceUrl, []);
  if (docRes?.trophies?.length) {
    const formatted = docRes.trophies.map((t) => ({
      name: t.name,
      enName: t.enName || "",
      grade: t.grade || "bronze",
      iconUrl: t.iconUrl || null,
      requirement: t.requirement || "",
      tags: Array.isArray(t.tags) ? t.tags : [],
      dlcGroup: t.dlcGroup || null,
    }));
    return {
      schema: "guias-downloader-trophy-icons-v1",
      gameTitle: gameTitle || "Juego",
      console: preferredConsole || "PS5",
      sourceUrl,
      totalTrophies: formatted.length,
      trophies: formatted,
    };
  }

  const pairList = extractNameAndPsIconPairsFromHtml(payload, sourceUrl || "https://www.laps4.com/");
  if (pairList.length > 0) {
    const formatted = pairList.map((p, idx) => ({
      name: p.name || `Trofeo ${idx + 1}`,
      enName: "",
      grade: p.grade || (idx === 0 ? "platinum" : "bronze"),
      iconUrl: p.iconUrl,
      requirement: p.requirement || "",
      tags: [],
      dlcGroup: p.dlcGroup || null,
    }));
    return {
      schema: "guias-downloader-trophy-icons-v1",
      gameTitle: gameTitle || "Juego",
      console: preferredConsole || "PS5",
      sourceUrl,
      totalTrophies: formatted.length,
      trophies: formatted,
    };
  }

  throw new Error(
    "No se encontraron trofeos con icono en esa dirección. Si la web bloquea proxies externos, abre la URL, pulsa Ctrl+U, copia el código HTML y pégalo aquí mismo o usa la Opción 1 (JSON).",
  );
}

const directTrophySiteUrlsMemoryCache = new Map();

export function buildFallbackTrophySiteUrls(game, trophiesData = null, preferredConsole = "PS5") {
  const cleanEs = cleanGameNameForTrophyLookup(game?.title || "");
  const cleanEn = cleanGameNameForTrophyLookup(
    trophiesData?.psnEnglishTitle || game?.english_title || cleanEs || "",
  );
  const esSlugs = buildFlexibleSlugs([cleanEs, game?.title].filter(Boolean));
  const enSlugs = buildFlexibleSlugs([cleanEn, cleanEs, game?.title].filter(Boolean));
  const slugEs = esSlugs[0] || enSlugs[0] || "juego";
  const slugEn = enSlugs[0] || slugEs;
  const consoleAnchor =
    String(preferredConsole || trophiesData?.consoleBadge || "PS5").toUpperCase() === "PS4"
      ? "#trofeos-ps4"
      : "#trofeos-ps5";

  const existingSource = String(trophiesData?.sourceUrl || "").trim();
  const exophaseExact = /^https?:\/\/(?:www\.)?exophase\.com\/game\//i.test(existingSource);
  const laps4Exact = /^https?:\/\/(?:www\.)?laps4\.com\/trofeos\//i.test(existingSource);

  const exophaseUrl = exophaseExact
    ? existingSource.replace(/\/(?:trophies|achievements).*$/i, "/trophies/es/")
    : `https://www.exophase.com/game/${slugEn}-psn/trophies/es/`;

  const laps4Url = laps4Exact
    ? existingSource.includes("#")
      ? existingSource
      : `${existingSource.replace(/\/+$/, "/")}${consoleAnchor}`
    : `https://www.laps4.com/trofeos/${slugEs}/${consoleAnchor}`;

  return {
    exophaseUrl,
    laps4Url,
    exophaseExact,
    laps4Exact,
  };
}

export async function resolveDirectTrophySiteUrls(game, trophiesData = null, preferredConsole = "PS5") {
  const fallback = buildFallbackTrophySiteUrls(game, trophiesData, preferredConsole);
  const cacheKey = `${game?.url || game?.title || ""}::${preferredConsole || "PS5"}`;
  if (directTrophySiteUrlsMemoryCache.has(cacheKey)) {
    return directTrophySiteUrlsMemoryCache.get(cacheKey);
  }

  const consoleUpper =
    String(preferredConsole || trophiesData?.consoleBadge || "PS5").toUpperCase() === "PS4" ? "PS4" : "PS5";
  const consoleAnchor = consoleUpper === "PS4" ? "#trofeos-ps4" : "#trofeos-ps5";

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
  if (!titleVariants.length) return fallback;

  let foundExophase = fallback.exophaseExact ? fallback.exophaseUrl : "";
  let foundLaps4 = fallback.laps4Exact ? fallback.laps4Url : "";

  const primarySearchName = buildFlexibleTitleAliases(titleVariants[0])[0] || titleVariants[0];
  const esSearchName = cleanGameNameForTrophyLookup(game?.title || "") || primarySearchName;

  const extractRedirectUrls = (html = "") => {
    const out = [];
    for (const m of String(html).matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
      try {
        out.push(decodeURIComponent(m[1]).split("?")[0]);
      } catch {
        // ignore
      }
    }
    for (const m of String(html).matchAll(
      /https?:\/\/(?:www\.)?(?:exophase\.com\/game\/[^"'\s<>)]+|laps4\.com\/trofeos\/[^"'\s<>)]+)/gi,
    )) {
      out.push(m[0].split("?")[0]);
    }
    return out;
  };

  await Promise.allSettled([
    (async () => {
      if (foundExophase) return;
      const q = `"${primarySearchName}" site:exophase.com/game trophies`;
      const html = await fetchExternalResource(
        `https://es.search.yahoo.com/search?p=${encodeURIComponent(q)}`,
        { timeoutMs: 5500, allowShort: false },
      );
      const urls = extractRedirectUrls(html).filter((u) =>
        /exophase\.com\/game\/[^/]+\/(?:trophies|achievements)/i.test(u),
      );
      const psPreferred =
        urls.find((u) => new RegExp(`-${consoleUpper.toLowerCase()}\/`, "i").test(u)) ||
        urls.find((u) => /-(?:psn|ps5|ps4|ps3)\//i.test(u)) ||
        urls[0];
      if (psPreferred) {
        foundExophase = psPreferred.replace(/\/(?:trophies|achievements).*$/i, "/trophies/es/");
      }
    })(),
    (async () => {
      if (foundLaps4) return;
      const slugs = buildFlexibleSlugs([esSearchName, primarySearchName]);
      const directLaps4Candidates = [];
      for (const s of slugs.slice(0, 2)) {
        directLaps4Candidates.push(
          `https://www.laps4.com/trofeos/${s}/`,
          `https://www.laps4.com/trofeos/${s}-${consoleUpper.toLowerCase()}/`,
        );
      }

      const [yRes, ...probeRes] = await Promise.allSettled([
        fetchExternalResource(
          `https://es.search.yahoo.com/search?p=${encodeURIComponent(`"${esSearchName}" site:laps4.com/trofeos`)}`,
          { timeoutMs: 5500, allowShort: false },
        ),
        ...directLaps4Candidates.slice(0, 3).map(async (u) => {
          const raw = await fetchExternalResource(u, { timeoutMs: 5000, allowShort: false });
          if (raw && raw.includes("laps4-psn-trophy")) return u;
          throw new Error("no laps4 trophy list");
        }),
      ]);

      const verifiedDirect = probeRes.find((r) => r.status === "fulfilled" && r.value)?.value;
      if (verifiedDirect) {
        foundLaps4 = `${verifiedDirect.replace(/\/+$/, "/")}${consoleAnchor}`;
        return;
      }

      if (yRes.status === "fulfilled" && yRes.value) {
        const urls = extractRedirectUrls(yRes.value).filter((u) => /laps4\.com\/trofeos\/[^/]+/i.test(u));
        const picked =
          urls.find((u) => new RegExp(`-${consoleUpper.toLowerCase()}\/?$`, "i").test(u)) ||
          urls[0];
        if (picked) {
          const cleanBase = picked.split("#")[0].replace(/\/+$/, "/");
          foundLaps4 = `${cleanBase}${consoleAnchor}`;
        }
      }
    })(),
  ]);

  const resolved = {
    exophaseUrl: foundExophase || fallback.exophaseUrl,
    laps4Url: foundLaps4 || fallback.laps4Url,
    exophaseExact: Boolean(foundExophase),
    laps4Exact: Boolean(foundLaps4),
  };

  if (resolved.exophaseExact || resolved.laps4Exact) {
    directTrophySiteUrlsMemoryCache.set(cacheKey, resolved);
  }
  return resolved;
}
