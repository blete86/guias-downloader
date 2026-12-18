/**
 * Motor Dual de Trofeos PlayStation (PS5 / PS4):
 *   1. Fuente principal: laps4.com (guías de trofeos en comunidad/foro y fichas /trofeos/)
 *   2. Fuente secundaria e intercambiable: gamerbase.net
 *   3. Completado cruzado multi-sitio: si a la fuente elegida le falta algún dato de
 *      "Datos del Platino" (horas, dificultad, partidas, online, perdibles, trucos, PS Plus),
 *      iconos reales de trofeos o explicaciones, los completa automáticamente cruzando
 *      ambas webs y bases de datos internacionales de trofeos (PSNProfiles / PowerPyx).
 */
import { fetchExternalResource, repairMojibake } from "./http";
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

function cleanHeadingToGameName(headingText = "") {
  return cleanText(headingText)
    .replace(/^\[?gu[íi]a\s+(?:de\s+)?trofeos\]?\s*[:\-–]?\s*/i, "")
    .replace(/^gu[íi]a\s+(?:de\s+)?(?:trofeos\s+|platino\s+)+(?:de\s+|para\s+)?/i, "")
    .replace(/^lista\s+de\s+trofeos\s+(?:de\s+)?/i, "")
    .replace(/^trofeos\s+(?:de\s+)?/i, "")
    .replace(/\s+(?:en\s+)?(?:ps5|ps4|ps3|playstation\s*5|playstation\s*4)(?:\s*[\/y&]\s*(?:ps4|ps5))?.*$/i, "")
    .replace(/\s*[-–|•]\s*(?:laps4|gamerbase|psnprofiles|powerpyx).*$/i, "")
    .replace(/\s*\((?:ps4|ps5|gu[íi]a[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isTrofeosCandidateMatch(targetTitle, candidateTitleOrSlug) {
  const cleanTarget = cleanHeadingToGameName(targetTitle);
  const cleanCand = cleanHeadingToGameName(
    String(candidateTitleOrSlug || "")
      .replace(/\.\d+\/?$/, "")
      .replace(/-/g, " "),
  );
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
      !["ps4", "ps5", "ps3", "trofeos", "platino", "guia", "lista", "comunidad", "threads", "juegos", "hd", "2d", "espanol"].includes(ct) &&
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

function scoreCandidateMatch(targetTitle, candidateTitle = "", candidateUrl = "") {
  const pathPart = (() => {
    try {
      return new URL(candidateUrl).pathname;
    } catch {
      return candidateUrl;
    }
  })();

  const byTitle = candidateTitle ? isTrofeosCandidateMatch(targetTitle, candidateTitle) : false;
  const byPath = pathPart ? isTrofeosCandidateMatch(targetTitle, pathPart.split("/").filter(Boolean).pop() || pathPart) : false;
  if (!byTitle && !byPath) return -1;

  const tToks = tokenizeGameTitle(cleanHeadingToGameName(targetTitle), { dropConnectors: true });
  const cToks = tokenizeGameTitle(
    cleanHeadingToGameName(candidateTitle || pathPart.split("/").filter(Boolean).pop() || ""),
    { dropConnectors: true },
  );

  let score = 50;
  if (tToks.join(" ") === cToks.join(" ")) score += 80;
  const overlap = tToks.filter((t) => cToks.includes(t)).length;
  score += overlap * 16;
  score -= Math.abs(cToks.length - tToks.length) * 6;

  // Priorizar guías completas de trofeos sobre listados simples
  if (/guia[-_\s]*trofeos|guia[-_\s]*platino|guia[-_\s]*de[-_\s]*trofeos/i.test(`${candidateTitle} ${pathPart}`)) {
    score += 35;
  }
  return score;
}

function buildSlugVariants(rawTitle) {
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
      .replace(/['’`]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  return Array.from(
    new Set(
      [
        makeSlug(clean, " "),
        makeSlug(clean, " y "),
        makeSlug(clean, " and "),
        clean.includes(":") ? makeSlug(clean.split(":")[0], " ") : "",
      ].filter((s) => s && s.length >= 2),
    ),
  );
}

function detectGradeFromHint(text = "", imgOrClass = "") {
  const combined = `${text} ${imgOrClass}`.toLowerCase();
  if (/\bplatino\b|platinum|trophy_platinum|icon[-_]?plat/i.test(combined)) return "platinum";
  if (/\boro\b|\bgold\b|trophy_gold|icon[-_]?gold|icon[-_]?oro/i.test(combined)) return "gold";
  if (/\bplata\b|\bsilver\b|trophy_silver|icon[-_]?silver|icon[-_]?plata/i.test(combined)) return "silver";
  if (/\bbronce\b|\bbronze\b|trophy_bronze|icon[-_]?bronze|icon[-_]?bronce/i.test(combined)) return "bronze";
  return null;
}

function isGradeCupOnlyImage(imgUrl = "", alt = "", cls = "", width = 0, height = 0) {
  const low = `${imgUrl} ${alt} ${cls}`.toLowerCase();
  if (!imgUrl || imgUrl.startsWith("data:image/svg") || imgUrl.startsWith("data:image/gif")) return true;
  if (/smilies|smiley|emoticon|avatar|logo|banner|ads|pixel|blank|spacer|button|arrow|star|rating/i.test(low)) {
    return true;
  }
  // Si el nombre del archivo es literalmente la copita genérica de grado (oro.png, bronze.png, silver.png, platinum.png)
  const fileName = low.split("/").pop()?.split("?")[0] || "";
  if (/^(?:icon[-_]?)?(?:platino|platinum|oro|gold|plata|silver|bronce|bronze)(?:[-_]?\d*|[-_]?trophy|[-_]?icon)?\.(?:png|gif|svg|webp|jpg)$/i.test(fileName)) {
    return true;
  }
  if ((width > 0 && width <= 26) || (height > 0 && height <= 26)) {
    return true;
  }
  return false;
}

function extractRealTrophyArtworkImg(container, baseUrl) {
  if (!container) return null;
  const imgs = Array.from(container.querySelectorAll("img"));
  for (const img of imgs) {
    const rawSrc =
      img.getAttribute("data-src") ||
      img.getAttribute("data-lazy-src") ||
      img.getAttribute("data-original") ||
      img.getAttribute("src") ||
      "";
    if (!rawSrc) continue;
    let fullUrl = "";
    try {
      fullUrl = new URL(rawSrc.startsWith("//") ? `https:${rawSrc}` : rawSrc, baseUrl).href;
    } catch {
      continue;
    }
    const w = parseInt(img.getAttribute("width") || "0", 10);
    const h = parseInt(img.getAttribute("height") || "0", 10);
    const alt = img.getAttribute("alt") || "";
    const cls = img.className || "";

    if (isGradeCupOnlyImage(fullUrl, alt, cls, w, h)) continue;
    // Ignorar capturas panorámicas enormes de gameplay dentro de la explicación (> 340px de ancho)
    if (w > 340 && h > 0 && w > h * 1.45) continue;
    if (/youtube\.com|ytimg\.com/i.test(fullUrl)) continue;

    return fullUrl;
  }
  return null;
}

// ------------------------------------------------ Extracción común de Datos del Platino (ES + EN)
function createEmptySpecs() {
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

function parsePlatinumSpecsUniversal(doc, plainBody) {
  const specs = createEmptySpecs();

  const structuredLines = [];
  for (const el of doc.querySelectorAll("tr, li, p, div, dd, dt")) {
    if (el.children.length > 5) continue;
    const t = cleanText(el.textContent || "");
    if (t && t.length >= 4 && t.length <= 180) structuredLines.push(t);
  }
  const blob = `${structuredLines.join("\n")}\n${plainBody}`;

  const patterns = [
    {
      key: "hours",
      regexes: [
        /(?:Duraci[óo]n\s+estimada(?:\s+para\s+el\s+platino)?|Horas\s+del\s+Platino|Tiempo\s+(?:estimado\s+)?(?:para\s+el\s+platino)?|Approximate\s+amount\s+of\s+time\s+to\s+platinum|Estimated\s+time\s+to\s+platinum)\s*[:\-–]?\s*(\d+(?:\s*[-–a]\s*\d+)?\s*(?:horas|hrs?|hours?|h)?|\+\s*\d+\s*(?:horas|h)?)/i,
      ],
    },
    {
      key: "difficulty",
      regexes: [
        /(?:Dificultad(?:\s+del\s+Platino)?|Estimated\s+trophy\s+difficulty|Trophy\s+Difficulty)\s*[:\-–]?\s*(\d+(?:[.,]\d+)?\s*(?:\/\s*10|sobre\s+10)?)/i,
      ],
    },
    {
      key: "minPlaythroughs",
      regexes: [
        /(?:M[íi]nimo\s+de\s+Partidas(?:\s+para\s+el\s+Platino)?|Partidas\s+m[íi]nimas|Partidas\s+necesarias|Minimum\s+number\s+of\s+playthroughs(?:\s+needed)?)\s*[:\-–]?\s*(\d+(?:\s*\+\s*[a-zA-Záéíóúñ\s]{2,18})?)/i,
      ],
    },
    {
      key: "onlineTrophies",
      regexes: [
        /Trofeos\s+Online\s*[:\-–]?\s*(\d+|Ninguno|No\s+tiene|NO|SI|S[ÍI])/i,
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
        /(?:¿?Influye\s+la\s+dificultad(?:\s+en\s+los\s+trofeos)?\??|Does\s+difficulty\s+affect\s+trophies\??)\s*[:\-–]?\s*(S[ÍI]|SI|NO|Yes|No)/i,
      ],
    },
    {
      key: "cheatsAffect",
      regexes: [
        /(?:¿?Activar\s+los\s+trucos\s+afecta(?:\s+a\s+los\s+trofeos)?\??|Do\s+cheats\s+disable\s+trophies\??)\s*[:\-–]?\s*(S[ÍI]|SI|NO|No\s+hay\s+trucos|No\s+known\s+cheats|None|Yes|No|--)/i,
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

  // Si en LaPS4 "Trofeos Perdibles:" enumera nombres separados por comas en lugar de un número
  if (specs.missableTrophies === "--") {
    const listMatch = blob.match(/Trofeos\s+Perdibles\s*:\s*([^\n]{3,160})/i);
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

function tallyTrophyCounts(doc, plainBody, trophies) {
  const counts = { platinum: null, gold: null, silver: null, bronze: null };

  // Patrones habituales en LaPS4 ("X Bronce, Y Plata, Z Oro, 1 Platino") y GamerBase
  const mPlat =
    plainBody.match(/(\d{1,2})\s*Platino/i) ||
    plainBody.match(/Platino\s*[:\-]?\s*(\d{1,2})\b/i);
  const mGold =
    plainBody.match(/(\d{1,3})\s*Oro/i) ||
    plainBody.match(/Oro\s*[:\-]?\s*(\d{1,3})\b/i);
  const mSilv =
    plainBody.match(/(\d{1,3})\s*Plata/i) ||
    plainBody.match(/Plata\s*[:\-]?\s*(\d{1,3})\b/i);
  const mBron =
    plainBody.match(/(\d{1,3})\s*Bronce/i) ||
    plainBody.match(/Bronce\s*[:\-]?\s*(\d{1,3})\b/i);

  if (mPlat) counts.platinum = parseInt(mPlat[1], 10);
  if (mGold) counts.gold = parseInt(mGold[1], 10);
  if (mSilv) counts.silver = parseInt(mSilv[1], 10);
  if (mBron) counts.bronze = parseInt(mBron[1], 10);

  if (trophies.length > 0) {
    const tallied = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
    for (const t of trophies) {
      if (t.grade in tallied) tallied[t.grade] += 1;
    }
    if (counts.platinum == null || counts.platinum > 2) counts.platinum = tallied.platinum || 1;
    if (counts.gold == null) counts.gold = tallied.gold;
    if (counts.silver == null) counts.silver = tallied.silver;
    if (counts.bronze == null) counts.bronze = tallied.bronze;
  } else {
    counts.platinum = counts.platinum ?? 1;
    counts.gold = counts.gold ?? 0;
    counts.silver = counts.silver ?? 0;
    counts.bronze = counts.bronze ?? 0;
  }

  return counts;
}

// ------------------------------------------------ Extractor Universal de Trofeos + Iconos Reales (LaPS4 & GamerBase)
function extractTrophiesFromDocument(doc, pageUrl) {
  const trophies = [];
  const seenNames = new Set();

  const pushTrophy = ({ name, grade, requirement, howTo, iconUrl, detailUrl, rawContext }) => {
    const cleanName = cleanText(name)
      .replace(/^Trofeo\s+(?:de\s+)?(?:Platino|Oro|Plata|Bronce)\s*[:\-–]?\s*/i, "")
      .replace(/\s*\((?:Platino|Oro|Plata|Bronce)\)\s*$/i, "")
      .trim();

    if (!cleanName || cleanName.length < 2 || cleanName.length > 130) return;
    if (/^(?:informaci[óo]n\s+general|datos\s+del\s+platino|consejos|introducci[óo]n|plan\s+de\s+trabajo|trofeos\s+(?:de\s+)?(?:bronce|plata|oro|platino)|comentarios|compartir)$/i.test(cleanName)) {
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

  // Estrategia 1: Filas de tabla o tarjetas dedicadas de trofeo (laps4.com/trofeos/..., tablas BBCode en LaPS4 foro y tarjetas de GamerBase)
  const cardSelectors = [
    "tr",
    "[class*='trophy']",
    "[class*='trofeo']",
    "article.post",
    ".entry-content li",
  ];

  for (const row of doc.querySelectorAll(cardSelectors.join(","))) {
    // Evitar contenedores gigantes que envuelven toda la lista
    if (row.querySelectorAll("tr, [class*='trophy-item'], [class*='trofeo-item']").length > 2) continue;

    const iconUrl = extractRealTrophyArtworkImg(row, pageUrl);
    if (!iconUrl) continue;

    const headingEl = row.querySelector("h2, h3, h4, h5, strong, b, a[href*='trofeo'], .title, [class*='title'], [class*='nombre']");
    if (!headingEl) continue;

    const name = cleanText(headingEl.textContent || "");
    if (!name || name.length < 2) continue;

    const allImgsHint = Array.from(row.querySelectorAll("img"))
      .map((im) => `${im.getAttribute("src") || ""} ${im.getAttribute("alt") || ""} ${im.className || ""}`)
      .join(" ");
    const rowText = cleanText(row.textContent || "");
    const grade = detectGradeFromHint(rowText.slice(0, 260), `${allImgsHint} ${row.className || ""}`);

    const textParts = [];
    for (const leaf of row.querySelectorAll("p, td, div, span, blockquote")) {
      if (leaf.querySelector("p, td, div, table, blockquote")) continue;
      const t = cleanText(leaf.textContent || "");
      if (!t || t === name || t.length < 4) continue;
      if (/^(?:Bronce|Plata|Oro|Platino|Bronze|Silver|Gold|Platinum|\d+(?:[.,]\d+)?\s*%)$/i.test(t)) continue;
      if (!textParts.includes(t)) textParts.push(t);
    }

    if (textParts.length === 0 && rowText.length > name.length + 6) {
      const rest = rowText.replace(name, "").trim();
      if (rest) textParts.push(rest);
    }

    const detailLink = row.querySelector("a[href*='trofeo']")?.getAttribute("href");
    let fullDetail = null;
    if (detailLink) {
      try {
        fullDetail = new URL(detailLink, pageUrl).href;
      } catch {
        fullDetail = null;
      }
    }

    pushTrophy({
      name,
      grade,
      iconUrl,
      requirement: textParts[0] || "",
      howTo: textParts.slice(1).join("\n"),
      detailUrl: fullDetail,
      rawContext: rowText,
    });
  }

  // Estrategia 2: Formato clásico de guía de foro en LaPS4 (.bbWrapper / .postcontent / .message-body) o bloques encabezados en GamerBase
  if (trophies.length < 4) {
    const postBodies = Array.from(
      doc.querySelectorAll(".message-body, .bbWrapper, .postcontent, .entry-content, article, main"),
    );
    const rootPool = postBodies.length > 0 ? postBodies : [doc.body];
    let currentSectionGrade = null;

    for (const body of rootPool) {
      if (!body) continue;
      // Recorrer bloques secuenciales buscando encabezados o imágenes de trofeo + su explicación debajo
      const children = Array.from(body.querySelectorAll("h2, h3, h4, tr, blockquote, .bbCodeBlock, p, div"));
      for (let i = 0; i < children.length; i += 1) {
        const el = children[i];
        const txt = cleanText(el.textContent || "");

        // Detectar separadores de categoría ("Trofeos de Bronce", "Trofeos de Plata", "Trofeos de Oro", "Trofeo de Platino")
        if (/^trofeos?\s+(?:de\s+)?(bronce|plata|oro|platino)$/i.test(txt)) {
          currentSectionGrade = detectGradeFromHint(txt, "");
          continue;
        }

        if (/^H[2-4]$/.test(el.tagName)) {
          const g = detectGradeFromHint(txt, el.className || "") || currentSectionGrade;
          const iconInHeader = extractRealTrophyArtworkImg(el, pageUrl) || extractRealTrophyArtworkImg(el.nextElementSibling, pageUrl);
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
    }
  }

  return trophies;
}

// ------------------------------------------------ Buscadores por Fuente (1: laps4.com, 2: gamerbase.net)
async function searchWebForDomainUrls(domain, queryText) {
  const urls = [];
  const seen = new Set();
  const addUrl = (raw) => {
    try {
      const u = new URL(raw);
      if (!u.hostname.toLowerCase().includes(domain)) return;
      // Excluir páginas de usuario, login, etiquetas genéricas o portadas
      if (/\/(?:login|register|members|usuarios|tag|author|categoria|category|page\/\d+)\b/i.test(u.pathname)) return;
      if (u.pathname === "/" || u.pathname.length < 4) return;
      const clean = `${u.origin}${u.pathname}`;
      if (!seen.has(clean)) {
        seen.add(clean);
        urls.push(clean);
      }
    } catch {
      // ignore
    }
  };

  const q = `site:${domain} trofeos "${queryText}"`;

  // Vía 1: DuckDuckGo HTML
  try {
    const ddg = await fetchExternalResource(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      { timeoutMs: 8500, allowShort: false },
    );
    const decoded = decodeURIComponent(ddg.replace(/\+/g, " "));
    const re = new RegExp(`https?:\\/\\/(?:www\\.)?${domain.replace(".", "\\.")}\\/[^"'\\s<>]+`, "gi");
    for (const m of decoded.matchAll(re)) addUrl(m[0]);
  } catch {
    // probar Bing
  }

  // Vía 2: Bing Web Search
  if (urls.length === 0) {
    try {
      const bing = await fetchExternalResource(
        `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
        { timeoutMs: 8500, allowShort: false },
      );
      const re = new RegExp(`https?:\\/\\/(?:www\\.)?${domain.replace(".", "\\.")}\\/[^"'\\s<>]+`, "gi");
      for (const m of bing.matchAll(re)) addUrl(m[0]);
    } catch {
      // ignore
    }
  }

  return urls;
}

async function fetchAndParseFromLaPs4(queryTitles, explicitUrl = null) {
  const candidateUrls = [];
  if (explicitUrl) {
    candidateUrls.push(explicitUrl);
  } else {
    for (const title of queryTitles) {
      // 1) Búsqueda web focalizada en laps4.com (guías de trofeos y fichas /trofeos/)
      const discovered = await searchWebForDomainUrls("laps4.com", title);
      for (const u of discovered) {
        if (scoreCandidateMatch(title, "", u) >= 0 && !candidateUrls.includes(u)) {
          candidateUrls.push(u);
        }
      }
      // 2) Búsqueda interna en el buscador de laps4.com si no salieron enlaces externos
      if (candidateUrls.length === 0) {
        try {
          const sHtml = await fetchExternalResource(
            `${LAPS4_BASE}/?s=${encodeURIComponent(`trofeos ${title}`)}`,
            { timeoutMs: 8000, allowShort: false },
          );
          const sDoc = parseHtml(repairMojibake(sHtml));
          for (const noise of sDoc.querySelectorAll("aside, nav, footer, header, [class*='sidebar']")) noise.remove();
          for (const a of sDoc.querySelectorAll("a[href*='laps4.com']")) {
            const href = a.getAttribute("href") || "";
            if (/trofeos/i.test(href) && scoreCandidateMatch(title, a.textContent || "", href) >= 0) {
              if (!candidateUrls.includes(href)) candidateUrls.push(href);
            }
          }
        } catch {
          // ignore
        }
      }
      if (candidateUrls.length > 0) break;
    }
  }

  // Ordenar priorizando hilos de "guia-trofeos" y después "/trofeos/"
  candidateUrls.sort((a, b) => {
    const sa = /guia[-_]trofeos/i.test(a) ? 2 : /\/trofeos\//i.test(a) ? 1 : 0;
    const sb = /guia[-_]trofeos/i.test(b) ? 2 : /\/trofeos\//i.test(b) ? 1 : 0;
    return sb - sa;
  });

  for (const url of candidateUrls.slice(0, 3)) {
    try {
      const html = await fetchExternalResource(url, { timeoutMs: 10000, allowShort: false });
      const cleanHtml = repairMojibake(html);
      const doc = parseHtml(cleanHtml);
      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");

      if (!explicitUrl && scoreCandidateMatch(queryTitles[0], heading, url) < 0) {
        const matchesAlt = queryTitles.slice(1).some((qt) => scoreCandidateMatch(qt, heading, url) >= 0);
        if (!matchesAlt) continue;
      }

      for (const el of doc.querySelectorAll("script, style, nav, footer, header, form, aside, [class*='sidebar']")) {
        el.remove();
      }
      const plainBody = cleanText(doc.body?.textContent || "");
      const trophies = extractTrophiesFromDocument(doc, url);
      const specs = parsePlatinumSpecsUniversal(doc, plainBody);
      const counts = tallyTrophyCounts(doc, plainBody, trophies);

      if (trophies.length === 0 && Object.values(specs).every((v) => v === "--")) {
        continue;
      }

      const roadmap = Array.from(doc.querySelectorAll("p, blockquote"))
        .map((p) => cleanText(p.textContent || ""))
        .filter((t) => t.length >= 65)
        .slice(0, 4);

      return {
        sourceId: "laps4",
        sourceName: "LaPS4.com",
        sourceUrl: url,
        matchedTitle: cleanHeadingToGameName(heading) || queryTitles[0],
        consoleBadge: /\bps5\b|playstation\s*5/i.test(plainBody.slice(0, 1500)) ? "PS5" : "PS4",
        specs,
        counts,
        trophies,
        roadmap,
      };
    } catch {
      // probar siguiente URL candidata
    }
  }

  return null;
}

async function fetchAndParseFromGamerBase(queryTitles, explicitUrl = null) {
  const candidateUrls = [];

  if (explicitUrl) {
    candidateUrls.push(explicitUrl);
  } else {
    for (const title of queryTitles) {
      // 1) WordPress REST Search API en gamerbase.net
      try {
        const wpUrl = `${GAMERBASE_BASE}/wp-json/wp/v2/search?search=${encodeURIComponent(
          `trofeos ${title}`,
        )}&per_page=10`;
        const rawJson = await fetchExternalResource(wpUrl, { timeoutMs: 7500, allowShort: true });
        const items = JSON.parse(rawJson);
        if (Array.isArray(items)) {
          const scored = items
            .filter((it) => typeof it?.url === "string")
            .map((it) => ({
              url: it.url,
              score: scoreCandidateMatch(title, cleanText(it.title || ""), it.url),
            }))
            .filter((x) => x.score >= 0)
            .sort((a, b) => b.score - a.score);
          for (const s of scored) {
            if (!candidateUrls.includes(s.url)) candidateUrls.push(s.url);
          }
        }
      } catch {
        // continuar
      }

      // 2) Slugs directos habituales en gamerbase.net
      for (const slug of buildSlugVariants(title)) {
        for (const pathTpl of [
          `${GAMERBASE_BASE}/guia-trofeos-${slug}/`,
          `${GAMERBASE_BASE}/trofeos-${slug}/`,
          `${GAMERBASE_BASE}/juegos/${slug}/trofeos/`,
          `${GAMERBASE_BASE}/trofeos/${slug}/`,
        ]) {
          if (!candidateUrls.includes(pathTpl)) candidateUrls.push(pathTpl);
        }
      }

      // 3) Buscador web site:gamerbase.net + ?s= interno
      const webHits = await searchWebForDomainUrls("gamerbase.net", title);
      for (const u of webHits) {
        if (scoreCandidateMatch(title, "", u) >= 0 && !candidateUrls.includes(u)) {
          candidateUrls.unshift(u);
        }
      }

      try {
        const sHtml = await fetchExternalResource(
          `${GAMERBASE_BASE}/?s=${encodeURIComponent(title)}`,
          { timeoutMs: 8000, allowShort: false },
        );
        const sDoc = parseHtml(repairMojibake(sHtml));
        for (const noise of sDoc.querySelectorAll("aside, nav, footer, header, [class*='sidebar'], [class*='widget']")) {
          noise.remove();
        }
        for (const a of sDoc.querySelectorAll("a[href*='gamerbase.net']")) {
          const href = a.getAttribute("href") || "";
          const linkTxt = cleanText(a.textContent || "");
          if (/trofeo|platino|juego/i.test(`${href} ${linkTxt}`) && scoreCandidateMatch(title, linkTxt, href) >= 0) {
            if (!candidateUrls.includes(href)) candidateUrls.unshift(href);
          }
        }
      } catch {
        // ignore
      }

      if (candidateUrls.length > 0) break;
    }
  }

  for (const url of candidateUrls.slice(0, 4)) {
    try {
      const html = await fetchExternalResource(url, { timeoutMs: 9500, allowShort: false });
      const cleanHtml = repairMojibake(html);
      if (/p[áa]gina\s+no\s+encontrada|error\s+404/i.test(cleanHtml.slice(0, 2500))) continue;

      const doc = parseHtml(cleanHtml);
      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");

      if (!explicitUrl && scoreCandidateMatch(queryTitles[0], heading, url) < 0) {
        const matchesAlt = queryTitles.slice(1).some((qt) => scoreCandidateMatch(qt, heading, url) >= 0);
        if (!matchesAlt) continue;
      }

      for (const el of doc.querySelectorAll("script, style, nav, footer, header, form, aside, [class*='sidebar'], [class*='widget']")) {
        el.remove();
      }
      const plainBody = cleanText(doc.body?.textContent || "");
      const trophies = extractTrophiesFromDocument(doc, url);
      const specs = parsePlatinumSpecsUniversal(doc, plainBody);
      const counts = tallyTrophyCounts(doc, plainBody, trophies);

      if (trophies.length === 0 && Object.values(specs).every((v) => v === "--")) {
        continue;
      }

      const roadmap = Array.from(doc.querySelectorAll("main p, article p, .entry-content p"))
        .map((p) => cleanText(p.textContent || ""))
        .filter((t) => t.length >= 65)
        .slice(0, 4);

      return {
        sourceId: "gamerbase",
        sourceName: "GamerBase.net",
        sourceUrl: url,
        matchedTitle: cleanHeadingToGameName(heading) || queryTitles[0],
        consoleBadge: /\bps5\b|playstation\s*5/i.test(plainBody.slice(0, 1500)) ? "PS5" : "PS4",
        specs,
        counts,
        trophies,
        roadmap,
      };
    } catch {
      // siguiente URL
    }
  }

  return null;
}

/**
 * Respaldo multi-sitio internacional (PSNProfiles + PowerPyx) para rellenar cualquier hueco
 * en Datos del Platino (horas, dificultad, partidas, perdibles...) o iconos oficiales PNG de trofeos
 * cuando a LaPS4 o GamerBase les falte algún campo.
 */
async function fetchSupplementarySpecsAndIcons(queryTitle) {
  const result = { specs: createEmptySpecs(), iconsByName: new Map(), orderedIcons: [], fallbackTrophies: [] };
  if (!queryTitle) return result;

  // 1) PowerPyx / PlayStationTrophies / PSNProfiles Guide Overview para Datos del Platino faltantes
  const tasks = [
    (async () => {
      const urls = await searchWebForDomainUrls("powerpyx.com", `${queryTitle} trophy guide roadmap`);
      for (const u of urls.slice(0, 2)) {
        if (!isTrofeosCandidateMatch(queryTitle, u.split("/").filter(Boolean).pop() || "")) continue;
        try {
          const html = await fetchExternalResource(u, { timeoutMs: 8500, allowShort: false });
          const doc = parseHtml(repairMojibake(html));
          const plain = cleanText(doc.body?.textContent || "");
          const sp = parsePlatinumSpecsUniversal(doc, plain);
          for (const [k, v] of Object.entries(sp)) {
            if (v !== "--" && result.specs[k] === "--") result.specs[k] = v;
          }
          break;
        } catch {
          // ignore
        }
      }
    })(),
    (async () => {
      // PSNProfiles: iconos oficiales 1:1 de PlayStation Network + listado de respaldo si un juego nuevo de 2026 aún no está en español
      const urls = await searchWebForDomainUrls("psnprofiles.com", `${queryTitle} trophies`);
      for (const u of urls.slice(0, 2)) {
        if (!/\/trophies\//i.test(u)) continue;
        try {
          const html = await fetchExternalResource(u, { timeoutMs: 9000, allowShort: false });
          const doc = parseHtml(repairMojibake(html));
          const heading = cleanText(doc.querySelector("h1, .page h3")?.textContent || doc.title || "");
          if (!isTrofeosCandidateMatch(queryTitle, heading)) continue;

          const extracted = extractTrophiesFromDocument(doc, u);
          for (const t of extracted) {
            if (t.iconUrl) {
              result.iconsByName.set(normalize(t.name), t.iconUrl);
              result.orderedIcons.push(t.iconUrl);
            }
          }
          if (extracted.length > 0 && result.fallbackTrophies.length === 0) {
            result.fallbackTrophies = extracted;
            result.fallbackUrl = u;
          }
          break;
        } catch {
          // ignore
        }
      }
    })(),
  ];

  await Promise.allSettled(tasks);
  return result;
}

function mergeTrophyDataSources(primary, secondary, supplement, hltbData = null) {
  if (!primary && !secondary && (!supplement?.fallbackTrophies?.length)) return null;

  const base = primary || secondary || {
    sourceId: "supplement",
    sourceName: "PSN Oficial",
    sourceUrl: supplement.fallbackUrl || "",
    matchedTitle: "",
    consoleBadge: "PS5",
    specs: createEmptySpecs(),
    counts: { platinum: 1, gold: 0, silver: 0, bronze: 0 },
    trophies: supplement.fallbackTrophies,
    roadmap: [],
  };

  const mergedSpecs = { ...base.specs };
  const donorSpecsList = [secondary?.specs, supplement?.specs].filter(Boolean);

  for (const donor of donorSpecsList) {
    for (const key of Object.keys(mergedSpecs)) {
      if (mergedSpecs[key] === "--" && donor[key] && donor[key] !== "--") {
        mergedSpecs[key] = donor[key];
      }
    }
  }

  // Inferencias lógicas finales si tras cruzar fuentes sigue algún "--"
  if (mergedSpecs.onlineTrophies === "0" && mergedSpecs.requiresPsPlus === "--") {
    mergedSpecs.requiresPsPlus = "NO";
  }
  if (mergedSpecs.hours === "--" && hltbData) {
    const estH = hltbData.completionist || hltbData.main_extra || hltbData.main;
    if (typeof estH === "number" && estH > 0) {
      mergedSpecs.hours = `~${Math.round(estH)}h`;
    }
  }

  // Completar lista de trofeos, iconos individuales reales y explicaciones "howTo" cruzando fuentes
  const baseTrophies = base.trophies?.length > 0 ? base.trophies : (secondary?.trophies?.length > 0 ? secondary.trophies : supplement?.fallbackTrophies || []);
  const secByNorm = new Map();
  for (const st of secondary?.trophies || []) {
    secByNorm.set(normalize(st.name), st);
  }

  const enrichedTrophies = baseTrophies.map((t, idx) => {
    const normName = normalize(t.name);
    const secMatch = secByNorm.get(normName) || (secondary?.trophies?.[idx]?.grade === t.grade ? secondary.trophies[idx] : null);
    const suppIcon = supplement?.iconsByName?.get(normName) || (supplement?.orderedIcons?.length === baseTrophies.length ? supplement.orderedIcons[idx] : null);

    return {
      ...t,
      iconUrl: t.iconUrl || secMatch?.iconUrl || suppIcon || null,
      requirement: t.requirement || secMatch?.requirement || "",
      howTo: t.howTo || secMatch?.howTo || "",
      detailUrl: t.detailUrl || secMatch?.detailUrl || null,
      tags: t.tags?.length ? t.tags : (secMatch?.tags || []),
    };
  });

  // Recalcular contadores de copas si faltaban
  const counts = { ...base.counts };
  if (enrichedTrophies.length > 0 && !counts.gold && !counts.silver && !counts.bronze) {
    const tallied = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
    for (const tr of enrichedTrophies) {
      if (tr.grade in tallied) tallied[tr.grade] += 1;
    }
    counts.platinum = tallied.platinum || 1;
    counts.gold = tallied.gold;
    counts.silver = tallied.silver;
    counts.bronze = tallied.bronze;
  }

  return {
    ...base,
    availableSources: {
      laps4: Boolean(base.sourceId === "laps4" ? base : secondary?.sourceId === "laps4" ? secondary : null),
      gamerbase: Boolean(base.sourceId === "gamerbase" ? base : secondary?.sourceId === "gamerbase" ? secondary : null),
    },
    specs: mergedSpecs,
    counts,
    trophies: enrichedTrophies,
  };
}

/**
 * Busca los trofeos priorizando LaPS4.com y en su defecto GamerBase.net (o la fuente elegida por el usuario: 'laps4' | 'gamerbase'),
 * y rellena cualquier dato faltante del Platino o icono de trofeo desde las fuentes complementarias.
 */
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

  const wantGamerBaseFirst = preferredSource === "gamerbase";

  const [laps4Data, gamerBaseData] = await Promise.all([
    fetchAndParseFromLaPs4(queryTitles),
    fetchAndParseFromGamerBase(queryTitles),
  ]);

  const primary = wantGamerBaseFirst ? (gamerBaseData || laps4Data) : (laps4Data || gamerBaseData);
  const secondary = wantGamerBaseFirst
    ? (gamerBaseData ? laps4Data : null)
    : (laps4Data ? gamerBaseData : null);

  // Comprobar si falta algún campo de Datos del Platino o algún icono real de trofeo para completar desde fuentes extra
  const currentList = primary?.trophies || secondary?.trophies || [];
  const hasMissingSpecs = !primary || Object.values(primary.specs).some((v) => v === "--");
  const hasMissingIcons = currentList.length === 0 || currentList.some((t) => !t.iconUrl);

  let supplement = null;
  if (hasMissingSpecs || hasMissingIcons) {
    supplement = await fetchSupplementarySpecsAndIcons(englishTitle || rawTitle);
  }

  const merged = mergeTrophyDataSources(primary, secondary, supplement, hltbData);
  if (!merged) return null;

  if (explicitPs) merged.consoleBadge = explicitPs;
  return merged;
}

/**
 * Búsqueda manual por nombre o URL directa (soporta URLs de laps4.com, gamerbase.net o cualquier guía de trofeos,
 * además de permitir intercambiar entre 'laps4' y 'gamerbase').
 */
export async function fetchTrofeosPsnByCustomInput(
  customInput,
  platformText = "",
  { preferredSource = "laps4", hltbData = null } = {},
) {
  const input = (customInput || "").trim();
  if (!input) return null;
  const explicitPs = detectPlayStationPlatform(platformText);

  if (/^https?:\/\//i.test(input) || /(?:laps4\.com|gamerbase\.net)\//i.test(input)) {
    const fullUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    const isGb = /gamerbase\.net/i.test(fullUrl);
    const isLaps4 = /laps4\.com/i.test(fullUrl);

    let parsed = null;
    if (isGb) {
      parsed = await fetchAndParseFromGamerBase([input], fullUrl);
    } else if (isLaps4) {
      parsed = await fetchAndParseFromLaPs4([input], fullUrl);
    } else {
      const html = await fetchExternalResource(fullUrl, { timeoutMs: 10000, allowShort: false });
      const cleanHtml = repairMojibake(html);
      const doc = parseHtml(cleanHtml);
      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "Guía de Trofeos");
      for (const el of doc.querySelectorAll("script, style, nav, footer, header, form, aside")) el.remove();
      const plain = cleanText(doc.body?.textContent || "");
      const trophies = extractTrophiesFromDocument(doc, fullUrl);
      parsed = {
        sourceId: "custom",
        sourceName: new URL(fullUrl).hostname.replace(/^www\./i, ""),
        sourceUrl: fullUrl,
        matchedTitle: cleanHeadingToGameName(heading),
        consoleBadge: explicitPs || "PS5",
        specs: parsePlatinumSpecsUniversal(doc, plain),
        counts: tallyTrophyCounts(doc, plain, trophies),
        trophies,
        roadmap: [],
      };
    }

    if (!parsed) {
      throw new Error("No se pudieron extraer trofeos de la URL indicada. Revisa que sea una página de trofeos válida.");
    }

    const supplement = await fetchSupplementarySpecsAndIcons(parsed.matchedTitle || "");
    const merged = mergeTrophyDataSources(parsed, null, supplement, hltbData);
    if (merged && explicitPs) merged.consoleBadge = explicitPs;
    return merged;
  }

  // Nombre manual indicado por el usuario + respeto a la fuente preferida (laps4 o gamerbase)
  return fetchTrofeosPsnGuide(input, platformText || "PS5", input, true, {
    preferredSource,
    hltbData,
  });
}

export async function fetchSingleTrophyHowTo(detailUrl, trophyName = "") {
  if (!detailUrl) return null;
  const html = await fetchExternalResource(detailUrl, { timeoutMs: 9500, allowShort: false });
  const doc = parseHtml(repairMojibake(html));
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
