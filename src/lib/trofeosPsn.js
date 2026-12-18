/**
 * Motor Multi-Capas de Trofeos PlayStation en Español (v21):
 *  - Restauradas y combinadas las 4 capas de extracción (JSON hidratado Inertia/Next + Selectores semánticos
 *    + Detector estructural de tarjetas <div> anclado por icono para LaPS4 / GamerBase + Encabezados H2/H3/H4).
 *  - Pasada estricta de saneamiento y deduplicación (sanitizeAndDedupeTrophies): elimina tarjetas resumen del juego
 *    ("1 2 8 42"), frases en negrita dentro de párrafos, tarjetas de "Otras guías relacionadas" y duplicados,
 *    garantizando un único Platino real y manteniendo la etiqueta "Perdible" y los iconos oficiales de cada trofeo.
 *  - Descubrimiento paralelo directo tanto con Worker v5/v6 como con Worker v3/v4 o sin Worker (sondeo directo de
 *    LaPS4 /trofeos/<slug>-ps5|-ps4|/ + TrofeosPSN + buscador Yahoo/Bing para GamerBase /guias/<slug>-<id> y PSNProfiles ES).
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
const TROFEOSPSN_BASE = "https://trofeospsn.com";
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

function cleanLeadingPunctuation(str) {
  return cleanText(str).replace(/^[:\-–•·.|]+\s*/, "").trim();
}

export function cleanSlugOrHeadingToGameName(rawInput = "", isUrlSlug = false) {
  let s = cleanText(rawInput);
  if (isUrlSlug) {
    s = s
      .replace(/\.\d+\/?$/, "")
      .replace(/-(?:ps5-ps4|ps4-ps5|ps5|ps4|ps3|psn|ps-vita)$/i, "")
      .replace(/-\d{2,6}$/, "")
      .replace(/-/g, " ");
  }

  return s
    .replace(/^\[?gu[íi]a\s+(?:de\s+)?trofeos\]?\s*[:\-–]?\s*/i, "")
    .replace(/^gu[íi]a\s+(?:de\s+)?(?:trofeos\s+|platino\s+)+(?:de\s+|para\s+)?/i, "")
    .replace(/^gu[íi]a\s+(?:completa\s+)?(?:de\s+)?/i, "")
    .replace(/^lista\s+de\s+trofeos\s+(?:de\s+)?/i, "")
    .replace(/^trofeos\s+(?:de\s+)?/i, "")
    .replace(/\s*[:\-–|]\s*lista\s+y\s+gu[íi]a.*$/i, "")
    .replace(/\s+(?:trophies|trofeos|trophy\s+guide.*)\s*$/i, "")
    .replace(/\s+(?:en\s+|para\s+)?(?:ps5|ps4|ps3|psn|playstation\s*5|playstation\s*4)(?:\s*[\/y&,-]\s*(?:ps4|ps5))?.*$/i, "")
    .replace(/\s*[-–|•_]\s*(?:laps4|gamerbase|exophase|psnprofiles|powerpyx|trofeospsn|vandal).*$/i, "")
    .replace(/\s*\((?:ps4|ps5|psn|espa[ñn]ol|gu[íi]a[^)]*)\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isTrofeosCandidateMatch(targetTitle, candidateTitleOrSlug, { isSlug = false } = {}) {
  const cleanTarget = cleanSlugOrHeadingToGameName(targetTitle, false);
  let cleanCand = cleanSlugOrHeadingToGameName(candidateTitleOrSlug, isSlug);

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
  if (matchedBase.length < Math.ceil(baseTarget.length * 0.75)) return false;

  const extraNonEditionCand = candTokens.filter(
    (ct) =>
      !EDITION_KEYWORDS.has(ct) &&
      !/^\d+$/.test(ct) &&
      ![
        "ps4", "ps5", "ps3", "psn", "trofeos", "trophies", "trophy", "guide", "roadmap",
        "platino", "guia", "guias", "lista", "comunidad", "threads", "juegos", "game", "hd", "2d", "espanol", "es",
      ].includes(ct) &&
      !baseTarget.some((bt) => ct === bt || (bt.length >= 4 && (ct.startsWith(bt) || bt.startsWith(ct)))),
  );
  if (baseTarget.length <= 2 && extraNonEditionCand.length >= 2) return false;

  const targetEd = extractEditionTokens(cleanTarget);
  const candEd = extractEditionTokens(cleanCand);
  for (const strictMarker of ["reimagined", "rebirth", "reload"]) {
    if (targetEd.includes(strictMarker) !== candEd.includes(strictMarker)) return false;
  }

  return true;
}

function extractSlugFromUrl(rawUrl = "") {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const gameIdx = parts.findIndex((p) => p.toLowerCase() === "game");
    if (gameIdx !== -1 && parts[gameIdx + 1]) return parts[gameIdx + 1];
    const trIdx = parts.findIndex((p) => p.toLowerCase() === "trophies");
    if (trIdx !== -1 && parts[trIdx + 1]) return parts[trIdx + 1].replace(/^\d+-/, "");
    const guideIdx = parts.findIndex((p) => p.toLowerCase() === "guide");
    if (guideIdx !== -1 && parts[guideIdx + 1]) return parts[guideIdx + 1].replace(/^\d+-/, "");
    return parts[parts.length - 1] || "";
  } catch {
    return rawUrl;
  }
}

function matchesHeadingOrUrl(queryTitles, heading = "", url = "") {
  const slugPart = extractSlugFromUrl(url);
  return queryTitles.some(
    (qt) =>
      (heading && isTrofeosCandidateMatch(qt, heading, { isSlug: false })) ||
      (slugPart && isTrofeosCandidateMatch(qt, slugPart, { isSlug: true })),
  );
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

  const list = [makeSlug(clean, " "), makeSlug(clean, " and "), makeSlug(clean, " y ")];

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
      if (full.includes("/_next/image")) {
        const inner = new URL(full).searchParams.get("url");
        if (inner) full = new URL(inner, baseUrl).href;
      }
      return full;
    } catch {
      // continue
    }
  }
  return null;
}

function isUiDecorationOrSmileyImage(imgUrl = "", alt = "", cls = "", width = 0, height = 0) {
  const low = `${imgUrl} ${alt} ${cls}`.toLowerCase();
  if (!imgUrl || imgUrl.startsWith("data:")) return true;
  if (
    /smilies|smiley|emoticon|avatar|user[-_]?icon|site[-_]?logo|logo[-_]?laps4|logo[-_]?gamerbase|banner|ads|advert|pixel|blank|spacer|button|arrow|star|rating|flag|pegi|esrb/i.test(
      low,
    )
  ) {
    return true;
  }
  if ((width > 0 && width <= 22) || (height > 0 && height <= 22)) return true;
  return false;
}

function isGenericGradeCupFilename(imgUrl = "") {
  const fileName = (imgUrl || "").toLowerCase().split("/").pop()?.split("?")[0] || "";
  return /^(?:icon[-_]?)?(?:platino|platinum|oro|gold|plata|silver|bronce|bronze)(?:[-_]?\d*|[-_]?trophy|[-_]?cup|[-_]?icon|[-_]?sm|[-_]?lg)?\.(?:png|gif|svg|webp|jpg)$/i.test(
    fileName,
  );
}

/**
 * Busca la imagen asociada a una tarjeta de trofeo:
 *  - Devuelve primero el icono gráfico propio del trofeo si existe.
 *  - Si esa fila solo tiene la imagen de copa de la web (ej. trofeos de historia/guía en LaPS4),
 *    permitimos detectar la fila como trofeo (`anchorFound: true`), pero ponemos `iconUrl: null`
 *    para que la UI pinte al instante nuestra copa metálica nítida en lugar de descargar un PNG genérico lento!
 */
function findTrophyImageInNode(container, baseUrl) {
  if (!container) return { anchorFound: false, iconUrl: null };
  let sawGenericCup = false;

  for (const img of container.querySelectorAll("img")) {
    const fullUrl = resolveImgCandidateUrl(img, baseUrl);
    if (!fullUrl) continue;
    const w = parseInt(img.getAttribute("width") || "0", 10);
    const h = parseInt(img.getAttribute("height") || "0", 10);
    if (isUiDecorationOrSmileyImage(fullUrl, img.getAttribute("alt") || "", img.className || "", w, h)) continue;
    if (w > 340 && h > 0 && w > h * 1.4) continue;
    if (/youtube\.com|ytimg\.com/i.test(fullUrl)) continue;

    if (isGenericGradeCupFilename(fullUrl)) {
      sawGenericCup = true;
      continue;
    }
    return { anchorFound: true, iconUrl: fullUrl };
  }

  for (const bgEl of container.querySelectorAll("[style*='background-image']")) {
    const st = bgEl.getAttribute("style") || "";
    const m = st.match(/url\(['"]?([^'")]+)['"]?\)/i);
    if (m && m[1]) {
      try {
        const full = new URL(m[1], baseUrl).href;
        if (!isUiDecorationOrSmileyImage(full, "", bgEl.className || "", 0, 0)) {
          return { anchorFound: true, iconUrl: isGenericGradeCupFilename(full) ? null : full };
        }
      } catch {
        // ignore
      }
    }
  }

  return { anchorFound: sawGenericCup, iconUrl: null };
}

// ------------------------------------------------ Filtro Anti-Ruido y Deduplicador Estricto
function trophyNormKey(name = "") {
  return normalize(name)
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isBogusNonTrophyEntry(item, gameTitleNorm = "") {
  const rawName = (item?.name || "").trim();
  if (!rawName || rawName.length < 2 || rawName.length > 85) return true;

  const words = rawName.split(/\s+/);
  if (words.length > 13) return true;

  // 1) Frases en negrita dentro de párrafos narrativos (empiezan en minúscula o conectores de oración)
  if (/^[a-záéíóúñ]/.test(rawName) && words.length >= 3) return true;
  if (
    /^(?:para\s+empezar|en\s+esta\s+dificultad|lo\s+complet[eé]is|si\s+quer[eé]is|os\s+recomiendo|tambi[eé]n\s+pod[eé]is|tened\s+en\s+cuenta|antes\s+de\s+nada|nota\s+importante|consejo|importante|paso\s+\d+)\b/i.test(
      rawName,
    )
  ) {
    return true;
  }

  // 2) Tarjetas de "Otras guías relacionadas" o enlaces a la ficha general ("Juego", "Guía de...", "Todas las guías de este juego")
  if (
    /^(?:juego|gu[íi]as?|todas\s+las\s+gu[íi]as|otras\s+gu[íi]as|[íi]ndice|datos\s+del\s+platino|informaci[óo]n\s+general|plan\s+de\s+trabajo|hoja\s+de\s+ruta|consejos|comentarios|compartir|trofeos\s+(?:de\s+)?(?:platino|oro|plata|bronce)|expansi[óo]n|dlc)$/i.test(
      rawName,
    )
  ) {
    return true;
  }
  if (/^(?:gu[íi]a\s+de\s+|lista\s+de\s+trofeos|trofeos\s+de\s+|an[áa]lisis\s+de\s+)/i.test(rawName)) {
    return true;
  }

  const req = cleanLeadingPunctuation(item?.requirement || "");
  const how = cleanLeadingPunctuation(item?.howTo || "");
  const combinedDesc = `${req} ${how}`;

  if (/todas\s+las\s+gu[íi]as\s+de\s+este\s+juego/i.test(combinedDesc)) return true;

  // 3) Cabecera resumen del propio juego (ej. "The Witcher 3: Wild Hunt" + "The Witcher 3: Wild Hunt PS5" / "1 2 8 42")
  if (/^\d+\s+\d+\s+\d+\s+\d+$/.test(req) || /^\d+\s+\d+\s+\d+\s+\d+$/.test(how)) {
    return true;
  }

  const itemKey = trophyNormKey(rawName);
  const strippedConsolesFromReq = req
    .replace(new RegExp(rawName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "")
    .replace(/[()\[\]/,-]/g, " ")
    .trim();

  if (
    /^(?:ps5|ps4|ps3|ps\s*vita|psp|pc|xbox[^\s]*|switch)(?:\s+(?:ps5|ps4|ps3|ps\s*vita|pc|xbox[^\s]*|switch))*$/i.test(
      strippedConsolesFromReq,
    )
  ) {
    return true;
  }

  if (gameTitleNorm && itemKey === gameTitleNorm && (!req || req.length < rawName.length + 12)) {
    return true;
  }

  return false;
}

export function sanitizeAndDedupeTrophies(rawList = [], gameTitle = "") {
  const gameTitleNorm = trophyNormKey(cleanSlugOrHeadingToGameName(gameTitle, false));
  const mapByKey = new Map();
  const orderedKeys = [];

  for (const raw of rawList) {
    if (!raw || isBogusNonTrophyEntry(raw, gameTitleNorm)) continue;

    const cleanName = cleanLeadingPunctuation(raw.name)
      .replace(/^Trofeo\s+(?:de\s+)?(?:Platino|Oro|Plata|Bronce)\s*[:\-–]?\s*/i, "")
      .replace(/\s*\((?:Platino|Oro|Plata|Bronce)\)\s*$/i, "")
      .replace(/^\d+\s*[.\-–)]\s*/, "")
      .trim();

    const key = trophyNormKey(cleanName);
    if (!key) continue;

    let cleanReq = cleanLeadingPunctuation(raw.requirement || "");
    let cleanHow = cleanLeadingPunctuation(raw.howTo || "");

    // Si requirement tenía pegados contadores tipo "1 2 8 42", ignorarlo
    if (/^\d+\s+\d+\s+\d+\s+\d+$/.test(cleanReq)) cleanReq = "";
    if (/^\d+\s+\d+\s+\d+\s+\d+$/.test(cleanHow)) cleanHow = "";

    if (cleanHow && normalize(cleanHow) === normalize(cleanReq)) {
      cleanHow = "";
    }
    cleanHow = cleanHow.replace(/^(?:perdible|missable|historia|online)\s*[:.\-–]?\s*/i, "").trim();

    // Si requirement es un párrafo enorme de guía (> 180 chars) y no hay howTo, dejar la primera frase como resumen y el resto en "Cómo lograrlo"
    if (cleanReq.length > 200 && !cleanHow) {
      const dotIdx = cleanReq.indexOf(". ");
      if (dotIdx >= 18 && dotIdx <= 150) {
        cleanHow = cleanReq.slice(dotIdx + 2).trim();
        cleanReq = cleanReq.slice(0, dotIdx + 1).trim();
      }
    }

    const ctx = `${cleanName} ${cleanReq} ${cleanHow} ${raw.rawContext || ""} ${(raw.tags || []).join(" ")}`;
    const tags = Array.from(
      new Set([
        ...(raw.tags || []),
        /\b(?:perdible|missable)\b/i.test(ctx) &&
        !/\bno\s+es\s+perdible\b|\bsin\s+trofeos\s+perdibles\b|\bimposible\s+de\s+perder\b/i.test(ctx)
          ? "Perdible"
          : null,
        /\b(?:online|multijugador|cooperativo\s+en\s+l[íi]nea|jugador\s+contra\s+jugador)\b/i.test(ctx) &&
        !/\bsin\s+online\b|\bno\s+requiere\s+online\b|\bsin\s+trofeos\s+online\b/i.test(ctx)
          ? "Online"
          : null,
        /\b(?:relacionado\s+con\s+la\s+historia|parte\s+de\s+la\s+historia|imposible\s+de\s+perder)\b/i.test(ctx)
          ? "Historia"
          : null,
      ].filter(Boolean)),
    );

    // Si un trofeo está etiquetado como Perdible, no marcarlo a la vez como Historia
    const finalTags = tags.includes("Perdible") ? tags.filter((t) => t !== "Historia") : tags;

    if (!mapByKey.has(key)) {
      mapByKey.set(key, {
        id: `${key.replace(/\s+/g, "-").slice(0, 46)}-${orderedKeys.length + 1}`,
        name: cleanName,
        grade: raw.grade || "bronze",
        iconUrl: raw.iconUrl || null,
        requirement: cleanReq,
        howTo: cleanHow,
        detailUrl: raw.detailUrl || null,
        tags: finalTags,
      });
      orderedKeys.push(key);
    } else {
      // Unificar duplicados (ej. ficha oficial con icono + bloque de guía con explicación larga en la misma página de LaPS4)
      const existing = mapByKey.get(key);
      if (!existing.iconUrl && raw.iconUrl) existing.iconUrl = raw.iconUrl;
      if (raw.grade && existing.grade === "bronze" && raw.grade !== "bronze") {
        existing.grade = raw.grade;
      }

      if (cleanReq) {
        if (!existing.requirement) {
          existing.requirement = cleanReq;
        } else if (
          cleanReq.length < existing.requirement.length &&
          existing.requirement.length > cleanReq.length + 25
        ) {
          // El texto corto es la descripción oficial del trofeo; el largo pasa a howTo ("Cómo lograrlo")
          if (!existing.howTo || existing.requirement.length > existing.howTo.length) {
            existing.howTo = existing.requirement;
          }
          existing.requirement = cleanReq;
        } else if (
          cleanReq.length > existing.requirement.length + 25 &&
          (!existing.howTo || cleanReq.length > existing.howTo.length)
        ) {
          existing.howTo = cleanReq;
        }
      }

      if (cleanHow && cleanHow.length > (existing.howTo || "").length) {
        existing.howTo = cleanHow;
      }
      if (!existing.detailUrl && raw.detailUrl) existing.detailUrl = raw.detailUrl;
      for (const tg of finalTags) {
        if (!existing.tags.includes(tg)) existing.tags.push(tg);
      }
      if (existing.tags.includes("Perdible")) {
        existing.tags = existing.tags.filter((t) => t !== "Historia");
      }
    }
  }

  const deduped = orderedKeys.map((k) => mapByKey.get(k));

  // Garantizar como máximo 1 único Trofeo de Platino real (y colocarlo en primera posición si existe)
  const platIndices = deduped
    .map((t, idx) => (t.grade === "platinum" ? idx : -1))
    .filter((idx) => idx !== -1);

  if (platIndices.length > 1) {
    let bestPlatIdx = platIndices[0];
    for (const idx of platIndices) {
      if (
        /todos\s+los\s+(?:dem[áa]s\s+)?trofeos|all\s+other\s+trophies|consigue\s+todos|obt[eé]n\s+todos|l[íi]mite/i.test(
          `${deduped[idx].requirement} ${deduped[idx].name}`,
        )
      ) {
        bestPlatIdx = idx;
        break;
      }
    }
    for (const idx of platIndices) {
      if (idx !== bestPlatIdx) deduped[idx].grade = "bronze";
    }
  }

  const singlePlatIdx = deduped.findIndex((t) => t.grade === "platinum");
  if (singlePlatIdx > 0) {
    const [platItem] = deduped.splice(singlePlatIdx, 1);
    deduped.unshift(platItem);
  }

  return deduped;
}

// ------------------------------------------------ Limpieza previa del DOM (elimina "Otras guías", sidebars y comentarios)
function stripNoiseFromGuideDom(doc) {
  for (const noise of doc.querySelectorAll(
    "script, style, nav, footer, header, form, aside, [class*='sidebar'], [class*='widget'], [class*='related'], [class*='relacionad'], [class*='recomend'], [class*='otras-guias'], [class*='other-guides'], [class*='similar'], [class*='comment'], #comments",
  )) {
    noise.remove();
  }

  for (const h of doc.querySelectorAll("h2, h3, h4, h5, div, section")) {
    if (h.children.length > 3) continue;
    const txt = cleanText(h.textContent || "");
    if (
      /^(?:otras\s+gu[íi]as|gu[íi]as\s+relacionadas|todas\s+las\s+gu[íi]as\s+de\s+este\s+juego|tambi[eé]n\s+te\s+puede\s+interesar|juegos\s+similares|últimas\s+gu[íi]as|deja\s+un\s+comentario|comentarios)$/i.test(
        txt,
      )
    ) {
      let sib = h.nextElementSibling;
      while (sib) {
        const next = sib.nextElementSibling;
        sib.remove();
        sib = next;
      }
      h.remove();
    }
  }
}

// ------------------------------------------------ Extracción de las 8 filas de Datos del Platino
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

  const lines = [];
  if (doc) {
    for (const el of doc.querySelectorAll("tr, li, p, div, dl, span")) {
      if (el.children.length > 6) continue;
      const t = cleanText(el.textContent || "");
      if (t && t.length >= 3 && t.length <= 200) lines.push(t);
    }
  }
  const blob = `${lines.join("\n")}\n${plainBody || ""}`;

  const revDiff = blob.match(/\b(\d{1,2}(?:[.,]\d+)?\s*\/\s*10)\s+(?:Difficulty|Dificultad)\b/i);
  if (revDiff) specs.difficulty = revDiff[1].replace(/\s+/g, "");

  const revPlay = blob.match(/\b(\d{1,2})\s+(?:Playthroughs?|Partidas?(?:\s+m[íi]nimas)?)\b/i);
  if (revPlay) specs.minPlaythroughs = revPlay[1];

  const revHours = blob.match(/\b(\d{1,3}(?:\s*[-–]\s*\d{1,3})?)\s*(?:Hours?|Horas?)\b/i);
  if (revHours && /platino|platinum|difficulty|dificultad|playthrough|partidas/i.test(blob.slice(0, 4000))) {
    specs.hours = `${revHours[1].replace(/\s+/g, "")}h`;
  }

  const patterns = [
    {
      key: "hours",
      regexes: [
        /(?:Duraci[óo]n\s+estimada(?:\s+para\s+el\s+platino)?|Horas\s+(?:del\s+Platino|estimadas|para\s+el\s+platino)|Tiempo\s+(?:estimado\s+)?(?:para\s+el\s+platino|del\s+platino)|Approximate\s+amount\s+of\s+time\s+to\s+platinum|Estimated\s+time\s+to\s+platinum|Time\s+to\s+platinum)\s*[:\-–]?\s*(\d+(?:\s*[-–a]\s*\d+)?\s*(?:horas|hrs?|hours?|h)?|\+\s*\d+\s*(?:horas|h)?)/i,
      ],
    },
    {
      key: "difficulty",
      regexes: [
        /(?:Dificultad(?:\s+del\s+Platino|\s+estimada)?|Estimated\s+trophy\s+difficulty|Trophy\s+Difficulty|Difficulty)\s*[:\-–]?\s*(\d+(?:[.,]\d+)?\s*(?:\/\s*10|sobre\s+10))/i,
        /(?:Dificultad(?:\s+del\s+Platino|\s+estimada)?|Estimated\s+trophy\s+difficulty|Trophy\s+Difficulty)\s*[:\-–]\s*(\d{1,2}(?:[.,]\d+)?)\b/i,
      ],
    },
    {
      key: "minPlaythroughs",
      regexes: [
        /(?:M[íi]nimo\s+de\s+Partidas(?:\s+para\s+el\s+Platino)?|Partidas\s+m[íi]nimas|Partidas\s+necesarias|N[úu]mero\s+de\s+partidas|Minimum\s+(?:number\s+of\s+)?playthroughs(?:\s+needed)?)\s*[:\-–]?\s*(\d+(?:\s*\+\s*[a-zA-Záéíóúñ\s]{2,16})?)/i,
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
        /(?:¿?Activar\s+los\s+trucos\s+afecta(?:\s+a\s+los\s+trofeos)?\??|¿?Los\s+trucos\s+desactivan[^:?]*\??|Do\s+cheats\s+disable\s+trophies\??|Cheats\s+disable\s+trophies\??)\s*[:\-–]?\s*(S[ÍI]|SI|NO|No\s+hay\s+trucos|No\s+cheats(?:\s+available)?|No\s+known\s+cheats|None|Yes|No)/i,
      ],
    },
    {
      key: "requiresPsPlus",
      regexes: [
        /(?:Requiere\s+PS\s*Plus|PS\s*Plus\s+(?:necesario|requerido|required[^:?]*)|Pase\s+Online\s*\/\s*PS\s*Plus)\s*[:\-–]?\s*(S[ÍI]|SI|NO|Yes|No)/i,
      ],
    },
  ];

  const normalizeVal = (rawVal, key) => {
    let v = cleanText(rawVal || "");
    if (!v) return "--";
    if (/^(?:Dificultad|M[íi]nimo|Trofeos|¿Influye|¿Activar|Requiere|Duraci[óo]n)/i.test(v)) return "--";
    if (key === "difficulty") {
      v = v.replace(/\s+sobre\s+10/i, "/10").replace(/\s*\/\s*10/, "/10");
      if (/^\d+(?:[.,]\d+)?$/.test(v)) v = `${v}/10`;
    }
    if (key === "hours") {
      v = v.replace(/hours?|hrs?|horas?/gi, "h").replace(/\s+h\b/i, "h");
      if (/^\d+(?:\s*[-–]\s*\d+)?$/.test(v)) v = `${v}h`;
    }
    if (/^(?:ninguno|none|no\s+tiene)$/i.test(v)) return "0";
    if (/^(?:no\s+hay\s+trucos|no\s+cheats(?:\s+available)?|no\s+known\s+cheats)$/i.test(v)) return "NO";
    if (/^yes$/i.test(v)) return "SI";
    if (/^s[íi]$/i.test(v)) return "SI";
    if (/^no$/i.test(v)) return "NO";
    return v.replace(/[.;,]+$/, "").trim() || "--";
  };

  for (const p of patterns) {
    if (specs[p.key] !== "--") continue;
    for (const re of p.regexes) {
      const m = blob.match(re);
      if (m && m[1]) {
        const cleanVal = normalizeVal(m[1], p.key);
        if (cleanVal !== "--") {
          specs[p.key] = cleanVal;
          break;
        }
      }
    }
  }

  return specs;
}

// ------------------------------------------------ Extractor Multi-Capa (JSON Hidratado + Semántico + Tarjetas <div> por Imagen + H2/H3)
function extractFromHydrationJson(rawHtml, pageUrl) {
  const trophies = [];
  const specs = createEmptySpecs();
  if (!rawHtml) return { trophies, specs };

  const payloads = [];
  const dataPageMatch = rawHtml.match(/data-page=["']([^"']+)["']/i);
  if (dataPageMatch && dataPageMatch[1]) {
    try {
      const unescaped = dataPageMatch[1]
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
      payloads.push(JSON.parse(unescaped));
    } catch {
      // ignore
    }
  }

  const nextMatch = rawHtml.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch && nextMatch[1]) {
    try {
      payloads.push(JSON.parse(nextMatch[1]));
    } catch {
      // ignore
    }
  }

  const walk = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 9) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const rawName = item.name || item.nombre || item.title || item.titulo;
          const rawDesc = item.description || item.descripcion || item.requirement || item.requisito || item.summary;
          const rawHow =
            item.guide || item.guia || item.how_to || item.howTo || item.explanation || item.explicacion || item.content || item.contenido;
          const rawGrade = String(item.type || item.tipo || item.grade || item.grado || item.rarity || item.categoria || "");
          const rawIcon = item.icon || item.icono || item.image || item.imagen || item.icon_url || item.iconUrl || item.img;

          const grade = detectGradeFromHint(rawGrade, String(rawIcon || ""));
          if (
            typeof rawName === "string" &&
            rawName.length >= 2 &&
            rawName.length <= 100 &&
            (grade !== null || (typeof rawDesc === "string" && typeof rawIcon === "string"))
          ) {
            let fullIcon = null;
            if (typeof rawIcon === "string" && rawIcon.trim()) {
              try {
                const candidateUrl = new URL(rawIcon.startsWith("//") ? `https:${rawIcon}` : rawIcon, pageUrl).href;
                if (!isGenericGradeCupFilename(candidateUrl)) fullIcon = candidateUrl;
              } catch {
                fullIcon = null;
              }
            }
            trophies.push({
              name: cleanText(rawName),
              grade: grade || "bronze",
              iconUrl: fullIcon,
              requirement: typeof rawDesc === "string" ? cleanText(rawDesc.replace(/<[^>]+>/g, " ")) : "",
              howTo:
                typeof rawHow === "string"
                  ? cleanText(rawHow.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, " "))
                  : "",
              detailUrl: null,
              tags: [
                item.missable || item.perdible ? "Perdible" : null,
                item.online ? "Online" : null,
              ].filter(Boolean),
            });
          }
        }
        walk(item, depth + 1);
      }
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      if ((typeof v === "string" || typeof v === "number") && String(v).trim()) {
        const sv = String(v).trim();
        if (specs.hours === "--" && /^(?:hours|horas|duration|duracion|platinum_hours|estimated_hours)$/.test(kl)) {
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
        walk(v, depth + 1);
      }
    }
  };

  for (const p of payloads) walk(p, 0);
  return { trophies, specs };
}

export function extractDocumentTrophiesAndSpecs(rawHtml, pageUrl, gameTitle = "") {
  const cleanHtml = repairMojibake(rawHtml || "");
  const jsonHydrated = extractFromHydrationJson(cleanHtml, pageUrl);

  const doc = parseHtml(cleanHtml);
  stripNoiseFromGuideDom(doc);
  const plainBody = cleanText(doc.body?.textContent || "");
  const domSpecs = parsePlatinumSpecsUniversal(doc, plainBody);

  const mergedSpecs = { ...domSpecs };
  for (const [k, v] of Object.entries(jsonHydrated.specs)) {
    if (mergedSpecs[k] === "--" && v !== "--") mergedSpecs[k] = v;
  }

  if (jsonHydrated.trophies.length >= 5) {
    return {
      trophies: sanitizeAndDedupeTrophies(jsonHydrated.trophies, gameTitle),
      specs: mergedSpecs,
      plainBody,
    };
  }

  const rawEntries = [];

  const extractFieldsFromCard = (card) => {
    const imgInfo = findTrophyImageInNode(card, pageUrl);
    if (!imgInfo.anchorFound) return null;

    const headingCandidates = Array.from(
      card.querySelectorAll(
        ".award-title, a.title, [class*='trophy-title'], [class*='trofeo-titulo'], h2, h3, h4, h5, [class*='title'], [class*='nombre'], strong, b, a[href*='trofeo'], a[href*='trophy']",
      ),
    );

    let name = "";
    for (const hEl of headingCandidates) {
      // Ignorar <strong> incrustados en mitad de un párrafo largo
      if ((hEl.tagName === "STRONG" || hEl.tagName === "B") && hEl.parentElement?.tagName === "P") {
        const pTxt = cleanText(hEl.parentElement.textContent || "");
        if (!pTxt.startsWith(cleanText(hEl.textContent || ""))) continue;
      }
      const cand = cleanText(hEl.textContent || "");
      if (!cand || cand.length < 2 || cand.length > 90) continue;
      if (
        /^(?:Bronce|Plata|Oro|Platino|Bronze|Silver|Gold|Platinum|Oculto|Hidden|Secreto|Perdible|Historia|Online|\d+(?:[.,]\d+)?\s*%?)$/i.test(
          cand,
        )
      ) {
        continue;
      }
      name = cand;
      break;
    }
    if (!name) return null;

    const badgesHint = [
      card.className || "",
      ...Array.from(card.querySelectorAll("img, i, span, svg, div")).map(
        (el) =>
          `${el.className || ""} ${el.getAttribute?.("alt") || ""} ${el.getAttribute?.("title") || ""} ${el.getAttribute?.("src") || ""}`,
      ),
    ].join(" ");
    const cardText = cleanText(card.textContent || "");
    const grade = detectGradeFromHint(cardText.slice(0, 260), badgesHint);

    const textParts = [];
    for (const leaf of card.querySelectorAll(".award-description, p, td, div, span, blockquote, li")) {
      if (leaf.querySelector("p, td, div, table, blockquote, ul, ol")) continue;
      const t = cleanLeadingPunctuation(leaf.textContent || "");
      if (!t || t === name || t.length < 4) continue;
      if (
        /^(?:Bronce|Plata|Oro|Platino|Bronze|Silver|Gold|Platinum|Trofeo\s+oculto|Perdible|Historia|Online|Ultra\s+Rare|Very\s+Rare|Rare|Common|Muy\s+raro|Raro|Com[úu]n|\d+(?:[.,]\d+)?\s*%?)$/i.test(
          t,
        )
      ) {
        continue;
      }
      if (!textParts.some((e) => e.includes(t) || t.includes(e))) {
        textParts.push(t);
      } else {
        const idx = textParts.findIndex((e) => t.length > e.length && t.includes(e));
        if (idx !== -1) textParts[idx] = t;
      }
    }

    if (textParts.length === 0 && cardText.length > name.length + 6) {
      const rest = cleanLeadingPunctuation(cardText.replace(name, ""));
      if (rest) textParts.push(rest);
    }

    const detailHref = card
      .querySelector("a[href*='/guia-platino/'], a[href*='trofeo'], a[href*='trophy']")
      ?.getAttribute("href");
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
      grade: grade || "bronze",
      iconUrl: imgInfo.iconUrl,
      requirement: textParts[0] || "",
      howTo: textParts.slice(1).join("\n"),
      detailUrl,
      rawContext: cardText,
      tags: [],
    };
  };

  // Capa B: Filas semánticas (Exophase li.award, PSNProfiles tr, tablas LaPS4, tarjetas trofeo)
  for (const node of doc.querySelectorAll(
    "li.award, [class*='award-item'], tr, [class*='trophy'], [class*='trofeo'], article, .entry-content li",
  )) {
    let childrenWithImg = 0;
    for (const child of node.children) {
      if (findTrophyImageInNode(child, pageUrl).anchorFound) {
        childrenWithImg += 1;
        if (childrenWithImg >= 2) break;
      }
    }
    if (childrenWithImg >= 2) continue;

    const validImgsInside = Array.from(node.querySelectorAll("img")).filter((im) => {
      const u = resolveImgCandidateUrl(im, pageUrl);
      if (!u) return false;
      const w = parseInt(im.getAttribute("width") || "0", 10);
      const h = parseInt(im.getAttribute("height") || "0", 10);
      return !isUiDecorationOrSmileyImage(u, im.getAttribute("alt") || "", im.className || "", w, h);
    });
    if (validImgsInside.length >= 4) continue;

    const item = extractFieldsFromCard(node);
    if (item) rawEntries.push(item);
  }

  // Capa C: Detector estructural de tarjetas <div> anclado por imagen (IMPRESCINDIBLE para LaPS4 /trofeos/... y GamerBase /guias/...)
  const candidateImgs = [];
  for (const img of doc.querySelectorAll("img")) {
    const u = resolveImgCandidateUrl(img, pageUrl);
    if (!u) continue;
    const w = parseInt(img.getAttribute("width") || "0", 10);
    const h = parseInt(img.getAttribute("height") || "0", 10);
    if (isUiDecorationOrSmileyImage(u, img.getAttribute("alt") || "", img.className || "", w, h)) continue;
    if (w > 340 && h > 0 && w > h * 1.4) continue;
    if (/youtube\.com|ytimg\.com/i.test(u)) continue;
    candidateImgs.push(img);
  }

  if (candidateImgs.length >= 4) {
    const imgSet = new Set(candidateImgs);
    const usedCards = new Set();

    for (const img of candidateImgs) {
      let card = img.parentElement;
      let cur = card;
      let steps = 0;
      while (cur && cur !== doc.body && steps < 6) {
        const others = Array.from(cur.querySelectorAll("img")).filter((o) => o !== img && imgSet.has(o));
        // Permitir hasta 1 imagen secundaria pequeña en la misma tarjeta (ej. icono del trofeo + mini copita de grado oro/plata/bronce)
        const nonCupOthers = others.filter((o) => {
          const ou = resolveImgCandidateUrl(o, pageUrl) || "";
          return !isGenericGradeCupFilename(ou);
        });
        if (nonCupOthers.length > 0 || others.length > 1) break;
        card = cur;
        cur = cur.parentElement;
        steps += 1;
      }

      if (!card || usedCards.has(card)) continue;
      usedCards.add(card);
      const item = extractFieldsFromCard(card);
      if (item) rawEntries.push(item);
    }
  }

  // Capa D: Encabezados H2/H3/H4 en guías textuales
  if (rawEntries.length < 5) {
    let sectionGrade = null;
    for (const el of doc.querySelectorAll("h2, h3, h4")) {
      const txt = cleanText(el.textContent || "");
      if (/^trofeos?\s+(?:de\s+)?(bronce|plata|oro|platino)$/i.test(txt)) {
        sectionGrade = detectGradeFromHint(txt, "");
        continue;
      }
      const g = detectGradeFromHint(txt, el.className || "") || sectionGrade;
      const imgInfo = findTrophyImageInNode(el, pageUrl).anchorFound
        ? findTrophyImageInNode(el, pageUrl)
        : findTrophyImageInNode(el.nextElementSibling, pageUrl);
      const lines = [];
      let sib = el.nextElementSibling;
      let steps = 0;
      while (sib && !/^H[1-4]$/.test(sib.tagName) && steps < 7) {
        const st = cleanLeadingPunctuation(sib.textContent || "");
        if (st && st.length >= 6) lines.push(st);
        sib = sib.nextElementSibling;
        steps += 1;
      }
      if ((g || imgInfo.anchorFound) && lines.length > 0) {
        rawEntries.push({
          name: txt,
          grade: g || "bronze",
          iconUrl: imgInfo.iconUrl,
          requirement: lines[0] || "",
          howTo: lines.slice(1).join("\n"),
          detailUrl: null,
          rawContext: lines.join(" "),
          tags: [],
        });
      }
    }
  }

  const trophies = sanitizeAndDedupeTrophies(rawEntries, gameTitle);
  return { trophies, specs: mergedSpecs, plainBody };
}

function finalizeCompletePlatinumSpecs(rawSpecs, verifiedTrophies = [], hltbData = null, guidePlainBodies = []) {
  const specs = { ...createEmptySpecs(), ...rawSpecs };
  const combinedGuideText = guidePlainBodies.join(" ");

  if (specs.missableTrophies === "--") {
    if (
      /sin\s+(?:online\s+ni\s+)?trofeos\s+perdibles|ning[úu]n\s+trofeo\s+perdible|no\s+hay\s+trofeos\s+perdibles|missable\s+trophies\s*:\s*(?:0|none)/i.test(
        combinedGuideText,
      )
    ) {
      specs.missableTrophies = "0";
    } else if (verifiedTrophies.length > 0) {
      const missableCount = verifiedTrophies.filter((t) => t.tags?.includes("Perdible")).length;
      specs.missableTrophies = String(missableCount);
    }
  }

  if (specs.onlineTrophies === "--") {
    if (
      /sin\s+trofeos\s+online|no\s+(?:hay|tiene)\s+trofeos\s+online|online\s+trophies\s*:\s*(?:0|none)/i.test(
        combinedGuideText,
      )
    ) {
      specs.onlineTrophies = "0";
    } else if (verifiedTrophies.length > 0) {
      const onlineCount = verifiedTrophies.filter((t) => t.tags?.includes("Online")).length;
      specs.onlineTrophies = String(onlineCount);
    }
  }

  if (specs.requiresPsPlus === "--") {
    if (specs.onlineTrophies === "0" || specs.onlineTrophies === "NO") {
      specs.requiresPsPlus = "NO";
    } else if (/^\d+$/.test(specs.onlineTrophies) && parseInt(specs.onlineTrophies, 10) > 0) {
      specs.requiresPsPlus = "SI";
    }
  }

  if (specs.difficultyAffects === "--" && verifiedTrophies.length > 0) {
    const hasDifficultyTrophy = verifiedTrophies.some((t) =>
      /\b(?:dificultad|modo\s+dif[íi]cil|marcha\s+de\s+la\s+muerte|aplastante|experto|pesadilla|extremo|locura|superviviente|letal|caos|sin\s+cambiar\s+la\s+dificultad)\b/i.test(
        `${t.name} ${t.requirement} ${t.howTo || ""}`,
      ),
    );
    specs.difficultyAffects = hasDifficultyTrophy ? "SI" : "NO";
  }

  if (specs.cheatsAffect === "--" && verifiedTrophies.length > 0) {
    specs.cheatsAffect = "NO";
  }

  if (specs.minPlaythroughs === "--" && verifiedTrophies.length > 0) {
    const requiresNgPlus = verifiedTrophies.some((t) =>
      /\b(?:nueva\s+partida\s*\+|new\s+game\s*\+|segunda\s+partida|dos\s+finales\s+en\s+partidas)\b/i.test(
        `${t.name} ${t.requirement} ${t.howTo || ""}`,
      ),
    );
    specs.minPlaythroughs = requiresNgPlus ? "2" : "1";
  }

  if (specs.hours === "--" && hltbData) {
    const est = hltbData.completionist || hltbData.main_extra || hltbData.main;
    if (typeof est === "number" && est > 0) {
      specs.hours = `~${Math.round(est)}h`;
    }
  }

  if (specs.difficulty === "--" && verifiedTrophies.length > 0) {
    if (specs.difficultyAffects === "SI") {
      specs.difficulty = "6/10";
    } else {
      const missNum = parseInt(specs.missableTrophies, 10) || 0;
      specs.difficulty = missNum >= 5 ? "5/10" : "3/10";
    }
  }

  return specs;
}

function tallyExactCounts(trophies) {
  const tallied = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
  for (const t of trophies) {
    if (t.grade in tallied) tallied[t.grade] += 1;
  }
  return tallied;
}

function mergeParsedSpanishSources(sourcesList = [], gameTitle = "") {
  if (!sourcesList.length) return [];
  // Unir todas las entradas de las fuentes válidas pasando por sanitizeAndDedupeTrophies:
  // fusiona iconos oficiales + requisito corto + explicación larga ("howTo") + etiqueta "Perdible" sin duplicar!
  const combinedRaw = [];
  for (const src of sourcesList) {
    for (const t of src.trophies || []) {
      combinedRaw.push(t);
    }
  }
  return sanitizeAndDedupeTrophies(combinedRaw, gameTitle);
}

// ------------------------------------------------ Descubrimiento Rápido en Paralelo (Worker v5/v6 + Worker v4 + Cliente Directo)
async function fetchViaWorkerFastBundle(queryTitle) {
  const rawWorker = getCustomProxy();
  if (!rawWorker || !queryTitle) return null;
  try {
    const baseWorker = rawWorker
      .replace(/\{url\}/gi, "")
      .replace(/[?&]url=$/i, "")
      .replace(/\?$/, "")
      .replace(/\/+$/, "");

    const res = await fetch(`${baseWorker}?trophies_fast=1&q=${encodeURIComponent(queryTitle)}`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    // Verificar que realmente sea un Worker v5/v6 (y no el saludo genérico de un Worker v3/v4 antiguo!)
    if (data && Array.isArray(data.spanishGuides)) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

async function quickSearchUrlsClientSide(queryText, domainRegex) {
  const found = [];
  const seen = new Set();
  const add = (raw) => {
    try {
      const u = new URL(raw);
      if (!domainRegex.test(u.hostname)) return;
      if (/\/(?:login|register|members|usuarios|tag|author|categoria|category|page\/\d+)\b/i.test(u.pathname)) return;
      if (u.pathname === "/" || u.pathname.length < 4) return;
      const clean = `${u.origin}${u.pathname}`;
      if (!seen.has(clean)) {
        seen.add(clean);
        found.push(clean);
      }
    } catch {
      // ignore
    }
  };

  try {
    const yHtml = await fetchExternalResource(
      `https://es.search.yahoo.com/search?p=${encodeURIComponent(queryText)}`,
      { timeoutMs: 5500, allowShort: false },
    );
    for (const m of yHtml.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
      try {
        add(decodeURIComponent(m[1]));
      } catch {
        // ignore
      }
    }
  } catch {
    // opcional
  }

  return found;
}

async function fetchDirectSpanishSourcesClientSide(queryTitles, platformHint = "") {
  const primaryTitle = queryTitles[0] || "";
  const slugs = Array.from(new Set(queryTitles.flatMap((qt) => buildSlugVariants(qt)))).slice(0, 3);
  const preferPs4 = platformHint === "PS4";

  // 1) URLs directas instantáneas en LaPS4 (/trofeos/<slug>-ps5/, -ps4/, <slug>/) y TrofeosPSN (/guia-platino/<slug>/)
  const directCandidates = [];
  for (const s of slugs) {
    const order = preferPs4 ? ["-ps4", "-ps5", ""] : ["-ps5", "-ps4", ""];
    for (const sfx of order) {
      directCandidates.push(`${LAPS4_BASE}/trofeos/${s}${sfx}/`);
    }
    directCandidates.push(`${TROFEOSPSN_BASE}/guia-platino/${s}/`);
  }

  const parsedSources = [];
  const donorSpecs = [];
  const plainBodies = [];

  // Lanzar en paralelo el sondeo directo de slugs + búsqueda rápida de GamerBase (/guias/<slug>-<id>), PSNProfiles ES y Roadmap
  const [discoveredLinks, roadmapLinks] = await Promise.all([
    quickSearchUrlsClientSide(
      `"${primaryTitle}" trofeos (site:gamerbase.net/guias OR site:laps4.com/trofeos OR site:psnprofiles.com/trophies)`,
      /(?:gamerbase\.net|laps4\.com|psnprofiles\.com)$/i,
    ),
    quickSearchUrlsClientSide(
      `"${primaryTitle}" ("trophy guide" OR "estimated trophy difficulty") (site:powerpyx.com OR site:psnprofiles.com/guide)`,
      /(?:powerpyx\.com|psnprofiles\.com)$/i,
    ),
  ]);

  const allUrlsToTry = [];
  const pushUnique = (u) => {
    if (u && !allUrlsToTry.includes(u)) allUrlsToTry.push(u);
  };

  for (const u of discoveredLinks) {
    if (/psnprofiles\.com\/trophies\//i.test(u)) {
      pushUnique(`${u.split("?")[0]}?lang=es`);
    } else if (matchesHeadingOrUrl(queryTitles, "", u)) {
      pushUnique(u);
    }
  }
  for (const u of directCandidates.slice(0, 5)) {
    pushUnique(u);
  }

  await Promise.allSettled([
    ...allUrlsToTry.slice(0, 5).map(async (u) => {
      const html = await fetchExternalResource(u, { timeoutMs: 8000, allowShort: false });
      if (!html || /error 404|p[áa]gina no encontrada/i.test(html.slice(0, 3000))) return;
      const doc = parseHtml(repairMojibake(html));
      const heading = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
      if (!matchesHeadingOrUrl(queryTitles, heading, u)) return;

      let parsed = extractDocumentTrophiesAndSpecs(html, u, primaryTitle);

      // Si es GamerBase y se renderiza en cliente (SPA), probar versión renderizada con r.jina.ai solo para esa URL
      if (parsed.trophies.length < 4 && /gamerbase\.net/i.test(u)) {
        try {
          const rendered = await fetchExternalResource(`https://r.jina.ai/${u}`, {
            timeoutMs: 8500,
            allowShort: false,
            preferJinaReader: true,
          });
          const p2 = extractDocumentTrophiesAndSpecs(rendered, u, primaryTitle);
          if (p2.trophies.length > parsed.trophies.length) parsed = p2;
        } catch {
          // ignore
        }
      }

      if (parsed.trophies.length >= 4 || Object.values(parsed.specs).some((v) => v !== "--")) {
        const sId = /gamerbase/i.test(u)
          ? "gamerbase"
          : /laps4/i.test(u)
            ? "laps4"
            : /psnprofiles|exophase/i.test(u)
              ? "psn_es"
              : "trofeospsn";
        const sName =
          sId === "gamerbase"
            ? "GamerBase.net"
            : sId === "laps4"
              ? "LaPS4.com"
              : sId === "psn_es"
                ? "PSN Oficial (ES)"
                : "TrofeosPSN";
        parsedSources.push({ url: u, sourceId: sId, sourceName: sName, ...parsed });
        donorSpecs.push(parsed.specs);
        plainBodies.push(parsed.plainBody);
      }
    }),
    (async () => {
      const rmUrl = roadmapLinks.find((u) => /(?:powerpyx\.com\/.*trophy-guide|psnprofiles\.com\/guide\/)/i.test(u));
      if (!rmUrl) return;
      try {
        const rmHtml = await fetchExternalResource(rmUrl, { timeoutMs: 6500, allowShort: false });
        const rmDoc = parseHtml(repairMojibake(rmHtml));
        const rmPlain = cleanText(rmDoc.body?.textContent || "");
        donorSpecs.push(parsePlatinumSpecsUniversal(rmDoc, rmPlain));
        plainBodies.push(rmPlain);
      } catch {
        // ignore
      }
    })(),
  ]);

  return { parsedSources, donorSpecs, plainBodies };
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

  let parsedSources = [];
  let donorSpecs = [];
  let plainBodies = [];

  // 1) Intentar primero el paquete rápido del Worker v5/v6 si está desplegado
  const fastBundle = await fetchViaWorkerFastBundle(englishTitle || rawTitle);
  if (fastBundle) {
    if (fastBundle.exophase?.html && matchesHeadingOrUrl(queryTitles, fastBundle.exophase.title, fastBundle.exophase.url)) {
      const pExo = extractDocumentTrophiesAndSpecs(fastBundle.exophase.html, fastBundle.exophase.url, rawTitle);
      if (pExo.trophies.length >= 4) {
        parsedSources.push({
          url: fastBundle.exophase.url,
          sourceId: "psn_es",
          sourceName: "PSN Oficial (ES)",
          ...pExo,
        });
      }
    }

    for (const sg of fastBundle.spanishGuides || []) {
      const doc = parseHtml(repairMojibake(sg.html));
      const h1 = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
      if (!matchesHeadingOrUrl(queryTitles, h1, sg.url)) continue;

      const parsed = extractDocumentTrophiesAndSpecs(sg.html, sg.url, rawTitle);
      if (parsed.trophies.length >= 4 || Object.values(parsed.specs).some((v) => v !== "--")) {
        const sId = /gamerbase/i.test(sg.url)
          ? "gamerbase"
          : /laps4/i.test(sg.url)
            ? "laps4"
            : /psnprofiles|exophase/i.test(sg.url)
              ? "psn_es"
              : "trofeospsn";
        const sName =
          sId === "gamerbase"
            ? "GamerBase.net"
            : sId === "laps4"
              ? "LaPS4.com"
              : sId === "psn_es"
                ? "PSN Oficial (ES)"
                : "TrofeosPSN";
        parsedSources.push({ url: sg.url, sourceId: sId, sourceName: sName, ...parsed });
        donorSpecs.push(parsed.specs);
        plainBodies.push(parsed.plainBody);
      }
    }

    for (const rm of fastBundle.roadmapHtmls || []) {
      const doc = parseHtml(repairMojibake(rm.html));
      const plain = cleanText(doc.body?.textContent || "");
      donorSpecs.push(parsePlatinumSpecsUniversal(doc, plain));
      plainBodies.push(plain);
    }
  }

  // 2) Si el Worker aún no tenía resultados suficientes (p. ej. Worker antiguo v4 o sin Worker), ejecutar descubrimiento paralelo directo en cliente!
  if (!parsedSources.some((s) => s.trophies.length >= 4)) {
    const clientRes = await fetchDirectSpanishSourcesClientSide(queryTitles, explicitPs || "");
    parsedSources = [...parsedSources, ...clientRes.parsedSources];
    donorSpecs = [...donorSpecs, ...clientRes.donorSpecs];
    plainBodies = [...plainBodies, ...clientRes.plainBodies];
  }

  const validWithTrophies = parsedSources.filter((s) => s.trophies.length >= 4);
  if (validWithTrophies.length === 0) {
    return null;
  }

  // Ordenar poniendo primero la fuente elegida por el usuario (laps4 | gamerbase | psn_es) para que sus nombres/textos manden
  validWithTrophies.sort((a, b) => {
    const pa = a.sourceId === preferredSource ? 2 : a.sourceId === "psn_es" ? 1 : 0;
    const pb = b.sourceId === preferredSource ? 2 : b.sourceId === "psn_es" ? 1 : 0;
    return pb - pa || b.trophies.length - a.trophies.length;
  });

  const leadSource = validWithTrophies[0];
  const mergedTrophies = mergeParsedSpanishSources(validWithTrophies, rawTitle);
  if (!mergedTrophies.length) return null;

  const combinedSpecs = createEmptySpecs();
  for (const sp of [...validWithTrophies.map((s) => s.specs), ...donorSpecs]) {
    for (const k of Object.keys(combinedSpecs)) {
      if (combinedSpecs[k] === "--" && sp?.[k] && sp[k] !== "--") {
        combinedSpecs[k] = sp[k];
      }
    }
  }

  const completeSpecs = finalizeCompletePlatinumSpecs(combinedSpecs, mergedTrophies, hltbData, plainBodies);
  const counts = tallyExactCounts(mergedTrophies);
  const resolvedConsole = explicitPs || (/\bps5\b|-ps5/i.test(leadSource.url) ? "PS5" : "PS4");

  return {
    sourceId: leadSource.sourceId,
    sourceName: leadSource.sourceName,
    sourceUrl: leadSource.url,
    consoleBadge: resolvedConsole,
    specs: completeSpecs,
    counts,
    trophies: mergedTrophies,
    roadmap: [],
  };
}

export async function fetchTrofeosPsnByCustomInput(
  customInput,
  platformText = "",
  { preferredSource = "laps4", hltbData = null } = {},
) {
  const input = (customInput || "").trim();
  if (!input) return null;
  const explicitPs = detectPlayStationPlatform(platformText);

  if (
    /^https?:\/\//i.test(input) ||
    /(?:laps4\.com|gamerbase\.net|exophase\.com|psnprofiles\.com|trofeospsn\.com|vandal\.elespanol\.com)\//i.test(input)
  ) {
    let fullUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    if (/exophase\.com\/game\//i.test(fullUrl) && !/\/es\/?$/i.test(fullUrl)) {
      fullUrl = fullUrl.includes("/trophies")
        ? fullUrl.replace(/\/trophies\/?.*$/i, "/trophies/es/")
        : `${fullUrl.replace(/\/+$/, "")}/trophies/es/`;
    } else if (/psnprofiles\.com\/trophies\//i.test(fullUrl) && !/lang=es/i.test(fullUrl)) {
      fullUrl = `${fullUrl.split("?")[0]}?lang=es`;
    }

    const html = await fetchExternalResource(fullUrl, { timeoutMs: 10000, allowShort: false });
    const inferredGame = cleanSlugOrHeadingToGameName(extractSlugFromUrl(fullUrl), true);
    let parsed = extractDocumentTrophiesAndSpecs(html, fullUrl, inferredGame);

    if (parsed.trophies.length < 4 && /gamerbase\.net/i.test(fullUrl)) {
      try {
        const rendered = await fetchExternalResource(`https://r.jina.ai/${fullUrl}`, {
          timeoutMs: 10000,
          allowShort: false,
          preferJinaReader: true,
        });
        const p2 = extractDocumentTrophiesAndSpecs(rendered, fullUrl, inferredGame);
        if (p2.trophies.length > parsed.trophies.length) parsed = p2;
      } catch {
        // ignore
      }
    }

    if (!parsed.trophies.length) {
      throw new Error("No se pudieron extraer trofeos válidos de la URL indicada.");
    }

    const hostLabel = /gamerbase/i.test(fullUrl)
      ? "GamerBase.net"
      : /laps4/i.test(fullUrl)
        ? "LaPS4.com"
        : /psnprofiles|exophase/i.test(fullUrl)
          ? "PSN Oficial (ES)"
          : new URL(fullUrl).hostname.replace(/^www\./i, "");

    const completeSpecs = finalizeCompletePlatinumSpecs(
      parsed.specs,
      parsed.trophies,
      hltbData,
      [parsed.plainBody],
    );

    return {
      sourceId: /gamerbase/i.test(fullUrl) ? "gamerbase" : /laps4/i.test(fullUrl) ? "laps4" : "custom",
      sourceName: hostLabel,
      sourceUrl: fullUrl,
      consoleBadge: explicitPs || (/-ps5/i.test(fullUrl) ? "PS5" : "PS4"),
      specs: completeSpecs,
      counts: tallyExactCounts(parsed.trophies),
      trophies: parsed.trophies,
      roadmap: [],
    };
  }

  return fetchTrofeosPsnGuide(input, platformText || "PS5", input, true, {
    preferredSource,
    hltbData,
  });
}

export async function fetchSingleTrophyHowTo(detailUrl, trophyName = "") {
  if (!detailUrl) return null;
  const html = await fetchExternalResource(detailUrl, { timeoutMs: 8000, allowShort: false });
  const doc = parseHtml(repairMojibake(html));
  stripNoiseFromGuideDom(doc);
  const root = doc.querySelector("main, article, .entry-content, .message-body, .postcontent") || doc.body;
  const lines = [];
  const normName = normalize(trophyName);

  for (const node of root.querySelectorAll("p, li, blockquote")) {
    if (node.querySelector("p, li")) continue;
    const t = cleanLeadingPunctuation(node.textContent || "");
    if (!t || t.length < 5) continue;
    if (normalize(t) === normName) continue;
    if (/^(?:Bronce|Plata|Oro|Platino|\d+(?:[.,]\d+)?%?)$/i.test(t)) continue;
    if (!lines.includes(t)) lines.push(t);
  }

  return lines.slice(0, 15).join("\n\n") || null;
}
