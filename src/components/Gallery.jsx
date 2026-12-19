import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Image as ImageIcon, Loader2, RotateCcw } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import SafeCoverImage from "./SafeCoverImage";
import { cn } from "../lib/utils";

const MAX_THUMBS = 9;

export default function Gallery({
  images = [],
  title,
  loading = false,
  refreshingSection = false,
  onManualRefresh = null,
}) {
  const [open, setOpen] = useState(null);
  const [failedSet, setFailedSet] = useState(new Set());

  useEffect(() => {
    setFailedSet(new Set());
    setOpen(null);
  }, [title, images]);

  const validImages = images.filter((u) => u && !failedSet.has(u));
  const thumbs = validImages.slice(0, MAX_THUMBS);
  const busy = loading || refreshingSection;

  if (!thumbs.length && !busy && !onManualRefresh) return null;

  const move = (d) => setOpen((i) => (i + d + thumbs.length) % thumbs.length);

  return (
    <section className="min-w-0" data-testid="screenshot-gallery">
      <h3 className="mb-3 flex items-center justify-between gap-2 text-[11px] font-mono2 uppercase tracking-[0.26em] text-cyan-400">
        <span className="flex items-center gap-2">
          <ImageIcon className="h-3.5 w-3.5 shrink-0" />
          <span>Imágenes Gameplay</span>
        </span>
        <span className="flex items-center gap-2">
          {thumbs.length > 0 && <span className="text-[10px] text-slate-500">{thumbs.length}/9</span>}
          {onManualRefresh && (
            <button
              type="button"
              disabled={busy}
              onClick={onManualRefresh}
              data-testid="manual-refresh-screenshots-button"
              title="Buscar o actualizar manualmente solo las imágenes gameplay (0 tokens IA)"
              className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-sans font-semibold normal-case tracking-normal text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 transition-colors"
            >
              <RotateCcw className={cn("h-2.5 w-2.5", refreshingSection ? "animate-spin" : "")} />
              <span>{thumbs.length > 0 ? "Recargar" : "Buscar imágenes"}</span>
            </button>
          )}
        </span>
      </h3>

      {thumbs.length === 0 && busy ? (
        <div className="panel flex aspect-video items-center justify-center gap-2.5 p-6 text-xs text-cyan-300">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          <span>Buscando capturas reales de gameplay…</span>
        </div>
      ) : thumbs.length === 0 ? (
        <div className="panel flex aspect-video flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-xs text-slate-400 max-w-xs">
            No se cargaron capturas en el primer intento (bloqueado para no reintentar solo al abrir la ficha).
          </p>
          {onManualRefresh && (
            <button
              type="button"
              onClick={onManualRefresh}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/45 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Buscar imágenes manualmente
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {thumbs.map((src, i) => (
            <button
              key={src}
              type="button"
              aria-label={`captura gameplay ${i + 1}`}
              data-testid={`gallery-thumb-${i}`}
              onClick={() => setOpen(i)}
              className="group relative aspect-video overflow-hidden rounded-lg border border-cyan-500/20 bg-[#070a10] hover:border-cyan-400/70 transition-all"
            >
              <SafeCoverImage
                src={src}
                width={480}
                alt={`${title} gameplay ${i + 1}`}
                loading="lazy"
                onAllFailed={() => {
                  setFailedSet((prev) => {
                    const next = new Set(prev);
                    next.add(src);
                    return next;
                  });
                }}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
            </button>
          ))}
        </div>
      )}

      <Dialog open={open !== null && open < thumbs.length} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-w-5xl p-3 bg-black" data-testid="gallery-lightbox">
          <DialogTitle className="sr-only">
            {title} — captura {open !== null ? open + 1 : ""}
          </DialogTitle>
          {open !== null && thumbs[open] && (
            <div className="relative flex items-center justify-center min-h-[240px]">
              <SafeCoverImage
                src={thumbs[open]}
                alt={`${title} captura ${open + 1}`}
                className="mx-auto max-h-[82vh] w-auto rounded-lg object-contain"
              />
              {thumbs.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => move(-1)}
                    aria-label="Anterior"
                    className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/65 p-2 text-cyan-300 hover:bg-black/85"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(1)}
                    aria-label="Siguiente"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/65 p-2 text-cyan-300 hover:bg-black/85"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                  <span className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-0.5 text-[11px] font-mono2 text-cyan-300">
                    {open + 1} / {thumbs.length}
                  </span>
                </>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
