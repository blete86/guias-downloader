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
import { buildFlexibleTitleAliases, fetchTrophiesProgressiveMultiAi, hasGeminiApiKey } from "./geminiAi";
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
      enName: cleanText(raw?.enName || ""),
      grade: normalizeGrade(raw.grade || eliteEntry?.grade, out.length === 0 ? "platinum" : "bronze"),
      iconUrl: matchedIcon && !isGenericGradeCupFilename(matchedIcon) ? matchedIcon : null,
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

function parseOfficialSpanishWebTrophyDocument(rawPayload, pageUrl, targetVariants) {
  const text = repairMojibake(rawPayload || "");
  if (!text || text.length < 600) return null;
  if (/error 404|page not found|p[áa]gina no encontrada|404 not found/i.test(text.slice(0, 2200))) {
    return null;
  }

  const trophies = [];
  const rawSpecs = {};

  const diffM = text.match(/(?:Dificultad|platino)\s*[:\-–]?\s*(\d+(?:[.,]\d+)?\s*\/\s*10)/i);
  if (diffM) rawSpecs.difficulty = diffM[1].replace(/\s+/g, "");
  const hoursM = text.match(/(?:Duraci[óo]n|Tiempo|en\s+unas)\s*[:\-–]?\s*(\d+(?:\s*[-–]\s*\d+)?\s*(?:horas|h))/i);
  if (hoursM) rawSpecs.hours = hoursM[1].replace(/\s*horas?/i, "h").trim();
  if (/sin\s+online\s+ni\s+perdibles/i.test(text)) {
    rawSpecs.onlineTrophies = "0";
    rawSpecs.missableTrophies = "0";
    rawSpecs.requiresPsPlus = "NO";
  }

  if (/<(?:html|body|article|main|ul|table)\b/i.test(text)) {
    const doc = parseHtml(text);
    const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
    if (heading && !titleMatchesGameLoosely(targetVariants, heading) && !titleMatchesGameLoosely(targetVariants, pageUrl.replace(/-/g, " "))) {
      return null;
    }

    for (const node of doc.querySelectorAll("li.award, article, tr, [class*='trofeo'], [class*='trophy'], li")) {
      if (node.querySelectorAll("li.award, tr, [class*='trofeo-item']").length >= 2) continue;
      const titleEl = node.querySelector(".award-title a, .award-title, h2, h3, h4, a[href*='/guia-platino/'], strong");
      if (!titleEl) continue;
      const tName = cleanText(titleEl.textContent || "");
      if (!tName || tName.length < 2 || tName.length > 85) continue;
      if (/^(?:datos\s+del\s+platino|hoja\s+de\s+ruta|gu[íi]a\s+trofeos|inicio|platino|oro|plata|bronce)$/i.test(tName)) continue;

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

      const clsBlob = `${node.className || ""} ${Array.from(node.querySelectorAll("span, i, div, img"))
        .map((el) => `${el.className || ""} ${el.getAttribute?.("alt") || ""}`)
        .join(" ")}`;
      const nodeTxt = cleanText(node.textContent || "");
      const grade = /exo-platinum|platino|platinum/i.test(`${clsBlob} ${nodeTxt.slice(0, 120)}`)
        ? "platinum"
        : /exo-gold|\boro\b|gold/i.test(`${clsBlob} ${nodeTxt.slice(0, 120)}`)
          ? "gold"
          : /exo-silver|\bplata\b|silver/i.test(`${clsBlob} ${nodeTxt.slice(0, 120)}`)
            ? "silver"
            : /exo-bronze|\bbronce\b|bronze/i.test(`${clsBlob} ${nodeTxt.slice(0, 120)}`)
              ? "bronze"
              : null;

      if (!iconUrl && !grade) continue;

      const descEl = node.querySelector(".award-description, p, td:last-child");
      let req = cleanText(descEl?.textContent || "");
      if (!req || req === tName) {
        req = cleanText(nodeTxt.replace(tName, "")).replace(/^(?:Platino|Oro|Plata|Bronce)\s*/i, "").slice(0, 220);
      }

      const detailHref = node.querySelector("a[href*='/guia-platino/']")?.getAttribute("href");
      let detailUrl = null;
      if (detailHref) {
        try {
          const fullD = new URL(detailHref, pageUrl).href;
          if (fullD !== pageUrl) detailUrl = fullD;
        } catch {
          detailUrl = null;
        }
      }

      trophies.push({
        name: tName,
        grade: grade || (trophies.length === 0 ? "platinum" : "bronze"),
        iconUrl,
        requirement: req,
        howTo: "",
        detailUrl,
        tags: /\bperdible\b/i.test(nodeTxt) && !/imposible\s+de\s+perder|sin\s+perdibles/i.test(nodeTxt) ? ["Perdible"] : [],
      });
    }
  }

  if (trophies.length < 5) {
    const titleLine = (text.match(/^Title:\s*(.+)$/im)?.[1] || "").trim();
    if (titleLine && !titleMatchesGameLoosely(targetVariants, titleLine) && !titleMatchesGameLoosely(targetVariants, pageUrl.replace(/-/g, " "))) {
      return null;
    }

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i += 1) {
      const imgMatch = lines[i].match(
        /!\[([^\]]*)\]\((https?:\/\/[^)\s]+(?:exophase\.com|psnprofiles\.com|playstation\.net|playstation\.com|trofeospsn\.com|truetrophies\.com)[^)\s]*)\)/i,
      );
      if (!imgMatch) continue;
      const iconUrl = imgMatch[2];
      if (!isAuthenticPlayStationTrophyIcon(iconUrl)) continue;

      let tName = "";
      let req = "";
      let grade = null;

      for (let j = i; j <= Math.min(lines.length - 1, i + 5); j += 1) {
        const cleanedLine = lines[j]
          .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/^[*#\->|\s]+|[*_]+$/g, "")
          .replace(/\*\*/g, "")
          .trim();
        if (!cleanedLine || /^\d+(?:[.,]\d+)?\s*%/.test(cleanedLine)) continue;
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

      if (!tName || tName.length < 2 || tName.length > 85) continue;
      if (/^(?:trophies|trofeos|leaderboard|forum|prices|dlc)$/i.test(tName)) continue;

      trophies.push({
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

  return trophies.length >= 5 ? { trophies, specs: rawSpecs, sourceUrl: pageUrl } : null;
}

async function fetchOfficialPsnSpanishWebSpine(titleVariants = []) {
  const slugs = buildFlexibleSlugs(titleVariants).slice(0, 3);
  if (!slugs.length) return null;

  const candidates = [];
  for (const s of slugs) {
    candidates.push(
      { url: `https://trofeospsn.com/guia-platino/${s}/`, jina: false },
      { url: `https://www.exophase.com/game/${s}-psn/trophies/es/`, jina: true },
      { url: `https://www.exophase.com/game/${s}-ps5/trophies/es/`, jina: true },
      { url: `https://www.exophase.com/game/${s}-ps4/trophies/es/`, jina: true },
    );
  }

  const settled = await Promise.allSettled(
    candidates.slice(0, 5).map(async (c) => {
      const targetUrl = c.jina ? `https://r.jina.ai/${c.url}` : c.url;
      const raw = await fetchExternalResource(targetUrl, {
        timeoutMs: 7500,
        allowShort: false,
        preferJinaReader: c.jina,
      });
      const parsed = parseOfficialSpanishWebTrophyDocument(raw, c.url, titleVariants);
      if (!parsed) throw new Error("sin trofeos");
      return parsed;
    }),
  );

  let best = null;
  for (const s of settled) {
    if (s.status === "fulfilled" && s.value) {
      if (!best || s.value.trophies.length > best.trophies.length) {
        best = s.value;
      }
    }
  }
  return best;
}

export async function fetchTrofeosPsnGuide(
  rawTitle,
  platformText = "",
  englishTitle = "",
  isCatalogOnly = false,
  { hltbData = null, gameObj = null, existingData = null, onPartialData = null } = {},
) {
  const explicitPs = detectPlayStationPlatform(platformText);
  if (!explicitPs && !isCatalogOnly && !shouldCheckTrophiesForGame(gameObj)) return null;

  const cleanEsTitle = cleanGameNameForTrophyLookup(rawTitle);
  const cleanEnTitle = cleanGameNameForTrophyLookup(englishTitle || "");
  const lookupTitle = cleanEsTitle || cleanEnTitle;
  if (!lookupTitle) return null;

  const titleVariants = Array.from(new Set([cleanEnTitle, cleanEsTitle, rawTitle].filter(Boolean)));
  const releaseYear = extractYearFromText(gameObj?.release || rawTitle || "");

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

  if (officialWebSpine?.trophies?.length >= 5 && !existingData?.trophies?.length) {
    const spineFinal = finalizeTrophyArray(officialWebSpine.trophies, existingMapByKey);
    const spineSpecs = normalizeSpecsObject(officialWebSpine.specs || {}, spineFinal, hltbData);
    const spineResult = {
      sourceId: "psn_official_es",
      psnEnglishTitle: cleanEnTitle || lookupTitle,
      sourceUrl: eliteData.sourceUrl || officialWebSpine.sourceUrl || null,
      consoleBadge: explicitPs || "PS5",
      expectedTotalTrophies: spineFinal.length,
      partialLoading: hasGeminiApiKey(),
      specs: spineSpecs,
      counts: tallyCounts(spineFinal),
      trophies: spineFinal,
      iconsResolved: spineFinal.every((t) => Boolean(t.iconUrl)),
      roadmap: [],
    };
    onPartialData?.(spineResult);

    if (hasGeminiApiKey()) {
      try {
        const officialNames = spineFinal.map((t) => t.name);
        const aiEnrich = await fetchTrophiesProgressiveMultiAi(lookupTitle, {
          gameKey: gameObj?.url || lookupTitle.toLowerCase(),
          platformHint: explicitPs || "PS5",
          releaseYearHint: releaseYear,
          existingPartialNames: officialNames,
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
            return {
              ...ot,
              grade: ot.grade !== "bronze" ? ot.grade : normalizeGrade(matchAi.grade, ot.grade),
              howTo: ot.howTo || cleanText(matchAi.howTo || ""),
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
        // Devolver directamente la lista oficial de Sony PSN España
      }
    }

    return { ...spineResult, partialLoading: false };
  }

  const partialNames = eliteData.list.map((t) => t.name);

  const buildFormattedResult = (aiPayload, isPartial = false) => {
    const mergedTrophies = finalizeTrophyArray(aiPayload.trophies || [], existingMapByKey);
    const specs = normalizeSpecsObject(aiPayload.specs || {}, mergedTrophies, hltbData);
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

  if (hasGeminiApiKey()) {
    const aiRes = await fetchTrophiesProgressiveMultiAi(
      cleanEnTitle && cleanEnTitle.toLowerCase() !== lookupTitle.toLowerCase()
        ? `${lookupTitle} (${cleanEnTitle})`
        : lookupTitle,
      {
        gameKey: gameObj?.url || lookupTitle.toLowerCase(),
        platformHint: explicitPs || "PS5",
        releaseYearHint: releaseYear,
        existingPartialNames: partialNames,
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
    const mergedTrophies = finalizeTrophyArray(eliteData.list, eliteData.mapByKey);
    const specs = normalizeSpecsObject({}, mergedTrophies, hltbData);
    const counts = tallyCounts(mergedTrophies);

    return {
      sourceId: "eliteguias",
      psnEnglishTitle: cleanEnTitle || lookupTitle,
      sourceUrl: eliteData.sourceUrl,
      consoleBadge: explicitPs || "PS5",
      specs,
      counts,
      trophies: mergedTrophies,
      iconsResolved: mergedTrophies.every((t) => Boolean(t.iconUrl)),
      roadmap: [],
    };
  }

  return null;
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
  if (/avatar|banner|logo|cover|header|smilies|flag|pegi|esrb/i.test(url)) return false;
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
export async function resolvePlayStationTrophyIconsInBackground(game, trophiesData) {
  if (!trophiesData?.trophies?.length) return null;
  const currentList = trophiesData.trophies;
  if (currentList.every((t) => Boolean(t.iconUrl))) return null;

  const titleVariants = Array.from(
    new Set(
      [
        trophiesData.psnEnglishTitle,
        game?.english_title,
        cleanGameNameForTrophyLookup(game?.title || ""),
        game?.title,
      ].filter(Boolean),
    ),
  );
  if (!titleVariants.length) return null;

  const slugs = buildFlexibleSlugs(titleVariants);
  const candidatePages = [];

  for (const s of slugs.slice(0, 3)) {
    candidatePages.push(
      `https://trofeospsn.com/guia-platino/${s}/`,
      `https://www.exophase.com/game/${s}-psn/trophies/es/`,
      `https://www.exophase.com/game/${s}-ps5/trophies/es/`,
      `https://www.exophase.com/game/${s}-ps4/trophies/es/`,
      `https://www.laps4.com/trofeos/${s}-ps5/`,
      `https://www.laps4.com/trofeos/${s}-ps4/`,
    );
  }

  // 2) Descubrir URL exacta de PSNProfiles / TrueTrophies en Yahoo ES / Bing (con variantes flexibles sin ":" ni "-")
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
          candidatePages.unshift(`${u}?lang=es`);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // continuar
  }

  let bestPairs = [];

  for (const pageUrl of Array.from(new Set(candidatePages)).slice(0, 5)) {
    try {
      const isPsnp = /psnprofiles\.com|exophase\.com/i.test(pageUrl);
      let html = "";
      try {
        html = await fetchExternalResource(pageUrl, {
          timeoutMs: 7000,
          allowShort: false,
          preferJinaReader: isPsnp,
        });
      } catch {
        if (!isPsnp) continue;
        html = await fetchExternalResource(`https://r.jina.ai/${pageUrl}`, {
          timeoutMs: 8500,
          allowShort: false,
          preferJinaReader: true,
        });
      }

      if (!html || /error 404|not found|no encontrada/i.test(html.slice(0, 2200))) continue;
      const doc = parseHtml(repairMojibake(html));
      const heading = cleanText(doc.querySelector("h1, .page h3")?.textContent || doc.title || pageUrl);
      if (!titleMatchesGameLoosely(titleVariants, heading) && !titleMatchesGameLoosely(titleVariants, pageUrl.replace(/-/g, " "))) {
        continue;
      }

      const pairs = extractNameAndPsIconPairsFromHtml(html, pageUrl);
      if (pairs.length > bestPairs.length) {
        bestPairs = pairs;
      }
      if (bestPairs.length >= Math.min(8, currentList.length * 0.5)) break;
    } catch {
      // probar siguiente página
    }
  }

  if (bestPairs.length === 0) return null;

  const byKey = new Map();
  for (const p of bestPairs) {
    if (p.key && !byKey.has(p.key)) byKey.set(p.key, p.iconUrl);
  }

  let updatedAny = false;
  const sameCountCanonical = Math.abs(bestPairs.length - currentList.length) <= 1;

  const updatedTrophies = currentList.map((t, idx) => {
    if (t.iconUrl) return t;
    const esK = trophyKey(t.name);
    const enK = t.enName ? trophyKey(t.enName) : "";

    let foundIcon = byKey.get(esK) || (enK ? byKey.get(enK) : null) || null;

    // Emparejamiento difuso por prefijo/palabras si difiere un signo de puntuación (ej. ":" vs "-")
    if (!foundIcon) {
      const hit = bestPairs.find(
        (p) =>
          p.key &&
          p.key.length >= 5 &&
          ((esK.length >= 5 && (p.key.includes(esK) || esK.includes(p.key))) ||
            (enK.length >= 5 && (p.key.includes(enK) || enK.includes(p.key)))),
      );
      if (hit) foundIcon = hit.iconUrl;
    }

    // Si es el Platino y la primera imagen de la lista PSN es el icono del Platino (L1.png / trofeo #1)
    if (!foundIcon && t.grade === "platinum" && bestPairs[0]?.iconUrl) {
      foundIcon = bestPairs[0].iconUrl;
    } else if (!foundIcon && sameCountCanonical && bestPairs[idx]?.iconUrl) {
      foundIcon = bestPairs[idx].iconUrl;
    }

    if (foundIcon) {
      updatedAny = true;
      return { ...t, iconUrl: foundIcon };
    }
    return t;
  });

  if (!updatedAny) return null;

  return {
    ...trophiesData,
    trophies: updatedTrophies,
    iconsResolved: updatedTrophies.every((t) => Boolean(t.iconUrl)),
  };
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
