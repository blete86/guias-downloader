import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

const MAX_THUMBS = 6;

export default function Gallery({ images = [], title }) {
  const [open, setOpen] = useState(null);
  const thumbs = images.slice(0, MAX_THUMBS);
  if (!thumbs.length) return null;

  const move = (d) => setOpen((i) => (i + d + images.length) % images.length);

  return (
    <section data-testid="screenshot-gallery">
      <h3 className="mb-3 text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">Imágenes del juego</h3>
      <div className="grid grid-cols-3 gap-2">
        {thumbs.map((src, i) => (
          <button
            key={src}
            type="button"
            aria-label={`captura ${i + 1}`}
            data-testid={`gallery-thumb-${i}`}
            onClick={() => setOpen(i)}
            className="aspect-video overflow-hidden rounded-lg border border-cyan-500/20 hover:border-cyan-400/60 transition-colors"
          >
            <img
              src={src}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          </button>
        ))}
      </div>

      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-w-5xl p-3 bg-black" data-testid="gallery-lightbox">
          <DialogTitle className="sr-only">
            {title} — captura {open !== null ? open + 1 : ""}
          </DialogTitle>
          {open !== null && (
            <div className="relative">
              <img
                src={images[open]}
                alt=""
                referrerPolicy="no-referrer"
                className="mx-auto max-h-[80vh] w-auto rounded-lg"
              />
              {images.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => move(-1)}
                    aria-label="Anterior"
                    className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 p-2 text-cyan-300 hover:bg-black/80"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(1)}
                    aria-label="Siguiente"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 p-2 text-cyan-300 hover:bg-black/80"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
