#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(__dirname, "../public/guides-index.json");
const BASE = "https://www.eliteguias.com";
const LETTERS = ["0", ..."abcdefghijklmnopqrstuvwxyz".split("")];
const GUIDE_URL_RE = /^https?:\/\/(www\.)?eliteguias\.com\/guias\/[a-z0-9]\/[^/]+\/[^/]+\.php$/i;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function normalize(text) {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function decodeHtmlEntities(str) {
  const named = {
    amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ",
    ntilde: "ñ", Ntilde: "Ñ",
    aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú",
    Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú",
    uuml: "ü", Uuml: "Ü", iexcl: "¡", iquest: "¿", ordm: "º", ordf: "ª",
    rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—",
  };
  return (str || "")
    .replace(/&([a-zA-Z]+);/g, (full, name) => (name in named ? named[name] : full))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function decodeBuffer(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function extractAttr(attrs, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const m = attrs.match(re);
  if (!m) return "";
  return (m[1] ?? m[2] ?? m[3] ?? "").trim();
}

export function parseGuidesFromHtml(html, pageUrl) {
  const entries = [];
  const seen = new Set();
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;

  while ((m = anchorRe.exec(html)) !== null) {
    const attrs = m[1] || "";
    const inner = m[2] || "";
    const rawHref = extractAttr(attrs, "href");
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) continue;

    let fullUrl;
    try {
      fullUrl = new URL(decodeHtmlEntities(rawHref), pageUrl).href;
    } catch {
      continue;
    }

    const cls = extractAttr(attrs, "class");
    const hasListClass = /\blist\b/i.test(cls);
    const isGuidePath = GUIDE_URL_RE.test(fullUrl);

    if (!hasListClass && !isGuidePath) continue;
    if (!fullUrl.toLowerCase().endsWith(".php")) continue;
    // Excluir enlaces de paginación alfabética (/guias/a/guias_a.php o /guias/guias.php)
    if (/\/guias(_[a-z0-9])?\.php$/i.test(fullUrl)) continue;
    // Excluir subpáginas de secciones (-p1.php, _trucos.php) si aparecieran fuera del listado
    if (!hasListClass && /(-p\d+|_trucos|_logros|_trofeos)\.php$/i.test(fullUrl)) continue;

    let rawText = decodeHtmlEntities(inner.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    rawText = rawText.replace(/^\s*gu[ií]a\s+/i, "").trim();
    if (!rawText || seen.has(fullUrl)) continue;
    seen.add(fullUrl);

    const slug = new URL(fullUrl).pathname.split("/").pop().replace(/\.php$/i, "");
    entries.push({
      name: rawText,
      url: fullUrl,
      slug,
      norm: normalize(rawText),
    });
  }
  return entries;
}

async function fetchHtmlWithFallbacks(pageUrl) {
  // 1) Fetch directo con cabeceras completas de navegador
  try {
    const res = await fetch(pageUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const html = decodeBuffer(await res.arrayBuffer());
      if (html.includes("eliteguias") && !html.includes("Just a moment...")) return html;
    }
  } catch {
    // intentar curl
  }

  // 2) Fallback con curl del sistema (evita bloqueos TLS/JA3 de Node undici)
  try {
    const { stdout } = await execFileAsync(
      "curl",
      ["-fsSL", "--max-time", "15", "-A", BROWSER_UA, "-H", "Accept-Language: es-ES,es;q=0.9", pageUrl],
      { encoding: "buffer", maxBuffer: 10 * 1024 * 1024 },
    );
    const html = decodeBuffer(stdout);
    if (html.includes("eliteguias") && !html.includes("Just a moment...")) return html;
  } catch {
    // intentar proxies públicos
  }

  // 3) Fallback vía proxies públicos si la IP del runner de GitHub Actions está filtrada
  const enc = encodeURIComponent(pageUrl);
  const proxies = [
    `https://proxy.cors.dev/${pageUrl}`, `https://proxy.corsfix.com/?${pageUrl}`,
    `https://api.allorigins.win/raw?url=${enc}`,
  ];
  for (const pUrl of proxies) {
    try {
      const res = await fetch(pUrl, { signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const html = decodeBuffer(await res.arrayBuffer());
        if (html.includes("eliteguias")) return html;
      }
    } catch {
      // siguiente
    }
  }

  throw new Error(`No se pudo descargar ${pageUrl}`);
}

async function fetchLetter(letter) {
  const pageUrl = `${BASE}/guias/${letter}/guias_${letter}.php`;
  const html = await fetchHtmlWithFallbacks(pageUrl);
  const items = parseGuidesFromHtml(html, pageUrl);
  console.log(`[build-index] Letra ${letter.toUpperCase()}: ${items.length} guías`);
  return items;
}

async function main() {
  const map = new Map();
  // Procesar en lotes moderados de 4 para evitar límites de tasa
  for (let i = 0; i < LETTERS.length; i += 4) {
    const slice = LETTERS.slice(i, i + 4);
    const results = await Promise.allSettled(slice.map(fetchLetter));
    for (const r of results) {
      if (r.status === "fulfilled") {
        for (const item of r.value) map.set(item.url, item);
      } else {
        console.warn("[build-index] Fallo en lote:", r.reason?.message || r.reason);
      }
    }
  }

  // Añadir también portada /guias/guias.php por si hay novedades recientes aún no listadas
  try {
    const latestUrl = `${BASE}/guias/guias.php`;
    const latestHtml = await fetchHtmlWithFallbacks(latestUrl);
    for (const item of parseGuidesFromHtml(latestHtml, latestUrl)) {
      if (!map.has(item.url)) map.set(item.url, item);
    }
  } catch {
    // opcional
  }


function synthesizeCombinedBundles(list) {
  // Detecta pares modernos "<Saga> I <Edición Remake/HD-2D/Remaster>" + "<Saga> II <Edición>" que comercialmente son un único título "I & II"
  const part1Map = new Map();
  const part2Map = new Map();
  const editionRe = /\b(?:hd-2d|remake|remaster|remastered|reimagined|hd|pixel|definitive|collection)\b/i;

  for (const item of list) {
    const m1 = item.name.match(/^(.+?)\s+(I|1)\s+(.+)$/i);
    if (m1 && editionRe.test(m1[3])) {
      const key = `${normalize(m1[1])}::${normalize(m1[3])}`;
      part1Map.set(key, { item, prefix: m1[1].trim(), isRoman: /^i$/i.test(m1[2]), suffix: m1[3].trim() });
    }
    const m2 = item.name.match(/^(.+?)\s+(II|2)\s+(.+)$/i);
    if (m2 && editionRe.test(m2[3])) {
      const key = `${normalize(m2[1])}::${normalize(m2[3])}`;
      part2Map.set(key, { item });
    }
  }

  const out = [...list];
  const existingNorms = new Set(list.map((x) => x.norm));

  for (const [key, p1] of part1Map.entries()) {
    const p2 = part2Map.get(key);
    if (!p2) continue;
    const combinedLabel = p1.isRoman
      ? `${p1.prefix} I & II ${p1.suffix}`
      : `${p1.prefix} 1 & 2 ${p1.suffix}`;
    const normCombined = normalize(combinedLabel);
    if (existingNorms.has(normCombined)) continue;

    const rel1 = p1.item.url.replace(/^https?:\/\/(?:www\.)?eliteguias\.com\/guias\//i, "");
    const rel2 = p2.item.url.replace(/^https?:\/\/(?:www\.)?eliteguias\.com\/guias\//i, "");
    const slug = normCombined.replace(/\s+/g, "-");

    out.push({
      name: combinedLabel,
      url: `bundle://eliteguias/${rel1}|${rel2}`,
      slug,
      norm: normCombined,
    });
    existingNorms.add(normCombined);
  }

  return out.sort((a, b) => a.name.localeCompare(b.name, "es"));
}

  const list = synthesizeCombinedBundles(Array.from(map.values()));
  if (list.length > 0) {
    await fs.writeFile(OUT_FILE, JSON.stringify(list), "utf-8");
    console.log(`[build-index] ÉXITO TOTAL: ${list.length} guías guardadas en public/guides-index.json`);
  } else {
    console.warn("[build-index] Aviso: 0 guías en build; el navegador usará búsqueda dinámica por letra.");
  }
}

main();
