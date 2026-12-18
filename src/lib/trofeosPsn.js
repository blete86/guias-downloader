/**
 * Motor Multi-Fuente de Trofeos PlayStation 100 % en Español (v19):
 *   1. LaPS4.com: Sondeo directo de /trofeos/<slug>-ps5/, /trofeos/<slug>-ps4/, /trofeos/<slug>/
 *      + fusión automática con su guía paso a paso del foro (/comunidad/threads/guia-trofeos-...).
 *   2. GamerBase.net: Soporte nativo de rutas reales /guias/<slug>-<id> (ignorando el ID numérico final
 *      al validar el título), extracción de JSON hidratado (Inertia/Next/Nuxt), DOM moderno y renderizado Jina.
 *   3. Respaldo Oficial PSN en Español: Exophase (/trophies/es/) y PSNProfiles (?lang=es), sincronizados
 *      con los servidores oficiales de Sony España (nombres, descripciones e iconos PNG oficiales en castellano).
 *   4. Completado cruzado de "Datos del Platino" (Horas, Dificultad, Partidas, Online, Perdibles, Trucos, PS Plus).
 */
import { fetchExternalResource, getCustomProxy, repairMojibake } from "./http";
import { parseHtml } from "./scrapers";
import {
  EDITION_KEYWORDS,
  extractEditionTokens,
  extractNumeralTokens,
  normalize,
  tokenizeGameTitle,
} from "./utils";

const LAPS4_BASE = "https://www.laps4.com";
const GAMERBASE_BASE = "https://gamerbase.net";
const EXOPHASE_BASE = "https://www.exophase.com";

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

function cleanText(str) {
  return repairMojibake(str || "").replace(/\s+/g, " ").trim();
}

/**
 * Limpia encabezados y slugs de URLs reales como:
 *  - https://www.laps4.com/trofeos/the-witcher-3-wild-hunt-ps4/
 *  - https://gamerbase.net/guias/the-witcher-3-wild-hunt-294
 *  - https://www.exophase.com/game/the-witcher-3-wild-hunt-ps4/trophies/es/
 */
export function cleanSlugOrHeadingToGameName(rawInput = "", isUrlSlug = false) {
  let s = cleanText(rawInput);
  if (isUrlSlug) {
    s = s
      .replace(/\.\d+\/?$/, "") // IDs de hilos XenForo (.12345/)
      .replace(/-(?:ps5-ps4|ps4-ps5|ps5|ps4|ps3|psn|ps-vita)$/i, "") // sufijos de consola en slug
      .replace(/-\d{2,6}$/, ""); // ID numérico de base de datos al final (ej. -294 en gamerbase)
    s = s.replace(/-/g, " ");
  }

  return s
    .replace(/^\[?gu[íi]a\s+(?:de\s+)?trofeos\]?\s*[:\-–]?\s*/i, "")
    .replace(/^gu[íi]a\s+(?:de\s+)?(?:trofeos\s+|platino\s+)+(?:de\s+|para\s+)?/i, "")
    .replace(/^gu[íi]a\s+(?:completa\s+)?(?:de\s+)?/i, "")
    .replace(/^lista\s+de\s+trofeos\s+(?:de\s+)?/i, "")
    .replace(/^trofeos\s+(?:de\s+)?/i, "")
    .replace(/\s+(?:trophies|trofeos)\s*$/i, "")
    .replace(/\s+(?:en\s+|para\s+)?(?:ps5|ps4|ps3|psn|playstation\s*5|playstation\s*4)(?:\s*[\/y&,-]\s*(?:ps4|ps5))?.*$/i, "")
    .replace(/\s*[-–|•]\s*(?:laps4|gamerbase|exophase|psnprofiles|powerpyx).*$/i, "")
    .replace(/\s*\((?:ps4|ps5|psn|espa[ñn]ol|gu[íi]a[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isTrofeosCandidateMatch(targetTitle, candidateTitleOrSlug, { isSlug = false } = {}) {
  const cleanTarget = cleanSlugOrHeadingToGameName(targetTitle, false);
  let cleanCand = cleanSlugOrHeadingToGameName(candidateTitleOrSlug, isSlug);

  // En slugs tipo gamerbase (/guias/elden-ring-18), si termina en un número <= 30 que NO está en el título buscado, quitar ese ID final
  if (isSlug) {
    const tNums = extractNumeralTokens(cleanTarget);
    const trailingIdMatch = String(candidateTitleOrSlug || "").match(/^(.*)-(\d{1,6})$/);
    if (trailingIdMatch && !tNums.includes(trailingIdMatch[2])) {
      cleanCand = cleanSlugOrHeadingToGameName(trailingIdMatch[1], true);
    }
  }

  if (!cleanTarget || !cleanCand) return false;

  const targetNums = extractNumeralTokens(cleanTarget);
  const candNums = extractNumeralTokens(cleanCand);
  if (targetNums.length !== candNums.length) return false;
  if (!targetNums.every((n) => candNums.includes(n))) return false;

  const baseTarget = tokenizeGameTitle(cleanTarget, { dropConnectors: true }).filter(
    (t) => !EDITION_KEYWORDS.has(t) && !/^\d+$/.test(t) && t !== "hd" && t !== "2d",
  );
  const candTokens = tokenizeGameTitle(cleanCand, { dropConnectors: true });
  if (baseTarget.length === 0) return false;

  const matchedBase = baseTarget.filter((bt) =>
    candTokens.some((ct) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
  );
  if (matchedBase.length < Math.ceil(baseTarget.length * 0.75)) {
    return false;
  }

  const extraNonEditionCand = candTokens.filter(
    (ct) =>
      !EDITION_KEYWORDS.has(ct) &&
      !/^\d+$/.test(ct) &&
      !["ps4", "ps5", "ps3", "psn", "trofeos", "trophies", "platino", "guia", "guias", "lista", "comunidad", "threads", "juegos", "game", "hd", "2d", "espanol", "es"].includes(ct) &&
      !baseTarget.some((bt) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
  );
  if (baseTarget.length <= 2 && extraNonEditionCand.length >= 2) {
    return false;
  }

  const targetEd = extractEditionTokens(cleanTarget);
  const candEd = extractEditionTokens(cleanCand);
  for (const strictMarker of ["reimagined", "rebirth", "reload"]) {
    if (targetEd.includes(strictMarker) !== candEd.includes(strictMarker)) {
      return false;
    }
  }

  return true;
}

function extractSlugFromTrophyUrl(rawUrl = "") {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    // Exophase: /game/<slug>/trophies/es/
    const gameIdx = parts.findIndex((p) => p.toLowerCase() === "game");
    if (gameIdx !== -1 && parts[gameIdx + 1]) return parts[gameIdx + 1];
    // PSNProfiles: /trophies/<id>-<slug>
    const trIdx = parts.findIndex((p) => p.toLowerCase() === "trophies");
    if (trIdx !== -1 && parts[trIdx + 1]) return parts[trIdx + 1].replace(/^\d+-/, "");
    return parts[parts.length - 1] || "";
  } catch {
    return rawUrl;
  }
}

function scoreCandidateMatch(targetTitle, candidateTitle = "", candidateUrl = "") {
  const slugPart = extractSlugFromTrophyUrl(candidateUrl);
  const byTitle = candidateTitle ? isTrofeosCandidateMatch(targetTitle, candidateTitle, { isSlug: false }) : false;
  const bySlug = slugPart ? isTrofeosCandidateMatch(targetTitle, slugPart, { isSlug: true }) : false;
  if (!byTitle && !bySlug) return -1;

  const tToks = tokenizeGameTitle(cleanSlugOrHeadingToGameName(targetTitle, false), { dropConnectors: true });
  const cToks = tokenizeGameTitle(
    byTitle ? cleanSlugOrHeadingToGameName(candidateTitle, false) : cleanSlugOrHeadingToGameName(slugPart, true),
    { dropConnectors: true },
  );

  let score = 50;
  if (tToks.join(" ") === cToks.join(" ")) score += 80;
  const overlap = tToks.filter((t) => cToks.includes(t)).length;
  score += overlap * 16;
  score -= Math.abs(cToks.length - tToks.length) * 6;

  if (/\/guias\/|guia[-_\s]*trofeos|guia[-_\s]*platino|\/trofeos\//i.test(`${candidateTitle} ${candidateUrl}`)) {
    score += 30;
  }
  return score;
}

export function buildSlugVariants(rawTitle) {
  const clean = repairMojibake(rawTitle || "")
    .replace(/^\s*gu[ií]a\s+/i, "")
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*\((?:PS5|PS4|PlayStation[^)]*|PC|Xbox[^)]*|Switch[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const makeSlug = (str, ampRep = " ") =>
    (str || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, ampRep)
      .replace(/['’`:.]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const list = [
    makeSlug(clean, " "),
    makeSlug(clean, " and "),
    makeSlug(clean, " y "),
  ];

  // Si tiene números romanos, añadir también variante con número arábigo (ej. "the-witcher-iii" <-> "the-witcher-3")
  const romanSwapped = clean
    .replace(/\bIII\b/g, "3")
    .replace(/\bII\b/g, "2")
    .replace(/\bIV\b/g, "4")
    .replace(/\bVII\b/g, "7")
    .replace(/\bVIII\b/g, "8");
  if (romanSwapped !== clean) list.push(makeSlug(romanSwapped, " "));

  if (clean.includes(":")) {
    const [head, tail] = clean.split(":");
    if (tail && !/\b(?:remake|reimagined|remaster|hd-2d|rebirth|reload)\b/i.test(tail)) {
      list.push(makeSlug(head, " "));
    }
  }

  return Array.from(new Set(list.filter((s) => s && s.length >= 2)));
}

function detectGradeFromHint(text = "", extraHint = "") {
  const combined = `${text} ${extraHint}`.toLowerCase();
  if (/\bplatino\b|platinum|exo-platinum|trophy_platinum|icon[-_]?plat/i.test(combined)) return "platinum";
  if (/\boro\b|\bgold\b|exo-gold|trophy_gold|icon[-_]?gold|icon[-_]?oro/i.test(combined)) return "gold";
  if (/\bplata\b|\bsilver\b|exo-silver|trophy_silver|icon[-_]?silver|icon[-_]?plata/i.test(combined)) return "silver";
  if (/\bbronce\b|\bbronze\b|exo-bronze|trophy_bronze|icon[-_]?bronze|icon[-_]?bronce/i.test(combined)) return "bronze";
  return null;
}

function resolveImgCandidateUrl(imgEl, baseUrl) {
  if (!imgEl) return null;

  const pickFirstFromSrcset = (ss) => {
    if (!ss) return "";
    const parts = ss
      .split(",")
      .map((s) => s.trim().split(/\s+/)[0])
      .filter((u) => u && !u.startsWith("data:"));
    return parts[parts.length - 1] || parts[0] || "";
  };

  const candidates = [
    imgEl.getAttribute("data-src"),
    imgEl.getAttribute("data-lazy-src"),
    imgEl.getAttribute("data-original"),
    imgEl.getAttribute("data-image"),
    pickFirstFromSrcset(imgEl.getAttribute("data-srcset")),
    pickFirstFromSrcset(imgEl.getAttribute("srcset")),
    pickFirstFromSrcset(imgEl.closest("picture")?.querySelector("source[srcset]")?.getAttribute("srcset")),
    imgEl.getAttribute("src"),
  ].filter(Boolean);

  for (let raw of candidates) {
    raw = raw.trim();
    if (!raw || raw.startsWith("data:image/svg") || raw.startsWith("data:image/gif")) continue;
    try {
      let full = new URL(raw.startsWith("//") ? `https:${raw}` : raw, baseUrl).href;
      // Si es un wrapper Next.js /_next/image?url=..., desenvolver la imagen real o mantener URL absoluta
      if (full.includes("/_next/image")) {
        const u = new URL(full);
        const inner = u.searchParams.get("url");
        if (inner) {
          full = new URL(inner, baseUrl).href;
        }
      }
      return full;
    } catch {
      // siguiente candidato
    }
  }
  return null;
}

function isGradeCupOrUiDecorationImage(imgUrl = "", alt = "", cls = "", width = 0, height = 0) {
  const low = `${imgUrl} ${alt} ${cls}`.toLowerCase();
  if (!imgUrl || imgUrl.startsWith("data:")) return true;
  if (/smilies|smiley|emoticon|avatar|user[-_]?icon|logo|site[-_]?brand|banner|ads|advert|pixel|blank|spacer|button|arrow|star|rating|flag|pegi|esrb/i.test(low)) {
    return true;
  }
  const fileName = low.split("/").pop()?.split("?")[0] || "";
  if (/^(?:icon[-_]?)?(?:platino|platinum|oro|gold|plata|silver|bronce|bronze|hidden|oculto)(?:[-_]?\d*|[-_]?trophy|[-_]?icon|[-_]?sm|[-_]?lg)?\.(?:png|gif|svg|webp|jpg)$/i.test(fileName)) {
    return true;
  }
  // Las copitas pequeñas de grado en PSNProfiles/LaPS4 suelen medir <= 24px
  if ((width > 0 && width <= 24) || (height > 0 && height <= 24)) {
    return true;
  }
  return false;
}

function extractRealTrophyArtworkImg(container, baseUrl) {
  if (!container) return null;

  for (const img of container.querySelectorAll("img")) {
    const fullUrl = resolveImgCandidateUrl(img, baseUrl);
    if (!fullUrl) continue;
    const w = parseInt(img.getAttribute("width") || "0", 10);
    const h = parseInt(img.getAttribute("height") || "0", 10);
    const alt = img.getAttribute("alt") || "";
    const cls = img.className || "";

    if (isGradeCupOrUiDecorationImage(fullUrl, alt, cls, w, h)) continue;
    // Ignorar capturas panorámicas grandes de gameplay dentro de la guía (> 360px y horizontales)
    if (w > 360 && h > 0 && w > h * 1.45) continue;
    if (/youtube\.com|ytimg\.com/i.test(fullUrl)) continue;
    return fullUrl;
  }

  // Soporte para iconos puestos como background-image en div/span
  for (const bgEl of container.querySelectorAll("[style*='background-image']")) {
    const st = bgEl.getAttribute("style") || "";
    const m = st.match(/url\(['"]?([^'")]+)['"]?\)/i);
    if (m && m[1]) {
      try {
        const full = new URL(m[1], baseUrl).href;
        if (!isGradeCupOrUiDecorationImage(full, "", bgEl.className || "", 0, 0)) {
          return full;
        }
      } catch {
        // ignore
      }
    }
  }

  return null;
}

// ------------------------------------------------ Extracción de Datos del Platino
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

export function parsePlatinumSpecsUniversal(doc, plainBody) {
  const specs = createEmptySpecs();

  const structuredLines = [];
  if (doc) {
    for (const el of doc.querySelectorAll("tr, li, p, div, dd, dt")) {
      if (el.children.length > 6) continue;
      const t = cleanText(el.textContent || "");
      if (t && t.length >= 3 && t.length <= 200) structuredLines.push(t);
    }
  }
  const blob = `${structuredLines.join("\n")}\n${plainBody || ""}`;

  const patterns = [
    {
      key: "hours",
      regexes: [
        /(?:Duraci[óo]n\s+estimada(?:\s+para\s+el\s+platino)?|Horas\s+(?:del\s+Platino|estimadas|aproximadas)|Tiempo\s+(?:estimado\s+)?(?:para\s+el\s+platino|del\s+platino)?|Approximate\s+amount\s+of\s+time\s+to\s+platinum|Estimated\s+time\s+to\s+platinum)\s*[:\-–]?\s*(\d+(?:\s*[-–a]\s*\d+)?\s*(?:horas|hrs?|hours?|h)?|\+\s*\d+\s*(?:horas|h)?)/i,
      ],
    },
    {
      key: "difficulty",
      regexes: [
        /(?:Dificultad(?:\s+del\s+Platino|\s+estimada)?|Estimated\s+trophy\s+difficulty|Trophy\s+Difficulty)\s*[:\-–]?\s*(\d+(?:[.,]\d+)?\s*(?:\/\s*10|sobre\s+10)?)/i,
      ],
    },
    {
      key: "minPlaythroughs",
      regexes: [
        /(?:M[íi]nimo\s+de\s+Partidas(?:\s+para\s+el\s+Platino)?|Partidas\s+m[íi]nimas|Partidas\s+necesarias|N[úu]mero\s+de\s+partidas|Minimum\s+number\s+of\s+playthroughs(?:\s+needed)?)\s*[:\-–]?\s*(\d+(?:\s*\+\s*[a-zA-Záéíóúñ\s]{2,18})?)/i,
      ],
    },
    {
      key: "onlineTrophies",
      regexes: [
        /Trofeos\s+(?:Online|Multijugador|en\s+l[íi]nea)\s*[:\-–]?\s*(\d+|Ninguno|No\s+tiene|NO|SI|S[ÍI])/i,
        /Online\s+Trophies\s*[:\-–]?\s*(\d+|None|No|Yes)/i,
      ],
    },
    {
      key: "missableTrophies",
      regexes: [
        /(?:Trofeos\s+Perdibles|Number\s+of\s+missable\s+trophies|Missable\s+Trophies)\s*[:\-–]?\s*(\d+|Ninguno|No\s+tiene|None|NO|SI|S[ÍI])/i,
      ],
    },
    {
      key: "difficultyAffects",
      regexes: [
        /(?:¿?Influye\s+la\s+dificultad(?:\s+en\s+los\s+trofeos)?\??|¿?Afecta\s+la\s+dificultad[^:?]*\??|Does\s+difficulty\s+affect\s+trophies\??)\s*[:\-–]?\s*(S[ÍI]|SI|NO|Yes|No)/i,
      ],
    },
    {
      key: "cheatsAffect",
      regexes: [
        /(?:¿?Activar\s+los\s+trucos\s+afecta(?:\s+a\s+los\s+trofeos)?\??|¿?Los\s+trucos\s+desactivan[^:?]*\??|Do\s+cheats\s+disable\s+trophies\??)\s*[:\-–]?\s*(S[ÍI]|SI|NO|No\s+hay\s+trucos|No\s+known\s+cheats|None|Yes|No|--)/i,
      ],
    },
    {
      key: "requiresPsPlus",
      regexes: [
        /(?:Requiere\s+PS\s*Plus|PS\s*Plus\s+(?:necesario|requerido)|Pase\s+Online\s*\/\s*PS\s*Plus|PS\s*Plus\s+required)\s*[:\-–]?\s*(S[ÍI]|SI|NO|Yes|No)/i,
      ],
    },
  ];

  const normalizeSpecValue = (rawVal, key) => {
    let v = cleanText(rawVal || "");
    if (!v) return "--";
    if (/^(?:Dificultad|M[íi]nimo|Trofeos|¿Influye|¿Activar|Requiere|Duraci[óo]n)/i.test(v)) return "--";
    if (key === "difficulty") {
      v = v.replace(/\s+sobre\s+10/i, "/10").replace(/\s*\/\s*10/, "/10");
    }
    if (key === "hours") {
      v = v.replace(/hours?|hrs?/i, "h").replace(/horas/i, "h").replace(/\s+h\b/i, "h");
    }
    if (/^(?:ninguno|none|no\s+tiene)$/i.test(v)) return "0";
    if (/^(?:no\s+hay\s+trucos|no\s+known\s+cheats)$/i.test(v)) return "NO";
    if (/^yes$/i.test(v)) return "SI";
    if (/^s[íi]$/i.test(v)) return "SI";
    if (/^no$/i.test(v)) return "NO";
    return v.replace(/[.;,]+$/, "").trim() || "--";
  };

  for (const p of patterns) {
    for (const re of p.regexes) {
      const m = blob.match(re);
      if (m && m[1]) {
        const cleanVal = normalizeSpecValue(m[1], p.key);
        if (cleanVal !== "--") {
          specs[p.key] = cleanVal;
          break;
        }
      }
    }
  }

  if (specs.missableTrophies === "--") {
    const listMatch = blob.match(/Trofeos\s+Perdibles\s*:\s*([^\n]{3,180})/i);
    if (listMatch && listMatch[1]) {
      const txt = cleanText(listMatch[1]);
      if (/ninguno|no\s+hay|no\s+tiene|^no\b/i.test(txt)) {
        specs.missableTrophies = "0";
      } else if (!/dificultad|partidas|online|trucos/i.test(txt)) {
        const quoted = [...txt.matchAll(/["«“]([^"»”]+)["»”]/g)];
        if (quoted.length > 0) specs.missableTrophies = String(quoted.length);
      }
    }
  }

  if (specs.onlineTrophies === "0" && specs.requiresPsPlus === "--") {
    specs.requiresPsPlus = "NO";
  }

  return specs;
}

function tallyTrophyCounts(plainBody, trophies) {
  const counts = { platinum: null, gold: null, silver: null, bronze: null };

  if (trophies.length > 0) {
    const tallied = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
    for (const t of trophies) {
      if (t.grade in tallied) tallied[t.grade] += 1;
    }
    if (tallied.gold + tallied.silver + tallied.bronze > 0) {
      return {
        platinum: tallied.platinum || 1,
        gold: tallied.gold,
        silver: tallied.silver,
        bronze: tallied.bronze,
      };
    }
  }

  const mPlat = plainBody.match(/(\d{1,2})\s*Platino/i) || plainBody.match(/Platino\s*[:\-]?\s*(\d{1,2})\b/i);
  const mGold = plainBody.match(/(\d{1,3})\s*Oro/i) || plainBody.match(/Oro\s*[:\-]?\s*(\d{1,3})\b/i);
  const mSilv = plainBody.match(/(\d{1,3})\s*Plata/i) || plainBody.match(/Plata\s*[:\-]?\s*(\d{1,3})\b/i);
  const mBron = plainBody.match(/(\d{1,3})\s*Bronce/i) || plainBody.match(/Bronce\s*[:\-]?\s*(\d{1,3})\b/i);

  counts.platinum = mPlat ? parseInt(mPlat[1], 10) : 1;
  counts.gold = mGold ? parseInt(mGold[1], 10) : 0;
  counts.silver = mSilv ? parseInt(mSilv[1], 10) : 0;
  counts.bronze = mBron ? parseInt(mBron[1], 10) : 0;
  return counts;
}

// ------------------------------------------------ Capa A: Extractor de JSON Hidratado (Laravel Inertia / Next.js / Nuxt)
function extractFromHydrationJson(rawHtml, pageUrl) {
  const trophies = [];
  const specs = createEmptySpecs();
  if (!rawHtml) return { trophies, specs };

  const jsonPayloads = [];

  // 1) Atributo data-page="{&quot;component&quot;:...}" (Laravel + Inertia / Vue, muy común en portales modernos como GamerBase)
  const dataPageMatch = rawHtml.match(/data-page=["']([^"']+)["']/i);
  if (dataPageMatch && dataPageMatch[1]) {
    try {
      const unescaped = dataPageMatch[1]
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
      jsonPayloads.push(JSON.parse(unescaped));
    } catch {
      // ignore
    }
  }

  // 2) <script id="__NEXT_DATA__">
  const nextMatch = rawHtml.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch && nextMatch[1]) {
    try {
      jsonPayloads.push(JSON.parse(nextMatch[1]));
    } catch {
      // ignore
    }
  }

  const seenNames = new Set();

  const walkJson = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 9) return;

    if (Array.isArray(node)) {
      // Verificar si este array parece una lista de objetos de trofeo
      for (const item of node) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const rawName = item.name || item.nombre || item.title || item.titulo;
          const rawDesc = item.description || item.descripcion || item.requirement || item.requisito || item.summary;
          const rawHow = item.guide || item.guia || item.how_to || item.howTo || item.explanation || item.explicacion || item.content || item.contenido || item.walkthrough;
          const rawGrade = String(item.type || item.tipo || item.grade || item.grado || item.rarity || item.categoria || "");
          const rawIcon = item.icon || item.icono || item.image || item.imagen || item.icon_url || item.iconUrl || item.img;

          const grade = detectGradeFromHint(rawGrade, String(rawIcon || ""));
          const looksLikeTrophy =
            typeof rawName === "string" &&
            rawName.length >= 2 &&
            rawName.length <= 120 &&
            (grade !== null || (typeof rawDesc === "string" && typeof rawIcon === "string" && /trofeo|trophy|psn|award/i.test(`${rawIcon} ${JSON.stringify(item).slice(0, 200)}`)));

          if (looksLikeTrophy) {
            const cleanName = cleanText(rawName);
            const key = normalize(cleanName);
            if (key && !seenNames.has(key)) {
              seenNames.add(key);
              let fullIcon = null;
              if (typeof rawIcon === "string" && rawIcon.trim()) {
                try {
                  fullIcon = new URL(rawIcon.startsWith("//") ? `https:${rawIcon}` : rawIcon, pageUrl).href;
                } catch {
                  fullIcon = null;
                }
              }
              const cleanReq = typeof rawDesc === "string" ? cleanText(rawDesc.replace(/<[^>]+>/g, " ")) : "";
              const cleanHow = typeof rawHow === "string" ? cleanText(rawHow.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, " ")) : "";
              const ctx = `${cleanName} ${cleanReq} ${cleanHow} ${JSON.stringify(item)}`;

              trophies.push({
                id: `${key.replace(/\s+/g, "-").slice(0, 48)}-${trophies.length + 1}`,
                name: cleanName,
                grade: grade || (trophies.length === 0 ? "platinum" : "bronze"),
                iconUrl: fullIcon,
                requirement: cleanReq,
                howTo: cleanHow !== cleanReq ? cleanHow : "",
                detailUrl: null,
                tags: [
                  item.missable || item.perdible || /\bperdible\b/i.test(ctx) ? "Perdible" : null,
                  item.online || /\bonline\b|multijugador/i.test(ctx) ? "Online" : null,
                  item.story || /\bhistoria\b/i.test(ctx) ? "Historia" : null,
                ].filter(Boolean),
              });
            }
          }
        }
        walkJson(item, depth + 1);
      }
      return;
    }

    // Extraer metadatos del platino si aparecen como propiedades JSON
    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      if ((typeof v === "string" || typeof v === "number") && String(v).trim()) {
        const sv = String(v).trim();
        if (specs.hours === "--" && /^(?:hours|horas|duration|duracion|platinum_hours|estimated_hours|time_to_beat)$/.test(kl)) {
          specs.hours = /^\d+$/.test(sv) ? `${sv}h` : sv;
        } else if (specs.difficulty === "--" && /^(?:difficulty|dificultad|platinum_difficulty)$/.test(kl)) {
          specs.difficulty = /^\d+$/.test(sv) ? `${sv}/10` : sv;
        } else if (specs.minPlaythroughs === "--" && /^(?:playthroughs|partidas|min_playthroughs|partidas_minimas)$/.test(kl)) {
          specs.minPlaythroughs = sv;
        } else if (specs.missableTrophies === "--" && /^(?:missable|perdibles|missable_trophies|trofeos_perdibles)$/.test(kl)) {
          specs.missableTrophies = sv;
        } else if (specs.onlineTrophies === "--" && /^(?:online_trophies|trofeos_online)$/.test(kl)) {
          specs.onlineTrophies = sv;
        }
      } else if (v && typeof v === "object") {
        walkJson(v, depth + 1);
      }
    }
  };

  for (const p of jsonPayloads) walkJson(p, 0);
  return { trophies, specs };
}

// ------------------------------------------------ Capas B, C y D: Extractor Universal DOM + Anclaje por Imagen + Markdown
export function extractTrophiesFromDocument(doc, pageUrl, rawHtml = "") {
  // 1) Probar primero datos JSON hidratados si existen (GamerBase / SPAs modernas)
  if (rawHtml) {
    const fromJson = extractFromHydrationJson(rawHtml, pageUrl);
    if (fromJson.trophies.length >= 4) {
      return fromJson.trophies;
    }
  }

  const trophies = [];
  const seenNames = new Set();

  const pushTrophy = ({ name, grade, requirement, howTo, iconUrl, detailUrl, rawContext }) => {
    const cleanName = cleanText(name)
      .replace(/^Trofeo\s+(?:de\s+)?(?:Platino|Oro|Plata|Bronce)\s*[:\-–]?\s*/i, "")
      .replace(/\s*\((?:Platino|Oro|Plata|Bronce)\)\s*$/i, "")
      .replace(/^\d+\s*[.\-–)]\s*/, "")
      .trim();

    if (!cleanName || cleanName.length < 2 || cleanName.length > 130) return;
    if (/^(?:informaci[óo]n\s+general|datos\s+del\s+platino|hoja\s+de\s+ruta|consejos|introducci[óo]n|plan\s+de\s+trabajo|trofeos\s+(?:de\s+)?(?:bronce|plata|oro|platino)|comentarios|compartir|relacionados|juegos\s+similares)$/i.test(cleanName)) {
      return;
    }

    const key = normalize(cleanName);
    if (!key || seenNames.has(key)) return;
    seenNames.add(key);

    const ctx = `${cleanName} ${requirement || ""} ${howTo || ""} ${rawContext || ""}`;
    const tags = [
      /\bperdible\b|missable/i.test(ctx) ? "Perdible" : null,
      /\bonline\b|multijugador|cooperativo\s+online/i.test(ctx) ? "Online" : null,
      /\bhistoria\b|story\s+related/i.test(ctx) ? "Historia" : null,
      /\bcoleccionable\b|acumulativo/i.test(ctx) ? "Acumulativo" : null,
    ].filter(Boolean);

    trophies.push({
      id: `${key.replace(/\s+/g, "-").slice(0, 48)}-${trophies.length + 1}`,
      name: cleanName,
      grade: grade || (trophies.length === 0 ? "platinum" : "bronze"),
      iconUrl: iconUrl || null,
      requirement: cleanText(requirement || ""),
      howTo: (howTo || "").trim(),
      detailUrl: detailUrl || null,
      tags,
    });
  };

  const extractCardFields = (card) => {
    const iconUrl = extractRealTrophyArtworkImg(card, pageUrl);
    if (!iconUrl) return null;

    // Buscar título del trofeo (Exophase usa a / h3 / .award-title; LaPS4 usa strong / b / h3 / a; PSNProfiles usa a.title; GamerBase usa h3 / h4 / strong / div font-bold)
    const headingCandidates = Array.from(
      card.querySelectorAll(
        ".award-title, a.title, [class*='trophy-title'], [class*='trofeo-titulo'], [class*='title'], [class*='nombre'], h2, h3, h4, h5, strong, b, a[href*='trofeo'], a[href*='trophy']",
      ),
    );

    let name = "";
    for (const hEl of headingCandidates) {
      const cand = cleanText(hEl.textContent || "");
      if (!cand || cand.length < 2 || cand.length > 125) continue;
      if (/^(?:Bronce|Plata|Oro|Platino|Bronze|Silver|Gold|Platinum|Oculto|Hidden|Secreto|\d+(?:[.,]\d+)?\s*%?)$/i.test(cand)) {
        continue;
      }
      name = cand;
      break;
    }
    if (!name) return null;

    const allBadgesHint = [
      card.className || "",
      ...Array.from(card.querySelectorAll("img, i, span, svg, div")).map(
        (el) => `${el.className || ""} ${el.getAttribute?.("alt") || ""} ${el.getAttribute?.("title") || ""} ${el.getAttribute?.("src") || ""}`,
      ),
    ].join(" ");
    const cardText = cleanText(card.textContent || "");
    const grade = detectGradeFromHint(cardText.slice(0, 260), allBadgesHint);

    const textParts = [];
    for (const leaf of card.querySelectorAll(".award-description, p, td, div, span, blockquote, li")) {
      if (leaf.querySelector("p, td, div, table, blockquote, ul, ol")) continue;
      const t = cleanText(leaf.textContent || "");
      if (!t || t === name || t.length < 4) continue;
      if (/^(?:Bronce|Plata|Oro|Platino|Bronze|Silver|Gold|Platinum|Trofeo\s+oculto|Ultra\s+Rare|Very\s+Rare|Rare|Common|Muy\s+raro|Raro|Com[úu]n|\d+(?:[.,]\d+)?\s*%?)$/i.test(t)) {
        continue;
      }
      if (!textParts.some((existing) => existing.includes(t) || t.includes(existing))) {
        textParts.push(t);
      } else {
        // Si el nuevo texto es más largo y contiene al anterior, reemplazar por el más completo
        const idx = textParts.findIndex((existing) => t.length > existing.length && t.includes(existing));
        if (idx !== -1) textParts[idx] = t;
      }
    }

    if (textParts.length === 0 && cardText.length > name.length + 6) {
      const rest = cardText.replace(name, "").trim();
      if (rest) textParts.push(rest);
    }

    const detailHref = card.querySelector("a[href*='trofeo'], a[href*='trophy']")?.getAttribute("href");
    let detailUrl = null;
    if (detailHref) {
      try {
        const u = new URL(detailHref, pageUrl).href;
        if (u !== pageUrl) detailUrl = u;
      } catch {
        detailUrl = null;
      }
    }

    return {
      name,
      grade,
      iconUrl,
      requirement: textParts[0] || "",
      howTo: textParts.slice(1).join("\n"),
      detailUrl,
      rawContext: cardText,
    };
  };

  // 2) Capa B: Selectores semánticos (Exophase li.award, LaPS4 tr / .trofeo, PSNProfiles tr, GamerBase li / article / card)
  // Excluyendo contenedores padre que envuelvan múltiples trofeos!
  const semanticSelector = "li.award, [class*='award-item'], tr, [class*='trophy'], [class*='trofeo'], article, .entry-content li";
  const semanticNodes = Array.from(doc.querySelectorAll(semanticSelector));

  for (const node of semanticNodes) {
    // Si este nodo contiene >= 2 descendientes que también tienen su propio icono real de trofeo, es un contenedor envolvente, NO una fila individual!
    let childWithArtworkCount = 0;
    for (const child of node.children) {
      if (extractRealTrophyArtworkImg(child, pageUrl)) {
        childWithArtworkCount += 1;
        if (childWithArtworkCount >= 2) break;
      }
    }
    // Atención: una fila <tr> tiene <td>1: img</td> y <td>2: texto</td> (solo 1 hijo con imagen -> childWithArtworkCount === 1 -> VÁLIDO!).
    // En cambio <div class="trofeos-lista"> tiene 50 hijos <div class="item"> cada uno con su imagen -> childWithArtworkCount >= 2 -> SE SALTA EL CONTENEDOR!
    if (childWithArtworkCount >= 2) continue;

    // También comprobar un nivel más profundo (p. ej. <div class="trofeos"> -> <div class="grid"> -> 50 cards)
    const allArtImgsInside = Array.from(node.querySelectorAll("img")).filter((im) => {
      const u = resolveImgCandidateUrl(im, pageUrl);
      if (!u) return false;
      const w = parseInt(im.getAttribute("width") || "0", 10);
      const h = parseInt(im.getAttribute("height") || "0", 10);
      return !isGradeCupOrUiDecorationImage(u, im.getAttribute("alt") || "", im.className || "", w, h);
    });
    if (allArtImgsInside.length >= 3) continue;

    const extracted = extractCardFields(node);
    if (extracted) pushTrophy(extracted);
  }

  // 3) Capa C: Detector estructural anclado por imagen (para webs con Tailwind / CSS Modules como GamerBase donde las tarjetas son <div class="flex ..."> sin clase 'trofeo')
  if (trophies.length < 5) {
    const candidateImgs = [];
    for (const img of doc.querySelectorAll("img")) {
      const u = resolveImgCandidateUrl(img, pageUrl);
      if (!u) continue;
      const w = parseInt(img.getAttribute("width") || "0", 10);
      const h = parseInt(img.getAttribute("height") || "0", 10);
      if (isGradeCupOrUiDecorationImage(u, img.getAttribute("alt") || "", img.className || "", w, h)) continue;
      if (w > 360 && h > 0 && w > h * 1.45) continue;
      candidateImgs.push({ img, url: u });
    }

    if (candidateImgs.length >= 5) {
      const imgSet = new Set(candidateImgs.map((c) => c.img));
      const usedCards = new Set();

      for (const { img } of candidateImgs) {
        // Subir hasta el contenedor más alto que contenga ÚNICAMENTE este icono de trofeo (y ningún otro del conjunto)
        let card = img.parentElement;
        let cur = card;
        let steps = 0;
        while (cur && cur !== doc.body && steps < 6) {
          const otherImgs = Array.from(cur.querySelectorAll("img")).filter((other) => other !== img && imgSet.has(other));
          if (otherImgs.length > 0) break;
          card = cur;
          cur = cur.parentElement;
          steps += 1;
        }

        if (!card || usedCards.has(card)) continue;
        usedCards.add(card);
        const extracted = extractCardFields(card);
        if (extracted) pushTrophy(extracted);
      }
    }
  }

  // 4) Capa D: Guías redactadas por encabezados (hilos de foro de LaPS4 o artículos de guía)
  if (trophies.length < 4) {
    let currentSectionGrade = null;
    for (const el of doc.querySelectorAll("h2, h3, h4")) {
      const txt = cleanText(el.textContent || "");
      if (/^trofeos?\s+(?:de\s+)?(bronce|plata|oro|platino)$/i.test(txt)) {
        currentSectionGrade = detectGradeFromHint(txt, "");
        continue;
      }
      const g = detectGradeFromHint(txt, el.className || "") || currentSectionGrade;
      const iconInHeader =
        extractRealTrophyArtworkImg(el, pageUrl) || extractRealTrophyArtworkImg(el.nextElementSibling, pageUrl);
      const descLines = [];
      let sib = el.nextElementSibling;
      let steps = 0;
      while (sib && !/^H[1-4]$/.test(sib.tagName) && steps < 8) {
        const st = cleanText(sib.textContent || "");
        if (st && st.length >= 5) descLines.push(st);
        sib = sib.nextElementSibling;
        steps += 1;
      }
      if ((g || iconInHeader) && descLines.length > 0) {
        pushTrophy({
          name: txt,
          grade: g || "bronze",
          iconUrl: iconInHeader,
          requirement: descLines[0] || "",
          howTo: descLines.slice(1).join("\n"),
          rawContext: descLines.join(" "),
        });
      }
    }
  }

  return trophies;
}

/**
 * Si una página es una SPA pura en cliente (como ciertas vistas de GamerBase) y el HTML crudo venía vacío,
 * obtiene la versión renderizada con navegador headless vía Jina Reader (HTML renderizado).
 */
async function fetchHtmlWithRenderedFallback(url) {
  let html = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false, preferJinaReader: false });
  const clean1 = repairMojibake(html);
  const doc1 = parseHtml(clean1);
  const trophies1 = extractTrophiesFromDocument(doc1, url, clean1);

  if (trophies1.length >= 4) {
    return { cleanHtml: clean1, doc: doc1, trophies: trophies1 };
  }

  // Reintentar con Jina Reader en modo HTML renderizado (ejecuta JS de la SPA antes de devolver el DOM)
  try {
    const renderedHtml = await fetchExternalResource(`https://r.jina.ai/${url}`, {
      timeoutMs: 12500,
      allowShort: false,
      preferJinaReader: true,
    });
    const clean2 = repairMojibake(renderedHtml);
    const doc2 = parseHtml(clean2);
    const trophies2 = extractTrophiesFromDocument(doc2, url, clean2);
    if (trophies2.length > trophies1.length) {
      return { cleanHtml: clean2, doc: doc2, trophies: trophies2 };
    }
  } catch {
    // conservar resultado inicial
  }

  return { cleanHtml: clean1, doc: doc1, trophies: trophies1 };
}

// ------------------------------------------------ Descubrimiento por Worker + Motores de Respaldo
async function discoverViaWorkerEdge(queryTitle) {
  const rawWorker = getCustomProxy();
  if (!rawWorker || !queryTitle) return null;
  try {
    const baseWorker = rawWorker
      .replace(/\{url\}/gi, "")
      .replace(/[?&]url=$/i, "")
      .replace(/\?$/, "")
      .replace(/\/+$/, "");
    const res = await fetch(`${baseWorker}?trophies_discover=1&q=${encodeURIComponent(queryTitle)}`, {
      signal: AbortSignal.timeout(7500),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

async function searchWebDomainFallback(domain, queryText, pathFilterRe = null) {
  const urls = [];
  const seen = new Set();
  const add = (raw) => {
    try {
      const u = new URL(raw);
      if (!u.hostname.toLowerCase().includes(domain)) return;
      if (/\/(?:login|register|members|usuarios|tag|author|categoria|category|page\/\d+)\b/i.test(u.pathname)) return;
      if (u.pathname === "/" || u.pathname.length < 4) return;
      if (pathFilterRe && !pathFilterRe.test(u.pathname)) return;
      const clean = `${u.origin}${u.pathname}`;
      if (!seen.has(clean)) {
        seen.add(clean);
        urls.push(clean);
      }
    } catch {
      // ignore
    }
  };

  // 1) Yahoo España (no bloquea proxies como DuckDuckGo y devuelve enlaces en RU=...)
  try {
    const q = `site:${domain} "${queryText}"`;
    const yHtml = await fetchExternalResource(
      `https://es.search.yahoo.com/search?p=${encodeURIComponent(q)}`,
      { timeoutMs: 8500, allowShort: false },
    );
    for (const m of yHtml.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
      try {
        add(decodeURIComponent(m[1]));
      } catch {
        // ignore
      }
    }
  } catch {
    // probar Bing
  }

  // 2) Bing ES
  if (urls.length === 0) {
    try {
      const q = `site:${domain} "${queryText}"`;
      const bHtml = await fetchExternalResource(
        `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=es`,
        { timeoutMs: 8500, allowShort: false },
      );
      const re = new RegExp(`https?:\\/\\/(?:www\\.)?${domain.replace(".", "\\.")}\\/[^"'\\s<>)]+`, "gi");
      for (const m of bHtml.matchAll(re)) add(m[0]);
    } catch {
      // ignore
    }
  }

  return urls;
}

// ------------------------------------------------ Adaptadores de las 3 Fuentes en Español

async function fetchFromLaPs4(queryTitles, platformHint = "", edgeHints = [], explicitUrl = null) {
  const candidates = [];
  const addCand = (u) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  if (explicitUrl) {
    addCand(explicitUrl);
  } else {
    // 1) Candidatos descubiertos en el borde por el Worker
    for (const u of edgeHints) {
      if (queryTitles.some((qt) => scoreCandidateMatch(qt, "", u) >= 0)) addCand(u);
    }

    // 2) Sondeo directo de rutas reales /trofeos/<slug>-ps5/, /trofeos/<slug>-ps4/, /trofeos/<slug>/
    // (Ej. https://www.laps4.com/trofeos/the-witcher-3-wild-hunt-ps4/)
    const preferPs4First = platformHint === "PS4";
    for (const qt of queryTitles) {
      for (const slug of buildSlugVariants(qt)) {
        const suffixes = preferPs4First ? ["-ps4", "-ps5", ""] : ["-ps5", "-ps4", ""];
        for (const sfx of suffixes) {
          addCand(`${LAPS4_BASE}/trofeos/${slug}${sfx}/`);
        }
      }
    }

    // 3) Si aún queremos buscar hilos del foro con guía paso a paso
    if (edgeHints.length === 0) {
      const webUrls = await searchWebDomainFallback("laps4.com", `trofeos ${queryTitles[0]}`);
      for (const u of webUrls) {
        if (queryTitles.some((qt) => scoreCandidateMatch(qt, "", u) >= 0)) addCand(u);
      }
    }
  }

  let bestSheet = null;
  let linkedForumUrl = null;

  for (const url of candidates.slice(0, 6)) {
    try {
      const { cleanHtml, doc, trophies } = await fetchHtmlWithRenderedFallback(url);
      if (/no\s+encontrada|error\s+404/i.test(cleanHtml.slice(0, 2800))) continue;

      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
      if (!explicitUrl && !queryTitles.some((qt) => scoreCandidateMatch(qt, heading, url) >= 0)) {
        continue;
      }

      // Antes de limpiar enlaces laterales, ver si esta ficha /trofeos/... enlaza a su Guía de Trofeos en el foro (/comunidad/threads/guia-trofeos-...)
      for (const a of doc.querySelectorAll("a[href*='/comunidad/threads/'], a[href*='guia-trofeos']")) {
        try {
          const href = new URL(a.getAttribute("href"), url).href;
          if (href !== url && /guia[-_]?(?:de[-_]?)?trofeos/i.test(`${href} ${a.textContent || ""}`)) {
            linkedForumUrl = href;
            break;
          }
        } catch {
          // ignore
        }
      }

      const workDoc = parseHtml(cleanHtml);
      for (const el of workDoc.querySelectorAll("script, style, nav, footer, header, form, aside, [class*='sidebar']")) {
        el.remove();
      }
      const plainBody = cleanText(workDoc.body?.textContent || "");
      const specs = parsePlatinumSpecsUniversal(workDoc, plainBody);
      const counts = tallyTrophyCounts(plainBody, trophies);

      if (trophies.length === 0 && Object.values(specs).every((v) => v === "--")) {
        continue;
      }

      const roadmap = Array.from(workDoc.querySelectorAll("p, blockquote"))
        .map((p) => cleanText(p.textContent || ""))
        .filter((t) => t.length >= 65)
        .slice(0, 4);

      bestSheet = {
        sourceId: "laps4",
        sourceName: "LaPS4.com",
        sourceUrl: url,
        matchedTitle: cleanSlugOrHeadingToGameName(heading, false) || queryTitles[0],
        consoleBadge: /\bps5\b|playstation\s*5|-ps5/i.test(`${url} ${heading}`) ? "PS5" : "PS4",
        specs,
        counts,
        trophies,
        roadmap,
      };
      break;
    } catch {
      // probar siguiente candidato
    }
  }

  // Si obtuvimos la ficha oficial /trofeos/... de LaPS4 y tiene hilo de guía en el foro (o había un hilo del foro en candidates), fusionar sus Datos del Platino y explicaciones!
  const forumCand =
    linkedForumUrl ||
    candidates.find((u) => u !== bestSheet?.sourceUrl && /\/comunidad\/threads\//i.test(u));

  if (bestSheet && forumCand) {
    try {
      const { cleanHtml: fHtml, doc: fDoc, trophies: fTrophies } = await fetchHtmlWithRenderedFallback(forumCand);
      const plainF = cleanText(fDoc.body?.textContent || "");
      const fSpecs = parsePlatinumSpecsUniversal(fDoc, plainF);
      for (const [k, v] of Object.entries(fSpecs)) {
        if (bestSheet.specs[k] === "--" && v !== "--") bestSheet.specs[k] = v;
      }
      // Enriquecer explicaciones largas "howTo" desde el hilo del foro
      if (fTrophies.length > 0) {
        const fMap = new Map(fTrophies.map((ft) => [normalize(ft.name), ft]));
        bestSheet.trophies = bestSheet.trophies.map((t) => {
          const hit = fMap.get(normalize(t.name));
          if (!hit) return t;
          return {
            ...t,
            howTo: t.howTo || hit.howTo || (hit.requirement !== t.requirement ? hit.requirement : ""),
            tags: t.tags?.length ? t.tags : hit.tags || [],
          };
        });
      }
    } catch {
      // conservar bestSheet
    }
  }

  return bestSheet;
}

async function fetchFromGamerBase(queryTitles, edgeHints = [], explicitUrl = null) {
  const candidates = [];
  const addCand = (u) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  if (explicitUrl) {
    addCand(explicitUrl);
  } else {
    // 1) Enlaces /guias/<slug>-<id> descubiertos por el Worker
    for (const u of edgeHints) {
      if (queryTitles.some((qt) => scoreCandidateMatch(qt, "", u) >= 0)) addCand(u);
    }

    // 2) Buscador interno de GamerBase (/guias?search=..., /guias?q=..., /buscar?q=...) aceptando rutas /guias/<slug>-<id>
    for (const qt of queryTitles) {
      if (candidates.length >= 2) break;
      for (const searchPath of [
        `${GAMERBASE_BASE}/guias?search=${encodeURIComponent(qt)}`,
        `${GAMERBASE_BASE}/guias?q=${encodeURIComponent(qt)}`,
        `${GAMERBASE_BASE}/?s=${encodeURIComponent(qt)}`,
      ]) {
        try {
          const sHtml = await fetchExternalResource(searchPath, { timeoutMs: 7500, allowShort: false });
          const sDoc = parseHtml(repairMojibake(sHtml));
          for (const a of sDoc.querySelectorAll("a[href*='/guias/']")) {
            let full = "";
            try {
              full = new URL(a.getAttribute("href"), GAMERBASE_BASE).href;
            } catch {
              continue;
            }
            if (!/\/guias\/[a-z0-9-]+/i.test(new URL(full).pathname)) continue;
            if (queryTitles.some((t) => scoreCandidateMatch(t, a.textContent || "", full) >= 0)) {
              addCand(full);
            }
          }
          if (candidates.length > 0) break;
        } catch {
          // siguiente ruta
        }
      }
    }

    // 3) Búsqueda web para localizar el ID numérico final (ej. https://gamerbase.net/guias/the-witcher-3-wild-hunt-294)
    if (candidates.length === 0) {
      const webUrls = await searchWebDomainFallback("gamerbase.net", queryTitles[0], /\/guias\/[a-z0-9-]+/i);
      for (const u of webUrls) {
        if (queryTitles.some((qt) => scoreCandidateMatch(qt, "", u) >= 0)) addCand(u);
      }
    }
  }

  for (const url of candidates.slice(0, 4)) {
    try {
      const { cleanHtml, doc, trophies } = await fetchHtmlWithRenderedFallback(url);
      if (/no\s+encontrada|error\s+404/i.test(cleanHtml.slice(0, 2500))) continue;

      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
      if (!explicitUrl && !queryTitles.some((qt) => scoreCandidateMatch(qt, heading, url) >= 0)) {
        continue;
      }

      const jsonRes = extractFromHydrationJson(cleanHtml, url);
      const workDoc = parseHtml(cleanHtml);
      for (const el of workDoc.querySelectorAll("script, style, nav, footer, header, form, aside, [class*='sidebar']")) {
        el.remove();
      }
      const plainBody = cleanText(workDoc.body?.textContent || "");
      const domSpecs = parsePlatinumSpecsUniversal(workDoc, plainBody);
      const mergedSpecs = { ...domSpecs };
      for (const [k, v] of Object.entries(jsonRes.specs)) {
        if (mergedSpecs[k] === "--" && v !== "--") mergedSpecs[k] = v;
      }

      const counts = tallyTrophyCounts(plainBody, trophies);
      if (trophies.length === 0 && Object.values(mergedSpecs).every((v) => v === "--")) {
        continue;
      }

      const roadmap = Array.from(workDoc.querySelectorAll("main p, article p, .entry-content p, p"))
        .map((p) => cleanText(p.textContent || ""))
        .filter((t) => t.length >= 65)
        .slice(0, 4);

      return {
        sourceId: "gamerbase",
        sourceName: "GamerBase.net",
        sourceUrl: url,
        matchedTitle: cleanSlugOrHeadingToGameName(heading, false) || queryTitles[0],
        consoleBadge: /\bps5\b|playstation\s*5/i.test(plainBody.slice(0, 1500)) ? "PS5" : "PS4",
        specs: mergedSpecs,
        counts,
        trophies,
        roadmap,
      };
    } catch {
      // probar siguiente candidato
    }
  }

  return null;
}

/**
 * Fuente 3 (100 % en Español): Exophase (/trophies/es/) y PSNProfiles (?lang=es),
 * conectadas al catálogo oficial de trofeos de Sony PlayStation España.
 */
async function fetchFromOfficialSpanishPsnDatabases(queryTitles, platformHint = "", edgeExoHints = [], edgePsnpHints = [], explicitUrl = null) {
  const candidates = [];
  const addCand = (u) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  if (explicitUrl) {
    let esUrl = explicitUrl;
    if (/exophase\.com\/game\//i.test(esUrl) && !/\/es\/?$/i.test(esUrl)) {
      esUrl = esUrl.replace(/\/trophies\/?.*$/i, "/trophies/es/");
    } else if (/psnprofiles\.com\/trophies\//i.test(esUrl) && !/lang=es/i.test(esUrl)) {
      esUrl = `${esUrl.split("?")[0]}?lang=es`;
    }
    addCand(esUrl);
  } else {
    for (const u of edgeExoHints) {
      if (queryTitles.some((qt) => scoreCandidateMatch(qt, "", u) >= 0)) addCand(u);
    }

    // Consultar API JSON abierta de Exophase si el Worker no dio ya la URL
    if (candidates.length === 0) {
      for (const qt of queryTitles) {
        try {
          const apiRaw = await fetchExternalResource(
            `https://api.exophase.com/public/archive/games?q=${encodeURIComponent(qt)}`,
            { timeoutMs: 7500, allowShort: true },
          );
          const apiJson = JSON.parse(apiRaw);
          const list = apiJson?.games?.list || apiJson?.list || [];
          for (const g of list) {
            const rawU = g?.url || "";
            if (!rawU.includes("exophase.com/game/")) continue;
            const platStr = `${rawU} ${JSON.stringify(g?.platforms || g?.console || "")}`.toLowerCase();
            if (!/ps5|ps4|psn|playstation/.test(platStr)) continue;
            const esU = rawU.includes("/trophies")
              ? rawU.replace(/\/trophies\/?.*$/i, "/trophies/es/")
              : `${rawU.replace(/\/+$/, "")}/trophies/es/`;
            if (queryTitles.some((t) => scoreCandidateMatch(t, g?.title || "", esU) >= 0)) {
              addCand(esU);
            }
          }
          if (candidates.length > 0) break;
        } catch {
          // continuar con sondeo directo de slugs Exophase ES
        }
      }
    }

    // Sondeo directo de slugs en Exophase Español (/game/<slug>-psn/trophies/es/, -ps5, -ps4)
    const sfxOrder = platformHint === "PS4" ? ["-ps4", "-psn", "-ps5"] : ["-ps5", "-psn", "-ps4"];
    for (const qt of queryTitles) {
      for (const slug of buildSlugVariants(qt).slice(0, 2)) {
        for (const sfx of sfxOrder) {
          addCand(`${EXOPHASE_BASE}/game/${slug}${sfx}/trophies/es/`);
        }
      }
    }

    // Añadir candidatos de PSNProfiles forzando ?lang=es
    for (const u of edgePsnpHints) {
      if (queryTitles.some((qt) => scoreCandidateMatch(qt, "", u) >= 0)) addCand(u);
    }
  }

  for (const url of candidates.slice(0, 5)) {
    try {
      const html = await fetchExternalResource(url, { timeoutMs: 9500, allowShort: false });
      const cleanHtml = repairMojibake(html);
      if (/page not found|404 not found|no encontrada/i.test(cleanHtml.slice(0, 2500))) continue;

      const doc = parseHtml(cleanHtml);
      const heading = cleanText(doc.querySelector("h1, h2.me-2, .page h3")?.textContent || doc.title || "");
      if (!explicitUrl && !queryTitles.some((qt) => scoreCandidateMatch(qt, heading, url) >= 0)) {
        continue;
      }

      const trophies = extractTrophiesFromDocument(doc, url, cleanHtml);
      if (trophies.length < 4) continue;

      const plainBody = cleanText(doc.body?.textContent || "");
      const specs = parsePlatinumSpecsUniversal(doc, plainBody);
      const counts = tallyTrophyCounts(plainBody, trophies);
      const isExo = url.includes("exophase.com");

      return {
        sourceId: "psn_es",
        sourceName: isExo ? "Exophase ES (PSN Oficial)" : "PSNProfiles (Español)",
        sourceUrl: url,
        matchedTitle: cleanSlugOrHeadingToGameName(heading, false) || queryTitles[0],
        consoleBadge: /\bps5\b|-ps5/i.test(`${url} ${heading}`) ? "PS5" : "PS4",
        specs,
        counts,
        trophies,
        roadmap: [],
      };
    } catch {
      // siguiente candidato
    }
  }

  return null;
}

/**
 * Completa ÚNICAMENTE cifras numéricas que falten en "Datos del Platino" (ej. 60h, 4/10, 1 partida, 0 perdibles)
 * sin tocar jamás los textos ni títulos en español de los trofeos.
 */
async function fetchMissingNumericPlatinumSpecs(queryTitle) {
  const specs = createEmptySpecs();
  if (!queryTitle) return specs;

  try {
    const urls = await searchWebDomainFallback("powerpyx.com", `${queryTitle} trophy guide roadmap`);
    for (const u of urls.slice(0, 2)) {
      if (!isTrofeosCandidateMatch(queryTitle, extractSlugFromTrophyUrl(u), { isSlug: true })) continue;
      const html = await fetchExternalResource(u, { timeoutMs: 8000, allowShort: false });
      const doc = parseHtml(repairMojibake(html));
      const plain = cleanText(doc.body?.textContent || "");
      const parsed = parsePlatinumSpecsUniversal(doc, plain);
      for (const [k, v] of Object.entries(parsed)) {
        if (v !== "--") specs[k] = v;
      }
      break;
    }
  } catch {
    // opcional
  }
  return specs;
}

function combineSpanishTrophySources(orderedSources, numericSpecsDonor, hltbData = null) {
  const validSources = orderedSources.filter(Boolean);
  if (validSources.length === 0) return null;

  const primary = validSources[0];
  const donors = validSources.slice(1);

  // 1) Fusionar Datos del Platino de todas las fuentes
  const mergedSpecs = { ...primary.specs };
  for (const donor of [...donors.map((d) => d.specs), numericSpecsDonor].filter(Boolean)) {
    for (const key of Object.keys(mergedSpecs)) {
      if (mergedSpecs[key] === "--" && donor[key] && donor[key] !== "--") {
        mergedSpecs[key] = donor[key];
      }
    }
  }

  if (mergedSpecs.onlineTrophies === "0" && mergedSpecs.requiresPsPlus === "--") {
    mergedSpecs.requiresPsPlus = "NO";
  }
  if (mergedSpecs.hours === "--" && hltbData) {
    const estH = hltbData.completionist || hltbData.main_extra || hltbData.main;
    if (typeof estH === "number" && estH > 0) {
      mergedSpecs.hours = `~${Math.round(estH)}h`;
    }
  }

  // 2) Elegir la lista base de trofeos más completa en español y enriquecer iconos + "cómo lograrlo" con las demás fuentes españolas
  let baseList = primary.trophies || [];
  if (baseList.length === 0) {
    const firstWithList = donors.find((d) => (d.trophies?.length || 0) > 0);
    if (firstWithList) baseList = firstWithList.trophies;
  }

  const donorMaps = donors.map((d) => {
    const byName = new Map();
    for (const t of d.trophies || []) byName.set(normalize(t.name), t);
    return { list: d.trophies || [], byName };
  });

  const enrichedTrophies = baseList.map((t, idx) => {
    const normName = normalize(t.name);
    let iconUrl = t.iconUrl || null;
    let requirement = t.requirement || "";
    let howTo = t.howTo || "";
    let detailUrl = t.detailUrl || null;
    let tags = t.tags?.length ? [...t.tags] : [];

    for (const dm of donorMaps) {
      const match =
        dm.byName.get(normName) ||
        (dm.list.length === baseList.length && dm.list[idx]?.grade === t.grade ? dm.list[idx] : null);
      if (!match) continue;
      if (!iconUrl && match.iconUrl) iconUrl = match.iconUrl;
      if (!requirement && match.requirement) requirement = match.requirement;
      if (!howTo && match.howTo) {
        howTo = match.howTo;
      } else if (!howTo && match.requirement && normalize(match.requirement) !== normalize(requirement) && match.requirement.length > requirement.length + 25) {
        howTo = match.requirement;
      }
      if (!detailUrl && match.detailUrl) detailUrl = match.detailUrl;
      for (const tg of match.tags || []) {
        if (!tags.includes(tg)) tags.push(tg);
      }
    }

    return {
      ...t,
      iconUrl,
      requirement,
      howTo,
      detailUrl,
      tags,
    };
  });

  const counts = tallyTrophyCounts("", enrichedTrophies);
  if (enrichedTrophies.length === 0) {
    Object.assign(counts, primary.counts);
  }

  return {
    ...primary,
    specs: mergedSpecs,
    counts,
    trophies: enrichedTrophies,
  };
}

export async function fetchTrofeosPsnGuide(
  rawTitle,
  platformText = "",
  englishTitle = "",
  isCatalogOnly = false,
  { preferredSource = "laps4", hltbData = null } = {},
) {
  const explicitPs = detectPlayStationPlatform(platformText);
  if (!explicitPs && !isCatalogOnly) return null;

  const queryTitles = Array.from(new Set([rawTitle, englishTitle].filter(Boolean)));
  if (!queryTitles.length) return null;

  // Descubrimiento rápido en el borde si el usuario tiene su Cloudflare Worker conectado
  const edgeHints = await discoverViaWorkerEdge(englishTitle || rawTitle);

  const [laps4Data, gamerBaseData, psnEsData] = await Promise.all([
    fetchFromLaPs4(queryTitles, explicitPs || "", edgeHints?.laps4 || []),
    fetchFromGamerBase(queryTitles, edgeHints?.gamerbase || []),
    fetchFromOfficialSpanishPsnDatabases(
      queryTitles,
      explicitPs || "",
      edgeHints?.exophaseEs || [],
      edgeHints?.psnprofilesEs || [],
    ),
  ]);

  let ordered;
  if (preferredSource === "gamerbase") {
    ordered = [gamerBaseData, laps4Data, psnEsData];
  } else if (preferredSource === "psn_es") {
    ordered = [psnEsData, laps4Data, gamerBaseData];
  } else {
    ordered = [laps4Data, gamerBaseData, psnEsData];
  }

  const anyFound = ordered.some(Boolean);
  if (!anyFound) return null;

  // Si falta algún número en Datos del Platino, completarlo sin alterar el idioma español de los trofeos
  const tempCombined = combineSpanishTrophySources(ordered, null, hltbData);
  let numericDonor = null;
  if (tempCombined && Object.values(tempCombined.specs).some((v) => v === "--")) {
    numericDonor = await fetchMissingNumericPlatinumSpecs(englishTitle || rawTitle);
  }

  const finalMerged = combineSpanishTrophySources(ordered, numericDonor, hltbData);
  if (finalMerged && explicitPs) {
    finalMerged.consoleBadge = explicitPs;
  }
  return finalMerged;
}

export async function fetchTrofeosPsnByCustomInput(
  customInput,
  platformText = "",
  { preferredSource = "laps4", hltbData = null } = {},
) {
  const input = (customInput || "").trim();
  if (!input) return null;
  const explicitPs = detectPlayStationPlatform(platformText);

  if (/^https?:\/\//i.test(input) || /(?:laps4\.com|gamerbase\.net|exophase\.com|psnprofiles\.com)\//i.test(input)) {
    const fullUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    let parsed = null;

    if (/gamerbase\.net/i.test(fullUrl)) {
      parsed = await fetchFromGamerBase([input], [], fullUrl);
    } else if (/laps4\.com/i.test(fullUrl)) {
      parsed = await fetchFromLaPs4([input], explicitPs || "", [], fullUrl);
    } else if (/exophase\.com|psnprofiles\.com/i.test(fullUrl)) {
      parsed = await fetchFromOfficialSpanishPsnDatabases([input], explicitPs || "", [], [], fullUrl);
    } else {
      const { cleanHtml, doc, trophies } = await fetchHtmlWithRenderedFallback(fullUrl);
      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "Guía de Trofeos");
      const plain = cleanText(doc.body?.textContent || "");
      parsed = {
        sourceId: "custom",
        sourceName: new URL(fullUrl).hostname.replace(/^www\./i, ""),
        sourceUrl: fullUrl,
        matchedTitle: cleanSlugOrHeadingToGameName(heading, false),
        consoleBadge: explicitPs || "PS5",
        specs: parsePlatinumSpecsUniversal(doc, plain),
        counts: tallyTrophyCounts(plain, trophies),
        trophies,
        roadmap: [],
      };
    }

    if (!parsed) {
      throw new Error("No se pudieron extraer trofeos de la URL indicada. Verifica el enlace.");
    }

    // Si a esa URL concreta le faltaba la tabla de Datos del Platino (ej. ficha /trofeos/ de LaPS4), cruzar con las otras fuentes españolas por título!
    const inferredTitle = parsed.matchedTitle || cleanSlugOrHeadingToGameName(extractSlugFromTrophyUrl(fullUrl), true);
    const companionOrder = [parsed];
    if (inferredTitle && (Object.values(parsed.specs).some((v) => v === "--") || parsed.trophies.some((t) => !t.howTo || !t.iconUrl))) {
      const [compGb, compPsnEs, numSpecs] = await Promise.all([
        parsed.sourceId !== "gamerbase" ? fetchFromGamerBase([inferredTitle]) : Promise.resolve(null),
        parsed.sourceId !== "psn_es" ? fetchFromOfficialSpanishPsnDatabases([inferredTitle], explicitPs || "") : Promise.resolve(null),
        fetchMissingNumericPlatinumSpecs(inferredTitle),
      ]);
      if (compGb) companionOrder.push(compGb);
      if (compPsnEs) companionOrder.push(compPsnEs);
      const merged = combineSpanishTrophySources(companionOrder, numSpecs, hltbData);
      if (merged && explicitPs) merged.consoleBadge = explicitPs;
      return merged;
    }

    const merged = combineSpanishTrophySources(companionOrder, null, hltbData);
    if (merged && explicitPs) merged.consoleBadge = explicitPs;
    return merged;
  }

  return fetchTrofeosPsnGuide(input, platformText || "PS5", input, true, {
    preferredSource,
    hltbData,
  });
}

export async function fetchSingleTrophyHowTo(detailUrl, trophyName = "") {
  if (!detailUrl) return null;
  const { doc } = await fetchHtmlWithRenderedFallback(detailUrl);
  for (const el of doc.querySelectorAll("script, style, nav, footer, header, form, aside, .comments")) {
    el.remove();
  }
  const root = doc.querySelector("main, article, .entry-content, .message-body, .postcontent") || doc.body;
  const lines = [];
  const normName = normalize(trophyName);

  for (const node of root.querySelectorAll("p, li, h3, h4, blockquote")) {
    if (node.querySelector("p, li")) continue;
    const t = cleanText(node.textContent || "");
    if (!t || t.length < 4) continue;
    if (normalize(t) === normName) continue;
    if (/^(?:Bronce|Plata|Oro|Platino|\d+(?:[.,]\d+)?%?)$/i.test(t)) continue;
    if (!lines.includes(t)) lines.push(t);
  }

  return lines.slice(0, 18).join("\n\n") || null;
}
