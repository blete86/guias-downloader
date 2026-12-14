import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { apiErrorMessage, fetchPdfBlob, triggerDownload } from "../lib/api";

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

export default function PdfViewer({ item, gameTitle, gameUrl = "", onClose }) {
  const containerRef = useRef(null);
  const [blobUrl, setBlobUrl] = useState(null);
  const [error, setError] = useState(null);
  const [rendering, setRendering] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!item) return undefined;
    let cancelled = false;
    let url = null;
    let task = null;
    setBlobUrl(null);
    setError(null);
    setRendering(true);

    (async () => {
      try {
        const blob = await fetchPdfBlob(item.url, item.filename, true, gameTitle, gameUrl);
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setBlobUrl(url);
        task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
        const doc = await task.promise;
        const box = containerRef.current;
        if (!box || cancelled) return;
        box.innerHTML = "";
        const width = Math.max(280, Math.min((box.clientWidth || 760) - 32, 820));
        for (let n = 1; n <= doc.numPages; n += 1) {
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
          canvas.className = "mx-auto mb-4 bg-white shadow-lg";
          box.appendChild(canvas);
          await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
          if (n === 1) setRendering(false);
        }
        setRendering(false);
      } catch (err) {
        if (!cancelled) {
          setError(apiErrorMessage(err));
          setRendering(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (task && typeof task.destroy === "function") task.destroy().catch(() => {});
      if (url) URL.revokeObjectURL(url);
    };
  }, [item, gameTitle, gameUrl, attempt]);

  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl flex flex-col" data-testid="pdf-viewer-modal">
        <div className="flex items-center justify-between gap-3 border-b border-cyan-500/15 px-4 py-3 pr-12">
          <DialogTitle className="truncate font-heading text-base font-bold text-cyan-300">
            {item?.filename}
          </DialogTitle>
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
        <div className="relative h-[80vh] overflow-auto bg-slate-800/60 p-4" data-testid="pdf-canvas-container">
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
          <div ref={containerRef} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
