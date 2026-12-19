import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { fetchImageForPdf, fetchText, repairMojibake } from "./http";
import { classifySectionLink, extractYoutubeIdFromUrl, parseHtml } from "./scrapers";

export const PW = 595.276;
export const PH = 841.89;

const MARGIN_X = 31.5;
const MARGIN_TOP = 22.0;
const MARGIN_BOTTOM = 22.0;
const CONTENT_W = PW - MARGIN_X * 2; // 532.276 pt

const QUOTE_PAD_X = 8.3;
const QUOTE_PAD_Y = 3.8;
const QUOTE_BAR_W = 2.3;

const PAIR_GAP = 4.1;
const PAIR_IMG_W_OUTER = 255.5;
const PAIR_IMG_W_QUOTE = 248.6;

const COLOR_TEXT = rgb(0x11 / 255, 0x11 / 255, 0x11 / 255);
const COLOR_BLUE = rgb(0x15 / 255, 0x65 / 255, 0xa7 / 255);
const COLOR_QUOTE_BG = rgb(0xf1 / 255, 0xf5 / 255, 0xf9 / 255);
const COLOR_TABLE_BORDER = rgb(0xc9 / 255, 0xd4 / 255, 0xe3 / 255);

const REMOVE_TAGS = [
  "script", "style", "noscript", "iframe", "ins", "form", "button", "input",
  "select", "textarea", "svg", "video", "audio", "object", "embed", "nav",
  "header", "footer", "aside",
];
const AD_HINTS = ["adsbygoogle", "publi", "banner-ad", "advert", "cookie"];

const sectionHtmlMemoryCache = new Map();

export function evictSectionHtmlCache(url) {
  if (url) sectionHtmlMemoryCache.delete(url);
}

export async function fetchSectionHtmlCached(url, forceRefresh = false) {
  if (!forceRefresh && sectionHtmlMemoryCache.has(url)) {
    return sectionHtmlMemoryCache.get(url);
  }
  const html = await fetchText(url, { timeoutMs: 18000 });
  if (sectionHtmlMemoryCache.size > 60) {
    const oldest = sectionHtmlMemoryCache.keys().next().value;
    sectionHtmlMemoryCache.delete(oldest);
  }
  sectionHtmlMemoryCache.set(url, html);
  return html;
}

let fontCachePromise = null;

export function preloadPdfFonts() {
  if (fontCachePromise) return fontCachePromise;
  const base = import.meta.env.BASE_URL || "./";
  fontCachePromise = Promise.all([
    fetch(`${base}fonts/LiberationSans-Regular.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
    fetch(`${base}fonts/LiberationSans-Bold.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
    fetch(`${base}fonts/LiberationSans-Italic.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
    fetch(`${base}fonts/LiberationSans-BoldItalic.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
  ]).catch(() => [null, null, null, null]);
  return fontCachePromise;
}

async function embedFonts(pdfDoc, { needsItalic = false, needsBoldItalic = false } = {}) {
  const [regBuf, boldBuf, italicBuf, boldItalicBuf] = await preloadPdfFonts();
  if (regBuf && boldBuf) {
    try {
      pdfDoc.registerFontkit(fontkit);
      const regular = await pdfDoc.embedFont(regBuf, { subset: true });
      const bold = await pdfDoc.embedFont(boldBuf, { subset: true });
      const italic =
        needsItalic && italicBuf ? await pdfDoc.embedFont(italicBuf, { subset: true }) : regular;
      const boldItalic =
        needsBoldItalic && boldItalicBuf
          ? await pdfDoc.embedFont(boldItalicBuf, { subset: true })
          : needsBoldItalic
            ? bold
            : regular;
      return { regular, bold, italic, boldItalic };
    } catch {
      // Fallback seguro a fuentes estándar de PDF
    }
  }
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  const boldItalic = await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique);
  return { regular, bold, italic, boldItalic };
}

function normalizeTypography(text) {
  return repairMojibake(text || "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uFEFF]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d]/g, "")
    .replace(/\u2026/g, "...");
}

function sanitizeForFont(text, font) {
  const cleaned = normalizeTypography(text);
  if (!cleaned) return "";
  try {
    font.encodeText(cleaned);
    return cleaned;
  } catch {
    let safe = "";
    for (const ch of cleaned) {
      try {
        font.encodeText(ch);
        safe += ch;
      } catch {
        safe += " ";
      }
    }
    return safe;
  }
}

export function cleanAndExtractRoot(pageHtml, url) {
  const doc = parseHtml(repairMojibake(pageHtml));
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = "";
  }

  let root = host.includes("eliteguias.com")
    ? doc.querySelector("#guias")
    : doc.querySelector("article") || doc.querySelector("main") || doc.querySelector("#content") || doc.querySelector(".content");
  if (!root) root = doc.body || doc.documentElement;

  let embeddedVideosCount = 0;
  for (const ifr of Array.from(root.querySelectorAll("iframe[src]"))) {
    let rawSrc = (ifr.getAttribute("src") || "").trim();
    if (rawSrc.startsWith("//")) rawSrc = `https:${rawSrc}`;
    const ytId = extractYoutubeIdFromUrl(rawSrc);
    if (ytId) {
      embeddedVideosCount += 1;
      const box = doc.createElement("div");
      box.className = "quote";
      const pTitle = doc.createElement("div");
      pTitle.textContent = "VÍDEO ENLAZADO:";
      const pUrl = doc.createElement("div");
      pUrl.textContent = `https://www.youtube.com/watch?v=${ytId}`;
      box.appendChild(pTitle);
      box.appendChild(pUrl);

      const pImg = doc.createElement("p");
      const thumb = doc.createElement("img");
      thumb.setAttribute("src", `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`);
      thumb.setAttribute("width", "360");
      pImg.appendChild(thumb);

      ifr.replaceWith(pImg, box);
    } else if (/twitch\.tv|vimeo\.com|dailymotion\.com/i.test(rawSrc)) {
      embeddedVideosCount += 1;
      const box = doc.createElement("div");
      box.className = "quote";
      const pTitle = doc.createElement("div");
      pTitle.textContent = "VÍDEO EXTERNO:";
      const pUrl = doc.createElement("div");
      pUrl.textContent = rawSrc;
      box.appendChild(pTitle);
      box.appendChild(pUrl);
      ifr.replaceWith(box);
    }
  }

  for (const sel of REMOVE_TAGS) {
    for (const el of Array.from(root.querySelectorAll(sel))) el.remove();
  }

  for (const el of Array.from(root.querySelectorAll("*"))) {
    const ident = `${el.className || ""} ${el.id || ""}`.toLowerCase();
    if (AD_HINTS.some((h) => ident.includes(h))) {
      el.remove();
      continue;
    }
    if (el.tagName.toLowerCase() === "img") {
      const rawSrc = el.getAttribute("data-src") || el.getAttribute("data-lazy-src") || el.getAttribute("src");
      if (rawSrc) {
        try {
          el.setAttribute("src", new URL(rawSrc, url).href);
        } catch {
          el.remove();
        }
      } else {
        el.remove();
      }
    }
  }

  const pageTitle = (doc.title || "").replace(/\s+/g, " ").trim() || url;
  if (!host.includes("eliteguias.com") && !root.querySelector("h1")) {
    const h1 = doc.createElement("h1");
    h1.textContent = pageTitle;
    root.prepend(h1);
  }
  return { root, pageTitle, embeddedVideosCount };
}

function isHighlightedBlueSpan(node) {
  const cls = (node.className || "").toLowerCase();
  const st = (node.getAttribute?.("style") || "").toLowerCase();
  if (
    /objeto|lugar|personaje|enemigo|jefe|mision|habilidad|arma|hechizo|ceniza|gracia|npc|azul|blue|destacado|nota_titulo/i.test(
      cls,
    )
  ) {
    return true;
  }
  if (/color\s*:\s*(?:#(?:0|1|2)[0-9a-f]{2,5}|blue|rgb\s*\(\s*(?:[0-5]?\d),)/i.test(st)) {
    return true;
  }
  return false;
}

function extractOrderedInlineItems(rootNode, initialStyle = { bold: false, italic: false, link: false }) {
  const items = [];
  let curRuns = [];

  const flushRuns = () => {
    const hasRealText = curRuns.some((r) => !r.br && r.text && r.text.trim().length > 0);
    if (hasRealText) {
      while (curRuns.length && curRuns[0].br) curRuns.shift();
      while (curRuns.length && curRuns[curRuns.length - 1].br) curRuns.pop();
      if (curRuns.length) items.push({ kind: "runs", runs: curRuns });
    }
    curRuns = [];
  };

  function visit(node, style) {
    if (!node) return;
    if (node.nodeType === 3) {
      const txt = node.nodeValue.replace(/\s+/g, " ");
      if (txt) curRuns.push({ text: txt, ...style });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();

    if (tag === "img") {
      const src = node.getAttribute("src");
      if (src) {
        flushRuns();
        const attrW = parseInt(node.getAttribute("width") || "0", 10);
        const attrH = parseInt(node.getAttribute("height") || "0", 10);
        items.push({ kind: "img", src, attrW, attrH });
      }
      return;
    }

    if (tag === "br") {
      curRuns.push({ br: true });
      return;
    }

    const stAttr = (node.getAttribute("style") || "").toLowerCase();
    const isBoldCss = /font-weight\s*:\s*(?:bold|[6-9]00)/i.test(stAttr);
    const isItalicCss = /font-style\s*:\s*(?:italic|oblique)/i.test(stAttr);

    const nextStyle = {
      bold: style.bold || tag === "b" || tag === "strong" || tag === "th" || isBoldCss,
      italic: style.italic || tag === "i" || tag === "em" || isItalicCss,
      link: style.link || tag === "a" || isHighlightedBlueSpan(node),
    };

    for (const child of node.childNodes) {
      visit(child, nextStyle);
    }
  }

  visit(rootNode, initialStyle);
  flushRuns();
  return items;
}

const BLOCK_LEVEL_TAGS = new Set([
  "div", "p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "table", "blockquote", "section", "article",
]);

function hasDirectBlockChildren(el) {
  for (const ch of el.children || []) {
    const t = ch.tagName.toLowerCase();
    const id = (ch.id || "").toLowerCase();
    const cls = (ch.className || "").toLowerCase();
    if (BLOCK_LEVEL_TAGS.has(t) || id === "quote" || cls.includes("quote")) return true;
  }
  return false;
}

function isNotaHeadingText(runs = []) {
  const plain = runs.map((r) => r.text || "").join("").trim();
  return /^NOTA(?:\s*\d+)?(?:\s*\([^)]*\))?\s*:$/i.test(plain) || /^(?:RECURSO|VÍDEO)\b.*:$/i.test(plain);
}

function parseDomBlocks(container, { insideQuote = false } = {}) {
  const blocks = [];

  const emitMixedInlineNode = (el, defaultStyle = { bold: false, italic: false, link: false }) => {
    const seq = extractOrderedInlineItems(el, defaultStyle);
    for (const it of seq) {
      if (it.kind === "img") {
        blocks.push({ type: "img", src: it.src, attrW: it.attrW, attrH: it.attrH });
      } else if (it.kind === "runs") {
        const runs = isNotaHeadingText(it.runs)
          ? it.runs.map((r) => (r.br ? r : { ...r, bold: true }))
          : it.runs;
        blocks.push({ type: "p", runs });
      }
    }
  };

  function walk(el) {
    let inlineAcc = [];

    const flushInlineAcc = () => {
      if (!inlineAcc.length) return;
      const wrapper = el.ownerDocument.createElement("span");
      for (const n of inlineAcc) wrapper.appendChild(n.cloneNode(true));
      inlineAcc = [];
      emitMixedInlineNode(wrapper);
    };

    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        if (child.nodeValue && child.nodeValue.trim().length > 0) {
          inlineAcc.push(child);
        }
        continue;
      }
      if (child.nodeType !== 1) continue;

      const tag = child.tagName.toLowerCase();
      const id = (child.id || "").toLowerCase();
      const cls = (child.className || "").toLowerCase();

      const isQuoteBox = !insideQuote && (id === "quote" || cls.includes("quote") || tag === "blockquote");
      if (isQuoteBox) {
        flushInlineAcc();
        const innerBlocks = parseDomBlocks(child, { insideQuote: true });
        if (innerBlocks.length > 0 && innerBlocks[0].type === "p") {
          const firstPlain = innerBlocks[0].runs.map((r) => r.text || "").join("").trim();
          if (firstPlain.length <= 85 && /:$/.test(firstPlain)) {
            innerBlocks[0].runs = innerBlocks[0].runs.map((r) => (r.br ? r : { ...r, bold: true }));
          }
        }
        if (innerBlocks.length > 0) {
          blocks.push({ type: "quote", blocks: innerBlocks });
        }
        continue;
      }

      if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
        flushInlineAcc();
        const text = (child.textContent || "").replace(/\s+/g, " ").trim();
        if (text) blocks.push({ type: tag, text });
        continue;
      }

      if (tag === "img") {
        flushInlineAcc();
        const src = child.getAttribute("src");
        if (src) {
          blocks.push({
            type: "img",
            src,
            attrW: parseInt(child.getAttribute("width") || "0", 10),
            attrH: parseInt(child.getAttribute("height") || "0", 10),
          });
        }
        continue;
      }

      if (tag === "table") {
        flushInlineAcc();
        const rows = [];
        for (const tr of child.querySelectorAll("tr")) {
          const cells = [];
          for (const cell of tr.querySelectorAll("th, td")) {
            cells.push({
              isHeader: cell.tagName.toLowerCase() === "th",
              text: (cell.textContent || "").replace(/\s+/g, " ").trim(),
            });
          }
          if (cells.length) rows.push(cells);
        }
        if (rows.length) blocks.push({ type: "table", rows });
        continue;
      }

      if (tag === "ul" || tag === "ol") {
        flushInlineAcc();
        let idx = 1;
        for (const li of child.children) {
          if (li.tagName.toLowerCase() !== "li") continue;
          const prefix = tag === "ol" ? `${idx++}. ` : "• ";
          const seq = extractOrderedInlineItems(li);
          let prefixUsed = false;
          for (const it of seq) {
            if (it.kind === "runs") {
              const runs = !prefixUsed
                ? [{ text: prefix, bold: true, italic: false, link: false }, ...it.runs]
                : it.runs;
              prefixUsed = true;
              blocks.push({ type: "list_item", runs });
            } else if (it.kind === "img") {
              blocks.push({ type: "img", src: it.src, attrW: it.attrW, attrH: it.attrH });
            }
          }
        }
        continue;
      }

      if (tag === "p") {
        flushInlineAcc();
        emitMixedInlineNode(child);
        continue;
      }

      if (BLOCK_LEVEL_TAGS.has(tag)) {
        flushInlineAcc();
        if (hasDirectBlockChildren(child)) {
          walk(child);
        } else {
          emitMixedInlineNode(child);
        }
        continue;
      }

      inlineAcc.push(child);
    }

    flushInlineAcc();
  }

  walk(container);
  return blocks;
}

function canImageFitInHorizontalPair(imgBlk, embeddedImages, maxPairItemW) {
  const info = embeddedImages.get(imgBlk.src);
  if (!info || !info.width || !info.height) return false;
  if (imgBlk.attrW && imgBlk.attrW > 520) return false;
  const aspect = info.width / info.height;
  return aspect <= 3.1 && maxPairItemW >= 180;
}

function groupConsecutiveImagesIntoRows(blocks = [], embeddedImages, { insideQuote = false } = {}) {
  const pairTargetW = insideQuote ? PAIR_IMG_W_QUOTE : PAIR_IMG_W_OUTER;
  const out = [];
  let i = 0;

  while (i < blocks.length) {
    const blk = blocks[i];

    if (blk.type === "quote") {
      out.push({
        ...blk,
        blocks: groupConsecutiveImagesIntoRows(blk.blocks || [], embeddedImages, { insideQuote: true }),
      });
      i += 1;
      continue;
    }

    if (blk.type !== "img") {
      out.push(blk);
      i += 1;
      continue;
    }

    const run = [];
    while (i < blocks.length && blocks[i].type === "img") {
      if (embeddedImages.has(blocks[i].src)) {
        run.push(blocks[i]);
      }
      i += 1;
    }

    let r = 0;
    while (r < run.length) {
      if (
        r + 1 < run.length &&
        canImageFitInHorizontalPair(run[r], embeddedImages, pairTargetW) &&
        canImageFitInHorizontalPair(run[r + 1], embeddedImages, pairTargetW)
      ) {
        out.push({ type: "img_row", items: [run[r], run[r + 1]] });
        r += 2;
      } else {
        out.push({ type: "img_row", items: [run[r]] });
        r += 1;
      }
    }
  }

  return out;
}

function collectAllImageUrls(blocks = [], set = new Set()) {
  for (const b of blocks) {
    if (b.type === "img" && b.src) set.add(b.src);
    else if (b.type === "quote" && Array.isArray(b.blocks)) collectAllImageUrls(b.blocks, set);
  }
  return Array.from(set);
}

function detectNeededFontStyles(blocks = []) {
  let needsItalic = false;
  let needsBoldItalic = false;
  const checkRuns = (runs = []) => {
    for (const r of runs) {
      if (r.bold && r.italic) needsBoldItalic = true;
      else if (r.italic) needsItalic = true;
    }
  };
  const scan = (list = []) => {
    for (const b of list) {
      if (b.runs) checkRuns(b.runs);
      if (b.type === "quote" && b.blocks) scan(b.blocks);
    }
  };
  scan(blocks);
  return { needsItalic, needsBoldItalic };
}

function wrapRunsToLines(runs, fonts, fontSize, maxWidth) {
  const lines = [];
  let currentLine = [];
  let currentW = 0;

  const pickFont = (r) => {
    if (r.bold && r.italic) return fonts.boldItalic || fonts.bold;
    if (r.bold) return fonts.bold;
    if (r.italic) return fonts.italic || fonts.regular;
    return fonts.regular;
  };

  const flush = () => {
    while (currentLine.length && currentLine[currentLine.length - 1].isSpace) currentLine.pop();
    if (currentLine.length) lines.push(currentLine);
    currentLine = [];
    currentW = 0;
  };

  for (const r of runs) {
    if (r.br) {
      flush();
      continue;
    }
    const font = pickFont(r);
    const clean = sanitizeForFont(r.text, font);
    if (!clean) continue;
    const color = r.link ? COLOR_BLUE : COLOR_TEXT;

    for (const tok of clean.match(/\S+|\s+/g) || []) {
      if (/^\s+$/.test(tok)) {
        if (!currentLine.length) continue;
        const sw = font.widthOfTextAtSize(" ", fontSize);
        currentLine.push({ text: " ", width: sw, font, color, isSpace: true });
        currentW += sw;
        continue;
      }

      const w = font.widthOfTextAtSize(tok, fontSize);
      if (currentLine.length > 0 && currentW + w > maxWidth) flush();

      if (w > maxWidth) {
        let chunk = "", chunkW = 0;
        for (const ch of tok) {
          const cw = font.widthOfTextAtSize(ch, fontSize);
          if (chunk && chunkW + cw > maxWidth) {
            lines.push([{ text: chunk, width: chunkW, font, color, isSpace: false }]);
            chunk = ch;
            chunkW = cw;
          } else {
            chunk += ch;
            chunkW += cw;
          }
        }
        if (chunk) {
          currentLine.push({ text: chunk, width: chunkW, font, color, isSpace: false });
          currentW = chunkW;
        }
      } else {
        currentLine.push({ text: tok, width: w, font, color, isSpace: false });
        currentW += w;
      }
    }
  }
  flush();
  return lines;
}

function computeImageRowGeometry(items, embeddedImages, containerW, { insideQuote = false, maxImgH = 540 } = {}) {
  const singleCapW = insideQuote ? PAIR_IMG_W_QUOTE : PAIR_IMG_W_OUTER;

  if (items.length === 2) {
    const i1 = embeddedImages.get(items[0].src);
    const i2 = embeddedImages.get(items[1].src);
    if (!i1 || !i2) return null;

    const colW = Math.min(singleCapW, (containerW - PAIR_GAP) / 2);
    const h1 = (i1.height / i1.width) * colW;
    const h2 = (i2.height / i2.width) * colW;
    const rowH = Math.min(maxImgH, Math.min(h1, h2));
    const w1 = Math.min(colW, (i1.width / i1.height) * rowH);
    const w2 = Math.min(colW, (i2.width / i2.height) * rowH);
    const totalW = w1 + PAIR_GAP + w2;
    const startX = (containerW - totalW) / 2;

    return {
      rowH,
      placements: [
        { emb: i1.emb, relX: startX, w: w1, h: rowH },
        { emb: i2.emb, relX: startX + w1 + PAIR_GAP, w: w2, h: rowH },
      ],
    };
  }

  const single = items[0];
  const info = embeddedImages.get(single.src);
  if (!info) return null;

  let targetW = single.attrW && single.attrW > 560 ? Math.min(containerW, single.attrW * 0.72) : singleCapW;
  if (info.width < 220 && (!single.attrW || single.attrW < 220)) {
    targetW = Math.min(singleCapW, info.width * 0.75);
  }
  if (targetW > containerW) targetW = containerW;

  let targetH = (info.height / info.width) * targetW;
  if (targetH > maxImgH) {
    const ratio = maxImgH / targetH;
    targetH = maxImgH;
    targetW *= ratio;
  }

  return {
    rowH: targetH,
    placements: [{ emb: info.emb, relX: (containerW - targetW) / 2, w: targetW, h: targetH }],
  };
}

export async function renderSectionPdfBytes(url, sectionFilename = "seccion", gameTitle = "", forceRefresh = false) {
  const linkMeta = classifySectionLink(url, sectionFilename);
  let rawBlocks = [];
  let wordCount = 0;
  let extractedPlainText = "";
  let hasUnavailableText = false;
  let isNonTextResource = false;

  if (linkMeta.kind === "video") {
    await preloadPdfFonts();
    isNonTextResource = true;
    rawBlocks = [
      { type: "h1", text: gameTitle ? `Guía ${gameTitle}` : sectionFilename },
      { type: "h2", text: sectionFilename.replace(/^\d+\s*-\s*/, "") },
      ...(linkMeta.youtubeId
        ? [{ type: "img", src: `https://i.ytimg.com/vi/${linkMeta.youtubeId}/hqdefault.jpg`, attrW: 360 }]
        : []),
      {
        type: "quote",
        blocks: [
          { type: "p", runs: [{ text: "RECURSO EN VÍDEO (SIN GUÍA DE TEXTO):", bold: true, italic: false, link: false }] },
          {
            type: "p",
            runs: [
              { text: `Este apartado enlaza directamente a un vídeo en ${linkMeta.host}: `, bold: false, italic: false, link: false },
              { text: url, bold: false, italic: false, link: true },
            ],
          },
        ],
      },
    ];
    wordCount = 25;
  } else {
    if (forceRefresh) evictSectionHtmlCache(url);
    let html = "";
    try {
      [html] = await Promise.all([fetchSectionHtmlCached(url, forceRefresh), preloadPdfFonts()]);
    } catch (err) {
      if (linkMeta.kind === "external_web") {
        await preloadPdfFonts();
        isNonTextResource = true;
        rawBlocks = [
          { type: "h1", text: gameTitle ? `Guía ${gameTitle}` : sectionFilename },
          { type: "h2", text: sectionFilename.replace(/^\d+\s*-\s*/, "") },
          {
            type: "quote",
            blocks: [
              { type: "p", runs: [{ text: "RECURSO WEB EXTERNO:", bold: true, italic: false, link: false }] },
              {
                type: "p",
                runs: [
                  { text: `Este apartado enlaza a una web externa (${linkMeta.host}) que debe consultarse en el navegador: `, bold: false, italic: false, link: false },
                  { text: url, bold: false, italic: false, link: true },
                ],
              },
            ],
          },
        ];
        wordCount = 25;
      } else {
        throw err;
      }
    }

    if (html) {
      const { root, embeddedVideosCount } = cleanAndExtractRoot(html, url);
      rawBlocks = parseDomBlocks(root, { insideQuote: false });
      const plainText = (root.textContent || "").replace(/\s+/g, " ").trim();
      extractedPlainText = plainText;
      wordCount = (plainText.match(/[\p{L}\p{N}_]+/gu) || []).length;
      hasUnavailableText = plainText.includes("Contenido no disponible");
      if (wordCount < 60 && (embeddedVideosCount > 0 || linkMeta.kind === "external_web")) {
        isNonTextResource = true;
      }
    }
  }

  if (!rawBlocks.length || rawBlocks[0].type !== "h1") {
    const headerTitle = gameTitle ? `Guía ${gameTitle}` : sectionFilename.replace(/^\d+\s*-\s*/, "");
    rawBlocks.unshift({ type: "h1", text: headerTitle });
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sectionFilename);
  const fontNeeds = detectNeededFontStyles(rawBlocks);
  const fonts = await embedFonts(pdfDoc, fontNeeds);

  const uniqueImgUrls = collectAllImageUrls(rawBlocks);
  const embeddedImages = new Map();
  const IMG_CONCURRENCY = 6;
  for (let i = 0; i < uniqueImgUrls.length; i += IMG_CONCURRENCY) {
    await Promise.all(
      uniqueImgUrls.slice(i, i + IMG_CONCURRENCY).map(async (src) => {
        try {
          const imgData = await fetchImageForPdf(src);
          const emb =
            imgData.format === "jpg" ? await pdfDoc.embedJpg(imgData.bytes) : await pdfDoc.embedPng(imgData.bytes);
          embeddedImages.set(src, { emb, width: imgData.width, height: imgData.height });
        } catch {
          // omitir imagen caída sin abortar el PDF
        }
      }),
    );
  }

  const blocks = groupConsecutiveImagesIntoRows(rawBlocks, embeddedImages, { insideQuote: false });

  const BODY_SIZE = 9.3;
  const BODY_LINE_H = 11.35;
  const PARA_GAP = 3.9;

  let page = pdfDoc.addPage([PW, PH]);
  let yTop = MARGIN_TOP;
  const maxY = PH - MARGIN_BOTTOM;

  const newPage = () => {
    page = pdfDoc.addPage([PW, PH]);
    yTop = MARGIN_TOP;
  };

  const ensureSpace = (neededH) => {
    if (yTop + neededH > maxY && yTop > MARGIN_TOP + 1) newPage();
  };

  const drawWrappedLine = (tokens, xStart, topY, fontSize) => {
    const baselineY = PH - topY - fontSize * 0.82;
    let cx = xStart;
    let segText = "";
    let segX = xStart;
    let segFont = null;
    let segColor = null;

    const flushSeg = () => {
      if (segText && segText.trim().length > 0 && segFont) {
        page.drawText(segText, {
          x: segX,
          y: baselineY,
          size: fontSize,
          font: segFont,
          color: segColor,
        });
      }
      segText = "";
      segFont = null;
      segColor = null;
    };

    for (const tok of tokens) {
      if (segFont && (tok.font !== segFont || tok.color !== segColor)) {
        flushSeg();
      }
      if (!segFont) {
        if (tok.isSpace) {
          cx += tok.width;
          continue;
        }
        segFont = tok.font;
        segColor = tok.color;
        segX = cx;
        segText = tok.text;
      } else {
        segText += tok.text;
      }
      cx += tok.width;
    }
    flushSeg();
  };

  for (const blk of blocks) {
    if (blk.type === "h1") {
      const clean = sanitizeForFont(blk.text, fonts.bold);
      if (!clean) continue;
      let size = 12.0;
      const wAt12 = fonts.bold.widthOfTextAtSize(clean, size);
      if (wAt12 > CONTENT_W) size = Math.max(9.3, (CONTENT_W / wAt12) * 12.0);
      ensureSpace(size + 4.0);
      page.drawText(clean, {
        x: MARGIN_X,
        y: PH - yTop - size * 0.84,
        size,
        font: fonts.bold,
        color: COLOR_BLUE,
      });
      yTop += size + 3.9;
      continue;
    }

    if (blk.type === "h2" || blk.type === "h3" || blk.type === "h4") {
      const size = blk.type === "h2" ? 10.5 : 9.8;
      const lineH = size * 1.24;
      const lines = wrapRunsToLines(
        [{ text: blk.text, bold: true, italic: false, link: true }],
        fonts,
        size,
        CONTENT_W,
      );
      if (!lines.length) continue;
      if (yTop > MARGIN_TOP + 22) yTop += blk.type === "h2" ? 3.5 : 3.0;
      ensureSpace(lines.length * lineH + 26);
      for (const ln of lines) {
        drawWrappedLine(ln, MARGIN_X, yTop, size);
        yTop += lineH;
      }
      yTop += blk.type === "h2" ? 4.2 : 3.2;
      continue;
    }

    if (blk.type === "p" || blk.type === "list_item") {
      const indent = blk.type === "list_item" ? 12 : 0;
      const lines = wrapRunsToLines(blk.runs, fonts, BODY_SIZE, CONTENT_W - indent);
      if (!lines.length) continue;
      for (const ln of lines) {
        ensureSpace(BODY_LINE_H);
        drawWrappedLine(ln, MARGIN_X + indent, yTop, BODY_SIZE);
        yTop += BODY_LINE_H;
      }
      yTop += PARA_GAP;
      continue;
    }

    if (blk.type === "img_row") {
      const maxImgH = maxY - MARGIN_TOP - 10;
      const geom = computeImageRowGeometry(blk.items, embeddedImages, CONTENT_W, {
        insideQuote: false,
        maxImgH,
      });
      if (!geom) continue;

      if (yTop > MARGIN_TOP + 2) yTop += 1.5;
      ensureSpace(geom.rowH + 4.5);
      for (const pl of geom.placements) {
        page.drawImage(pl.emb, {
          x: MARGIN_X + pl.relX,
          y: PH - yTop - pl.h,
          width: pl.w,
          height: pl.h,
        });
      }
      yTop += geom.rowH + 4.4;
      continue;
    }

    if (blk.type === "quote") {
      const innerW = CONTENT_W - QUOTE_PAD_X * 2;
      const maxQuoteImgH = maxY - MARGIN_TOP - QUOTE_PAD_Y * 2 - 14;
      const qUnits = [];

      const innerBlocks = blk.blocks || [];
      innerBlocks.forEach((qb, qIdx) => {
        if (qb.type === "p" || qb.type === "list_item") {
          const indent = qb.type === "list_item" ? 11 : 0;
          const pLines = wrapRunsToLines(qb.runs || [], fonts, BODY_SIZE, innerW - indent);
          const isHeaderLabel = qIdx === 0 && pLines.length === 1 && isNotaHeadingText(qb.runs || []);
          pLines.forEach((ln, lIdx) => {
            qUnits.push({
              kind: "line",
              ln,
              indent,
              h: BODY_LINE_H,
              keepWithNext: isHeaderLabel && lIdx === 0,
            });
          });
          if (pLines.length && qIdx < innerBlocks.length - 1) {
            qUnits.push({ kind: "gap", h: isHeaderLabel ? 2.2 : 3.6 });
          }
        } else if (qb.type === "h2" || qb.type === "h3" || qb.type === "h4") {
          const pLines = wrapRunsToLines(
            [{ text: qb.text, bold: true, italic: false, link: true }],
            fonts,
            9.6,
            innerW,
          );
          pLines.forEach((ln) => qUnits.push({ kind: "line", ln, indent: 0, h: 11.8, keepWithNext: true }));
          if (pLines.length && qIdx < innerBlocks.length - 1) qUnits.push({ kind: "gap", h: 2.8 });
        } else if (qb.type === "img_row") {
          const geom = computeImageRowGeometry(qb.items, embeddedImages, innerW, {
            insideQuote: true,
            maxImgH: maxQuoteImgH,
          });
          if (geom) {
            if (qUnits.length && qUnits[qUnits.length - 1].kind !== "gap") {
              qUnits.push({ kind: "gap", h: 3.0 });
            }
            qUnits.push({ kind: "img_row", geom, h: geom.rowH });
            if (qIdx < innerBlocks.length - 1) {
              qUnits.push({ kind: "gap", h: 4.0 });
            }
          }
        }
      });

      while (qUnits.length && qUnits[qUnits.length - 1].kind === "gap") qUnits.pop();
      if (!qUnits.length) continue;

      if (yTop > MARGIN_TOP + 2) yTop += 2.2;

      const totalInnerH = qUnits.reduce((acc, u) => acc + u.h, 0) + QUOTE_PAD_Y * 2;
      let minFirstChunkH = QUOTE_PAD_Y * 2;
      for (let k = 0; k < qUnits.length; k += 1) {
        minFirstChunkH += qUnits[k].h;
        if (!qUnits[k].keepWithNext && qUnits[k].kind !== "gap") break;
      }

      if (yTop + totalInnerH > maxY && totalInnerH <= maxY - MARGIN_TOP && yTop > (maxY - MARGIN_TOP) * 0.58) {
        newPage();
      } else {
        ensureSpace(Math.min(maxY - MARGIN_TOP, minFirstChunkH + 4));
      }

      let idx = 0;
      while (idx < qUnits.length) {
        while (idx < qUnits.length && qUnits[idx].kind === "gap") idx += 1;
        if (idx >= qUnits.length) break;

        const sliceStartTop = yTop;
        let curH = QUOTE_PAD_Y;
        const sliceItems = [];

        while (idx < qUnits.length) {
          const item = qUnits[idx];
          let requiredH = item.h;
          if (item.keepWithNext) {
            let look = idx + 1;
            while (look < qUnits.length && qUnits[look].kind === "gap") {
              requiredH += qUnits[look].h;
              look += 1;
            }
            if (look < qUnits.length) requiredH += qUnits[look].h;
          }

          if (sliceItems.length > 0 && sliceStartTop + curH + requiredH + QUOTE_PAD_Y > maxY) {
            break;
          }
          sliceItems.push(item);
          curH += item.h;
          idx += 1;
        }

        while (sliceItems.length > 1 && sliceItems[sliceItems.length - 1].kind === "gap") {
          const popped = sliceItems.pop();
          curH -= popped.h;
        }

        const boxH = curH + QUOTE_PAD_Y;
        const rectBottomY = PH - (sliceStartTop + boxH);
        page.drawRectangle({
          x: MARGIN_X,
          y: rectBottomY,
          width: CONTENT_W,
          height: boxH,
          color: COLOR_QUOTE_BG,
        });
        page.drawRectangle({
          x: MARGIN_X,
          y: rectBottomY,
          width: QUOTE_BAR_W,
          height: boxH,
          color: COLOR_BLUE,
        });

        let drawY = sliceStartTop + QUOTE_PAD_Y;
        for (const it of sliceItems) {
          if (it.kind === "gap") {
            drawY += it.h;
          } else if (it.kind === "line") {
            drawWrappedLine(it.ln, MARGIN_X + QUOTE_PAD_X + (it.indent || 0), drawY, BODY_SIZE);
            drawY += it.h;
          } else if (it.kind === "img_row") {
            for (const pl of it.geom.placements) {
              page.drawImage(pl.emb, {
                x: MARGIN_X + QUOTE_PAD_X + pl.relX,
                y: PH - drawY - pl.h,
                width: pl.w,
                height: pl.h,
              });
            }
            drawY += it.h;
          }
        }

        yTop = sliceStartTop + boxH;
        if (idx < qUnits.length) newPage();
      }

      yTop += 4.5;
      continue;
    }

    if (blk.type === "table") {
      const size = 8.5, lineH = 10.8, cellPad = 3.5;
      const colCount = Math.max(...blk.rows.map((r) => r.length));
      if (!colCount) continue;
      const colW = CONTENT_W / colCount;

      if (yTop > MARGIN_TOP + 2) yTop += 3;
      for (const row of blk.rows) {
        const cellLines = row.map((c) =>
          wrapRunsToLines(
            [{ text: c.text || " ", bold: c.isHeader, italic: false, link: false }],
            fonts,
            size,
            colW - cellPad * 2,
          ),
        );
        const maxLines = Math.max(1, ...cellLines.map((cl) => cl.length));
        const rowH = maxLines * lineH + cellPad * 2;
        ensureSpace(rowH);

        const rowBottomY = PH - yTop - rowH;
        for (let ci = 0; ci < colCount; ci += 1) {
          const cell = row[ci] || { isHeader: false, text: "" };
          const cx = MARGIN_X + ci * colW;
          page.drawRectangle({
            x: cx,
            y: rowBottomY,
            width: colW,
            height: rowH,
            color: cell.isHeader ? COLOR_QUOTE_BG : undefined,
            borderColor: COLOR_TABLE_BORDER,
            borderWidth: 0.6,
          });
          let ly = yTop + cellPad;
          for (const ln of cellLines[ci] || []) {
            drawWrappedLine(ln, cx + cellPad, ly, size);
            ly += lineH;
          }
        }
        yTop += rowH;
      }
      yTop += 4.5;
    }
  }

  const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
  return {
    pdfBytes,
    plainText: extractedPlainText,
    pageCount: pdfDoc.getPageCount(),
    wordCount,
    hasUnavailableText,
    isNonTextResource,
  };
}

export async function fetchSectionPlainTextOnly(url) {
  const html = await fetchSectionHtmlCached(url, false);
  const { root } = cleanAndExtractRoot(html, url);
  return (root.textContent || "").replace(/\s+/g, " ").trim();
}
