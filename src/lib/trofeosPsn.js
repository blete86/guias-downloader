/**
 * Motor Turbo de Trofeos PlayStation en Español (v20):
 *  - Velocidad objetivo: ~1.2 - 3.2 segundos en la primera consulta, 0 ms desde caché local IndexedDB después.
 *  - Espina dorsal canónica oficial en Español (Sony PSN España vía Exophase /trophies/es/ y PSNProfiles ?lang=es):
 *    cero trofeos falsos, cero duplicados, un único Platino real, nombres/requisitos oficiales en castellano
 *    e iconos PNG oficiales de cada trofeo (con respaldo instantáneo a copas metálicas si una imagen tarda o falta).
 *  - Enriquecimiento paralelo con guías en español (GamerBase.net, TrofeosPSN.com, LaPS4.com, Vandal)
 *    + roadmaps (PowerPyx / PSNProfiles Guide) para rellenar las 8 filas de "Datos del Platino",
 *    marcar trofeos "Perdible" / "Online" / "Historia" y adjuntar explicaciones de "Cómo lograrlo".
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

const EXOPHASE_BASE = "https://www.exophase.com";
const LAPS4_BASE = "https://www.laps4.com";
const TROFEOSPSN_BASE = "https://trofeospsn.com";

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
    .replace(/\s+(?:trophies|trofeos|trophy\s+guide.*)\s*$/i, "")
    .replace(/\s+(?:en\s+|para\s+)?(?:ps5|ps4|ps3|psn|playstation\s*5|playstation\s*4)(?:\s*[\/y&,-]\s*(?:ps4|ps5))?.*$/i, "")
    .replace(/\s*[-–|•]\s*(?:laps4|gamerbase|exophase|psnprofiles|powerpyx|trofeospsn|vandal).*$/i, "")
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

function isGenericCupOrUiImage(imgUrl = "", alt = "", cls = "", width = 0, height = 0) {
  const low = `${imgUrl} ${alt} ${cls}`.toLowerCase();
  if (!imgUrl || imgUrl.startsWith("data:")) return true;
  if (
    /smilies|smiley|emoticon|avatar|user[-_]?icon|logo|site[-_]?brand|banner|ads|advert|pixel|blank|spacer|button|arrow|star|rating|flag|pegi|esrb|cover|portada|caratula|boxart/i.test(
      low,
    )
  ) {
    return true;
  }
  const fileName = low.split("/").pop()?.split("?")[0] || "";
  if (
    /(?:^|[-_/])(?:platino|platinum|oro|gold|plata|silver|bronce|bronze|hidden|oculto)(?:[-_]?\d*|[-_]?trophy|[-_]?cup|[-_]?icon|[-_]?sm|[-_]?lg)?\.(?:png|gif|svg|webp|jpg)$/i.test(
      fileName,
    )
  ) {
    return true;
  }
  if ((width > 0 && width <= 28) || (height > 0 && height <= 28)) return true;
  return false;
}

function extractRealTrophyArtworkImg(container, baseUrl) {
  if (!container) return null;
  for (const img of container.querySelectorAll("img")) {
    const fullUrl = resolveImgCandidateUrl(img, baseUrl);
    if (!fullUrl) continue;
    const w = parseInt(img.getAttribute("width") || "0", 10);
    const h = parseInt(img.getAttribute("height") || "0", 10);
    if (isGenericCupOrUiImage(fullUrl, img.getAttribute("alt") || "", img.className || "", w, h)) continue;
    if (w > 320 && h > 0 && w > h * 1.35) continue;
    if (/youtube\.com|ytimg\.com/i.test(fullUrl)) continue;
    return fullUrl;
  }
  return null;
}

function trophyNormKey(name = "") {
  return normalize(name)
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isBogusNonTrophyEntry(item, gameTitleNorm = "") {
  const rawName = (item?.name || "").trim();
  if (!rawName || rawName.length < 2 || rawName.length > 82) return true;

  const words = rawName.split(/\s+/);
  if (words.length > 12) return true;

  if (/^[a-záéíóúñ]/.test(rawName) && words.length >= 4) return true;
  if (/^(?:para\s+empezar|en\s+esta\s+dificultad|lo\s+complet[eé]is|si\s+quer[eé]is|os\s+recomiendo|tambi[eé]n\s+pod[eé]is|tened\s+en\s+cuenta|antes\s+de\s+nada)\b/i.test(rawName)) {
    return true;
  }

  if (/^(?:juego|gu[íi]as?|todas\s+las\s+gu[íi]as|otras\s+gu[íi]as|[íi]ndice|datos\s+del\s+platino|informaci[óo]n\s+general|plan\s+de\s+trabajo|hoja\s+de\s+ruta|consejos|comentarios|compartir|trofeos\s+(?:de\s+)?(?:platino|oro|plata|bronce))$/i.test(rawName)) {
    return true;
  }
  if (/^(?:gu[íi]a\s+de\s+|lista\s+de\s+trofeos|trofeos\s+de\s+|an[áa]lisis\s+de\s+)/i.test(rawName)) {
    return true;
  }

  const req = cleanLeadingPunctuation(item?.requirement || "");
  const how = cleanLeadingPunctuation(item?.howTo || "");
  const combinedDesc = `${req} ${how}`;

  if (/todas\s+las\s+gu[íi]as\s+de\s+este\s+juego/i.test(combinedDesc)) return true;

  const itemKey = trophyNormKey(rawName);
  if (/^\d+\s+\d+\s+\d+\s+\d+$/.test(req) || /^\d+\s+\d+\s+\d+\s+\d+$/.test(how)) {
    return true;
  }
  if (gameTitleNorm && itemKey === gameTitleNorm) {
    if (!req || /^(?:ps5|ps4|ps3|ps\s*vita)$/i.test(req.replace(new RegExp(rawName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "").trim())) {
      return true;
    }
  }

  if (req && /^(?:ps5|ps4|ps3|ps\s*vita|pc|xbox|switch)$/i.test(req.replace(rawName, "").trim())) {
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
      .trim();

    const key = trophyNormKey(cleanName);
    if (!key) continue;

    const cleanReq = cleanLeadingPunctuation(raw.requirement || "");
    let cleanHow = cleanLeadingPunctuation(raw.howTo || "");
    if (cleanHow && normalize(cleanHow) === normalize(cleanReq)) {
      cleanHow = "";
    }
    cleanHow = cleanHow.replace(/^(?:perdible|missable|historia|online)\s*[:.\-–]?\s*/i, "").trim();

    const ctx = `${cleanName} ${cleanReq} ${cleanHow} ${(raw.tags || []).join(" ")}`;
    const tags = Array.from(
      new Set([
        ...(raw.tags || []),
        /\b(?:perdible|missable)\b/i.test(ctx) && !/\bno\s+es\s+perdible\b|\bsin\s+trofeos\s+perdibles\b/i.test(ctx)
          ? "Perdible"
          : null,
        /\b(?:online|multijugador|cooperativo\s+en\s+l[íi]nea|jugador\s+contra\s+jugador)\b/i.test(ctx) &&
        !/\bsin\s+online\b|\bno\s+requiere\s+online\b/i.test(ctx)
          ? "Online"
          : null,
        /\b(?:relacionado\s+con\s+la\s+historia|parte\s+de\s+la\s+historia|imposible\s+de\s+perder)\b/i.test(ctx)
          ? "Historia"
          : null,
      ].filter(Boolean)),
    );

    if (!mapByKey.has(key)) {
      mapByKey.set(key, {
        id: `${key.replace(/\s+/g, "-").slice(0, 46)}-${orderedKeys.length + 1}`,
        name: cleanName,
        grade: raw.grade || "bronze",
        iconUrl: raw.iconUrl || null,
        requirement: cleanReq,
        howTo: cleanHow,
        detailUrl: raw.detailUrl || null,
        tags,
      });
      orderedKeys.push(key);
    } else {
      const existing = mapByKey.get(key);
      if (!existing.iconUrl && raw.iconUrl) existing.iconUrl = raw.iconUrl;
      if (raw.grade && existing.grade === "bronze" && raw.grade !== "bronze") existing.grade = raw.grade;

      if (cleanReq) {
        if (!existing.requirement) {
          existing.requirement = cleanReq;
        } else if (cleanReq.length < existing.requirement.length && existing.requirement.length > 120 && !existing.howTo) {
          existing.howTo = existing.requirement;
          existing.requirement = cleanReq;
        } else if (cleanReq.length > existing.requirement.length + 30 && !existing.howTo) {
          existing.howTo = cleanReq;
        }
      }
      if (cleanHow && cleanHow.length > (existing.howTo || "").length) {
        existing.howTo = cleanHow;
      }
      if (!existing.detailUrl && raw.detailUrl) existing.detailUrl = raw.detailUrl;
      for (const tg of tags) {
        if (!existing.tags.includes(tg)) existing.tags.push(tg);
      }
    }
  }

  const deduped = orderedKeys.map((k) => mapByKey.get(k));

  const platIndices = deduped
    .map((t, idx) => (t.grade === "platinum" ? idx : -1))
    .filter((idx) => idx !== -1);

  if (platIndices.length > 1) {
    let bestPlatIdx = platIndices[0];
    for (const idx of platIndices) {
      if (/todos\s+los\s+(?:dem[áa]s\s+)?trofeos|all\s+other\s+trophies|l[íi]mite|platino/i.test(`${deduped[idx].requirement} ${deduped[idx].name}`)) {
        bestPlatIdx = idx;
        break;
      }
    }
    for (const idx of platIndices) {
      if (idx !== bestPlatIdx) deduped[idx].grade = "bronze";
    }
  }

  return deduped;
}

function parseExophaseSpanishHtml(rawHtml, pageUrl, gameTitle = "") {
  const cleanHtml = repairMojibake(rawHtml);
  const doc = parseHtml(cleanHtml);
  const rawItems = [];

  for (const li of doc.querySelectorAll("li.award, ul.awards > li, [data-award-id]")) {
    const titleEl = li.querySelector(".award-title a, .award-title, h3, h4, strong");
    const descEl = li.querySelector(".award-description, .award-desc, p");
    if (!titleEl) continue;

    const name = cleanText(titleEl.textContent || "");
    const requirement = cleanText(descEl?.textContent || "");
    const iconUrl = extractRealTrophyArtworkImg(li, pageUrl);
    const gradeHint = `${li.className || ""} ${Array.from(li.querySelectorAll("i, span, div"))
      .map((n) => n.className || "")
      .join(" ")}`;
    const grade = detectGradeFromHint("", gradeHint) || (rawItems.length === 0 ? "platinum" : "bronze");

    rawItems.push({
      name,
      grade,
      iconUrl,
      requirement,
      howTo: "",
      detailUrl: null,
      tags: [],
    });
  }

  return sanitizeAndDedupeTrophies(rawItems, gameTitle);
}

function stripNoiseFromGuideDom(doc) {
  for (const noise of doc.querySelectorAll(
    "script, style, nav, footer, header, form, aside, [class*='sidebar'], [class*='widget'], [class*='related'], [class*='relacionad'], [class*='recomend'], [class*='otras-guias'], [class*='other-guides'], [class*='similar'], [class*='comment'], #comments",
  )) {
    noise.remove();
  }

  for (const h of doc.querySelectorAll("h2, h3, h4, div")) {
    if (h.children.length > 2) continue;
    const txt = cleanText(h.textContent || "");
    if (/^(?:otras\s+gu[íi]as|gu[íi]as\s+relacionadas|todas\s+las\s+gu[íi]as\s+de\s+este\s+juego|tambi[eé]n\s+te\s+puede\s+interesar|juegos\s+similares|deja\s+un\s+comentario|comentarios)$/i.test(txt)) {
      let sib = h.nextElementSibling;
      while (sib) {
        const toRemove = sib;
        sib = sib.nextElementSibling;
        toRemove.remove();
      }
      h.remove();
      break;
    }
  }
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

export function parsePlatinumSpecsUniversal(doc, plainBody) {
  const specs = createEmptySpecs();

  const lines = [];
  if (doc) {
    for (const el of doc.querySelectorAll("tr, li, p, div, dl, span.tag")) {
      if (el.children.length > 5) continue;
      const t = cleanText(el.textContent || "");
      if (t && t.length >= 3 && t.length <= 180) lines.push(t);
    }
  }
  const blob = `${lines.join("\n")}\n${plainBody || ""}`;

  const revDiff = blob.match(/\b(\d{1,2}\s*\/\s*10)\s+(?:Difficulty|Dificultad)\b/i);
  if (revDiff) specs.difficulty = revDiff[1].replace(/\s+/g, "");

  const revPlay = blob.match(/\b(\d{1,2})\s+(?:Playthroughs?|Partidas?(?:\s+m[íi]nimas)?)\b/i);
  if (revPlay) specs.minPlaythroughs = revPlay[1];

  const revHours = blob.match(/\b(\d{1,3}(?:\s*[-–]\s*\d{1,3})?)\s*(?:Hours?|Horas?)\b/i);
  if (revHours && /platino|platinum|difficulty|dificultad|playthrough|partidas/i.test(blob.slice(0, 3500))) {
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
        /(?:Dificultad(?:\s+del\s+Platino|\s+estimada)?|Estimated\s+trophy\s+difficulty|Trophy\s+Difficulty|Difficulty)\s*[:\-–]\s*(\d+(?:[.,]\d+)?\s*(?:\/\s*10|sobre\s+10)?)/i,
      ],
    },
    {
      key: "minPlaythroughs",
      regexes: [
        /(?:M[íi]nimo\s+de\s+Partidas(?:\s+para\s+el\s+Platino)?|Partidas\s+m[íi]nimas|Partidas\s+necesarias|Minimum\s+(?:number\s+of\s+)?playthroughs(?:\s+needed)?)\s*[:\-–]?\s*(\d+(?:\s*\+\s*[a-zA-Záéíóúñ\s]{2,16})?)/i,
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

function parseGuideEntriesAndSpecs(rawHtml, pageUrl, gameTitle = "") {
  const cleanHtml = repairMojibake(rawHtml);
  const doc = parseHtml(cleanHtml);
  stripNoiseFromGuideDom(doc);

  const plainBody = cleanText(doc.body?.textContent || "");
  const specs = parsePlatinumSpecsUniversal(doc, plainBody);
  const rawEntries = [];

  for (const node of doc.querySelectorAll("li.award, tr, [class*='trophy'], [class*='trofeo'], article, li")) {
    if (node.querySelectorAll("tr, [class*='trophy-item'], [class*='trofeo-item']").length >= 2) continue;
    const allImgs = Array.from(node.querySelectorAll("img"));
    if (allImgs.length > 4) continue;

    const titleEl = node.querySelector(
      ".award-title, a.title, h2, h3, h4, h5, [class*='title'], [class*='titulo'], [class*='nombre'], strong, b",
    );
    if (!titleEl) continue;

    if ((titleEl.tagName === "STRONG" || titleEl.tagName === "B") && titleEl.parentElement?.tagName === "P") {
      const pTxt = cleanText(titleEl.parentElement.textContent || "");
      if (!pTxt.startsWith(cleanText(titleEl.textContent || ""))) continue;
    }

    const name = cleanText(titleEl.textContent || "");
    if (!name || name.length < 2 || name.length > 82) continue;

    const iconUrl = extractRealTrophyArtworkImg(node, pageUrl);
    const hintBlob = [
      node.className || "",
      ...allImgs.map((im) => `${im.getAttribute("src") || ""} ${im.getAttribute("alt") || ""} ${im.className || ""}`),
    ].join(" ");
    const nodeText = cleanText(node.textContent || "");
    const grade = detectGradeFromHint(nodeText.slice(0, 200), hintBlob);
    if (!iconUrl && !grade) continue;

    const parts = [];
    for (const leaf of node.querySelectorAll("p, td, div")) {
      if (leaf.querySelector("p, td, div, ul, ol, table")) continue;
      const t = cleanLeadingPunctuation(leaf.textContent || "");
      if (!t || t === name || t.length < 5) continue;
      if (/^(?:Bronce|Plata|Oro|Platino|Bronze|Silver|Gold|Platinum|Perdible|Historia|Online|\d+(?:[.,]\d+)?\s*%?)$/i.test(t)) {
        continue;
      }
      if (!parts.some((e) => e.includes(t) || t.includes(e))) parts.push(t);
    }

    if (parts.length === 0 && nodeText.length > name.length + 8) {
      const rest = cleanLeadingPunctuation(nodeText.replace(name, ""));
      if (rest) parts.push(rest);
    }

    const detailHref = node.querySelector("a[href*='/guia-platino/'], a[href*='trofeo']")?.getAttribute("href");
    let detailUrl = null;
    if (detailHref) {
      try {
        const u = new URL(detailHref, pageUrl).href;
        if (u !== pageUrl) detailUrl = u;
      } catch {
        detailUrl = null;
      }
    }

    rawEntries.push({
      name,
      grade: grade || "bronze",
      iconUrl,
      requirement: parts[0] || "",
      howTo: parts.slice(1).join("\n"),
      detailUrl,
      tags: /\bperdible\b/i.test(nodeText) ? ["Perdible"] : [],
    });
  }

  for (const h of doc.querySelectorAll("h2, h3, h4")) {
    const hName = cleanText(h.textContent || "");
    if (!hName || hName.length < 2 || hName.length > 80) continue;
    const sibs = [];
    let sib = h.nextElementSibling;
    let steps = 0;
    while (sib && !/^H[1-4]$/.test(sib.tagName) && steps < 6) {
      const st = cleanLeadingPunctuation(sib.textContent || "");
      if (st && st.length >= 6) sibs.push(st);
      sib = sib.nextElementSibling;
      steps += 1;
    }
    if (sibs.length === 0) continue;
    const g = detectGradeFromHint(`${hName} ${sibs[0]}`, h.className || "");
    const ic = extractRealTrophyArtworkImg(h, pageUrl) || extractRealTrophyArtworkImg(h.nextElementSibling, pageUrl);
    if (g || ic || /\bperdible\b/i.test(sibs.join(" "))) {
      rawEntries.push({
        name: hName,
        grade: g || "bronze",
        iconUrl: ic,
        requirement: sibs[0] || "",
        howTo: sibs.slice(1).join("\n"),
        detailUrl: null,
        tags: /\bperdible\b/i.test(`${hName} ${sibs.join(" ")}`) ? ["Perdible"] : [],
      });
    }
  }

  const trophies = sanitizeAndDedupeTrophies(rawEntries, gameTitle);
  return { trophies, specs, plainBody };
}

function finalizeCompletePlatinumSpecs(rawSpecs, verifiedTrophies = [], hltbData = null, guidePlainBodies = []) {
  const specs = { ...createEmptySpecs(), ...rawSpecs };
  const combinedGuideText = guidePlainBodies.join(" ");

  if (specs.missableTrophies === "--") {
    if (/sin\s+(?:online\s+ni\s+)?trofeos\s+perdibles|ning[úu]n\s+trofeo\s+perdible|no\s+hay\s+trofeos\s+perdibles|missable\s+trophies\s*:\s*(?:0|none)/i.test(combinedGuideText)) {
      specs.missableTrophies = "0";
    } else if (verifiedTrophies.length > 0) {
      const missableCount = verifiedTrophies.filter((t) => t.tags?.includes("Perdible")).length;
      if (missableCount > 0) {
        specs.missableTrophies = String(missableCount);
      } else if (combinedGuideText.length > 800) {
        specs.missableTrophies = "0";
      }
    }
  }

  if (specs.onlineTrophies === "--") {
    if (/sin\s+trofeos\s+online|no\s+(?:hay|tiene)\s+trofeos\s+online|online\s+trophies\s*:\s*(?:0|none)/i.test(combinedGuideText)) {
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
        `${t.name} ${t.requirement}`,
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
  return {
    platinum: tallied.platinum,
    gold: tallied.gold,
    silver: tallied.silver,
    bronze: tallied.bronze,
  };
}

function enrichCanonicalSpineWithGuides(canonicalTrophies, guideParsedList = []) {
  if (!canonicalTrophies.length) return [];
  if (!guideParsedList.length) return canonicalTrophies;

  const guideLookups = guideParsedList.map((gp) => {
    const byKey = new Map();
    for (const gt of gp.trophies || []) {
      byKey.set(trophyNormKey(gt.name), gt);
    }
    return { list: gp.trophies || [], byKey };
  });

  return canonicalTrophies.map((ct) => {
    const cKey = trophyNormKey(ct.name);
    let howTo = ct.howTo || "";
    let detailUrl = ct.detailUrl || null;
    const tags = new Set(ct.tags || []);

    for (const gl of guideLookups) {
      let match = gl.byKey.get(cKey);
      if (!match && cKey.length >= 6) {
        match = gl.list.find((gt) => {
          const gKey = trophyNormKey(gt.name);
          return gKey.length >= 6 && (gKey === cKey || gKey.startsWith(cKey) || cKey.startsWith(gKey));
        });
      }
      if (!match) continue;

      for (const tg of match.tags || []) tags.add(tg);
      if (!detailUrl && match.detailUrl) detailUrl = match.detailUrl;

      const candidateExplanation =
        match.howTo ||
        (match.requirement &&
        trophyNormKey(match.requirement) !== trophyNormKey(ct.requirement) &&
        match.requirement.length > ct.requirement.length + 20
          ? match.requirement
          : "");

      if (candidateExplanation && candidateExplanation.length > howTo.length) {
        howTo = candidateExplanation;
      }
    }

    return {
      ...ct,
      howTo,
      detailUrl,
      tags: Array.from(tags),
    };
  });
}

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
      signal: AbortSignal.timeout(4800),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

async function fetchExophaseSpanishClientDirect(queryTitles, platformHint = "") {
  for (const qt of queryTitles) {
    try {
      const apiRaw = await fetchExternalResource(
        `https://api.exophase.com/public/archive/games?q=${encodeURIComponent(qt)}`,
        { timeoutMs: 3800, allowShort: true },
      );
      const apiJson = JSON.parse(apiRaw);
      const list = apiJson?.games?.list || apiJson?.list || [];
      const matches = [];

      for (const g of list) {
        const rawU = g?.url || "";
        if (!rawU.includes("exophase.com/game/")) continue;
        const platStr = `${rawU} ${JSON.stringify(g?.platforms || g?.console || "")}`.toLowerCase();
        if (!/ps5|ps4|psn|playstation/.test(platStr)) continue;
        const gTitle = g?.title || "";
        if (!isTrofeosCandidateMatch(qt, gTitle) && !isTrofeosCandidateMatch(qt, extractSlugFromUrl(rawU), { isSlug: true })) {
          continue;
        }
        const esU = rawU.includes("/trophies")
          ? rawU.replace(/\/trophies\/?.*$/i, "/trophies/es/")
          : `${rawU.replace(/\/+$/, "")}/trophies/es/`;
        const preferThisConsole = platformHint === "PS4" ? /-ps4/.test(esU) : /-ps5/.test(esU);
        matches.push({ url: esU, title: gTitle, priority: preferThisConsole ? 2 : 1 });
      }

      matches.sort((a, b) => b.priority - a.priority);
      if (matches[0]) {
        const html = await fetchExternalResource(matches[0].url, { timeoutMs: 4200, allowShort: false });
        const trophies = parseExophaseSpanishHtml(html, matches[0].url, qt);
        if (trophies.length >= 4) {
          return {
            sourceId: "psn_es",
            sourceName: "PSN Oficial (Español)",
            sourceUrl: matches[0].url,
            trophies,
          };
        }
      }
    } catch {
      // fallback a slugs directos
    }
  }

  const slugs = buildSlugVariants(queryTitles[0] || "").slice(0, 2);
  const directUrls = [];
  for (const s of slugs) {
    directUrls.push(
      `${EXOPHASE_BASE}/game/${s}-ps5/trophies/es/`,
      `${EXOPHASE_BASE}/game/${s}-ps4/trophies/es/`,
      `${EXOPHASE_BASE}/game/${s}-psn/trophies/es/`,
    );
  }

  try {
    const winner = await Promise.any(
      directUrls.slice(0, 4).map(async (u) => {
        const html = await fetchExternalResource(u, { timeoutMs: 3600, allowShort: false });
        const trophies = parseExophaseSpanishHtml(html, u, queryTitles[0]);
        if (trophies.length < 4) throw new Error("vacío");
        return {
          sourceId: "psn_es",
          sourceName: "PSN Oficial (Español)",
          sourceUrl: u,
          trophies,
        };
      }),
    );
    return winner;
  } catch {
    return null;
  }
}

async function fetchFastSpanishGuideClientDirect(queryTitle) {
  const slugs = buildSlugVariants(queryTitle).slice(0, 2);
  const urls = [];
  for (const s of slugs) {
    urls.push(
      `${TROFEOSPSN_BASE}/guia-platino/${s}/`,
      `${LAPS4_BASE}/trofeos/${s}-ps5/`,
      `${LAPS4_BASE}/trofeos/${s}-ps4/`,
    );
  }

  const results = [];
  await Promise.allSettled(
    urls.slice(0, 3).map(async (u) => {
      const html = await fetchExternalResource(u, { timeoutMs: 3600, allowShort: false });
      if (!html || /error 404|no encontrada/i.test(html.slice(0, 2500))) return;
      const doc = parseHtml(repairMojibake(html));
      const h1 = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
      if (!isTrofeosCandidateMatch(queryTitle, h1)) return;
      results.push({ url: u, ...parseGuideEntriesAndSpecs(html, u, queryTitle) });
    }),
  );
  return results;
}

export async function fetchTrofeosPsnGuide(
  rawTitle,
  platformText = "",
  englishTitle = "",
  isCatalogOnly = false,
  { preferredSource = "psn_es", hltbData = null } = {},
) {
  const explicitPs = detectPlayStationPlatform(platformText);
  if (!explicitPs && !isCatalogOnly) return null;

  const queryTitles = Array.from(new Set([englishTitle, rawTitle].filter(Boolean)));
  if (!queryTitles.length) return null;

  let canonicalSpine = null;
  const parsedGuides = [];
  const donorSpecsList = [];
  const plainBodies = [];

  const fastBundle = await fetchViaWorkerFastBundle(englishTitle || rawTitle);
  if (fastBundle) {
    if (fastBundle.exophase?.html) {
      const exoTitle = fastBundle.exophase.title || "";
      const exoUrl = fastBundle.exophase.url || "";
      if (
        queryTitles.some(
          (qt) =>
            isTrofeosCandidateMatch(qt, exoTitle) ||
            isTrofeosCandidateMatch(qt, extractSlugFromUrl(exoUrl), { isSlug: true }),
        )
      ) {
        const exoTrophies = parseExophaseSpanishHtml(fastBundle.exophase.html, exoUrl, rawTitle);
        if (exoTrophies.length >= 4) {
          canonicalSpine = {
            sourceId: "psn_es",
            sourceName: "PSN Oficial (Español)",
            sourceUrl: exoUrl,
            trophies: exoTrophies,
          };
        }
      }
    }

    for (const sg of fastBundle.spanishGuides || []) {
      const doc = parseHtml(repairMojibake(sg.html));
      const h1 = cleanText(doc.querySelector("h1")?.textContent || doc.title || "");
      if (
        queryTitles.some(
          (qt) =>
            isTrofeosCandidateMatch(qt, h1) ||
            isTrofeosCandidateMatch(qt, extractSlugFromUrl(sg.url), { isSlug: true }),
        )
      ) {
        const parsed = parseGuideEntriesAndSpecs(sg.html, sg.url, rawTitle);
        const sId = /gamerbase/i.test(sg.url) ? "gamerbase" : /laps4/i.test(sg.url) ? "laps4" : "trofeospsn";
        const sName =
          sId === "gamerbase" ? "GamerBase.net" : sId === "laps4" ? "LaPS4.com" : "Guía Español";
        parsedGuides.push({ url: sg.url, sourceId: sId, sourceName: sName, ...parsed });
        donorSpecsList.push(parsed.specs);
        plainBodies.push(parsed.plainBody);
      }
    }

    for (const rm of fastBundle.roadmapHtmls || []) {
      const doc = parseHtml(repairMojibake(rm.html));
      const plain = cleanText(doc.body?.textContent || "");
      donorSpecsList.push(parsePlatinumSpecsUniversal(doc, plain));
      plainBodies.push(plain);
    }
  }

  if (!canonicalSpine) {
    const [clientExo, clientGuides] = await Promise.all([
      fetchExophaseSpanishClientDirect(queryTitles, explicitPs || ""),
      parsedGuides.length === 0 ? fetchFastSpanishGuideClientDirect(rawTitle) : Promise.resolve([]),
    ]);
    if (clientExo) canonicalSpine = clientExo;
    for (const cg of clientGuides) {
      const sId = /laps4/i.test(cg.url) ? "laps4" : "trofeospsn";
      parsedGuides.push({
        sourceId: sId,
        sourceName: sId === "laps4" ? "LaPS4.com" : "Guía Español",
        ...cg,
      });
      donorSpecsList.push(cg.specs);
      plainBodies.push(cg.plainBody);
    }
  }

  let chosenTrophies = [];
  let chosenSourceUrl = "";
  let chosenSourceName = "PSN Oficial (Español)";
  let chosenSourceId = "psn_es";

  const preferredGuide =
    preferredSource !== "psn_es"
      ? parsedGuides.find((g) => g.sourceId === preferredSource && g.trophies.length >= 5)
      : null;

  if (preferredGuide && !canonicalSpine) {
    chosenTrophies = preferredGuide.trophies;
    chosenSourceUrl = preferredGuide.url;
    chosenSourceName = preferredGuide.sourceName;
    chosenSourceId = preferredGuide.sourceId;
  } else if (canonicalSpine) {
    chosenTrophies = enrichCanonicalSpineWithGuides(canonicalSpine.trophies, parsedGuides);
    if (preferredGuide) {
      chosenSourceUrl = preferredGuide.url;
      chosenSourceName = `${preferredGuide.sourceName} + PSN ES`;
      chosenSourceId = preferredGuide.sourceId;
    } else if (parsedGuides[0]) {
      chosenSourceUrl = parsedGuides[0].url;
      chosenSourceName = `${parsedGuides[0].sourceName} + PSN ES`;
      chosenSourceId = canonicalSpine.sourceId;
    } else {
      chosenSourceUrl = canonicalSpine.sourceUrl;
      chosenSourceName = canonicalSpine.sourceName;
      chosenSourceId = canonicalSpine.sourceId;
    }
  } else if (parsedGuides.find((g) => g.trophies.length >= 4)) {
    const bestG = parsedGuides.find((g) => g.trophies.length >= 4);
    chosenTrophies = bestG.trophies;
    chosenSourceUrl = bestG.url;
    chosenSourceName = bestG.sourceName;
    chosenSourceId = bestG.sourceId;
  } else {
    return null;
  }

  const combinedSpecs = createEmptySpecs();
  for (const sp of donorSpecsList) {
    for (const k of Object.keys(combinedSpecs)) {
      if (combinedSpecs[k] === "--" && sp?.[k] && sp[k] !== "--") {
        combinedSpecs[k] = sp[k];
      }
    }
  }
  const completeSpecs = finalizeCompletePlatinumSpecs(combinedSpecs, chosenTrophies, hltbData, plainBodies);
  const counts = tallyExactCounts(chosenTrophies);
  const resolvedConsole = explicitPs || (/\bps5\b|-ps5/i.test(chosenSourceUrl) ? "PS5" : "PS4");

  return {
    sourceId: chosenSourceId,
    sourceName: chosenSourceName,
    sourceUrl: chosenSourceUrl,
    consoleBadge: resolvedConsole,
    specs: completeSpecs,
    counts,
    trophies: chosenTrophies,
    roadmap: [],
  };
}

export async function fetchTrofeosPsnByCustomInput(
  customInput,
  platformText = "",
  { preferredSource = "psn_es", hltbData = null } = {},
) {
  const input = (customInput || "").trim();
  if (!input) return null;
  const explicitPs = detectPlayStationPlatform(platformText);

  if (/^https?:\/\//i.test(input) || /(?:laps4\.com|gamerbase\.net|exophase\.com|psnprofiles\.com|trofeospsn\.com|vandal\.elespanol\.com)\//i.test(input)) {
    let fullUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    if (/exophase\.com\/game\//i.test(fullUrl) && !/\/es\/?$/i.test(fullUrl)) {
      fullUrl = fullUrl.includes("/trophies")
        ? fullUrl.replace(/\/trophies\/?.*$/i, "/trophies/es/")
        : `${fullUrl.replace(/\/+$/, "")}/trophies/es/`;
    } else if (/psnprofiles\.com\/trophies\//i.test(fullUrl) && !/lang=es/i.test(fullUrl)) {
      fullUrl = `${fullUrl.split("?")[0]}?lang=es`;
    }

    const html = await fetchExternalResource(fullUrl, { timeoutMs: 8500, allowShort: false });
    const inferredGame = cleanSlugOrHeadingToGameName(extractSlugFromUrl(fullUrl), true);

    if (/exophase\.com/i.test(fullUrl)) {
      const exoTrophies = parseExophaseSpanishHtml(html, fullUrl, inferredGame);
      if (!exoTrophies.length) throw new Error("No se encontraron trofeos en ese enlace de Exophase.");
      const specs = finalizeCompletePlatinumSpecs(createEmptySpecs(), exoTrophies, hltbData, []);
      return {
        sourceId: "psn_es",
        sourceName: "PSN Oficial (Español)",
        sourceUrl: fullUrl,
        consoleBadge: explicitPs || (/-ps5/i.test(fullUrl) ? "PS5" : "PS4"),
        specs,
        counts: tallyExactCounts(exoTrophies),
        trophies: exoTrophies,
        roadmap: [],
      };
    }

    const parsedGuide = parseGuideEntriesAndSpecs(html, fullUrl, inferredGame);
    const exoSpine = inferredGame
      ? await fetchExophaseSpanishClientDirect([inferredGame], explicitPs || "").catch(() => null)
      : null;

    const finalTrophies = exoSpine?.trophies?.length
      ? enrichCanonicalSpineWithGuides(exoSpine.trophies, [parsedGuide])
      : parsedGuide.trophies;

    if (!finalTrophies.length) {
      throw new Error("No se pudieron extraer trofeos válidos de la URL indicada.");
    }

    const hostLabel = /gamerbase/i.test(fullUrl)
      ? "GamerBase.net"
      : /laps4/i.test(fullUrl)
        ? "LaPS4.com"
        : new URL(fullUrl).hostname.replace(/^www\./i, "");

    const completeSpecs = finalizeCompletePlatinumSpecs(
      parsedGuide.specs,
      finalTrophies,
      hltbData,
      [parsedGuide.plainBody],
    );

    return {
      sourceId: /gamerbase/i.test(fullUrl) ? "gamerbase" : /laps4/i.test(fullUrl) ? "laps4" : "custom",
      sourceName: exoSpine ? `${hostLabel} + PSN ES` : hostLabel,
      sourceUrl: fullUrl,
      consoleBadge: explicitPs || "PS5",
      specs: completeSpecs,
      counts: tallyExactCounts(finalTrophies),
      trophies: finalTrophies,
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
  const html = await fetchExternalResource(detailUrl, { timeoutMs: 7000, allowShort: false });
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
