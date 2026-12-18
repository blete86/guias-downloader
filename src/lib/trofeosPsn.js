/**
 * Integración con trofeospsn.com para juegos de PlayStation 5 / PlayStation 4
 * (incluyendo juegos sin guía escrita en Eliteguías que tengan trofeos en PlayStation).
 *
 * Incluye verificación estricta de título, numeración y edición para garantizar al 100%
 * que nunca se enlacen trofeos de otro juego o del sidebar de novedades de WordPress.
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

const TROFEOS_BASE = "https://trofeospsn.com";

export function detectPlayStationPlatform(platformText = "") {
  const norm = normalize(platformText);
  if (!norm) return null;
  if (/\b(?:ps5|playstation\s*5|ps\s*vr2|psvr2)\b/.test(norm)) return "PS5";
  if (/\b(?:ps4|playstation\s*4|ps\s*vr|psvr)\b/.test(norm)) return "PS4";
  return null;
}

/**
 * Determina si debemos consultar trofeos para un juego:
 *  - Siempre que sus plataformas incluyan PS5 o PS4.
 *  - Y en juegos sin guía ("is_catalog_only"), siempre que no sean exclusivos puros de Nintendo/móvil
 *    (ya que el catálogo de Steam solo reporta "PC" aunque el juego exista también en PS5/PS4).
 */
export function shouldCheckTrophiesForGame(game) {
  if (!game) return false;
  const explicitPs = detectPlayStationPlatform(game.platform || "");
  if (explicitPs) return true;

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

export function buildTrofeosSlugVariants(rawTitle) {
  const clean = repairMojibake(rawTitle || "")
    .replace(/^\s*gu[ií]a\s+/i, "")
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*\((?:PS5|PS4|PlayStation[^)]*|PC|Xbox[^)]*|Switch[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const makeSlug = (str, ampReplacement = "") =>
    (str || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, ampReplacement)
      .replace(/['’`]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const variants = [
    makeSlug(clean, " "),
    makeSlug(clean, " y "),
    makeSlug(clean, " and "),
  ];

  // Si es una edición Remake/HD-2D/Reimagined, probar también variantes habituales en trofeospsn.com sin perder numeración
  if (/\bhd[-\s]*2d\s+remake\b/i.test(clean)) {
    variants.push(makeSlug(clean.replace(/\bhd[-\s]*2d\s+remake\b/i, "hd-2d"), " "));
    variants.push(makeSlug(clean.replace(/\bhd[-\s]*2d\s+remake\b/i, "remake"), " "));
  }

  if (clean.includes(":")) {
    const [head, tail] = clean.split(":");
    if (tail && !/\b(?:remake|reimagined|remaster|hd-2d|hd|rebirth|reload)\b/i.test(tail)) {
      variants.push(makeSlug(head, " "));
    }
  }

  return Array.from(new Set(variants.filter((s) => s && s.length >= 2)));
}

function cleanText(str) {
  return repairMojibake(str || "").replace(/\s+/g, " ").trim();
}

function cleanTrofeosHeadingToGameTitle(headingText = "") {
  return cleanText(headingText)
    .replace(/^gu[íi]a\s+(?:de\s+)?(?:trofeos\s+|platino\s+)+(?:de\s+|para\s+)?/i, "")
    .replace(/^trofeos\s+(?:de\s+)?/i, "")
    .replace(/\s*[-–|]\s*trofeospsn.*$/i, "")
    .replace(/\s+(?:ps5|ps4|playstation\s*5|playstation\s*4)(?:\s*\/\s*(?:ps4|ps5))?$/i, "")
    .trim();
}

/**
 * Comprueba rigurosamente que el título/slug de una guía de TrofeosPSN corresponda al mismo juego:
 *  - Coincidencia exacta de números de entrega ("I & II" != "III", "7" == "VII" != "8", "2" != "1").
 *  - Coincidencia de palabras base de la franquicia (>= 75%).
 *  - Protección de remakes / reimaginaciones para no enlazar juegos distintos.
 */
export function isTrofeosCandidateMatch(targetTitle, candidateTitleOrSlug) {
  const cleanTarget = cleanTrofeosHeadingToGameTitle(targetTitle);
  const cleanCand = cleanTrofeosHeadingToGameTitle(
    String(candidateTitleOrSlug || "").replace(/-/g, " "),
  );
  if (!cleanTarget || !cleanCand) return false;

  // 1) Numeración exacta
  const targetNums = extractNumeralTokens(cleanTarget);
  const candNums = extractNumeralTokens(cleanCand);
  if (targetNums.length !== candNums.length) return false;
  if (!targetNums.every((n) => candNums.includes(n))) return false;

  // 2) Palabras base del título (excluyendo números y marcadores de edición)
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

  // Evitar que un spin-off largo coincida con el juego corto (ej. "Elden Ring" != "Elden Ring Nightreign")
  const extraNonEditionCand = candTokens.filter(
    (ct) =>
      !EDITION_KEYWORDS.has(ct) &&
      !/^\d+$/.test(ct) &&
      !["ps4", "ps5", "trofeos", "platino", "guia", "hd", "2d"].includes(ct) &&
      !baseTarget.some((bt) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
  );
  if (baseTarget.length <= 2 && extraNonEditionCand.length >= 2) {
    return false;
  }

  // 3) Si el juego buscado es "Reimagined" o "Rebirth", exigir ese marcador en el candidato
  const targetEd = extractEditionTokens(cleanTarget);
  const candEd = extractEditionTokens(cleanCand);
  for (const strictMarker of ["reimagined", "rebirth", "reload"]) {
    if (targetEd.includes(strictMarker) !== candEd.includes(strictMarker)) {
      return false;
    }
  }

  return true;
}

function scoreTrofeosCandidate(targetTitle, candidateTitle, candidateSlug = "") {
  const matchByTitle = candidateTitle ? isTrofeosCandidateMatch(targetTitle, candidateTitle) : false;
  const matchBySlug = candidateSlug ? isTrofeosCandidateMatch(targetTitle, candidateSlug) : false;
  if (!matchByTitle && !matchBySlug) return -1;

  const tToks = tokenizeGameTitle(cleanTrofeosHeadingToGameTitle(targetTitle), { dropConnectors: true });
  const cToks = tokenizeGameTitle(
    cleanTrofeosHeadingToGameTitle(candidateTitle || candidateSlug.replace(/-/g, " ")),
    { dropConnectors: true },
  );

  let score = 50;
  if (tToks.join(" ") === cToks.join(" ")) score += 80;
  const overlap = tToks.filter((t) => cToks.includes(t)).length;
  score += overlap * 15;
  score -= Math.abs(cToks.length - tToks.length) * 8;
  return score;
}

function detectGradeFromContext(text = "", imgOrClass = "") {
  const combined = `${text} ${imgOrClass}`.toLowerCase();
  if (/\bplatino\b|platinum/.test(combined)) return "platinum";
  if (/\boro\b|\bgold\b/.test(combined)) return "gold";
  if (/\bplata\b|\bsilver\b/.test(combined)) return "silver";
  if (/\bbronce\b|\bbronze\b/.test(combined)) return "bronze";
  return null;
}

function parsePlatinumSpecs(doc, plainBody) {
  const specs = {
    hours: "--",
    difficulty: "--",
    minPlaythroughs: "--",
    onlineTrophies: "--",
    missableTrophies: "--",
    difficultyAffects: "--",
    cheatsAffect: "--",
    requiresPsPlus: "--",
  };

  const labelPatterns = [
    {
      key: "hours",
      re: /Horas\s+del\s+Platino\s*[:\-]?\s*([^\n•|]{1,28})/i,
      altRe: /Tiempo\s+estimado\s*[:\-]?\s*(\d+(?:\s*[-–]\s*\d+)?\s*(?:horas|h)?|\+\d+)/i,
    },
    {
      key: "difficulty",
      re: /Dificultad(?:\s+del\s+Platino)?\s*[:\-]?\s*(\d+(?:\s*\/\s*10)?)/i,
      altRe: /Dificultad\s*:\s*(\d+(?:\s*\/\s*10)?)/i,
    },
    {
      key: "minPlaythroughs",
      re: /M[íi]nimo\s+de\s+Partidas\s+para\s+el\s+Platino\s*[:\-]?\s*([^\n•|]{1,45})/i,
      altRe: /Partidas\s+necesarias\s*[:\-]?\s*(\d+)/i,
    },
    {
      key: "onlineTrophies",
      re: /Trofeos\s+Online\s*[:\-]?\s*(\d+|NO|SI|S[ÍI]|Ninguno|--)/i,
      altRe: /(\d+)\s+trofeos?\s+online/i,
    },
    {
      key: "missableTrophies",
      re: /Trofeos\s+Perdibles\s*[:\-]?\s*(\d+|NO|SI|S[ÍI]|Ninguno|--)/i,
      altRe: /(\d+)\s+trofeos?\s+perdibles?/i,
    },
    {
      key: "difficultyAffects",
      re: /¿?Influye\s+la\s+dificultad\s+en\s+los\s+trofeos\??\s*[:\-]?\s*(SI|S[ÍI]|NO|--)/i,
      altRe: /La\s+dificultad\s+(no)\s+influye/i,
    },
    {
      key: "cheatsAffect",
      re: /¿?Activar\s+los\s+trucos\s+afecta\s+a\s+los\s+trofeos\??\s*[:\-]?\s*(SI|S[ÍI]|NO|--)/i,
    },
    {
      key: "requiresPsPlus",
      re: /Requiere\s+PS\s*Plus\s*[:\-]?\s*(SI|S[ÍI]|NO|--)/i,
      altRe: /PS\s*Plus\s*[:\-]?\s*(SI|S[ÍI]|NO)\b/i,
    },
  ];

  const structuredLines = [];
  for (const el of doc.querySelectorAll("tr, li, .datos-platino div, [class*='platino'] div, [class*='dato']")) {
    const t = cleanText(el.textContent || "");
    if (t && t.length <= 140) structuredLines.push(t);
  }
  const structuredBlob = structuredLines.join("\n");

  const sanitizeVal = (val, key) => {
    if (!val) return "--";
    let v = cleanText(val)
      .replace(/^(?:Horas del Platino|Dificultad|Trofeos Online|Trofeos Perdibles|Requiere PS Plus)/i, "")
      .trim();
    if (
      /^(?:Dificultad|M[íi]nimo|Trofeos|¿Influye|Influye|¿Activar|Activar|Requiere|Ultima|[ÚU]ltima)/i.test(v)
    ) {
      return "--";
    }
    if (key === "difficultyAffects" && /^no$/i.test(v)) return "NO";
    if (/^ninguno$/i.test(v)) return "0";
    v = v.replace(/[.;]+$/, "").trim();
    return v || "--";
  };

  for (const pat of labelPatterns) {
    const matched = structuredBlob.match(pat.re) || plainBody.match(pat.re);
    if (matched && matched[1]) {
      const v = sanitizeVal(matched[1], pat.key);
      if (v !== "--") {
        specs[pat.key] = v;
        continue;
      }
    }
    if (pat.altRe) {
      const alt = plainBody.match(pat.altRe);
      if (alt && alt[1]) {
        const v = sanitizeVal(alt[1], pat.key);
        if (v !== "--") specs[pat.key] = v;
      }
    }
  }

  if (specs.missableTrophies === "--" && /ning[úu]n\s+trofeo\s+perdible|sin\s+(?:online\s+ni\s+)?trofeos\s+perdibles/i.test(plainBody)) {
    specs.missableTrophies = "0";
  }
  if (specs.onlineTrophies === "--" && /no\s+hay\s+trofeos\s+online|sin\s+trofeos\s+online/i.test(plainBody)) {
    specs.onlineTrophies = "0";
  }

  return specs;
}

function parseTrophyCounts(doc, plainBody, parsedTrophies) {
  const counts = { platinum: null, gold: null, silver: null, bronze: null };

  const mPlat = plainBody.match(/Trofeo\s+Platino\s*[:\-]?\s*(\d{1,2})\b/i);
  const mGold = plainBody.match(/Trofeo\s+Oro\s*[:\-]?\s*(\d{1,3})\b/i);
  const mSilv = plainBody.match(/Trofeo\s+Plata\s*[:\-]?\s*(\d{1,3})\b/i);
  const mBron = plainBody.match(/Trofeo\s+Bronce\s*[:\-]?\s*(\d{1,3})\b/i);

  if (mPlat) counts.platinum = parseInt(mPlat[1], 10);
  if (mGold) counts.gold = parseInt(mGold[1], 10);
  if (mSilv) counts.silver = parseInt(mSilv[1], 10);
  if (mBron) counts.bronze = parseInt(mBron[1], 10);

  if (counts.bronze == null) {
    for (const img of doc.querySelectorAll("img[src], img[alt]")) {
      const hint = `${img.getAttribute("alt") || ""} ${img.getAttribute("src") || ""} ${img.className || ""}`;
      const grade = detectGradeFromContext("", hint);
      if (!grade || counts[grade] != null) continue;
      const parentText = cleanText(img.parentElement?.textContent || img.nextElementSibling?.textContent || "");
      const numMatch = parentText.match(/\b(\d{1,3})\b/);
      if (numMatch) counts[grade] = parseInt(numMatch[1], 10);
    }
  }

  if (parsedTrophies.length > 0) {
    const tallied = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
    for (const t of parsedTrophies) {
      if (t.grade in tallied) tallied[t.grade] += 1;
    }
    if (counts.platinum == null) counts.platinum = tallied.platinum || 1;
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

function parseTrophyItemsFromGuideDoc(doc, guideUrl, guideSlug) {
  const trophies = [];
  const seenKeys = new Set();

  const subLinkPrefix = `/guia-platino/${guideSlug}/`;
  const candidateContainers = [];
  const visitedNodes = new Set();

  for (const a of doc.querySelectorAll("a[href]")) {
    let fullHref = "";
    try {
      fullHref = new URL(a.getAttribute("href"), guideUrl).href;
    } catch {
      continue;
    }
    const path = new URL(fullHref).pathname;
    if (!path.startsWith(subLinkPrefix) || path === subLinkPrefix) continue;
    const subSlug = path.slice(subLinkPrefix.length).replace(/\/+$/, "");
    if (!subSlug || subSlug.includes("/") || /^page$/i.test(subSlug)) continue;

    let card = a.closest("article, tr, li");
    if (!card) {
      let cur = a.parentElement;
      while (cur && cur !== doc.body) {
        const subLinksInside = Array.from(cur.querySelectorAll("a[href]")).filter((lnk) => {
          try {
            const p = new URL(lnk.getAttribute("href"), guideUrl).pathname;
            return p.startsWith(subLinkPrefix) && p !== subLinkPrefix && !p.endsWith(`/${subSlug}/`) && !p.endsWith(`/${subSlug}`);
          } catch {
            return false;
          }
        });
        if (subLinksInside.length > 0) break;
        card = cur;
        if (cur.tagName.toLowerCase() === "section") break;
        cur = cur.parentElement;
      }
    }
    if (!card || visitedNodes.has(card)) continue;
    visitedNodes.add(card);
    candidateContainers.push({ card, detailUrl: fullHref, subSlug, anchor: a });
  }

  for (const { card, detailUrl, subSlug, anchor } of candidateContainers) {
    const headingEl = card.querySelector("h2, h3, h4, h5, strong, .trophy-title, [class*='titulo'], [class*='title']");
    let rawTitle = cleanText(headingEl?.textContent || anchor.textContent || "");
    rawTitle = rawTitle
      .replace(/^Trofeo\s+(?:Platino|Oro|Plata|Bronce)\s+/i, "")
      .replace(/^Trofeo\s+/i, "")
      .trim();

    if (!rawTitle || rawTitle.length < 2 || /^(?:ver|ir\s+guia|leer\s+m[áa]s)$/i.test(rawTitle)) {
      rawTitle = subSlug.replace(/-/g, " ");
    }

    const imgsHint = Array.from(card.querySelectorAll("img"))
      .map((im) => `${im.getAttribute("alt") || ""} ${im.getAttribute("src") || ""} ${im.className || ""}`)
      .join(" ");
    const cardText = cleanText(card.textContent || "");
    const grade =
      detectGradeFromContext(cardText.slice(0, 220), `${imgsHint} ${card.className || ""}`) ||
      (trophies.length === 0 ? "platinum" : "bronze");

    const paragraphs = [];
    for (const p of card.querySelectorAll("p, li, .descripcion, .guia-texto, div")) {
      if (p.querySelector("p, li, ul, ol")) continue;
      const t = cleanText(p.textContent || "");
      if (!t || t === rawTitle) continue;
      if (/^(?:Bronce|Plata|Oro|Platino|\d+(?:[.,]\d+)?\s*%?|Cool|\d+)$/i.test(t)) continue;
      if (t.startsWith("Trofeo ") && t.includes(" - ")) continue;
      if (!paragraphs.includes(t)) paragraphs.push(t);
    }

    if (paragraphs.length === 0 && cardText.length > rawTitle.length + 8) {
      const rest = cardText
        .replace(rawTitle, "")
        .replace(/\b(?:Platino|Oro|Plata|Bronce)\b/i, "")
        .replace(/^\s*\d+(?:[.,]\d+)?%?\s*/, "")
        .trim();
      if (rest) paragraphs.push(rest);
    }

    const summary = paragraphs[0] || "Consulta los pasos detallados para desbloquear este trofeo.";
    const howTo = paragraphs.slice(1).join("\n• ");

    const key = normalize(rawTitle) || subSlug;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    trophies.push({
      id: subSlug || `trophy-${trophies.length + 1}`,
      name: rawTitle,
      grade,
      requirement: summary,
      howTo: howTo ? (paragraphs.length > 2 ? `• ${howTo}` : paragraphs.slice(1).join("\n")) : "",
      detailUrl,
      tags: [
        /perdible/i.test(cardText) ? "Perdible" : null,
        /online|en\s+l[íi]nea|multijugador|ps\s*plus/i.test(cardText) ? "Online" : null,
        /historia/i.test(cardText) ? "Historia" : null,
        /coleccionable|acumulativo/i.test(cardText) ? "Acumulativo" : null,
      ].filter(Boolean),
    });
  }

  if (trophies.length === 0) {
    for (const h of doc.querySelectorAll("h2, h3, h4")) {
      const titleText = cleanText(h.textContent || "");
      if (!titleText || /datos\s+del\s+platino|duraci[óo]n\s+del\s+platino|comentarios|deja\s+un/i.test(titleText)) {
        continue;
      }
      const grade = detectGradeFromContext(titleText, h.className || "");
      const sibTexts = [];
      let sib = h.nextElementSibling;
      while (sib && !/^H[1-4]$/i.test(sib.tagName)) {
        const st = cleanText(sib.textContent || "");
        if (st) sibTexts.push(st);
        sib = sib.nextElementSibling;
      }
      if (!grade && sibTexts.length === 0) continue;
      const detectedGrade = grade || detectGradeFromContext(sibTexts[0] || "", "");
      if (!detectedGrade) continue;

      const cleanName = titleText
        .replace(/^Trofeo\s+(?:Platino|Oro|Plata|Bronce)\s+/i, "")
        .replace(/\s*\((?:Platino|Oro|Plata|Bronce)\)\s*$/i, "")
        .trim();

      if (!cleanName || seenKeys.has(normalize(cleanName))) continue;
      seenKeys.add(normalize(cleanName));

      trophies.push({
        id: `t-${trophies.length + 1}`,
        name: cleanName,
        grade: detectedGrade,
        requirement: sibTexts[0] || "",
        howTo: sibTexts.slice(1).join("\n"),
        detailUrl: null,
        tags: [],
      });
    }
  }

  return trophies;
}

function validateFetchedGuideDocument(html, guideUrl, targetTitle, skipStrictTitleMatch = false) {
  if (!html) return null;
  const cleanHtml = repairMojibake(html);
  if (/p[áa]gina\s+no\s+encontrada|error\s+404/i.test(cleanHtml.slice(0, 3000))) {
    return null;
  }

  const doc = parseHtml(cleanHtml);
  const h1Text = cleanText(doc.querySelector("h1")?.textContent || "");
  const pageTitle = cleanText(doc.title || "");
  const heading = h1Text || pageTitle;

  const slug = new URL(guideUrl).pathname.split("/").filter(Boolean).pop() || "";

  // Si no es una URL pegada explícitamente por el usuario, verificar que el H1/título de la página pertenezca de verdad al juego buscado!
  if (!skipStrictTitleMatch) {
    const score = scoreTrofeosCandidate(targetTitle, heading, slug);
    if (score < 0) {
      return null;
    }
  }

  // Verificar que sea realmente una guía de trofeos/platino
  if (!/datos\s+del\s+platino|trofeo\s+platino|gu[íi]a\s+(?:de\s+)?trofeos|gu[íi]a\s+platino/i.test(cleanHtml)) {
    return null;
  }

  return { cleanHtml, slug, detectedGameTitle: cleanTrofeosHeadingToGameTitle(heading) || targetTitle };
}

async function discoverVerifiedTrofeosGuide(rawTitle) {
  const cleanQueryTitle = repairMojibake(rawTitle || "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 1) Probar primero slugs directos exactos (/guia-platino/<slug>/) y validar el H1 real de la página
  const slugs = buildTrofeosSlugVariants(rawTitle);
  for (const slug of slugs) {
    if (!isTrofeosCandidateMatch(cleanQueryTitle, slug)) continue;
    const candidateUrl = `${TROFEOS_BASE}/guia-platino/${slug}/`;
    try {
      const html = await fetchExternalResource(candidateUrl, { timeoutMs: 8500, allowShort: false });
      const verified = validateFetchedGuideDocument(html, candidateUrl, cleanQueryTitle, false);
      if (verified) {
        return { url: candidateUrl, ...verified };
      }
    } catch {
      // siguiente slug
    }
  }

  // 2) API JSON oficial de búsqueda de WordPress (/wp-json/wp/v2/search) filtrando y puntuando ESTRICTAMENTE el título y el slug
  try {
    const q = encodeURIComponent(cleanQueryTitle);
    const wpSearchUrl = `${TROFEOS_BASE}/wp-json/wp/v2/search?search=${q}&per_page=10`;
    const jsonTxt = await fetchExternalResource(wpSearchUrl, { timeoutMs: 7500, allowShort: true });
    const items = JSON.parse(jsonTxt);
    if (Array.isArray(items)) {
      const ranked = [];
      for (const it of items) {
        if (typeof it?.url !== "string") continue;
        let pathname = "";
        try {
          pathname = new URL(it.url).pathname;
        } catch {
          continue;
        }
        // Solo guías principales /guia-platino/<slug>/ (excluir subpáginas de trofeos sueltos)
        const m = pathname.match(/^\/guia-platino\/([a-z0-9-]+)\/?$/i);
        if (!m) continue;
        const candSlug = m[1].toLowerCase();
        const candTitle = cleanText(it.title || "");
        const sc = scoreTrofeosCandidate(cleanQueryTitle, candTitle, candSlug);
        if (sc >= 0) {
          ranked.push({ url: it.url, slug: candSlug, score: sc });
        }
      }
      ranked.sort((a, b) => b.score - a.score);
      for (const hit of ranked.slice(0, 2)) {
        try {
          const html = await fetchExternalResource(hit.url, { timeoutMs: 9000, allowShort: false });
          const verified = validateFetchedGuideDocument(html, hit.url, cleanQueryTitle, false);
          if (verified) return { url: hit.url, ...verified };
        } catch {
          // siguiente
        }
      }
    }
  } catch {
    // continuar
  }

  // 3) Buscador HTML (?s=...): eliminar ANTES <aside>, <nav>, <footer>, .sidebar, .widget para NUNCA leer "Últimas guías" del lateral!
  try {
    const q = encodeURIComponent(cleanQueryTitle);
    const searchHtml = await fetchExternalResource(`${TROFEOS_BASE}/?s=${q}`, { timeoutMs: 8500, allowShort: false });
    const sDoc = parseHtml(repairMojibake(searchHtml));
    for (const noise of sDoc.querySelectorAll("aside, nav, footer, header, [class*='sidebar'], [class*='widget'], [id*='sidebar']")) {
      noise.remove();
    }
    const mainArea = sDoc.querySelector("main, #primary, #content, .site-main") || sDoc.body;
    const rankedHtmlHits = [];
    const seenSlugs = new Set();

    for (const a of mainArea.querySelectorAll("a[href*='/guia-platino/']")) {
      let full = "";
      try {
        full = new URL(a.getAttribute("href"), TROFEOS_BASE).href;
      } catch {
        continue;
      }
      const m = new URL(full).pathname.match(/^\/guia-platino\/([a-z0-9-]+)\/?$/i);
      if (!m) continue;
      const candSlug = m[1].toLowerCase();
      if (seenSlugs.has(candSlug)) continue;
      seenSlugs.add(candSlug);

      const linkText = cleanText(a.textContent || "");
      const sc = scoreTrofeosCandidate(cleanQueryTitle, linkText, candSlug);
      if (sc >= 0) {
        rankedHtmlHits.push({ url: `${TROFEOS_BASE}/guia-platino/${candSlug}/`, slug: candSlug, score: sc });
      }
    }

    rankedHtmlHits.sort((a, b) => b.score - a.score);
    for (const hit of rankedHtmlHits.slice(0, 2)) {
      try {
        const html = await fetchExternalResource(hit.url, { timeoutMs: 9000, allowShort: false });
        const verified = validateFetchedGuideDocument(html, hit.url, cleanQueryTitle, false);
        if (verified) return { url: hit.url, ...verified };
      } catch {
        // siguiente
      }
    }
  } catch {
    // ignore
  }

  return null;
}

function parseVerifiedTrofeosDocument(guideUrl, cleanHtml, guideSlug, consoleBadge, detectedGameTitle) {
  const workDoc = parseHtml(cleanHtml);
  for (const el of workDoc.querySelectorAll("script, style, nav, footer, header, form, aside, [class*='sidebar'], [class*='widget']")) {
    el.remove();
  }
  const plainBody = cleanText(workDoc.body?.textContent || "");

  const trophies = parseTrophyItemsFromGuideDoc(workDoc, guideUrl, guideSlug);
  const specs = parsePlatinumSpecs(workDoc, plainBody);
  const counts = parseTrophyCounts(workDoc, plainBody, trophies);

  const roadmapParagraphs = [];
  for (const p of workDoc.querySelectorAll("main p, article p, .entry-content p")) {
    const t = cleanText(p.textContent || "");
    if (t.length >= 60 && roadmapParagraphs.length < 4) {
      roadmapParagraphs.push(t);
    }
  }

  let resolvedBadge = consoleBadge;
  if (!resolvedBadge) {
    resolvedBadge = /\bps5\b|playstation\s*5/i.test(plainBody.slice(0, 1200)) ? "PS5" : "PS4";
  }

  return {
    sourceUrl: guideUrl,
    matchedTitle: detectedGameTitle,
    consoleBadge: resolvedBadge,
    specs,
    counts,
    trophies,
    roadmap: roadmapParagraphs,
  };
}

export async function fetchTrofeosPsnGuide(rawTitle, platformText = "", englishTitle = "", isCatalogOnly = false) {
  const explicitPs = detectPlayStationPlatform(platformText);
  if (!explicitPs && !isCatalogOnly) return null;

  // Probar con el título principal y, si no coincide (ej. título traducido), probar con el título oficial inglés
  const candidatesToTry = Array.from(new Set([rawTitle, englishTitle].filter(Boolean)));
  let found = null;
  for (const candidateName of candidatesToTry) {
    found = await discoverVerifiedTrofeosGuide(candidateName);
    if (found) break;
  }
  if (!found) return null;

  return parseVerifiedTrofeosDocument(
    found.url,
    found.cleanHtml,
    found.slug,
    explicitPs,
    found.detectedGameTitle,
  );
}

/**
 * Permite indicar manualmente el nombre del juego en TrofeosPSN o pegar directamente la URL
 * de trofeospsn.com/guia-platino/<slug>/ si en esa web figura con otro título.
 */
export async function fetchTrofeosPsnByCustomInput(customInput, platformText = "") {
  const input = (customInput || "").trim();
  if (!input) return null;
  const explicitPs = detectPlayStationPlatform(platformText);

  if (/^https?:\/\//i.test(input) || /trofeospsn\.com\/guia-platino\//i.test(input)) {
    const fullUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    const html = await fetchExternalResource(fullUrl, { timeoutMs: 10000, allowShort: false });
    const verified = validateFetchedGuideDocument(html, fullUrl, input, true);
    if (!verified) {
      throw new Error("La URL indicada no parece ser una guía de trofeos válida de TrofeosPSN.com.");
    }
    return parseVerifiedTrofeosDocument(
      fullUrl,
      verified.cleanHtml,
      verified.slug,
      explicitPs || "PS5",
      verified.detectedGameTitle,
    );
  }

  const found = await discoverVerifiedTrofeosGuide(input);
  if (!found) return null;
  return parseVerifiedTrofeosDocument(
    found.url,
    found.cleanHtml,
    found.slug,
    explicitPs || "PS5",
    found.detectedGameTitle,
  );
}

export async function fetchSingleTrophyHowTo(detailUrl, trophyName = "") {
  if (!detailUrl) return null;
  const html = await fetchExternalResource(detailUrl, { timeoutMs: 9500, allowShort: false });
  const doc = parseHtml(repairMojibake(html));
  for (const el of doc.querySelectorAll("script, style, nav, footer, header, form, aside, .comments")) {
    el.remove();
  }
  const root = doc.querySelector("main, article, .entry-content") || doc.body;
  const lines = [];
  const normName = normalize(trophyName);

  for (const node of root.querySelectorAll("p, li, h3, h4")) {
    if (node.querySelector("p, li")) continue;
    const t = cleanText(node.textContent || "");
    if (!t || t.length < 4) continue;
    if (normalize(t) === normName) continue;
    if (/^(?:TROFEO DE GU[ÍI]A|Bronce|Plata|Oro|Platino|Cool|\d+(?:[.,]\d+)?%?)$/i.test(t)) continue;
    if (/^Ir\s+Guia\s+Platino/i.test(t)) continue;
    if (!lines.includes(t)) lines.push(t);
  }

  return lines.slice(0, 18).join("\n\n") || null;
}
