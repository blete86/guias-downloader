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
      if (!rawHref) continue;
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
      current.items.push({
        index,
        name: cleanName,
        url,
        filename: safeFilename(`${index} - ${cleanName}`),
      });
    }
  }
  return groups.filter((g) => g.items.length > 0);
}

export function parseGamePage(html, url) {
  const doc = parseHtml(html);
  const root = doc.querySelector("#guias") || doc.body || doc;
  const h1 = root.querySelector("h1");
  let title = cleanTitle(h1 ? h1.textContent : "");
  if (!title && doc.title) title = cleanTitle(doc.title);

  const labels = extractLabelValues(root);
  const slug = slugFromUrl(url);
  const parsedUrl = new URL(url);
  const base = `${parsedUrl.protocol}//${parsedUrl.host}`;

  let banner = null;
  const firstImg = root.querySelector("img[src]");
  if (firstImg) {
    try {
      banner = new URL(firstImg.getAttribute("src"), url).href;
    } catch {
      banner = null;
    }
  }

  return {
    url,
    slug,
    title: title || slug.replace(/-/g, " "),
    platform: labels.plataforma || null,
    developer: labels.desarrollador || null,
    publisher: labels.distribuidor || null,
    release: labels.lanzamiento || null,
    banner,
    cover: `${base}/img/portada/${slug}.jpg`,
    sections: parseSections(doc, url),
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

export function youtubeSearchUrl(title) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} trailer español`)}`;
}

export async function fetchYoutube(title) {
  const link = youtubeSearchUrl(title);
  // Piped API tiene CORS directo sin proxy (~150-300 ms)
  try {
    const q = encodeURIComponent(`${title} trailer español`);
    const res = await fetch(`https://pipedapi.kavin.rocks/search?q=${q}&filter=videos`, {
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = await res.json();
      const first = (data?.items || []).find((it) => it?.url?.includes("v="));
      if (first) {
        const vid = new URL(first.url, "https://www.youtube.com").searchParams.get("v");
        if (vid) return { youtube_embed: `https://www.youtube.com/embed/${vid}`, youtube_link: link };
      }
    }
  } catch {
    // fallback a búsqueda HTML de YouTube
  }

  try {
    const html = await fetchText(link, { timeoutMs: 5500 });
    const m = html.match(/"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/);
    if (m && m[1]) return { youtube_embed: `https://www.youtube.com/embed/${m[1]}`, youtube_link: link };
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
