/**
 * Integración con trofeospsn.com para juegos de PlayStation 5 (o en su defecto PlayStation 4).
 *
 * Extrae:
 *  1. Datos del Platino:
 *     - Horas del Platino
 *     - Dificultad
 *     - Mínimo de Partidas para el Platino
 *     - Trofeos Online
 *     - Trofeos Perdibles
 *     - ¿Influye la dificultad en los trofeos?
 *     - ¿Activar los trucos afecta a los trofeos?
 *     - Requiere PS Plus
 *  2. Contadores de copas: Platino, Oro, Plata y Bronce.
 *  3. Lista completa de trofeos con su grado (platino/oro/plata/bronce), requisito oficial,
 *     explicación de cómo conseguirlo y enlace a su subpágina detallada en trofeospsn.com para
 *     cargar pasos ampliados bajo demanda si la guía principal solo muestra el resumen.
 */
import { fetchExternalResource, repairMojibake } from "./http";
import { parseHtml } from "./scrapers";
import { normalize } from "./utils";

const TROFEOS_BASE = "https://trofeospsn.com";

export function detectPlayStationPlatform(platformText = "") {
  const norm = normalize(platformText);
  if (!norm) return null;
  const hasPs5 = /\b(?:ps5|playstation\s*5)\b/.test(norm);
  if (hasPs5) return "PS5";
  const hasPs4 = /\b(?:ps4|playstation\s*4)\b/.test(norm);
  if (hasPs4) return "PS4";
  return null;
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

  // WordPress (trofeospsn.com) elimina '&' al crear el slug (ej. "I & II" -> "i-ii"), probamos también "y" y "and"
  const variants = [
    makeSlug(clean, " "),
    makeSlug(clean, " y "),
    makeSlug(clean, " and "),
  ];

  // Solo probar sin subtítulo tras ":" si el subtítulo NO contiene indicadores de remake/reimagined/hd-2d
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

  // Estrategia 1: buscar filas/listas/bloques junto a las etiquetas exactas de trofeospsn.com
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

  // Examinar elementos estructurados (li, tr, div) donde la etiqueta y el valor están en nodos hermanos o hijos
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
    // Si capturó accidentalmente la siguiente etiqueta porque el valor estaba vacío (como Trofeos Perdibles en blanco)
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
    let matched = structuredBlob.match(pat.re) || plainBody.match(pat.re);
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

  // Buscar imágenes/iconos de copas seguidos de un número en cabecera (ej. cápsula 1 | 2 | 11 | 36)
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

  // Fallback exacto contando la lista de trofeos extraídos de la propia guía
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

  // Estrategia A: Buscar todos los enlaces a subpáginas de trofeo /guia-platino/<slug>/<trofeo-slug>/
  // En trofeospsn.com cada trofeo en la guía tiene su tarjeta/bloque con título, grado (Bronce/Plata/Oro/Platino),
  // descripción oficial y explicación paso a paso de cómo conseguirlo!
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

    // Subir hasta el contenedor del bloque/tarjeta del trofeo (article, li, tr, o div contenedor propio)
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

    // Recoger párrafos / listas de explicación dentro del bloque
    const paragraphs = [];
    for (const p of card.querySelectorAll("p, li, .descripcion, .guia-texto, div")) {
      if (p.querySelector("p, li, ul, ol")) continue; // solo hojas de texto
      const t = cleanText(p.textContent || "");
      if (!t || t === rawTitle) continue;
      if (/^(?:Bronce|Plata|Oro|Platino|\d+(?:[.,]\d+)?\s*%?|Cool|\d+)$/i.test(t)) continue;
      if (t.startsWith("Trofeo ") && t.includes(" - ")) continue;
      if (!paragraphs.includes(t)) paragraphs.push(t);
    }

    // Si no había sub-etiquetas <p>/<li> limpias, limpiar el texto completo de la tarjeta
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

  // Estrategia B: si la guía está redactada con encabezados h2/h3/h4 sin enlaces hijos individuales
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

async function discoverTrofeosGuideUrl(rawTitle) {
  const slugs = buildTrofeosSlugVariants(rawTitle);

  // 1) Probar API JSON nativa de WordPress en trofeospsn.com (si está activa, devuelve la URL exacta en 1 llamada)
  try {
    const q = encodeURIComponent(rawTitle.replace(/\s*\([^)]*\)\s*/g, " ").trim());
    const wpSearchUrl = `${TROFEOS_BASE}/wp-json/wp/v2/search?search=${q}&per_page=6`;
    const jsonTxt = await fetchExternalResource(wpSearchUrl, { timeoutMs: 7000, allowShort: true });
    const items = JSON.parse(jsonTxt);
    if (Array.isArray(items)) {
      const hit = items.find(
        (it) => typeof it?.url === "string" && /\/guia-platino\/[^/]+\/?$/i.test(new URL(it.url).pathname),
      );
      if (hit?.url) return hit.url;
    }
  } catch {
    // continuar
  }

  // 2) Probar URL directa /guia-platino/<slug>/
  for (const slug of slugs) {
    const candidate = `${TROFEOS_BASE}/guia-platino/${slug}/`;
    try {
      const html = await fetchExternalResource(candidate, { timeoutMs: 8500, allowShort: false });
      if (
        html &&
        !(/p[áa]gina\s+no\s+encontrada|error\s+404/i.test(html.slice(0, 2500))) &&
        (/datos\s+del\s+platino|trofeo\s+platino|gu[íi]a\s+(?:de\s+)?trofeos|gu[íi]a\s+platino/i.test(html))
      ) {
        return { url: candidate, html, slug };
      }
    } catch {
      // siguiente slug
    }
  }

  // 3) Buscador web de trofeospsn.com (?s=...)
  try {
    const q = encodeURIComponent(rawTitle.replace(/\s*\([^)]*\)\s*/g, " ").trim());
    const searchHtml = await fetchExternalResource(`${TROFEOS_BASE}/?s=${q}`, { timeoutMs: 8500, allowShort: false });
    const matches = [...searchHtml.matchAll(/https?:\/\/trofeospsn\.com\/guia-platino\/([a-z0-9-]+)\/?/gi)];
    if (matches.length > 0) {
      const foundSlug = matches[0][1].toLowerCase();
      const foundUrl = `${TROFEOS_BASE}/guia-platino/${foundSlug}/`;
      const html = await fetchExternalResource(foundUrl, { timeoutMs: 9000, allowShort: false });
      return { url: foundUrl, html, slug: foundSlug };
    }
  } catch {
    // ignore
  }

  return null;
}

export async function fetchTrofeosPsnGuide(rawTitle, platformText = "") {
  const psConsole = detectPlayStationPlatform(platformText);
  if (!psConsole) return null;

  const found = await discoverTrofeosGuideUrl(rawTitle);
  if (!found) return null;

  let guideUrl = typeof found === "string" ? found : found.url;
  let html = typeof found === "string" ? null : found.html;
  if (!html) {
    try {
      html = await fetchExternalResource(guideUrl, { timeoutMs: 10000, allowShort: false });
    } catch {
      return null;
    }
  }

  const cleanHtml = repairMojibake(html);
  const doc = parseHtml(cleanHtml);
  const guideSlug =
    (typeof found === "object" && found.slug) ||
    new URL(guideUrl).pathname.split("/").filter(Boolean).pop() ||
    "guia";

  // Quitar scripts/estilos/nav/footer antes de extraer texto general
  const workDoc = parseHtml(cleanHtml);
  for (const el of workDoc.querySelectorAll("script, style, nav, footer, header, form")) el.remove();
  const plainBody = cleanText(workDoc.body?.textContent || "");

  const trophies = parseTrophyItemsFromGuideDoc(workDoc, guideUrl, guideSlug);
  const specs = parsePlatinumSpecs(workDoc, plainBody);
  const counts = parseTrophyCounts(workDoc, plainBody, trophies);

  // Extraer hoja de ruta general ("Cómo conseguir el Platino" / fases iniciales) si existe
  const roadmapParagraphs = [];
  for (const p of workDoc.querySelectorAll("main p, article p, .entry-content p")) {
    const t = cleanText(p.textContent || "");
    if (t.length >= 60 && roadmapParagraphs.length < 4) {
      roadmapParagraphs.push(t);
    }
  }

  return {
    sourceUrl: guideUrl,
    consoleBadge: psConsole, // "PS5" o en su defecto "PS4"
    specs,
    counts,
    trophies,
    roadmap: roadmapParagraphs,
  };
}

/**
 * Carga la explicación paso a paso ampliada de un trofeo concreto desde su subpágina de trofeospsn.com
 * cuando el usuario despliega un trofeo que tiene enlace propio.
 */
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
