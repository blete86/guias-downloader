import { useEffect, useRef, useState } from "react";
import { BookOpen, Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { apiErrorMessage, fetchPdfBlob, getGameProgress, saveGameProgress, triggerDownload } from "../lib/api";
import { scheduleAutoCloudSync } from "../lib/cloudSync";

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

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
  const pageElementsRef = useRef([]);
  const latestPosRef = useRef(null);
  const saveTimerRef = useRef(null);
  const readyForTrackingRef = useRef(false);

  const [blobUrl, setBlobUrl] = useState(null);
  const [error, setError] = useState(null);
  const [rendering, setRendering] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [pageInfo, setPageInfo] = useState({ current: 1, total: 0, restoredPage: null });

  const flushReadingPosition = async (posObj, syncCloud = false) => {
    if (!gameUrl || !item?.url || !posObj || !posObj.totalPages) return;
    try {
      await saveGameProgress(gameUrl, {
        readingPositionPatch: {
          sectionUrl: item.url,
          page: posObj.page,
          totalPages: posObj.totalPages,
          ratio: posObj.ratio,
        },
      });
      onReadingPositionSaved?.(item.url, posObj);
      if (syncCloud) scheduleAutoCloudSync();
    } catch {
      // ignore
    }
  };

  const computeCurrentPositionFromScroll = () => {
    const scroller = scrollBoxRef.current;
    const pages = pageElementsRef.current;
    if (!scroller || !pages.length) return null;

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

    return {
      page: currentPage,
      totalPages: pages.length,
      ratio: Number(ratio.toFixed(4)),
    };
  };

  const handleScroll = () => {
    if (!readyForTrackingRef.current) return;
    const pos = computeCurrentPositionFromScroll();
    if (!pos) return;
    latestPosRef.current = pos;
    setPageInfo((prev) =>
      prev.current === pos.page && prev.total === pos.totalPages
        ? prev
        : { ...prev, current: pos.page, total: pos.totalPages },
    );

    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      flushReadingPosition(pos, false);
    }, 650);
  };

  const handleCloseViewer = () => {
    clearTimeout(saveTimerRef.current);
    if (readyForTrackingRef.current && latestPosRef.current) {
      flushReadingPosition(latestPosRef.current, true);
    }
    onClose();
  };

  useEffect(() => {
    if (!item) return undefined;
    let cancelled = false;
    let url = null;
    let task = null;
    readyForTrackingRef.current = false;
    pageElementsRef.current = [];
    latestPosRef.current = null;
    setBlobUrl(null);
    setError(null);
    setRendering(true);
    setPageInfo({ current: 1, total: 0, restoredPage: null });

    (async () => {
      try {
        const [blob, storedProg] = await Promise.all([
          fetchPdfBlob(item.url, item.filename, true, gameTitle, gameUrl),
          gameUrl ? getGameProgress(gameUrl).catch(() => null) : Promise.resolve(null),
        ]);
        if (cancelled) return;

        const savedBookmark = storedProg?.readingPositions?.[item.url] || initialBookmark || null;

        url = URL.createObjectURL(blob);
        setBlobUrl(url);
        task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
        const doc = await task.promise;
        const box = canvasBoxRef.current;
        const scroller = scrollBoxRef.current;
        if (!box || !scroller || cancelled) return;

        box.innerHTML = "";
        const total = doc.numPages;
        const targetRestorePage =
          savedBookmark && savedBookmark.page > 1 && savedBookmark.page <= total
            ? savedBookmark.page
            : savedBookmark && (savedBookmark.ratio || 0) >= 0.05 && total >= 1
              ? Math.max(1, Math.min(total, savedBookmark.page || 1))
              : null;

        setPageInfo({
          current: targetRestorePage || 1,
          total,
          restoredPage: targetRestorePage && targetRestorePage > 1 ? targetRestorePage : null,
        });

        const width = Math.max(280, Math.min((scroller.clientWidth || 760) - 32, 820));
        let scrolledToBookmark = false;

        for (let n = 1; n <= total; n += 1) {
          if (cancelled) return;
          const page = await doc.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const scale = width / base.width;
          const ratio = window.devicePixelRatio || 1;
          const viewport = page.getViewport({ scale: scale * ratio });
          const canvas = document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.width = `${viewport.width / ratio}px`;
          canvas.style.height = `${viewport.height / ratio}px`;
          canvas.dataset.pageNumber = String(n);
          canvas.className = "mx-auto mb-4 bg-white shadow-lg";
          box.appendChild(canvas);
          pageElementsRef.current[n - 1] = canvas;
          await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;

          if (n === 1 && !targetRestorePage) {
            setRendering(false);
          }

          if (targetRestorePage && n === targetRestorePage && !scrolledToBookmark) {
            scrolledToBookmark = true;
            setRendering(false);
            requestAnimationFrame(() => {
              if (!cancelled && scrollBoxRef.current && canvas) {
                scrollBoxRef.current.scrollTop = Math.max(0, canvas.offsetTop - 12);
              }
            });
          }
        }

        if (!cancelled && scroller) {
          if (savedBookmark && (savedBookmark.ratio || 0) >= 0.05 && total === 1) {
            const maxS = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            scroller.scrollTop = Math.round(maxS * savedBookmark.ratio);
          } else if (targetRestorePage && pageElementsRef.current[targetRestorePage - 1]) {
            scroller.scrollTop = Math.max(0, pageElementsRef.current[targetRestorePage - 1].offsetTop - 12);
          }
          readyForTrackingRef.current = true;
          setRendering(false);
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
      clearTimeout(saveTimerRef.current);
      if (readyForTrackingRef.current && latestPosRef.current) {
        flushReadingPosition(latestPosRef.current, true);
      }
      if (task && typeof task.destroy === "function") task.destroy().catch(() => {});
      if (url) URL.revokeObjectURL(url);
    };
  }, [item, gameTitle, gameUrl, attempt]);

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
                {pageInfo.restoredPage && (
                  <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                    Retomado en pág. {pageInfo.restoredPage}
                  </span>
                )}
              </div>
            )}
          </div>
          <DialogDescription className="sr-only">Vista previa del PDF de la sección</DialogDescription>
          <div className="flex shrink-0 items-center gap-2">
            {blobUrl && (
              <a
                href={blobUrl}
                target="_blank"
                rel="noreferrer"
                data-testid="viewer-newtab-button"
                className="flex items-center gap-1.5 rounded-full border border-cyan-500/50 px-3 py-1.5 text-sm text-cyan-300 hover:bg-cyan-500/20 transition-colors"
              >
                <ExternalLink className="h-4 w-4" /> Abrir
              </a>
            )}
            <button
              type="button"
              data-testid="viewer-download-button"
              disabled={!blobUrl}
              onClick={() => triggerDownload(blobUrl, `${item.filename}.pdf`)}
              className="flex items-center gap-1.5 rounded-full bg-cyan-500 px-3 py-1.5 text-sm font-bold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
            >
              <Download className="h-4 w-4" /> Descargar
            </button>
          </div>
        </div>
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
