import { useEffect, useRef, useState } from "react";
import { Bookmark, BookmarkPlus, BookOpen, Download, ExternalLink, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { apiErrorMessage, fetchPdfBlob, getGameProgress, saveGameProgress, triggerDownload } from "../lib/api";
import { scheduleAutoCloudSync } from "../lib/cloudSync";
import { notifyAppEvent } from "../lib/appLogger";
import { cn } from "../lib/utils";

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

function isActiveBookmarkEntry(bm) {
  if (!bm || bm.cleared) return false;
  if (bm.manual) return true;
  return (Number(bm.page) || 1) > 1 || (Number(bm.ratio) || 0) >= 0.05;
}

/**
 * Agrupa los fragmentos de texto de una página de pdf.js en líneas visuales ordenadas de arriba abajo (1..N)
 * con su coordenada vertical relativa `yRatio` (0 = borde superior, 1 = borde inferior).
 */
async function extractPageVisualLines(page, baseViewport) {
  try {
    const textContent = await page.getTextContent();
    const pageH = baseViewport.height || 842;
    const rawItems = [];

    for (const it of textContent?.items || []) {
      const str = String(it?.str || "").trim();
      if (!str) continue;
      const pdfY = Array.isArray(it.transform) ? Number(it.transform[5]) : null;
      const pdfX = Array.isArray(it.transform) ? Number(it.transform[4]) : 0;
      if (pdfY === null || Number.isNaN(pdfY)) continue;
      const yRatio = Math.max(0.005, Math.min(0.995, 1 - pdfY / pageH));
      rawItems.push({ str, x: pdfX, yRatio });
    }

    if (!rawItems.length) return [];
    rawItems.sort((a, b) => a.yRatio - b.yRatio || a.x - b.x);

    const grouped = [];
    for (const item of rawItems) {
      const last = grouped[grouped.length - 1];
      if (last && Math.abs(item.yRatio - last.yRatio) <= 0.0095) {
        last.parts.push(item);
      } else {
        grouped.push({ yRatio: item.yRatio, parts: [item] });
      }
    }

    return grouped.map((g, idx) => {
      g.parts.sort((a, b) => a.x - b.x);
      const text = g.parts.map((p) => p.str).join(" ").replace(/\s+/g, " ").trim();
      return {
        lineNumber: idx + 1,
        yRatio: Number(g.yRatio.toFixed(4)),
        text,
      };
    });
  } catch {
    return [];
  }
}

export default function PdfViewer({
  item,
  gameTitle,
  gameUrl = "",
  initialBookmark = null,
  onReadingPositionSaved = null,
  onClose,
}) {
  const scrollBoxRef = useRef(null);
  const canvasBoxRef = useRef(null);
  const pageWrappersRef = useRef([]);
  const pageTextLinesRef = useRef([]);
  const totalPagesRef = useRef(0);
  const latestPosRef = useRef(null);
  const manualMarkRef = useRef(null);
  const pickingModeRef = useRef(false);
  const onSavedCbRef = useRef(onReadingPositionSaved);
  const saveTimerRef = useRef(null);
  const readyForTrackingRef = useRef(false);

  const [blobUrl, setBlobUrl] = useState(null);
  const [error, setError] = useState(null);
  const [rendering, setRendering] = useState(true);
  const [renderedCount, setRenderedCount] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [pickingPoint, setPickingPoint] = useState(false);
  const [manualMark, setManualMark] = useState(null);
  const [hasAutoBookmark, setHasAutoBookmark] = useState(false);
  const [pageInfo, setPageInfo] = useState({ current: 1, total: 0, restoredLabel: null });

  useEffect(() => {
    onSavedCbRef.current = onReadingPositionSaved;
  }, [onReadingPositionSaved]);

  useEffect(() => {
    pickingModeRef.current = pickingPoint;
    const wrappers = pageWrappersRef.current;
    for (const w of wrappers) {
      if (w) {
        w.style.cursor = pickingPoint ? "crosshair" : "default";
      }
    }
  }, [pickingPoint, renderedCount]);

  const flushReadingPosition = async (patchObj, syncCloud = false) => {
    if (!gameUrl || !item?.url || !patchObj) return;
    const safeTotal = Math.max(1, Number(patchObj.totalPages) || totalPagesRef.current || 1);
    const fullPatch = {
      sectionUrl: item.url,
      page: Math.max(1, Number(patchObj.page) || 1),
      totalPages: safeTotal,
      ratio: Math.max(0, Math.min(1, Number(patchObj.ratio) || 0)),
      cleared: Boolean(patchObj.cleared),
      manual: Boolean(patchObj.manual && !patchObj.cleared),
      pageYRatio: patchObj.manual && !patchObj.cleared ? patchObj.pageYRatio : null,
      lineNumber: patchObj.manual && !patchObj.cleared ? patchObj.lineNumber : null,
      totalPageLines: patchObj.manual && !patchObj.cleared ? patchObj.totalPageLines : null,
      linePreview: patchObj.manual && !patchObj.cleared ? patchObj.linePreview || "" : "",
      forceOverwriteManual: Boolean(patchObj.forceOverwriteManual),
    };

    try {
      await saveGameProgress(gameUrl, {
        readingPositionPatch: fullPatch,
      });
      onSavedCbRef.current?.(item.url, {
        ...fullPatch,
        ts: Date.now(),
      });
      if (syncCloud) scheduleAutoCloudSync();
    } catch {
      // ignore
    }
  };

  const computeCurrentPositionFromScroll = () => {
    const scroller = scrollBoxRef.current;
    const pages = pageWrappersRef.current;
    const total = totalPagesRef.current || pages.length;
    if (!scroller || !pages.length || !total) return null;

    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, scroller.scrollTop / maxScroll)) : 0;
    const probeY = scroller.scrollTop + Math.min(140, scroller.clientHeight * 0.28);

    let currentPage = 1;
    for (let i = 0; i < pages.length; i += 1) {
      const el = pages[i];
      if (!el) continue;
      if (el.offsetTop <= probeY) {
        currentPage = i + 1;
      } else {
        break;
      }
    }

    const isBackAtStart = currentPage <= 1 && ratio < 0.04;
    return {
      page: currentPage,
      totalPages: total,
      ratio: Number(ratio.toFixed(4)),
      cleared: isBackAtStart,
      manual: false,
    };
  };

  const handleClearCurrentBookmark = async (silent = false) => {
    clearTimeout(saveTimerRef.current);
    manualMarkRef.current = null;
    latestPosRef.current = null;
    setManualMark(null);
    setHasAutoBookmark(false);
    setPickingPoint(false);
    setPageInfo((prev) => ({ ...prev, restoredLabel: null }));

    const clearPatch = {
      page: 1,
      totalPages: totalPagesRef.current || pageInfo.total || 1,
      ratio: 0,
      cleared: true,
      manual: false,
      forceOverwriteManual: true,
    };
    await flushReadingPosition(clearPatch, true);
    if (!silent) {
      notifyAppEvent("Punto de lectura y continuación eliminados.", "info");
    }
  };

  const placeManualExactBookmarkOnPage = async (pageNumber, clientY, wrapperEl) => {
    if (!wrapperEl) return;
    const rect = wrapperEl.getBoundingClientRect();
    if (!rect.height) return;

    const rawYRatio = Math.max(0.01, Math.min(0.99, (clientY - rect.top) / rect.height));
    const lines = pageTextLinesRef.current[pageNumber - 1] || [];

    let nearestLine = null;
    let bestDist = Infinity;
    for (const ln of lines) {
      const dist = Math.abs(ln.yRatio - rawYRatio);
      if (dist < bestDist && dist <= 0.032) {
        bestDist = dist;
        nearestLine = ln;
      }
    }

    const scroller = scrollBoxRef.current;
    const maxScroll = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
    const overallRatio =
      scroller && maxScroll > 0 ? Number(Math.max(0, Math.min(1, scroller.scrollTop / maxScroll)).toFixed(4)) : 0;

    const exactYRatio = nearestLine ? nearestLine.yRatio : Number(rawYRatio.toFixed(4));
    const nextManual = {
      page: pageNumber,
      totalPages: totalPagesRef.current || pageInfo.total || 1,
      ratio: overallRatio,
      cleared: false,
      manual: true,
      pageYRatio: exactYRatio,
      lineNumber: nearestLine ? nearestLine.lineNumber : null,
      totalPageLines: lines.length || null,
      linePreview: nearestLine ? nearestLine.text.slice(0, 60) : "",
      forceOverwriteManual: true,
    };

    clearTimeout(saveTimerRef.current);
    manualMarkRef.current = nextManual;
    latestPosRef.current = null;
    setManualMark(nextManual);
    setHasAutoBookmark(true);
    setPickingPoint(false);

    await flushReadingPosition(nextManual, true);
    notifyAppEvent(
      nearestLine
        ? `Punto exacto guardado: Pág. ${pageNumber} · Línea ${nearestLine.lineNumber}.`
        : `Punto exacto guardado en Pág. ${pageNumber}.`,
      "ok",
    );
  };

  // Pintar o retirar la banda visual del punto exacto sobre el lienzo de la página marcada
  useEffect(() => {
    const wrappers = pageWrappersRef.current;
    for (const w of wrappers) {
      if (!w) continue;
      const oldOverlay = w.querySelector("[data-exact-bookmark-overlay='1']");
      if (oldOverlay) oldOverlay.remove();
    }

    if (!manualMark || manualMark.cleared || !manualMark.manual) return;
    const targetWrapper = wrappers[(manualMark.page || 1) - 1];
    if (!targetWrapper) return;

    const yPct = Math.max(1, Math.min(98.5, (Number(manualMark.pageYRatio) || 0.1) * 100));
    const overlay = document.createElement("div");
    overlay.setAttribute("data-exact-bookmark-overlay", "1");
    overlay.setAttribute("data-testid", "pdf-exact-bookmark-overlay");
    overlay.style.position = "absolute";
    overlay.style.left = "0";
    overlay.style.right = "0";
    overlay.style.top = `${yPct}%`;
    overlay.style.transform = "translateY(-50%)";
    overlay.style.pointerEvents = "none";
    overlay.style.zIndex = "20";

    const highlightBand = document.createElement("div");
    highlightBand.style.height = "20px";
    highlightBand.style.width = "100%";
    highlightBand.style.background = "rgba(245, 158, 11, 0.17)";
    highlightBand.style.borderTop = "2px solid #f59e0b";
    highlightBand.style.boxShadow = "0 0 10px rgba(245, 158, 11, 0.45)";
    overlay.appendChild(highlightBand);

    const badge = document.createElement("div");
    badge.style.position = "absolute";
    badge.style.right = "6px";
    badge.style.top = "-22px";
    badge.style.pointerEvents = "auto";
    badge.style.display = "inline-flex";
    badge.style.alignItems = "center";
    badge.style.gap = "6px";
    badge.style.background = "#090e1a";
    badge.style.color = "#fde68a";
    badge.style.border = "1px solid rgba(245, 158, 11, 0.7)";
    badge.style.borderRadius = "9999px";
    badge.style.padding = "2px 8px";
    badge.style.fontSize = "10px";
    badge.style.fontWeight = "700";
    badge.style.boxShadow = "0 4px 14px rgba(0, 0, 0, 0.65)";

    const lbl = document.createElement("span");
    lbl.textContent = manualMark.lineNumber
      ? `Aquí te quedaste · Pág. ${manualMark.page} · Línea ${manualMark.lineNumber}`
      : `Aquí te quedaste · Pág. ${manualMark.page}`;
    badge.appendChild(lbl);

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.textContent = "×";
    clearBtn.title = "Quitar marca exacta";
    clearBtn.style.cursor = "pointer";
    clearBtn.style.color = "#fda4af";
    clearBtn.style.fontSize = "13px";
    clearBtn.style.lineHeight = "1";
    clearBtn.style.fontWeight = "900";
    clearBtn.style.padding = "0 2px";
    clearBtn.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      handleClearCurrentBookmark(false);
    };
    badge.appendChild(clearBtn);

    overlay.appendChild(badge);
    targetWrapper.appendChild(overlay);
  }, [manualMark, renderedCount]);

  const handleScroll = () => {
    const pos = computeCurrentPositionFromScroll();
    if (!pos) return;

    setPageInfo((prev) =>
      prev.current === pos.page && prev.total === pos.totalPages
        ? prev
        : { ...prev, current: pos.page, total: pos.totalPages },
    );

    if (!readyForTrackingRef.current) return;

    // Si hay un punto exacto manual activo, permitir hacer scroll libremente para consultar más adelante o atrás SIN pisar la marca exacta
    if (manualMarkRef.current && !manualMarkRef.current.cleared && manualMarkRef.current.manual) {
      return;
    }

    latestPosRef.current = pos;
    setHasAutoBookmark(!pos.cleared);

    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      flushReadingPosition(pos, false);
    }, 380);
  };

  const handleCloseViewer = () => {
    clearTimeout(saveTimerRef.current);
    if (
      readyForTrackingRef.current &&
      latestPosRef.current &&
      !(manualMarkRef.current && !manualMarkRef.current.cleared && manualMarkRef.current.manual)
    ) {
      flushReadingPosition(latestPosRef.current, true);
    }
    onClose();
  };

  useEffect(() => {
    if (!item) return undefined;
    let cancelled = false;
    let url = null;
    let task = null;
    let unlockTimer = null;

    readyForTrackingRef.current = false;
    pageWrappersRef.current = [];
    pageTextLinesRef.current = [];
    totalPagesRef.current = 0;
    latestPosRef.current = null;
    manualMarkRef.current = null;
    setBlobUrl(null);
    setError(null);
    setRendering(true);
    setRenderedCount(0);
    setPickingPoint(false);
    setManualMark(null);
    setHasAutoBookmark(false);
    setPageInfo({ current: 1, total: 0, restoredLabel: null });

    (async () => {
      try {
        const [blob, storedProg] = await Promise.all([
          fetchPdfBlob(item.url, item.filename, true, gameTitle, gameUrl),
          gameUrl ? getGameProgress(gameUrl).catch(() => null) : Promise.resolve(null),
        ]);
        if (cancelled) return;

        // Priorizar siempre el estado más reciente en IndexedDB frente al snapshot inicial
        const dbPos = storedProg?.readingPositions?.[item.url];
        const candidateBm = dbPos !== undefined ? dbPos : initialBookmark;
        const activeSaved = isActiveBookmarkEntry(candidateBm) ? candidateBm : null;

        if (activeSaved?.manual) {
          manualMarkRef.current = activeSaved;
          setManualMark(activeSaved);
          setHasAutoBookmark(true);
        } else if (activeSaved) {
          setHasAutoBookmark(true);
        }

        url = URL.createObjectURL(blob);
        setBlobUrl(url);
        task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
        const doc = await task.promise;
        const box = canvasBoxRef.current;
        const scroller = scrollBoxRef.current;
        if (!box || !scroller || cancelled) return;

        box.innerHTML = "";
        const total = doc.numPages;
        totalPagesRef.current = total;

        const targetRestorePage =
          activeSaved && activeSaved.page >= 1 && activeSaved.page <= total
            ? activeSaved.page
            : null;

        const restoredLabel = activeSaved
          ? activeSaved.manual
            ? activeSaved.lineNumber
              ? `Marca exacta: pág. ${targetRestorePage} · línea ${activeSaved.lineNumber}`
              : `Marca exacta: pág. ${targetRestorePage}`
            : targetRestorePage > 1
              ? `Retomado en pág. ${targetRestorePage}`
              : null
          : null;

        setPageInfo({
          current: targetRestorePage || 1,
          total,
          restoredLabel,
        });

        const width = Math.max(280, Math.min((scroller.clientWidth || 760) - 32, 820));
        let scrolledToBookmark = false;

        const scrollScrollerToSavedSpot = (targetWrapper) => {
          if (!scrollBoxRef.current || !targetWrapper) return;
          if (activeSaved?.manual && activeSaved.pageYRatio !== null && activeSaved.pageYRatio !== undefined) {
            const exactOffset =
              targetWrapper.offsetTop +
              targetWrapper.offsetHeight * Number(activeSaved.pageYRatio) -
              Math.min(180, scrollBoxRef.current.clientHeight * 0.28);
            scrollBoxRef.current.scrollTop = Math.max(0, Math.round(exactOffset));
          } else if (targetRestorePage && targetRestorePage > 1) {
            scrollBoxRef.current.scrollTop = Math.max(0, targetWrapper.offsetTop - 12);
          } else if (activeSaved && (activeSaved.ratio || 0) >= 0.05 && total === 1) {
            const maxS = Math.max(0, scrollBoxRef.current.scrollHeight - scrollBoxRef.current.clientHeight);
            scrollBoxRef.current.scrollTop = Math.round(maxS * activeSaved.ratio);
          }
        };

        for (let n = 1; n <= total; n += 1) {
          if (cancelled) return;
          const page = await doc.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const scale = width / base.width;
          const ratio = window.devicePixelRatio || 1;
          const viewport = page.getViewport({ scale: scale * ratio });

          const cssW = viewport.width / ratio;
          const cssH = viewport.height / ratio;

          const wrapper = document.createElement("div");
          wrapper.dataset.pageNumber = String(n);
          wrapper.style.width = `${cssW}px`;
          wrapper.style.height = `${cssH}px`;
          wrapper.style.cursor = pickingModeRef.current ? "crosshair" : "default";
          wrapper.className = "relative mx-auto mb-4 bg-white shadow-lg select-none";

          const canvas = document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.width = `${cssW}px`;
          canvas.style.height = `${cssH}px`;
          canvas.className = "block";
          wrapper.appendChild(canvas);

          wrapper.addEventListener("click", (ev) => {
            if (!pickingModeRef.current) return;
            ev.preventDefault();
            ev.stopPropagation();
            placeManualExactBookmarkOnPage(n, ev.clientY, wrapper);
          });

          wrapper.addEventListener("dblclick", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            placeManualExactBookmarkOnPage(n, ev.clientY, wrapper);
          });

          box.appendChild(wrapper);
          pageWrappersRef.current[n - 1] = wrapper;

          await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
          extractPageVisualLines(page, base).then((lines) => {
            if (!cancelled) pageTextLinesRef.current[n - 1] = lines;
          });

          if (!cancelled) setRenderedCount(n);

          if (n === 1 && !targetRestorePage) {
            setRendering(false);
          }

          if (targetRestorePage && n === targetRestorePage && !scrolledToBookmark) {
            scrolledToBookmark = true;
            setRendering(false);
            requestAnimationFrame(() => {
              if (!cancelled) scrollScrollerToSavedSpot(wrapper);
            });
          }
        }

        if (!cancelled && scroller) {
          if (targetRestorePage && pageWrappersRef.current[targetRestorePage - 1]) {
            scrollScrollerToSavedSpot(pageWrappersRef.current[targetRestorePage - 1]);
          }
          setRendering(false);
          // Habilitar seguimiento de scroll tras estabilizarse la posición restaurada para no pisarla durante la carga
          unlockTimer = setTimeout(() => {
            if (!cancelled) readyForTrackingRef.current = true;
          }, 150);
        }
      } catch (err) {
        if (!cancelled) {
          setError(apiErrorMessage(err));
          setRendering(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(unlockTimer);
      clearTimeout(saveTimerRef.current);
      if (
        readyForTrackingRef.current &&
        latestPosRef.current &&
        !(manualMarkRef.current && !manualMarkRef.current.cleared && manualMarkRef.current.manual)
      ) {
        flushReadingPosition(latestPosRef.current, true);
      }
      if (task && typeof task.destroy === "function") task.destroy().catch(() => {});
      if (url) URL.revokeObjectURL(url);
    };
  }, [item?.url, gameTitle, gameUrl, attempt]);

  const showClearBtn = Boolean((manualMark && !manualMark.cleared) || hasAutoBookmark);

  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && handleCloseViewer()}>
      <DialogContent className="max-w-4xl flex flex-col" data-testid="pdf-viewer-modal">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-cyan-500/15 px-4 py-3 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate font-heading text-base font-bold text-cyan-300">
              {item?.filename}
            </DialogTitle>
            {pageInfo.total > 0 && (
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] font-mono2 text-slate-400">
                <span className="inline-flex items-center gap-1 text-cyan-300" data-testid="pdf-viewer-page-indicator">
                  <BookOpen className="h-3 w-3" />
                  Pág. {pageInfo.current} / {pageInfo.total}
                </span>

                {manualMark && !manualMark.cleared ? (
                  <span
                    data-testid="pdf-viewer-manual-mark-pill"
                    className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                  >
                    <Bookmark className="h-2.5 w-2.5 text-amber-300" />
                    {manualMark.lineNumber
                      ? `Marca exacta: pág. ${manualMark.page} · línea ${manualMark.lineNumber}`
                      : `Marca exacta: pág. ${manualMark.page}`}
                  </span>
                ) : (
                  pageInfo.restoredLabel && (
                    <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                      {pageInfo.restoredLabel}
                    </span>
                  )
                )}
              </div>
            )}
          </div>
          <DialogDescription className="sr-only">Vista previa del PDF de la sección</DialogDescription>

          <div className="flex flex-wrap shrink-0 items-center gap-1.5 sm:gap-2">
            {pageInfo.total > 0 && !error && (
              <button
                type="button"
                data-testid="viewer-pick-exact-point-btn"
                onClick={() => setPickingPoint((p) => !p)}
                title="Haz clic aquí y luego pincha en la línea exacta de la hoja donde te has quedado (o haz doble clic directamente sobre cualquier línea)"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition-colors",
                  pickingPoint
                    ? "border-amber-300 bg-amber-400 text-slate-950 font-bold"
                    : "border-amber-400/45 bg-amber-500/12 text-amber-200 hover:bg-amber-500/22",
                )}
              >
                <BookmarkPlus className="h-3.5 w-3.5" />
                <span>{pickingPoint ? "Pincha en la hoja…" : "Marcar punto exacto"}</span>
              </button>
            )}

            {showClearBtn && (
              <button
                type="button"
                data-testid="viewer-clear-bookmark-btn"
                onClick={() => handleClearCurrentBookmark(false)}
                title="Borrar punto exacto y continuación de lectura de este PDF"
                className="inline-flex items-center gap-1 rounded-full border border-rose-400/45 bg-rose-500/12 px-2.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/22 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Quitar marca</span>
              </button>
            )}

            {blobUrl && (
              <a
                href={blobUrl}
                target="_blank"
                rel="noreferrer"
                data-testid="viewer-newtab-button"
                className="flex items-center gap-1.5 rounded-full border border-cyan-500/50 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm text-cyan-300 hover:bg-cyan-500/20 transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Abrir
              </a>
            )}
            <button
              type="button"
              data-testid="viewer-download-button"
              disabled={!blobUrl}
              onClick={() => triggerDownload(blobUrl, `${item.filename}.pdf`)}
              className="flex items-center gap-1.5 rounded-full bg-cyan-500 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-bold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" /> Descargar
            </button>
          </div>
        </div>

        {pickingPoint && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-400/30 bg-amber-500/15 px-4 py-2 text-xs text-amber-100">
            <span>
              Pincha sobre la <strong>línea o altura exacta</strong> de la hoja donde te has quedado para fijar el marcador.
            </span>
            <button
              type="button"
              onClick={() => setPickingPoint(false)}
              className="inline-flex items-center gap-1 rounded-md border border-amber-300/40 px-2 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
            >
              <X className="h-3 w-3" /> Cancelar
            </button>
          </div>
        )}

        <div
          ref={scrollBoxRef}
          onScroll={handleScroll}
          className="relative h-[80vh] overflow-auto bg-slate-800/60 p-4"
          data-testid="pdf-canvas-container"
        >
          {rendering && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-cyan-400">
              <Loader2 className="h-6 w-6 animate-spin" />
              <span className="text-[11px] font-mono2 uppercase tracking-[0.2em]">Generando vista previa…</span>
            </div>
          )}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
              <p className="max-w-md text-sm text-rose-400">{error}</p>
              <button
                type="button"
                onClick={() => setAttempt((a) => a + 1)}
                className="inline-flex items-center gap-2 rounded-full border border-cyan-400/50 bg-cyan-500/15 px-4 py-2 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reintentar vista previa
              </button>
            </div>
          )}
          <div ref={canvasBoxRef} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
