import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { fetchImageForPdf, fetchText, repairMojibake } from "./http";
import { classifySectionLink, extractYoutubeIdFromUrl, parseHtml } from "./scrapers";

export const PW = 595.276;
export const PH = 841.89;

const MARGIN_X = 32;
const MARGIN_TOP = 42;
const MARGIN_BOTTOM = 48;
const CONTENT_W = PW - MARGIN_X * 2;

const COLOR_TEXT = rgb(0x22 / 255, 0x22 / 255, 0x22 / 255);
const COLOR_BLUE = rgb(0x1f / 255, 0x6d / 255, 0xb3 / 255);
const COLOR_QUOTE_BG = rgb(0xee / 255, 0xf4 / 255, 0xfb / 255);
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
    fetch(`${base}fonts/DejaVuSans.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
    fetch(`${base}fonts/DejaVuSans-Bold.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
    fetch(`${base}fonts/DejaVuSans-Oblique.ttf`).then((r) => (r.ok ? r.arrayBuffer() : null)),
  ]).catch(() => [null, null, null]);
  return fontCachePromise;
}

async function embedFonts(pdfDoc, needsItalic = false) {
  const [regBuf, boldBuf, italicBuf] = await preloadPdfFonts();
  if (regBuf && boldBuf) {
    try {
      pdfDoc.registerFontkit(fontkit);
      const regular = await pdfDoc.embedFont(regBuf, { subset: false });
      const bold = await pdfDoc.embedFont(boldBuf, { subset: false });
      const italic = needsItalic && italicBuf ? await pdfDoc.embedFont(italicBuf, { subset: false }) : regular;
      return { regular, bold, italic };
    } catch {
      // Fallback seguro a fuentes estándar WinAnsi de PDF
    }
  }
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  return { regular, bold, italic };
}

function normalizeTypography(text) {
  return repairMojibake(text || "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uFEFF]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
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

  // Antes de limpiar etiquetas, transformar iframes de vídeo (YouTube/Vimeo/Twitch) en miniatura + enlace visible en el PDF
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

function collectInlineRuns(node, style = { bold: false, italic: false, link: false }, out = []) {
  if (!node) return out;
  if (node.nodeType === 3) {
    const txt = node.nodeValue.replace(/\s+/g, " ");
    if (txt) out.push({ text: txt, ...style });
    return out;
  }
  if (node.nodeType !== 1) return out;
  const tag = node.tagName.toLowerCase();
  if (tag === "br") {
    out.push({ br: true });
    return out;
  }
  if (tag === "img") return out;

  const nextStyle = {
    bold: style.bold || tag === "b" || tag === "strong" || tag === "th",
    italic: style.italic || tag === "i" || tag === "em",
    link: style.link || tag === "a",
  };
  for (const child of node.childNodes) collectInlineRuns(child, nextStyle, out);
  return out;
}

function parseDomBlocks(container) {
  const blocks = [];

  function walk(el) {
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        const t = child.nodeValue.replace(/\s+/g, " ").trim();
        if (t) blocks.push({ type: "p", runs: [{ text: t, bold: false, italic: false, link: false }] });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      const id = (child.id || "").toLowerCase();
      const cls = (child.className || "").toLowerCase();

      if (id === "quote" || cls.includes("quote") || tag === "blockquote") {
        const quoteBlocks = [];
        const subChildren = Array.from(child.children);
        if (subChildren.length > 0 && subChildren.every((c) => ["div", "p", "ul", "ol"].includes(c.tagName.toLowerCase()))) {
          subChildren.forEach((sc, idx) => {
            const runs = collectInlineRuns(sc, { bold: idx === 0, italic: false, link: false });
            if (runs.length) quoteBlocks.push(runs);
          });
        } else {
          const runs = collectInlineRuns(child, { bold: false, italic: false, link: false });
          if (runs.length) quoteBlocks.push(runs);
        }
        if (quoteBlocks.length) blocks.push({ type: "quote", paragraphs: quoteBlocks });
        continue;
      }

      if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
        const text = (child.textContent || "").replace(/\s+/g, " ").trim();
        if (text) blocks.push({ type: tag, text });
        continue;
      }

      if (tag === "img") {
        const src = child.getAttribute("src");
        const attrW = parseInt(child.getAttribute("width") || "0", 10);
        if (src) blocks.push({ type: "img", src, attrW });
        continue;
      }

      if (tag === "table") {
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
        let idx = 1;
        for (const li of child.children) {
          if (li.tagName.toLowerCase() !== "li") continue;
          const prefix = tag === "ol" ? `${idx++}. ` : "• ";
          const runs = [{ text: prefix, bold: true, italic: false, link: false }, ...collectInlineRuns(li)];
          blocks.push({ type: "list_item", runs });
          for (const img of li.querySelectorAll("img[src]")) {
            blocks.push({ type: "img", src: img.getAttribute("src"), attrW: parseInt(img.getAttribute("width") || "0", 10) });
          }
        }
        continue;
      }

      if (tag === "p") {
        const imgs = Array.from(child.querySelectorAll("img[src]"));
        const runs = collectInlineRuns(child);
        const hasText = runs.some((r) => !r.br && r.text && r.text.trim());
        for (const im of imgs) {
          blocks.push({ type: "img", src: im.getAttribute("src"), attrW: parseInt(im.getAttribute("width") || "0", 10) });
        }
        if (hasText) blocks.push({ type: "p", runs });
        continue;
      }

      walk(child);
    }
  }

  walk(container);
  return blocks;
}

function wrapRunsToLines(runs, fonts, fontSize, maxWidth) {
  const lines = [];
  let currentLine = [];
  let currentW = 0;

  const pickFont = (r) => (r.bold ? fonts.bold : r.italic ? fonts.italic : fonts.regular);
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

export async function renderSectionPdfBytes(url, sectionFilename = "seccion", gameTitle = "", forceRefresh = false) {
  const linkMeta = classifySectionLink(url, sectionFilename);
  let blocks = [];
  let wordCount = 0;
  let extractedPlainText = "";
  let hasUnavailableText = false;
  let isNonTextResource = false;

  if (linkMeta.kind === "video") {
    await preloadPdfFonts();
    isNonTextResource = true;
    blocks = [
      { type: "h1", text: gameTitle ? `Guía ${gameTitle}` : sectionFilename },
      { type: "h2", text: sectionFilename.replace(/^\d+\s*-\s*/, "") },
      ...(linkMeta.youtubeId
        ? [{ type: "img", src: `https://i.ytimg.com/vi/${linkMeta.youtubeId}/hqdefault.jpg`, attrW: 360 }]
        : []),
      {
        type: "quote",
        paragraphs: [
          [{ text: "RECURSO EN VÍDEO (SIN GUÍA DE TEXTO):", bold: true, italic: false, link: false }],
          [{ text: `Este apartado enlaza directamente a un vídeo en ${linkMeta.host}: `, bold: false, italic: false, link: false }, { text: url, bold: false, italic: false, link: true }],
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
      // Si es una web externa que bloquea scraping (ej. SPA con Cloudflare/JS), generar ficha de referencia con su enlace en vez de romper
      if (linkMeta.kind === "external_web") {
        await preloadPdfFonts();
        isNonTextResource = true;
        blocks = [
          { type: "h1", text: gameTitle ? `Guía ${gameTitle}` : sectionFilename },
          { type: "h2", text: sectionFilename.replace(/^\d+\s*-\s*/, "") },
          {
            type: "quote",
            paragraphs: [
              [{ text: "RECURSO WEB EXTERNO:", bold: true, italic: false, link: false }],
              [{ text: `Este apartado enlaza a una web externa (${linkMeta.host}) que debe consultarse en el navegador: `, bold: false, italic: false, link: false }, { text: url, bold: false, italic: false, link: true }],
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
      blocks = parseDomBlocks(root);
      const plainText = (root.textContent || "").replace(/\s+/g, " ").trim();
      extractedPlainText = plainText;
      wordCount = (plainText.match(/[\p{L}\p{N}_]+/gu) || []).length;
      hasUnavailableText = plainText.includes("Contenido no disponible");
      if (wordCount < 60 && (embeddedVideosCount > 0 || linkMeta.kind === "external_web")) {
        isNonTextResource = true;
      }
    }
  }

  if (!blocks.length || blocks[0].type !== "h1") {
    const headerTitle = gameTitle ? `Guía ${gameTitle}` : sectionFilename.replace(/^\d+\s*-\s*/, "");
    blocks.unshift({ type: "h1", text: headerTitle });
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sectionFilename);
  const hasItalic = blocks.some((b) => b.runs?.some((r) => r.italic) || b.paragraphs?.some((p) => p.some((r) => r.italic)));
  const fonts = await embedFonts(pdfDoc, hasItalic);

  // Descargar hasta 10 imágenes simultáneamente desde CDN wsrv.nl (~3-4x más rápido)
  const uniqueImgUrls = Array.from(new Set(blocks.filter((b) => b.type === "img").map((b) => b.src)));
  const embeddedImages = new Map();
  const IMG_CONCURRENCY = 5;
  for (let i = 0; i < uniqueImgUrls.length; i += IMG_CONCURRENCY) {
    await Promise.all(
      uniqueImgUrls.slice(i, i + IMG_CONCURRENCY).map(async (src) => {
        try {
          const imgData = await fetchImageForPdf(src);
          const emb = imgData.format === "jpg" ? await pdfDoc.embedJpg(imgData.bytes) : await pdfDoc.embedPng(imgData.bytes);
          embeddedImages.set(src, { emb, width: imgData.width, height: imgData.height });
        } catch {
          // omitir imagen caída sin fallar el PDF
        }
      }),
    );
  }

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

  // Unir tokens consecutivos que comparten la misma fuente y color para generar streams PDF mucho más ligeros y con kerning natural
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
      let size = 15;
      const wAt15 = fonts.bold.widthOfTextAtSize(clean, size);
      if (wAt15 > CONTENT_W) size = Math.max(9.5, (CONTENT_W / wAt15) * 15);
      ensureSpace(size + 10);
      page.drawText(clean, { x: MARGIN_X, y: PH - yTop - size * 0.85, size, font: fonts.bold, color: COLOR_BLUE });
      yTop += size + 10;
      continue;
    }

    if (blk.type === "h2" || blk.type === "h3" || blk.type === "h4") {
      const size = blk.type === "h2" ? 12 : 10.5;
      const lineH = size * 1.32;
      const lines = wrapRunsToLines([{ text: blk.text, bold: true, italic: false, link: true }], fonts, size, CONTENT_W);
      if (!lines.length) continue;
      if (yTop > MARGIN_TOP + 5) yTop += blk.type === "h2" ? 4 : 6;
      ensureSpace(lines.length * lineH + 18);
      for (const ln of lines) {
        drawWrappedLine(ln, MARGIN_X, yTop, size);
        yTop += lineH;
      }
      yTop += blk.type === "h2" ? 7 : 4;
      continue;
    }

    if (blk.type === "p" || blk.type === "list_item") {
      const size = 9.5;
      const lineH = 13.2;
      const indent = blk.type === "list_item" ? 14 : 0;
      const lines = wrapRunsToLines(blk.runs, fonts, size, CONTENT_W - indent);
      if (!lines.length) continue;
      for (const ln of lines) {
        ensureSpace(lineH);
        drawWrappedLine(ln, MARGIN_X + indent, yTop, size);
        yTop += lineH;
      }
      yTop += 6;
      continue;
    }

    if (blk.type === "quote") {
      const size = 9.5, lineH = 13.2, padX = 9, padY = 5;
      const innerW = CONTENT_W - padX * 2;
      const allLines = [];
      blk.paragraphs.forEach((pRuns, pIdx) => {
        const pLines = wrapRunsToLines(pRuns, fonts, size, innerW);
        pLines.forEach((ln) => allLines.push({ type: "line", ln }));
        if (pIdx < blk.paragraphs.length - 1 && pLines.length) allLines.push({ type: "gap", h: 4 });
      });
      if (!allLines.length) continue;

      if (yTop > MARGIN_TOP + 2) yTop += 4;
      ensureSpace(padY * 2 + Math.min(2, allLines.length) * lineH + 4);

      let idx = 0;
      while (idx < allLines.length) {
        const sliceStartTop = yTop;
        let curH = padY;
        const sliceItems = [];
        while (idx < allLines.length) {
          const item = allLines[idx];
          const ih = item.type === "gap" ? item.h : lineH;
          if (sliceItems.length > 0 && sliceStartTop + curH + ih + padY > maxY) break;
          sliceItems.push(item);
          curH += ih;
          idx += 1;
        }
        const boxH = curH + padY;
        const rectBottomY = PH - (sliceStartTop + boxH);
        page.drawRectangle({ x: MARGIN_X, y: rectBottomY, width: CONTENT_W, height: boxH, color: COLOR_QUOTE_BG });
        page.drawRectangle({ x: MARGIN_X, y: rectBottomY, width: 3, height: boxH, color: COLOR_BLUE });

        let drawY = sliceStartTop + padY;
        for (const it of sliceItems) {
          if (it.type === "gap") drawY += it.h;
          else {
            drawWrappedLine(it.ln, MARGIN_X + padX, drawY, size);
            drawY += lineH;
          }
        }
        yTop = sliceStartTop + boxH;
        if (idx < allLines.length) newPage();
      }
      yTop += 7;
      continue;
    }

    if (blk.type === "img") {
      const info = embeddedImages.get(blk.src);
      if (!info) continue;
      let targetW = blk.attrW === 360 ? 270 : info.width * 0.75;
      if (targetW > CONTENT_W) targetW = CONTENT_W;
      let targetH = (info.height / info.width) * targetW;
      const maxImgH = maxY - MARGIN_TOP - 16;
      if (targetH > maxImgH) {
        const ratio = maxImgH / targetH;
        targetH = maxImgH;
        targetW *= ratio;
      }
      if (yTop > MARGIN_TOP + 2) yTop += 4;
      ensureSpace(targetH + 6);
      page.drawImage(info.emb, {
        x: MARGIN_X + (CONTENT_W - targetW) / 2,
        y: PH - yTop - targetH,
        width: targetW,
        height: targetH,
      });
      yTop += targetH + 8;
      continue;
    }

    if (blk.type === "table") {
      const size = 8.5, lineH = 11.5, cellPad = 4;
      const colCount = Math.max(...blk.rows.map((r) => r.length));
      if (!colCount) continue;
      const colW = CONTENT_W / colCount;

      if (yTop > MARGIN_TOP + 2) yTop += 4;
      for (const row of blk.rows) {
        const cellLines = row.map((c) =>
          wrapRunsToLines([{ text: c.text || " ", bold: c.isHeader, italic: false, link: false }], fonts, size, colW - cellPad * 2),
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
      yTop += 7;
    }
  }

  const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
  return { pdfBytes, plainText: extractedPlainText, pageCount: pdfDoc.getPageCount(), wordCount, hasUnavailableText, isNonTextResource };
}


/**
 * Extrae únicamente el texto limpio de un capítulo (sin descargar imágenes ni renderizar PDF)
 * para que el buscador interno dentro de la guía pueda indexar 30-50 capítulos en pocos segundos.
 */
export async function fetchSectionPlainTextOnly(url) {
  const html = await fetchSectionHtmlCached(url, false);
  const { root } = cleanAndExtractRoot(html, url);
  return (root.textContent || "").replace(/\s+/g, " ").trim();
}
