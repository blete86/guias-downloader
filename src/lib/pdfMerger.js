import * as pdfjs from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { PDFDocument, PDFHexString, PDFName, PDFNumber, StandardFonts } from "pdf-lib";
import { numOf, safeFilename } from "./utils";

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

const PW = 595.276;
const PH = 841.89;
const TOP = 24.0;
const CAP = 5.0;
const SECTION_GAP = 14.0;
const IMG_H = 50.0;
const DPI = 144;
const INK_THRESHOLD = 236;
const IGNORE_LEFT_PT = 36;
const BOX_COL_PT = 561;
// En las especificaciones originales 30 MB era el límite de adjunto del chat; en web permitimos un único PDF hasta 180 MB y solo dividimos guías gigantes para evitar errores de memoria, empaquetándolas en un único ZIP.
const DEFAULT_SPLIT_MB = 180;

function mulMatrix(m, n) {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = n;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

function medianOfSlice(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return 255;
  const sub = Array.from(arr.subarray(s, e)).sort((a, b) => a - b);
  const mid = sub.length >> 1;
  return sub.length % 2 !== 0 ? sub[mid] : (sub[mid - 1] + sub[mid]) / 2;
}

function extractWordsCounter(text) {
  const counts = new Map();
  for (const w of (text || "").match(/[\p{L}\p{N}_]+/gu) || []) {
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return counts;
}

async function extractPdfTextAndPageCount(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(0) });
  const doc = await task.promise;
  try {
    const numPages = doc.numPages;
    const parts = [];
    for (let p = 1; p <= numPages; p += 1) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      parts.push(tc.items.map((i) => i.str || "").join(" "));
    }
    return { numPages, text: parts.join("\n") };
  } finally {
    await doc.destroy();
  }
}

export function sortAndFilterNumberedPdfs(pdfEntries) {
  return pdfEntries
    .filter((entry) => numOf(entry.filename) !== null)
    .sort((a, b) => numOf(a.filename) - numOf(b.filename));
}

export async function validateSectionPdfs(rawEntries, onProgress) {
  const files = sortAndFilterNumberedPdfs(rawEntries);
  const problems = [];
  let totalOriginalPages = 0;

  for (let i = 0; i < files.length; i += 1) {
    const f = files[i];
    onProgress?.({ phase: "validating", current: `Revisando ${f.filename}…`, done: i, total: files.length });
    try {
      const { numPages, text } = await extractPdfTextAndPageCount(f.bytes);
      totalOriginalPages += numPages;
      const wordList = text.match(/[\p{L}\p{N}_]+/gu) || [];
      f._text = text;
      f._numPages = numPages;
      const isVideoOrWeb =
        f.item?.kind === "video" ||
        text.includes("RECURSO EN VÍDEO") ||
        text.includes("RECURSO WEB EXTERNO") ||
        (wordList.length < 60 && (text.includes("VÍDEO ENLAZADO:") || f.item?.kind === "external_web"));

      if (numPages === 0) {
        problems.push({ filename: f.filename, reason: "0 páginas", nonText: false });
      } else if (isVideoOrWeb) {
        problems.push({
          filename: f.filename,
          reason: "Enlace a vídeo o web externa (sin guía de texto para imprimir)",
          nonText: true,
        });
      } else if (text.includes("Contenido no disponible") && wordList.length < 60) {
        problems.push({ filename: f.filename, reason: "«Contenido no disponible.»", nonText: false });
      } else if (wordList.length < 60) {
        problems.push({ filename: f.filename, reason: `casi sin texto (${wordList.length} palabras)`, nonText: false });
      }
    } catch (err) {
      problems.push({ filename: f.filename, reason: `PDF ilegible: ${err?.message || "error"}` });
    }
  }

  const nums = files.map((f) => numOf(f.filename));
  const maxNum = nums.length ? Math.max(...nums) : 0;
  const numSet = new Set(nums);
  const gaps = [];
  for (let n = 1; n <= maxNum; n += 1) {
    if (!numSet.has(n)) gaps.push(n);
  }

  const counts = new Map();
  for (const n of nums) counts.set(n, (counts.get(n) || 0) + 1);
  const dups = Array.from(counts.entries()).filter(([, c]) => c > 1).map(([n]) => n);

  return {
    files,
    totalOriginalPages,
    problems,
    gaps,
    dups,
    hasIssues: problems.length > 0 || gaps.length > 0 || dups.length > 0,
  };
}

async function getPageImageBoxes(page, pageHeightPt) {
  const out = [];
  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjs.OPS;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];

    for (let i = 0; i < opList.fnArray.length; i += 1) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.length ? stack.pop() : ctm;
      else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) ctm = mulMatrix(args.map(Number), ctm);
      else if (fn === OPS.paintFormXObjectBegin) {
        stack.push(ctm);
        if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = mulMatrix(args[0].map(Number), ctm);
      } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.length ? stack.pop() : ctm;
      else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject ||
        (OPS.paintJpegXObject && fn === OPS.paintJpegXObject)
      ) {
        const [, b, , d, , f] = ctm;
        const ys = [f, f + b, f + d, f + b + d];
        const top = Math.max(0, pageHeightPt - Math.max(...ys));
        const bottom = Math.min(pageHeightPt, pageHeightPt - Math.min(...ys));
        if (bottom > top + 0.5) out.push([top, bottom]);
      }
    }
  } catch {
    // fallback silencioso
  }
  return out;
}

export function mergeImgBands(bands, imgs) {
  const m = [];
  for (const [a, b] of imgs.map((x) => [x[0], x[1]]).sort((x, y) => x[0] - y[0])) {
    if (m.length && a <= m[m.length - 1][1] + 0.5) m[m.length - 1][1] = Math.max(m[m.length - 1][1], b);
    else m.push([a, b]);
  }
  const res = [];
  for (const [a, b] of bands) {
    const hit = m.filter((g) => a < g[1] && b > g[0]);
    if (hit.length) {
      for (const g of hit) {
        g[0] = Math.min(g[0], a);
        g[1] = Math.max(g[1], b);
      }
    } else res.push([a, b]);
  }
  const out = [];
  for (const [a, b] of [...res, ...m].sort((x, y) => x[0] - y[0])) {
    if (out.length && a < out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}

async function analyzePdfs(files, onProgress) {
  const S = DPI / 72;
  const res = [];
  const canvas =
    typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  for (let fi = 0; fi < files.length; fi += 1) {
    const f = files[fi];
    onProgress?.({ phase: "analyzing", current: `Analizando maquetación: ${f.filename}`, done: fi, total: files.length });

    const doc = await pdfjs.getDocument({ data: f.bytes.slice(0) }).promise;
    const pages = [], boxed = [], imgs = [];
    try {
      for (let p = 1; p <= doc.numPages; p += 1) {
        const page = await doc.getPage(p);
        const baseVp = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: S });
        const w = Math.round(vp.width), h = Math.round(vp.height);
        canvas.width = w;
        canvas.height = h;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;

        const rgba = ctx.getImageData(0, 0, w, h).data;
        const xStart = Math.min(w - 1, Math.floor(IGNORE_LEFT_PT * S));
        const boxColX = Math.min(w - 1, Math.floor(BOX_COL_PT * S));
        const ink = new Uint8Array(h);
        const colGray = new Float32Array(h);

        for (let y = 0; y < h; y += 1) {
          const rowOff = y * w * 4;
          const bcIdx = rowOff + boxColX * 4;
          colGray[y] = 0.299 * rgba[bcIdx] + 0.587 * rgba[bcIdx + 1] + 0.114 * rgba[bcIdx + 2];
          let hasInk = 0;
          for (let x = xStart; x < w; x += 1) {
            const idx = rowOff + x * 4;
            if (0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2] < INK_THRESHOLD) {
              hasInk = 1;
              break;
            }
          }
          ink[y] = hasInk;
        }

        const bands = [];
        for (let i = 0; i < h; ) {
          if (ink[i]) {
            let j = i;
            while (j < h && ink[j]) j += 1;
            bands.push([i / S, j / S]);
            i = j;
          } else i += 1;
        }

        const bx = [];
        for (const [y0, y1] of bands) {
          const med = medianOfSlice(colGray, Math.floor(y0 * S), Math.floor(y1 * S) + 1);
          if (med > 228 && med < 250) bx.push([y0, y1]);
        }

        const imgBoxes = await getPageImageBoxes(page, baseVp.height || PH);
        pages.push(bands);
        boxed.push(bx);
        imgs.push(imgBoxes);
      }
    } finally {
      await doc.destroy();
    }
    res.push({ file: f, pages, boxed, imgs });
  }
  return res;
}


function deduplicateIdenticalStreams(pdfDoc) {
  try {
    const pageContentRefs = new Set();
    for (const pg of pdfDoc.getPages()) {
      const cRef = pg?.node?.get?.(PDFName.of("Contents"));
      if (cRef) pageContentRefs.add(cRef);
    }

    const indirectObjects = pdfDoc.context.enumerateIndirectObjects();
    const buckets = new Map();
    const remap = new Map();

    for (const [ref, obj] of indirectObjects) {
      if (pageContentRefs.has(ref)) continue;
      const bytes = obj?.contents;
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 512) continue;

      const dict = obj?.dict;
      const subtype = dict?.get?.(PDFName.of("Subtype"));
      const type = dict?.get?.(PDFName.of("Type"));
      const subtypeStr = subtype ? String(subtype) : "";
      const typeStr = type ? String(type) : "";

      // Nunca fusionar Form XObjects compuestos ni ObjectStreams/XRef
      if (subtypeStr === "/Form" || typeStr === "/ObjStm" || typeStr === "/XRef" || typeStr === "/Page") {
        continue;
      }

      // Deduplicar imágenes (/Image), binarios TrueType/OpenType (/Length1 o /FontFile*) y tablas ToUnicode/ICC repetidas por embedPage()
      const isImage = subtypeStr === "/Image";
      const isFontStream =
        Boolean(dict?.has?.(PDFName.of("Length1"))) ||
        subtypeStr === "/CIDFontType0C" ||
        subtypeStr === "/Type1C" ||
        subtypeStr === "/OpenType";
      const isAuxDataStream = !subtypeStr && !typeStr;
      if (!isImage && !isFontStream && !isAuxDataStream) continue;

      const len = bytes.byteLength;
      const mid = len >> 1;
      const q1 = len >> 2;
      const q3 = mid + q1;
      const fp = `${subtypeStr}:${len}:${bytes[0]},${bytes[q1]},${bytes[mid]},${bytes[q3]},${bytes[len - 1]}`;

      let list = buckets.get(fp);
      if (!list) {
        list = [];
        buckets.set(fp, list);
      }

      let matchedRef = null;
      for (const cand of list) {
        if (cand.bytes.byteLength !== len) continue;
        let equal = true;
        for (let i = 0; i < len; i += 1) {
          if (cand.bytes[i] !== bytes[i]) {
            equal = false;
            break;
          }
        }
        if (equal) {
          matchedRef = cand.ref;
          break;
        }
      }

      if (matchedRef) {
        remap.set(ref, matchedRef);
      } else {
        list.push({ ref, bytes });
      }
    }

    if (remap.size === 0) return;

    const replaceRefsInValue = (val, visited) => {
      if (!val || typeof val !== "object") return val;
      if (remap.has(val)) return remap.get(val);
      if (visited.has(val)) return val;

      // PDFDict tiene val.dict instanceof Map
      if (val.dict instanceof Map) {
        visited.add(val);
        for (const [k, v] of val.dict.entries()) {
          if (remap.has(v)) {
            val.dict.set(k, remap.get(v));
          } else if (v && typeof v === "object") {
            replaceRefsInValue(v, visited);
          }
        }
        return val;
      }

      // PDFRawStream / PDFFlateStream (como los Form XObjects /X0_0) tienen val.dict como instancia de PDFDict
      if (val.dict && typeof val.dict === "object") {
        visited.add(val);
        replaceRefsInValue(val.dict, visited);
      }

      if (Array.isArray(val.array)) {
        visited.add(val);
        for (let i = 0; i < val.array.length; i += 1) {
          const v = val.array[i];
          if (remap.has(v)) {
            val.array[i] = remap.get(v);
          } else if (v && typeof v === "object") {
            replaceRefsInValue(v, visited);
          }
        }
      }
      return val;
    };

    const visited = new Set();
    replaceRefsInValue(pdfDoc.catalog, visited);
    for (const [ref, obj] of indirectObjects) {
      if (remap.has(ref)) continue;
      replaceRefsInValue(obj, visited);
    }

    for (const dupRef of remap.keys()) {
      pdfDoc.context.delete(dupRef);
    }
  } catch {
    // conservar intacto si cambia representación interna
  }
}

function attachOutlines(pdfDoc, entries) {
  if (!entries.length) return;
  const pages = pdfDoc.getPages();
  if (!pages.length) return;

  const outlinesRef = pdfDoc.context.nextRef();
  const itemRefs = entries.map(() => pdfDoc.context.nextRef());

  entries.forEach((ent, i) => {
    const safeIdx = Math.max(0, Math.min(pages.length - 1, ent.pageIndex));
    const dest = pdfDoc.context.obj([pages[safeIdx].ref, PDFName.of("XYZ"), null, null, null]);
    const dict = pdfDoc.context.obj({
      Title: PDFHexString.fromText(ent.title),
      Parent: outlinesRef,
      Dest: dest,
    });
    if (i > 0) dict.set(PDFName.of("Prev"), itemRefs[i - 1]);
    if (i < entries.length - 1) dict.set(PDFName.of("Next"), itemRefs[i + 1]);
    pdfDoc.context.assign(itemRefs[i], dict);
  });

  pdfDoc.context.assign(
    outlinesRef,
    pdfDoc.context.obj({
      Type: PDFName.of("Outlines"),
      First: itemRefs[0],
      Last: itemRefs[itemRefs.length - 1],
      Count: PDFNumber.of(itemRefs.length),
    }),
  );
  pdfDoc.catalog.set(PDFName.of("Outlines"), outlinesRef);
}

async function layoutAndWrite(analyzedData, gameTitle, pagenum = true, pageStart = 1) {
  const bot = PH - (pagenum ? 34.0 : 24.0);
  for (const d of analyzedData) {
    d.mergedPages = d.pages.map((b, idx) => mergeImgBands(b, d.imgs[idx]));
  }

  const items = [];
  for (let si = 0; si < analyzedData.length; si += 1) {
    const s = analyzedData[si];
    for (let pi = 0; pi < s.mergedPages.length; pi += 1) {
      const bands = [...s.mergedPages[pi]];
      if (!bands.length) continue;
      const dropHeader = si > 0 && pi === 0 && bands.length > 1;
      const hdr = dropHeader ? bands.shift() : null;
      const n = bands.length;
      for (let bi = 0; bi < n; bi += 1) {
        const [y0, y1] = bands[bi];
        const up = bi === 0
          ? (dropHeader && hdr ? Math.max(0.5, (y0 - hdr[1]) / 2) : Math.min(3.0, y0))
          : Math.min(CAP, (y0 - bands[bi - 1][1]) / 2);
        const dn = bi === n - 1 ? Math.min(3.0, PH - y1) : Math.min(CAP, (bands[bi + 1][0] - y1) / 2);
        const mid = (y0 + y1) / 2;
        const bx = s.boxed[pi].some(([c0, c1]) => Math.abs(mid - (c0 + c1) / 2) < 0.6);
        items.push({
          si,
          pi,
          y0: y0 - up,
          y1: y1 + dn,
          h: y1 - y0,
          boxed: bx,
          heading: pi === 0 && bi === 0,
          sectStart: pi === 0 && bi === 0,
          img: y1 - y0 > IMG_H,
        });
      }
    }
  }

  if (!items.length) throw new Error("No se encontraron bandas de contenido para maquetar.");
  items[0].heading = true;
  if (items.length > 1) items[1].heading = true;

  const units = [];
  for (let k = 0; k < items.length; k += 1) {
    const it = items[k];
    let attach = false;
    if (k > 0 && units.length) {
      const prev = items[k - 1];
      const same = prev.si === it.si;
      if (same && prev.heading) attach = true;
      else if (same && it.boxed && prev.boxed && prev.h < 16 && (k < 2 || !items[k - 2].boxed || items[k - 2].si !== it.si)) attach = true;
      else if (same && prev.img && !it.img && it.h < 22) attach = true;
    }
    if (attach) units[units.length - 1].push(it);
    else units.push([it]);
  }

  const outPages = [];
  let cur = [], y = TOP;
  const flushPage = () => { outPages.push(cur); cur = []; y = TOP; };

  for (const u of units) {
    let extra = u[0].sectStart && u[0].si > 0 && cur.length > 0 ? SECTION_GAP : 0;
    const uh = u.reduce((acc, i) => acc + (i.y1 - i.y0), 0);
    if (cur.length > 0 && y + extra + uh > bot && uh <= bot - TOP) {
      flushPage();
      extra = 0;
    }
    if (!cur.length) extra = 0;
    y += extra;
    for (const it of u) {
      const hh = it.y1 - it.y0;
      if (y + hh > bot && cur.length > 0) flushPage();
      cur.push({ it, ty: y });
      y += hh;
    }
  }
  if (cur.length) outPages.push(cur);

  const outDoc = await PDFDocument.create();
  const helvetica = await outDoc.embedFont(StandardFonts.Helvetica);
  const xobjs = new Map(), sectPage = new Map(), boxedPagesSet = new Set();

  const neededPagesBySec = new Map();
  for (const pgItems of outPages) {
    for (const { it } of pgItems) {
      if (!neededPagesBySec.has(it.si)) neededPagesBySec.set(it.si, new Set());
      neededPagesBySec.get(it.si).add(it.pi);
    }
  }
  for (const [si, piSet] of neededPagesBySec.entries()) {
    const srcDoc = await PDFDocument.load(analyzedData[si].file.bytes);
    const srcPages = srcDoc.getPages();
    for (const pi of piSet) {
      if (srcPages[pi]) {
        xobjs.set(`${si}_${pi}`, await outDoc.embedPage(srcPages[pi]));
      }
    }
  }

  async function getXObj(si, pi) {
    return xobjs.get(`${si}_${pi}`);
  }

  for (let pn = 0; pn < outPages.length; pn += 1) {
    const page = outDoc.addPage([PW, PH]);
    const ops = [];
    const xObjDict = outDoc.context.obj({});
    for (const { it, ty } of outPages[pn]) {
      const nm = `X${it.si}_${it.pi}`;
      const emb = await getXObj(it.si, it.pi);
      xObjDict.set(PDFName.of(nm), emb.ref);
      const ys0 = PH - it.y1;
      const hh = it.y1 - it.y0;
      const dy = PH - ty - hh - ys0;
      ops.push(`q 1 0 0 1 0 ${dy.toFixed(3)} cm 0 ${ys0.toFixed(3)} ${PW.toFixed(3)} ${hh.toFixed(3)} re W n /${nm} Do Q`);
      if (it.sectStart && !sectPage.has(it.si)) sectPage.set(it.si, pn);
      if (it.boxed) boxedPagesSet.add(pn);
    }
    if (pagenum) {
      const t = String(pn + pageStart);
      ops.push(`BT /F1 8 Tf 0.4 g ${(PW / 2 - 3 * t.length).toFixed(2)} 16 Td (${t}) Tj ET`);
    }
    page.node.set(PDFName.of("Resources"), outDoc.context.obj({ XObject: xObjDict, Font: outDoc.context.obj({ F1: helvetica.ref }) }));
    page.node.set(PDFName.of("Contents"), outDoc.context.register(outDoc.context.flateStream(ops.join("\n"))));
  }

  const outlineEntries = analyzedData.map((s, si) => ({
    title: s.file.filename.replace(/\.pdf$/i, "").replace(/^\d+\s*-\s*/, ""),
    pageIndex: sectPage.get(si) ?? 0,
  }));
  attachOutlines(outDoc, outlineEntries);
  outDoc.setTitle(`Guía ${gameTitle || "Completa"}`);
  deduplicateIdenticalStreams(outDoc);

  const mergedBytes = await outDoc.save({ useObjectStreams: true });
  return {
    mergedBytes,
    pageCount: outPages.length,
    outlineEntries,
    sectionPages: Array.from(sectPage.values()),
    boxedPages: Array.from(boxedPagesSet),
  };
}

async function verifyAndInspect(sourceFiles, mergedBytes, sectionPages, boxedPages) {
  const srcCounter = new Map();
  for (const f of sourceFiles) {
    const text = f._text ?? (await extractPdfTextAndPageCount(f.bytes)).text;
    for (const [w, c] of extractWordsCounter(text).entries()) {
      srcCounter.set(w, (srcCounter.get(w) || 0) + c);
    }
  }

  const doc = await pdfjs.getDocument({ data: mergedBytes.slice(0) }).promise;
  const gotCounter = new Map();
  const fillRatios = [];
  const previewImages = [];

  const samplePages = new Set([1, doc.numPages]);
  const secTransition = sectionPages.find((p) => p > 0);
  if (secTransition !== undefined) samplePages.add(secTransition + 1);
  const boxPage = boxedPages.find((p) => p > 0 && p + 1 !== secTransition + 1);
  if (boxPage !== undefined) samplePages.add(boxPage + 1);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  try {
    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      for (const [w, c] of extractWordsCounter(tc.items.map((i) => i.str || "").join(" ")).entries()) {
        gotCounter.set(w, (gotCounter.get(w) || 0) + c);
      }

      const isSample = samplePages.has(p) && previewImages.length < 4;
      const scale = isSample ? 1 : 30 / 72;
      const vp = page.getViewport({ scale });
      const w = Math.max(1, Math.round(vp.width));
      const h = Math.max(20, Math.round(vp.height));
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;

      const footerCut = Math.max(1, h - Math.round(14 * (scale / (30 / 72))));
      const rgba = ctx.getImageData(0, 0, w, footerCut).data;
      let maxInkRow = 0;
      for (let y = footerCut - 1; y >= 0; y -= 1) {
        const rowOff = y * w * 4;
        let rowHasInk = false;
        for (let x = 0; x < w; x += 1) {
          const idx = rowOff + x * 4;
          if (0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2] < INK_THRESHOLD) {
            rowHasInk = true;
            break;
          }
        }
        if (rowHasInk) {
          maxInkRow = y;
          break;
        }
      }
      fillRatios.push(maxInkRow > 0 ? maxInkRow / footerCut : 0);

      if (isSample) {
        let label = `Pág. ${p}`;
        if (p === 1) label = "Pág. 1 (Inicio)";
        else if (p === doc.numPages) label = `Pág. ${p} (Última)`;
        else if (secTransition !== undefined && p === secTransition + 1) label = `Pág. ${p} (Cambio apartado)`;
        else label = `Pág. ${p} (Recuadros)`;
        previewImages.push({ page: p, label, dataUrl: canvas.toDataURL("image/jpeg", 0.8) });
      }
    }
  } finally {
    await doc.destroy();
  }

  let missingWords = 0;
  for (const [w, srcCount] of srcCounter.entries()) {
    const gotCount = gotCounter.get(w) || 0;
    if (gotCount < srcCount) missingWords += srcCount - gotCount;
  }

  const avgFill = fillRatios.length ? fillRatios.reduce((a, b) => a + b, 0) / fillRatios.length : 0;
  return { missingWords, avgFill, previewImages };
}

async function splitPdfIfNeeded(mergedBytes, outlineEntries, baseTitle, maxMb = DEFAULT_SPLIT_MB) {
  const cleanBase = safeFilename(baseTitle || "Guia");
  const sizeMb = mergedBytes.byteLength / 1e6;
  const fullDoc = await PDFDocument.load(mergedBytes);
  const N = fullDoc.getPageCount();
  const partsCount = Math.floor(sizeMb / maxMb) + 1;

  if (partsCount <= 1 || N < 4) {
    return [{ filename: `${cleanBase}.pdf`, bytes: mergedBytes, pageStart: 1, pageEnd: N, sizeMb: Number(sizeMb.toFixed(2)) }];
  }

  const per = N / partsCount;
  const cuts = [0];
  for (let i = 1; i < partsCount; i += 1) {
    let evenCut = Math.round((per * i) / 2) * 2;
    evenCut = Math.max(cuts[cuts.length - 1] + 2, Math.min(N - 1, evenCut));
    if (evenCut < N) cuts.push(evenCut);
  }
  cuts.push(N);

  const outputs = [];
  for (let k = 0; k < cuts.length - 1; k += 1) {
    const a = cuts[k], b = cuts[k + 1];
    const partDoc = await PDFDocument.create();
    const copied = await partDoc.copyPages(fullDoc, Array.from({ length: b - a }, (_, idx) => a + idx));
    copied.forEach((cp) => partDoc.addPage(cp));

    const partOutlines = [];
    const prev = outlineEntries.filter((e) => e.pageIndex < a);
    if (prev.length > 0 && !outlineEntries.some((e) => e.pageIndex === a)) {
      partOutlines.push({ title: `${prev[prev.length - 1].title} (continuación)`, pageIndex: 0 });
    }
    for (const ent of outlineEntries) {
      if (ent.pageIndex >= a && ent.pageIndex < b) {
        partOutlines.push({ title: ent.title, pageIndex: ent.pageIndex - a });
      }
    }
    attachOutlines(partDoc, partOutlines);
    partDoc.setTitle(`Guía ${cleanBase} — Parte ${k + 1}`);
    const partBytes = await partDoc.save({ useObjectStreams: true });
    outputs.push({
      filename: `${cleanBase}_Parte_${k + 1}.pdf`,
      bytes: partBytes,
      pageStart: a + 1,
      pageEnd: b,
      sizeMb: Number((partBytes.byteLength / 1e6).toFixed(2)),
    });
  }
  return outputs;
}

export async function executeGuideMerge(validatedFiles, gameTitle, { skipProblems = false, problemSet = new Set(), splitMb = DEFAULT_SPLIT_MB, onProgress } = {}) {
  const workingFiles = skipProblems && problemSet.size > 0
    ? validatedFiles.filter((f) => !problemSet.has(f.filename))
    : validatedFiles;
  if (!workingFiles.length) throw new Error("No quedan apartados válidos para unir.");

  const originalPages = workingFiles.reduce((acc, f) => acc + (f._numPages || 0), 0);
  const analyzed = await analyzePdfs(workingFiles, onProgress);

  onProgress?.({ phase: "layout", current: "Maquetando PDF continuo vectorial y marcadores…", done: workingFiles.length, total: workingFiles.length });
  const { mergedBytes, pageCount, outlineEntries, sectionPages, boxedPages } = await layoutAndWrite(analyzed, gameTitle, true, 1);

  onProgress?.({ phase: "verifying", current: "Verificando palabras y relleno de páginas…", done: workingFiles.length, total: workingFiles.length });
  const verification = await verifyAndInspect(workingFiles, mergedBytes, sectionPages, boxedPages);
  const cleanBase = safeFilename(gameTitle || "Guia");
  const sizeMb = Number((mergedBytes.byteLength / (1024 * 1024)).toFixed(2));

  // SIEMPRE un único archivo PDF continuo (nunca se divide el PDF en varios PDFs)
  return {
    filename: `${cleanBase}.pdf`,
    mergedBytes,
    sizeMb,
    originalPages,
    finalPages: pageCount,
    sectionCount: workingFiles.length,
    missingWords: verification.missingWords,
    avgFill: verification.avgFill,
    previewImages: verification.previewImages,
  };
}
