import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Image as ImageIcon, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import SafeCoverImage from "./SafeCoverImage";

const MAX_THUMBS = 9;

export default function Gallery({ images = [], title, loading = false }) {
  const [open, setOpen] = useState(null);
  const [failedSet, setFailedSet] = useState(new Set());

  useEffect(() => {
    setFailedSet(new Set());
    setOpen(null);
  }, [title, images]);

  const validImages = images.filter((u) => u && !failedSet.has(u));
  const thumbs = validImages.slice(0, MAX_THUMBS);

  if (!thumbs.length && !loading) return null;

  const move = (d) => setOpen((i) => (i + d + thumbs.length) % thumbs.length);

  return (
    <section className="min-w-0" data-testid="screenshot-gallery">
      <h3 className="mb-3 flex items-center justify-between text-[11px] font-mono2 uppercase tracking-[0.26em] text-cyan-400">
        <span>Imágenes Gameplay</span>
        {thumbs.length > 0 && <span className="text-[10px] text-slate-500">{thumbs.length}/9</span>}
      </h3>

      {thumbs.length === 0 && loading ? (
        <div className="panel flex aspect-video items-center justify-center gap-2.5 p-6 text-xs text-cyan-300">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          <span>Cargando 9 capturas de gameplay…</span>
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
