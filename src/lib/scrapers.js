import { fetchText, repairMojibake } from "./http";
import { normalize, safeFilename } from "./utils";

export const ELITEGUIAS_BASE = "https://www.eliteguias.com";
export const LETTERS = ["0", ..."abcdefghijklmnopqrstuvwxyz".split("")];
const GUIDE_URL_RE = /^https?:\/\/(www\.)?eliteguias\.com\/guias\/[a-z0-9]\/[^/]+\/[^/]+\.php$/i;

export function parseHtml(html) {
  return new DOMParser().parseFromString(html, "text/html");
}

export function letterPageUrl(letter, base = ELITEGUIAS_BASE) {
  const b = base.replace(/\/$/, "");
  const l = /^[a-z]$/i.test(letter) ? letter.toLowerCase() : "0";
  return `${b}/guias/${l}/guias_${l}.php`;
}

export function letterPageUrls(base = ELITEGUIAS_BASE) {
  return LETTERS.map((l) => letterPageUrl(l, base));
}

export function slugFromUrl(url) {
  try {
    return new URL(url).pathname.split("/").pop().replace(/\.php$/i, "");
  } catch {
    return "guia";
  }
}

export function isGuideUrl(url) {
  return GUIDE_URL_RE.test((url || "").trim());
}

export function parseLetterPage(html, pageUrl) {
  const doc = parseHtml(html);
  const root = doc.querySelector("#guias") || doc;
  const out = new Map();

  for (const a of root.querySelectorAll("a[href]")) {
    const rawHref = (a.getAttribute("href") || "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) continue;

    let url;
    try {
      url = new URL(rawHref, pageUrl).href;
    } catch {
      continue;
    }

    const hasListClass = a.classList.contains("list");
    const matchesGuidePattern = GUIDE_URL_RE.test(url);

    if (!hasListClass && !matchesGuidePattern) continue;
    if (!url.toLowerCase().endsWith(".php")) continue;
    if (/\/guias(_[a-z0-9])?\.php$/i.test(url)) continue;
    if (!hasListClass && /(-p\d+|_trucos|_logros|_trofeos)\.php$/i.test(url)) continue;

    let name = cleanTitle(a.textContent || "");
    if (!name || out.has(url)) continue;

    out.set(url, {
      name,
      url,
      slug: slugFromUrl(url),
      norm: normalize(name),
    });
  }

  return Array.from(out.values());
}

export function cleanTitle(text) {
  return repairMojibake(text || "")
    .replace(/^\s*(?:gu[ií]a|guÃ[^\s]*a)\s+(?:completa\s+(?:de\s+)?)?/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractLabelValues(root) {
  const values = {};
  for (const b of root.querySelectorAll("p.gtext b, p.gtext strong")) {
    const label = normalize(b.textContent || "");
    const parts = [];
    let sib = b.nextSibling;
    while (sib) {
      if (sib.nodeType === 1) {
        const tag = sib.tagName.toLowerCase();
        if (tag === "b" || tag === "strong" || tag === "br") break;
        parts.push(sib.textContent || "");
      } else if (sib.nodeType === 3) {
        parts.push(sib.nodeValue || "");
      }
      sib = sib.nextSibling;
    }
    const val = repairMojibake(parts.join(" ")).replace(/\s+/g, " ").trim().replace(/^:+\s*/, "").trim();
    if (label && val && !(label in values)) values[label] = val;
  }
  return values;
}

const VIDEO_HOSTS_RE = /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|twitch\.tv|vimeo\.com|dailymotion\.com|tiktok\.com)$/i;

export function extractYoutubeIdFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    if (host === "youtu.be") {
      const id = u.pathname.split("/").filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.includes("youtube.com") || host.includes("youtube-nocookie.com")) {
      const v = u.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split("/").filter(Boolean);
      const idx = parts.findIndex((p) => ["embed", "shorts", "v", "live"].includes(p));
      if (idx !== -1 && parts[idx + 1] && /^[A-Za-z0-9_-]{11}$/.test(parts[idx + 1])) {
        return parts[idx + 1];
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function classifySectionLink(url, label = "") {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    const ytId = extractYoutubeIdFromUrl(url);
    if (ytId || VIDEO_HOSTS_RE.test(host)) {
      return {
        kind: "video",
        host,
        youtubeId: ytId,
        embedUrl: ytId ? `https://www.youtube.com/embed/${ytId}` : null,
      };
    }
    if (!host.endsWith("eliteguias.com")) {
      return {
        kind: "external_web",
        host,
        youtubeId: null,
        embedUrl: null,
      };
    }
    return {
      kind: "guide",
      host: "eliteguias.com",
      youtubeId: null,
      embedUrl: null,
    };
  } catch {
    return {
      kind: "guide",
      host: "eliteguias.com",
      youtubeId: null,
      embedUrl: null,
    };
  }
}

export function parseSections(doc, pageUrl) {
  const menu = doc.querySelector("#derg") || doc;
  const groups = [];
  let current = null;
  let index = 0;
  const seen = new Set();

  for (const el of menu.querySelectorAll("*")) {
    if (el.classList.contains("gmenu_tit")) {
      const groupTitle = repairMojibake(el.textContent || "").replace(/\s+/g, " ").trim() || "Guía";
      current = { group: groupTitle, items: [] };
      groups.push(current);
    } else if (el.tagName.toLowerCase() === "a" && el.classList.contains("gmenu_sub")) {
      const rawHref = (el.getAttribute("href") || "").trim();
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) continue;
      let url;
      try {
        url = new URL(rawHref, pageUrl).href;
      } catch {
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);

      const name = repairMojibake(el.textContent || "").replace(/\s+/g, " ").trim().replace(/^[-–·\s]+/, "").trim();
      if (!current) {
        current = { group: "Guía", items: [] };
        groups.push(current);
      }
      index += 1;
      const cleanName = name || `Sección ${index}`;
      const meta = classifySectionLink(url, cleanName);
      current.items.push({
        index,
        name: cleanName,
        url,
        filename: safeFilename(`${index} - ${cleanName}`),
        ...meta,
      });
    }
  }
  return groups.filter((g) => g.items.length > 0);
}

function extractBodyFallbackItems(root, pageUrl, gameTitle) {
  const items = [];
  const seen = new Set([pageUrl]);
  let index = 0;

  // 1) Buscar iframes de vídeo incrustados directamente en el cuerpo de la guía (videoguías)
  for (const ifr of root.querySelectorAll("iframe[src]")) {
    let src = (ifr.getAttribute("src") || "").trim();
    if (!src) continue;
    if (src.startsWith("//")) src = `https:${src}`;
    try {
      const full = new URL(src, pageUrl).href;
      const ytId = extractYoutubeIdFromUrl(full);
      const watchUrl = ytId ? `https://www.youtube.com/watch?v=${ytId}` : full;
      if (seen.has(watchUrl)) continue;
      seen.add(watchUrl);
      index += 1;
      const name = `Videoguía ${index}`;
      items.push({
        index,
        name,
        url: watchUrl,
        filename: safeFilename(`${index} - ${name}`),
        kind: "video",
        host: ytId ? "youtube.com" : new URL(full).hostname.replace(/^www\./i, ""),
        youtubeId: ytId,
        embedUrl: ytId ? `https://www.youtube.com/embed/${ytId}` : full,
      });
    } catch {
      // ignore
    }
  }

  // 2) Buscar enlaces en el cuerpo principal (webs externas como Guiasnintendo, IGN, GameFAQs o vídeos de YouTube)
  const SKIP_HOSTS = /(?:facebook\.com|twitter\.com|x\.com|instagram\.com|discord|google\.com|amazon\.|instant-gaming|eneh|g2a)/i;
  for (const a of root.querySelectorAll("p a[href], li a[href], div a[href]")) {
    if (a.classList.contains("gtit")) continue;
    const rawHref = (a.getAttribute("href") || "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:") || rawHref.startsWith("mailto:")) continue;
    let full;
    try {
      full = new URL(rawHref, pageUrl).href;
    } catch {
      continue;
    }
    if (seen.has(full)) continue;
    if (SKIP_HOSTS.test(full)) continue;

    // Ignorar enlaces internos genéricos de navegación o fichas de autor/foro
    const meta = classifySectionLink(full, a.textContent || "");
    if (meta.kind === "guide") {
      // Si enlaza a otra subpágina de la misma guía en eliteguias, incluirla; si es índice general, saltar
      if (/\/(?:guias|trucos|logros|foro)\//i.test(full) && !full.includes(slugFromUrl(pageUrl))) {
        continue;
      }
      if (full.endsWith("/guias.php") || /\/guias_[a-z0-9]\.php$/i.test(full)) continue;
    }

    seen.add(full);
    const rawText = repairMojibake(a.textContent || "").replace(/\s+/g, " ").trim();
    index += 1;
    const label =
      rawText && rawText.length >= 3 && !/^https?:\/\//i.test(rawText)
        ? rawText
        : meta.kind === "video"
          ? `Vídeo (${meta.host})`
          : `Guía externa (${meta.host})`;

    items.push({
      index,
      name: label,
      url: full,
      filename: safeFilename(`${index} - ${label}`),
      ...meta,
    });
  }

  // 3) Comprobar si la propia página principal tiene texto real de guía (guía de página única sin menú lateral)
  const clone = root.cloneNode(true);
  for (const el of clone.querySelectorAll("h1, script, style, nav")) el.remove();
  const paragraphs = Array.from(clone.querySelectorAll("p.gtext, p"))
    .map((p) => repairMojibake(p.textContent || "").replace(/\s+/g, " ").trim())
    .filter((t) => t && !/^(?:Autor|Plataforma|Desarrollador|Distribuidor|Lanzamiento|Tambi[eé]n conocido)/i.test(t));
  const bodyWords = (paragraphs.join(" ").match(/[\p{L}\p{N}_]+/gu) || []).length;

  if (bodyWords >= 90) {
    const mainItem = {
      index: 1,
      name: `Guía ${gameTitle || "principal"}`,
      url: pageUrl,
      filename: safeFilename(`1 - Guía ${gameTitle || "principal"}`),
      kind: "guide",
      host: "eliteguias.com",
      youtubeId: null,
      embedUrl: null,
    };
    const reindexed = [mainItem, ...items.map((it, idx) => ({
      ...it,
      index: idx + 2,
      filename: safeFilename(`${idx + 2} - ${it.name}`),
    }))];
    return [{ group: "Guía", items: reindexed }];
  }

  if (items.length > 0) {
    return [{ group: "Recursos externos / Vídeo", items }];
  }
  return [];
}

export function parseGamePage(html, url) {
  const doc = parseHtml(repairMojibake(html));
  const root = doc.querySelector("#guias") || doc.body || doc;
  const h1 = root.querySelector("h1");
  let title = cleanTitle(h1 ? h1.textContent : "");
  if (!title && doc.title) title = cleanTitle(doc.title);

  const labels = extractLabelValues(root);
  const slug = slugFromUrl(url);
  const parsedUrl = new URL(url);
  const base = `${parsedUrl.protocol}//${parsedUrl.host}`;
  const finalTitle = title || slug.replace(/-/g, " ");

  let banner = null;
  const firstImg = root.querySelector("img[src]");
  if (firstImg) {
    try {
      banner = new URL(firstImg.getAttribute("src"), url).href;
    } catch {
      banner = null;
    }
  }

  let sections = parseSections(doc, url);
  if (sections.length === 0) {
    sections = extractBodyFallbackItems(root, url, finalTitle);
  }

  const flatItems = sections.flatMap((g) => g.items);
  const hasTextGuide = flatItems.some((it) => it.kind === "guide");

  return {
    url,
    slug,
    title: finalTitle,
    platform: labels.plataforma || null,
    developer: labels.desarrollador || null,
    publisher: labels.distribuidor || null,
    release: labels.lanzamiento || null,
    voices_languages: labels.voces || labels["idioma voces"] || labels.doblaje || null,
    text_languages: labels.texto || labels.textos || labels["idioma textos"] || labels.subtitulos || labels.idioma || null,
    banner,
    cover: `${base}/img/portada/${slug}.jpg`,
    sections,
    has_text_guide: hasTextGuide,
  };
}

export function parseSectionImages(html, url, limit = 8) {
  const doc = parseHtml(html);
  const root = doc.querySelector("#guias") || doc;
  const out = [];
  for (const img of root.querySelectorAll("img[src]")) {
    try {
      const src = new URL(img.getAttribute("src"), url).href;
      if (src.includes("/img/juegos/") && !out.includes(src)) out.push(src);
      if (out.length >= limit) break;
    } catch {
      // ignore
    }
  }
  return out;
}

export function metacriticSlug(title) {
  return (title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function metacriticUrl(title) {
  return `https://www.metacritic.com/game/${metacriticSlug(title)}/`;
}

export async function fetchMetacritic(title) {
  const url = metacriticUrl(title);
  try {
    const html = await fetchText(url, { timeoutMs: 5500 });
    const doc = parseHtml(html);
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent || "");
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          const rating = item?.aggregateRating;
          if (rating && rating.ratingValue != null) {
            const v = Math.round(Number(rating.ratingValue));
            if (!Number.isNaN(v) && v > 0) return { metacritic_score: v, metacritic_link: url };
          }
        }
      } catch {
        // continue
      }
    }
    const m = html.match(/"ratingValue"\s*:\s*"?(\d{1,3})/);
    if (m) return { metacritic_score: parseInt(m[1], 10), metacritic_link: url };
    return { metacritic_score: null, metacritic_link: url };
  } catch {
    return { metacritic_score: null, metacritic_link: null };
  }
}

// Palabras excluidas para descartar trailers, teasers, anuncios comerciales o vídeos promocionales
const PROMO_VIDEO_EXCLUDE_RE =
  /\b(?:tr[aá]iler|trailers|teaser|promo|promocional|promotional|announcement|anuncio|reveal|commercial|tv\s*spot|spot\s+tv|launch\s+trailer|story\s+trailer|cinematic\s+trailer|accolades|pre-order|preorder|reserva|unboxing|soundtrack|\bost\b| Direct\b|State\s+of\s+Play|Showcase)\b/i;

const GAMEPLAY_POSITIVE_RE =
  /\b(?:gameplay|walkthrough|playthrough|longplay|let'?s\s+play|parte\s*1|part\s*1|gu[ií]a|sin\s+comentarios|no\s+commentary|primeros\s+minutos|first\s+minutes)\b/i;

export function youtubeSearchUrl(title) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} gameplay español`)}`;
}

function isAcceptableGameplayVideo(videoTitle = "", durationSec = null) {
  if (!videoTitle) return false;
  if (PROMO_VIDEO_EXCLUDE_RE.test(videoTitle)) return false;
  // Evitar Shorts / micro-teasers promocionales de menos de 2 minutos cuando conocemos la duración
  if (typeof durationSec === "number" && durationSec > 0 && durationSec < 120) return false;
  return true;
}

export async function fetchYoutube(title) {
  const link = youtubeSearchUrl(title);
  const searchQueries = [
    `${title} gameplay español`,
    `${title} gameplay walkthrough no commentary`,
  ];

  // 1) Piped API (CORS directo, incluye título y duración exacta de cada vídeo para filtrar trailers al 100%)
  for (const sq of searchQueries) {
    try {
      const q = encodeURIComponent(sq);
      const res = await fetch(`https://pipedapi.kavin.rocks/search?q=${q}&filter=videos`, {
        signal: AbortSignal.timeout(4200),
      });
      if (res.ok) {
        const data = await res.json();
        const items = (data?.items || []).filter((it) => it?.url?.includes("v="));
        const valid = items.filter((it) => isAcceptableGameplayVideo(it.title || "", it.duration));
        // Priorizar los que además incluyan explícitamente "gameplay" / "walkthrough" en su título y duren >= 3 min
        valid.sort((a, b) => {
          const sa = (GAMEPLAY_POSITIVE_RE.test(a.title || "") ? 20 : 0) + ((a.duration || 0) >= 180 ? 10 : 0);
          const sb = (GAMEPLAY_POSITIVE_RE.test(b.title || "") ? 20 : 0) + ((b.duration || 0) >= 180 ? 10 : 0);
          return sb - sa;
        });
        const chosen = valid[0];
        if (chosen) {
          const vid = new URL(chosen.url, "https://www.youtube.com").searchParams.get("v");
          if (vid) return { youtube_embed: `https://www.youtube.com/embed/${vid}`, youtube_link: link };
        }
      }
    } catch {
      // continuar con respaldo HTML
    }
  }

  // 2) Búsqueda HTML de YouTube analizando cada videoRenderer (id + título) para descartar trailers/promos
  try {
    const html = await fetchText(link, { timeoutMs: 6500 });
    const rendererRe = /"videoRenderer"\s*:\s*\{"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"[\s\S]{0,650}?"title"\s*:\s*\{"runs"\s*:\s*\[\{"text"\s*:\s*"([^"]+)"/g;
    const candidates = [];
    let m;
    while ((m = rendererRe.exec(html)) !== null) {
      const vid = m[1];
      const vTitle = m[2] || "";
      if (!isAcceptableGameplayVideo(vTitle, null)) continue;
      const bonus = GAMEPLAY_POSITIVE_RE.test(vTitle) ? 1 : 0;
      candidates.push({ vid, bonus });
    }
    candidates.sort((a, b) => b.bonus - a.bonus);
    if (candidates.length > 0) {
      return {
        youtube_embed: `https://www.youtube.com/embed/${candidates[0].vid}`,
        youtube_link: link,
      };
    }
  } catch {
    // ignore
  }

  return { youtube_embed: null, youtube_link: link };
}

function hoursOrNull(seconds) {
  const num = Number(seconds);
  if (!num || Number.isNaN(num) || num <= 0) return null;
  return Math.round((num / 3600) * 10) / 10;
}

export async function fetchHltb(title) {
  try {
    const searchUrl = `https://howlongtobeat.com/?q=${encodeURIComponent(title)}`;
    const html = await fetchText(searchUrl, { timeoutMs: 4500 });
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
    if (m) {
      const nextData = JSON.parse(m[1]);
      const games = nextData?.props?.pageProps?.games?.data || [];
      if (games.length > 0) {
        const best = games[0];
        const data = {
          main: hoursOrNull(best.comp_main),
          main_extra: hoursOrNull(best.comp_plus),
          completionist: hoursOrNull(best.comp_100),
          name: best.game_name || title,
        };
        if (data.main || data.main_extra || data.completionist) return data;
      }
    }
  } catch {
    // ignore
  }
  return null;
}
