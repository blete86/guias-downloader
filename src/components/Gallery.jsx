import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Image as ImageIcon,
  ImagePlus,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import SafeCoverImage from "./SafeCoverImage";
import { notifyAppEvent } from "../lib/appLogger";
import { cn } from "../lib/utils";

const MAX_THUMBS = 9;

async function compressImageFileToWebpDataUrl(file, maxWidth = 1280, maxHeight = 720, quality = 0.84) {
  const bitmap =
    typeof createImageBitmap === "function"
      ? await createImageBitmap(file)
      : await new Promise((resolve, reject) => {
          const url = URL.createObjectURL(file);
          const img = new Image();
          img.onload = () => {
            URL.revokeObjectURL(url);
            resolve(img);
          };
          img.onerror = (err) => {
            URL.revokeObjectURL(url);
            reject(err);
          };
          img.src = url;
        });

  const srcW = bitmap.width || 1280;
  const srcH = bitmap.height || 720;
  const ratio = Math.min(1, maxWidth / srcW, maxHeight / srcH);
  const outW = Math.max(1, Math.round(srcW * ratio));
  const outH = Math.max(1, Math.round(srcH * ratio));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, outW, outH);
  if (typeof bitmap.close === "function") bitmap.close();

  const webp = canvas.toDataURL("image/webp", quality);
  if (webp.startsWith("data:image/webp")) return webp;
  return canvas.toDataURL("image/jpeg", quality);
}

async function extractImagesFromDataTransfer(dt) {
  const results = [];
  if (!dt) return results;

  const files = Array.from(dt.files || []).filter(
    (f) => f && (f.type.startsWith("image/") || /\.(?:png|jpe?g|webp|avif|gif)$/i.test(f.name || "")),
  );

  for (const file of files) {
    try {
      const dataUrl = await compressImageFileToWebpDataUrl(file);
      if (dataUrl) results.push(dataUrl);
    } catch {
      // ignore corrupted file
    }
  }

  if (results.length > 0) return results;

  // Si el usuario arrastra una imagen directamente desde otra pestaña del navegador (HTML / URI)
  const html = dt.getData?.("text/html") || "";
  if (html) {
    const imgMatch = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (imgMatch && (/^https?:\/\//i.test(imgMatch[1]) || imgMatch[1].startsWith("data:image/"))) {
      results.push(imgMatch[1].replace(/&amp;/g, "&").trim());
      return results;
    }
  }

  const uriList = (dt.getData?.("text/uri-list") || dt.getData?.("text/plain") || "").trim();
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      const u = line.trim();
      if (!u || u.startsWith("#")) continue;
      if (/^https?:\/\//i.test(u) || u.startsWith("data:image/")) {
        results.push(u);
      }
    }
  }

  return results;
}

export default function Gallery({
  images = [],
  title,
  loading = false,
  refreshingSection = false,
  onManualRefresh = null,
  onUpdateScreenshots = null,
  onFetchCandidateScreenshots = null,
}) {
  const [open, setOpen] = useState(null);
  const [failedSet, setFailedSet] = useState(new Set());

  // Modo arrastrar y soltar directo en la galería o sobre una miniatura concreta
  const [zoneDragOver, setZoneDragOver] = useState(false);
  const [slotDragOverIdx, setSlotDragOverIdx] = useState(null);
  const [savingShots, setSavingShots] = useState(false);

  // Modal "Elegir y Gestionar Imágenes Gameplay"
  const [managerOpen, setManagerOpen] = useState(false);
  const [draftImages, setDraftImages] = useState([]);
  const [activeReplaceSlot, setActiveReplaceSlot] = useState(null); // índice 0..8 si se está sustituyendo una posición concreta
  const [candidatePool, setCandidatePool] = useState([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [modalDragOver, setModalDragOver] = useState(false);

  const quickAddInputRef = useRef(null);
  const replaceSlotInputRef = useRef(null);
  const pendingSlotRef = useRef(null);

  const canEdit = Boolean(onUpdateScreenshots);

  useEffect(() => {
    setFailedSet(new Set());
    setOpen(null);
  }, [title, images]);

  const validImages = images.filter((u) => u && !failedSet.has(u));
  const thumbs = validImages.slice(0, MAX_THUMBS);
  const busy = loading || refreshingSection || savingShots;

  if (!thumbs.length && !busy && !onManualRefresh && !canEdit) return null;

  const move = (d) => setOpen((i) => (i + d + thumbs.length) % thumbs.length);

  const persistScreenshotsList = async (nextList, successMsg = "Imágenes gameplay actualizadas.") => {
    if (!onUpdateScreenshots) return;
    setSavingShots(true);
    try {
      await onUpdateScreenshots(nextList.slice(0, MAX_THUMBS));
      notifyAppEvent(successMsg, "ok");
    } catch (err) {
      notifyAppEvent(err?.message || "No se pudieron guardar las imágenes.", "err");
    } finally {
      setSavingShots(false);
    }
  };

  // Añadir o sustituir imágenes soltadas directamente en la galería principal
  const handleDropOnMainZone = async (e, targetSlotIdx = null) => {
    e.preventDefault();
    e.stopPropagation();
    setZoneDragOver(false);
    setSlotDragOverIdx(null);
    if (!canEdit || busy) return;

    const incoming = await extractImagesFromDataTransfer(e.dataTransfer);
    if (!incoming.length) {
      notifyAppEvent("Suelta archivos de imagen (JPG, PNG, WebP) o arrastra una captura desde otra web.", "info");
      return;
    }

    const base = [...thumbs];

    if (typeof targetSlotIdx === "number" && targetSlotIdx >= 0 && targetSlotIdx < base.length) {
      // Sustituir directamente la miniatura sobre la que se soltó (y si arrastró varias, rellenar huecos libres o siguientes)
      base[targetSlotIdx] = incoming[0];
      let extraIdx = 1;
      while (extraIdx < incoming.length && base.length < MAX_THUMBS) {
        if (!base.includes(incoming[extraIdx])) base.push(incoming[extraIdx]);
        extraIdx += 1;
      }
      await persistScreenshotsList(base, `Imagen #${targetSlotIdx + 1} sustituida correctamente.`);
      return;
    }

    // Si hay menos de 9 imágenes, rellenar huecos libres hasta 9
    if (base.length < MAX_THUMBS) {
      const next = [...base];
      const leftover = [];
      for (const img of incoming) {
        if (next.includes(img)) continue;
        if (next.length < MAX_THUMBS) next.push(img);
        else leftover.push(img);
      }
      await persistScreenshotsList(
        next,
        leftover.length > 0
          ? `Añadidas hasta completar 9/9 imágenes. Abriendo selector por si quieres sustituir alguna con las restantes.`
          : `${next.length - base.length} ${next.length - base.length === 1 ? "imagen añadida" : "imágenes añadidas"} (${next.length}/9).`,
      );
      if (leftover.length > 0) {
        openManagerModal(next, 0, leftover);
      }
      return;
    }

    // Si ya tenía 9/9 imágenes y suelta en la zona general, abrir el gestor con las nuevas en el catálogo candidato para que elija cuál reemplazar
    openManagerModal(base, 0, incoming);
    notifyAppEvent("Ya tienes 9/9 imágenes: haz clic en la posición que quieras cambiar o elige entre las capturas.", "info");
  };

  const handleQuickFileInput = async (e, slotToReplace = null) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length || !canEdit) return;

    const converted = [];
    for (const f of files) {
      try {
        const d = await compressImageFileToWebpDataUrl(f);
        if (d) converted.push(d);
      } catch {
        // ignore
      }
    }
    if (!converted.length) return;

    if (managerOpen) {
      // Si el modal gestor está abierto, aplicar directamente sobre el borrador del modal
      applyIncomingImagesToDraft(converted, slotToReplace ?? activeReplaceSlot);
      return;
    }

    const base = [...thumbs];
    if (typeof slotToReplace === "number" && slotToReplace >= 0 && slotToReplace < base.length) {
      base[slotToReplace] = converted[0];
      await persistScreenshotsList(base, `Imagen #${slotToReplace + 1} cambiada.`);
      return;
    }

    const next = [...base];
    for (const img of converted) {
      if (!next.includes(img) && next.length < MAX_THUMBS) next.push(img);
    }
    await persistScreenshotsList(next, `Galería actualizada (${next.length}/9 imágenes).`);
  };

  const loadCandidatesInBackground = async (extraInitial = []) => {
    if (!onFetchCandidateScreenshots) return;
    setLoadingCandidates(true);
    try {
      const pool = await onFetchCandidateScreenshots();
      setCandidatePool((prev) => {
        const merged = [];
        const seen = new Set();
        for (const u of [...extraInitial, ...prev, ...(pool || [])]) {
          if (u && !seen.has(u)) {
            seen.add(u);
            merged.push(u);
          }
        }
        return merged;
      });
    } catch {
      // ignore
    } finally {
      setLoadingCandidates(false);
    }
  };

  const openManagerModal = (initialList = thumbs, preselectSlot = null, extraCandidates = []) => {
    const startDraft = [...initialList].slice(0, MAX_THUMBS);
    setDraftImages(startDraft);
    setActiveReplaceSlot(
      typeof preselectSlot === "number"
        ? preselectSlot
        : startDraft.length >= MAX_THUMBS
          ? 0
          : null,
    );
    setUrlInput("");
    setCandidatePool((prev) => {
      const merged = [];
      const seen = new Set();
      for (const u of [...extraCandidates, ...startDraft, ...prev]) {
        if (u && !seen.has(u)) {
          seen.add(u);
          merged.push(u);
        }
      }
      return merged;
    });
    setManagerOpen(true);
    loadCandidatesInBackground(extraCandidates);
  };

  const applyIncomingImagesToDraft = (incomingList, explicitSlot = null) => {
    if (!incomingList?.length) return;
    setCandidatePool((prev) => {
      const merged = [...incomingList, ...prev];
      return Array.from(new Set(merged));
    });

    setDraftImages((prev) => {
      const next = [...prev];
      if (typeof explicitSlot === "number" && explicitSlot >= 0 && explicitSlot < MAX_THUMBS) {
        if (explicitSlot < next.length) {
          next[explicitSlot] = incomingList[0];
        } else {
          next.push(incomingList[0]);
        }
        for (let i = 1; i < incomingList.length && next.length < MAX_THUMBS; i += 1) {
          if (!next.includes(incomingList[i])) next.push(incomingList[i]);
        }
        return next.slice(0, MAX_THUMBS);
      }

      for (const img of incomingList) {
        if (!next.includes(img) && next.length < MAX_THUMBS) {
          next.push(img);
        }
      }
      return next.slice(0, MAX_THUMBS);
    });
  };

  const handlePickCandidateInModal = (candUrl) => {
    if (!candUrl) return;
    setDraftImages((prev) => {
      const existingIdx = prev.indexOf(candUrl);
      // Si ya está seleccionada y no estamos reemplazando otra ranura distinta, quitarla al hacer clic
      if (existingIdx !== -1 && (activeReplaceSlot === null || activeReplaceSlot === existingIdx)) {
        const copy = prev.filter((_, idx) => idx !== existingIdx);
        return copy;
      }

      const next = [...prev];
      if (existingIdx !== -1) {
        next.splice(existingIdx, 1);
      }

      if (activeReplaceSlot !== null && activeReplaceSlot >= 0 && activeReplaceSlot < next.length) {
        next[activeReplaceSlot] = candUrl;
        // Avanzar automáticamente al siguiente hueco si quiere cambiar varias seguidas
        setActiveReplaceSlot((s) => (s !== null && s + 1 < MAX_THUMBS ? s + 1 : s));
        return next.slice(0, MAX_THUMBS);
      }

      if (next.length < MAX_THUMBS) {
        next.push(candUrl);
        return next;
      }

      // Si ya hay 9/9 y no había ranura marcada, sustituir la última (#9)
      next[MAX_THUMBS - 1] = candUrl;
      return next;
    });
  };

  const handleAddDirectUrlInModal = (e) => {
    e.preventDefault();
    const clean = urlInput.trim();
    if (!clean || (!/^https?:\/\//i.test(clean) && !clean.startsWith("data:image/"))) return;
    applyIncomingImagesToDraft([clean], activeReplaceSlot);
    setUrlInput("");
  };

  const moveDraftSlot = (idx, dir) => {
    setDraftImages((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const tmp = next[idx];
      next[idx] = next[target];
      next[target] = tmp;
      return next;
    });
    if (activeReplaceSlot === idx) setActiveReplaceSlot(idx + dir);
  };

  const removeDraftSlot = (idx) => {
    setDraftImages((prev) => prev.filter((_, i) => i !== idx));
    if (activeReplaceSlot !== null && activeReplaceSlot >= draftImages.length - 1) {
      setActiveReplaceSlot(null);
    }
  };

  const handleSaveModalChanges = async () => {
    await persistScreenshotsList(draftImages, `Selección de imágenes guardada (${draftImages.length}/9).`);
    setManagerOpen(false);
  };

  const handleRestoreAutoScreenshots = async () => {
    if (!onUpdateScreenshots) return;
    setSavingShots(true);
    try {
      const updated = await onUpdateScreenshots(null);
      const restored = (updated?.screenshots || []).slice(0, MAX_THUMBS);
      setDraftImages(restored);
      setManagerOpen(false);
      notifyAppEvent("Imágenes restauradas automáticamente.", "ok");
    } catch (err) {
      notifyAppEvent(err?.message || "No se pudieron restaurar las capturas automáticas.", "err");
    } finally {
      setSavingShots(false);
    }
  };

  return (
    <section
      className={cn(
        "min-w-0 rounded-2xl transition-all",
        zoneDragOver && canEdit ? "ring-2 ring-cyan-400 bg-cyan-500/[0.07] p-2 -m-2" : "",
      )}
      data-testid="screenshot-gallery"
      onDragOver={
        canEdit
          ? (e) => {
              e.preventDefault();
              if (!zoneDragOver) setZoneDragOver(true);
            }
          : undefined
      }
      onDragLeave={
        canEdit
          ? (e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) {
                setZoneDragOver(false);
                setSlotDragOverIdx(null);
              }
            }
          : undefined
      }
      onDrop={canEdit ? (e) => handleDropOnMainZone(e, null) : undefined}
    >
      {/* Inputs ocultos para subir imágenes desde archivo */}
      <input
        ref={quickAddInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => handleQuickFileInput(e, null)}
        className="hidden"
      />
      <input
        ref={replaceSlotInputRef}
        type="file"
        accept="image/*"
        onChange={(e) => handleQuickFileInput(e, pendingSlotRef.current)}
        className="hidden"
      />

      <h3 className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono2 uppercase tracking-[0.26em] text-cyan-400">
        <span className="flex items-center gap-2">
          <ImageIcon className="h-3.5 w-3.5 shrink-0" />
          <span>Imágenes Gameplay</span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-slate-500">{thumbs.length}/9</span>

          {canEdit && (
            <button
              type="button"
              disabled={busy}
              onClick={() => openManagerModal(thumbs, thumbs.length >= MAX_THUMBS ? 0 : null)}
              data-testid="open-screenshots-manager-button"
              title="Subir, arrastrar, reordenar o elegir qué imágenes gameplay aparecen (hasta 9)"
              className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/12 px-2.5 py-0.5 text-[10px] font-sans font-semibold normal-case tracking-normal text-amber-200 hover:bg-amber-500/22 disabled:opacity-50 transition-colors"
            >
              <ImagePlus className="h-2.5 w-2.5 text-amber-300" />
              <span>Elegir / Subir</span>
            </button>
          )}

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
          <span>{savingShots ? "Guardando imágenes…" : "Buscando capturas reales de gameplay…"}</span>
        </div>
      ) : thumbs.length === 0 ? (
        <div
          className={cn(
            "panel flex aspect-video flex-col items-center justify-center gap-3 p-6 text-center border-2 border-dashed transition-colors",
            zoneDragOver ? "border-cyan-300 bg-cyan-500/15" : "border-cyan-500/20",
          )}
        >
          <Upload className="h-6 w-6 text-cyan-400/80" />
          <p className="text-xs text-slate-300 max-w-sm">
            {canEdit
              ? "Arrastra aquí tus imágenes gameplay (hasta 9), súbelas desde tu dispositivo o búscalas automáticamente."
              : "No hay capturas cargadas en esta ficha."}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => quickAddInputRef.current?.click()}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-500/15 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition-colors"
                >
                  <Upload className="h-3.5 w-3.5" /> Subir imágenes
                </button>
                <button
                  type="button"
                  onClick={() => openManagerModal([], null)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/45 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 transition-colors"
                >
                  <Sparkles className="h-3.5 w-3.5" /> Elegir del catálogo
                </button>
              </>
            )}
            {onManualRefresh && (
              <button
                type="button"
                onClick={onManualRefresh}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/80 px-3.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-400/45 transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Buscar automático
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {thumbs.map((src, i) => {
            const isSlotHovered = slotDragOverIdx === i;
            return (
              <div
                key={`${i}-${src.slice(0, 48)}`}
                data-testid={`gallery-thumb-${i}`}
                onDragOver={
                  canEdit
                    ? (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (slotDragOverIdx !== i) setSlotDragOverIdx(i);
                      }
                    : undefined
                }
                onDragLeave={
                  canEdit
                    ? () => {
                        if (slotDragOverIdx === i) setSlotDragOverIdx(null);
                      }
                    : undefined
                }
                onDrop={canEdit ? (e) => handleDropOnMainZone(e, i) : undefined}
                className={cn(
                  "group relative aspect-video overflow-hidden rounded-lg border bg-[#070a10] transition-all",
                  isSlotHovered
                    ? "border-amber-300 ring-2 ring-amber-400 scale-[1.02]"
                    : "border-cyan-500/20 hover:border-cyan-400/70",
                )}
              >
                <button
                  type="button"
                  aria-label={`captura gameplay ${i + 1}`}
                  onClick={() => setOpen(i)}
                  className="block h-full w-full"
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

                {/* Número discreto y botones rápidos de cambiar / quitar al pasar el ratón */}
                <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono2 text-[9px] font-bold text-slate-300 opacity-0 transition-opacity group-hover:opacity-100">
                  #{i + 1}
                </span>

                {canEdit && !busy && (
                  <div className="absolute right-1.5 top-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openManagerModal(thumbs, i);
                      }}
                      title={`Cambiar imagen #${i + 1} (subir o elegir otra)`}
                      className="rounded-md border border-cyan-400/50 bg-black/80 p-1 text-cyan-300 hover:bg-cyan-500 hover:text-slate-950 transition-colors"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const next = thumbs.filter((_, idx) => idx !== i);
                        persistScreenshotsList(next, `Imagen #${i + 1} quitada (${next.length}/9).`);
                      }}
                      title={`Quitar imagen #${i + 1}`}
                      className="rounded-md border border-rose-400/45 bg-black/80 p-1 text-rose-300 hover:bg-rose-500 hover:text-white transition-colors"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {isSlotHovered && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/75 text-center p-2">
                    <span className="text-[11px] font-bold text-amber-300">
                      Soltar para cambiar #{i + 1}
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          {/* Si el juego tiene menos de 9 imágenes, mostrar casilla '+' para arrastrar o añadir hasta 9 */}
          {canEdit && thumbs.length < MAX_THUMBS && (
            <button
              type="button"
              disabled={busy}
              data-testid="gallery-add-slot-button"
              onClick={() => openManagerModal(thumbs, null)}
              className={cn(
                "flex aspect-video flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed p-2 text-center transition-all",
                zoneDragOver
                  ? "border-cyan-300 bg-cyan-500/20 text-white"
                  : "border-cyan-500/30 bg-[#070a10]/60 text-cyan-300/80 hover:border-cyan-400 hover:bg-cyan-500/10 hover:text-cyan-200",
              )}
              title="Arrastra imágenes aquí o haz clic para añadir o elegir capturas hasta completar las 9"
            >
              <Plus className="h-5 w-5" />
              <span className="text-[10px] font-bold leading-tight">
                Añadir / arrastrar ({thumbs.length}/9)
              </span>
            </button>
          )}
        </div>
      )}

      {/* VISOR A PANTALLA COMPLETA (LIGHTBOX) */}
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
              {canEdit && (
                <button
                  type="button"
                  onClick={() => {
                    const slot = open;
                    setOpen(null);
                    openManagerModal(thumbs, slot);
                  }}
                  className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full border border-cyan-400/50 bg-black/75 px-3 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Edit3 className="h-3.5 w-3.5" /> Cambiar esta imagen (#{open + 1})
                </button>
              )}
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

      {/* MODAL INTERACTIVO: SUBIR, ARRASTRAR Y ELEGIR QUÉ IMÁGENES APARECEN (HASTA 9) */}
      <Dialog open={managerOpen} onOpenChange={setManagerOpen}>
        <DialogContent
          data-testid="screenshots-manager-modal"
          className="max-w-4xl max-h-[90vh] overflow-y-auto border-cyan-400/35 bg-[#070b14] p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <DialogTitle className="flex items-center gap-2 font-heading text-lg font-black uppercase tracking-tight text-white">
              <ImagePlus className="h-5 w-5 text-cyan-400" />
              Elegir y Subir Imágenes Gameplay ({draftImages.length}/9)
            </DialogTitle>
            <button
              type="button"
              disabled={savingShots}
              onClick={handleRestoreAutoScreenshots}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" /> Restaurar automáticas
            </button>
          </div>

          {/* Zona superior: Arrastrar archivos + Pegar URL */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div
              onClick={() => {
                pendingSlotRef.current = activeReplaceSlot;
                if (activeReplaceSlot !== null) replaceSlotInputRef.current?.click();
                else quickAddInputRef.current?.click();
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setModalDragOver(true);
              }}
              onDragLeave={() => setModalDragOver(false)}
              onDrop={async (e) => {
                e.preventDefault();
                e.stopPropagation();
                setModalDragOver(false);
                const inc = await extractImagesFromDataTransfer(e.dataTransfer);
                if (inc.length) applyIncomingImagesToDraft(inc, activeReplaceSlot);
              }}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-3.5 text-center transition-all",
                modalDragOver
                  ? "border-cyan-300 bg-cyan-500/20 text-white"
                  : "border-cyan-400/40 bg-[#05080f]/80 text-cyan-200 hover:border-cyan-300 hover:bg-cyan-500/10",
              )}
            >
              <Upload className="h-5 w-5 text-cyan-400" />
              <p className="text-xs font-bold">
                {activeReplaceSlot !== null
                  ? `Arrastra o haz clic para sustituir la posición #${activeReplaceSlot + 1}`
                  : "Arrastra imágenes aquí o haz clic para subir"}
              </p>
              <p className="text-[10px] text-slate-400">
                Admite archivos JPG/PNG/WebP o capturas arrastradas desde otra web
              </p>
            </div>

            <form onSubmit={handleAddDirectUrlInModal} className="rounded-xl border border-slate-800 bg-[#05080f]/80 p-3.5 flex flex-col justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Link2 className="h-3.5 w-3.5 text-cyan-400" />
                {activeReplaceSlot !== null
                  ? `O pega una URL de imagen para la posición #${activeReplaceSlot + 1}:`
                  : "O pega la URL directa de una captura horizontal:"}
              </label>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://..."
                  className="min-w-0 flex-1 rounded-lg border border-cyan-500/30 bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                <button
                  type="submit"
                  disabled={!urlInput.trim()}
                  className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                >
                  {activeReplaceSlot !== null ? "Sustituir" : "Añadir"}
                </button>
              </div>
            </form>
          </div>

          {/* 9 Posiciones Activas del Juego */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-200">
                Posiciones visibles en la ficha (haz clic en una posición para sustituirla por otra imagen):
              </p>
              {activeReplaceSlot !== null && (
                <button
                  type="button"
                  onClick={() => setActiveReplaceSlot(null)}
                  className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 underline"
                >
                  Editando posición #{activeReplaceSlot + 1} (cancelar selección de ranura)
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {Array.from({ length: MAX_THUMBS }).map((_, slotIdx) => {
                const imgSrc = draftImages[slotIdx] || null;
                const isSelectedSlot = activeReplaceSlot === slotIdx;

                return (
                  <div
                    key={slotIdx}
                    onClick={() => {
                      if (imgSrc) {
                        setActiveReplaceSlot((cur) => (cur === slotIdx ? null : slotIdx));
                      } else {
                        setActiveReplaceSlot(null);
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onDrop={async (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const inc = await extractImagesFromDataTransfer(e.dataTransfer);
                      if (inc.length) applyIncomingImagesToDraft(inc, slotIdx);
                    }}
                    className={cn(
                      "group relative aspect-video overflow-hidden rounded-xl border transition-all cursor-pointer",
                      isSelectedSlot
                        ? "border-amber-400 ring-2 ring-amber-400/60 bg-amber-500/10"
                        : imgSrc
                          ? "border-cyan-500/30 bg-[#070a10] hover:border-cyan-300"
                          : "border-dashed border-slate-700 bg-[#05080f]/60 hover:border-cyan-500/40",
                    )}
                  >
                    {imgSrc ? (
                      <>
                        <SafeCoverImage
                          src={imgSrc}
                          width={360}
                          alt={`Posición ${slotIdx + 1}`}
                          className="h-full w-full object-cover"
                        />
                        <span
                          className={cn(
                            "absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 font-mono2 text-[10px] font-bold",
                            isSelectedSlot ? "bg-amber-400 text-slate-950" : "bg-black/75 text-cyan-200",
                          )}
                        >
                          #{slotIdx + 1} {isSelectedSlot ? "· Sustituir" : ""}
                        </span>

                        <div
                          className="absolute bottom-1.5 right-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {slotIdx > 0 && (
                            <button
                              type="button"
                              onClick={() => moveDraftSlot(slotIdx, -1)}
                              title="Mover antes"
                              className="rounded bg-black/80 p-1 text-slate-200 hover:bg-cyan-500 hover:text-slate-950"
                            >
                              <ArrowLeft className="h-3 w-3" />
                            </button>
                          )}
                          {slotIdx < draftImages.length - 1 && (
                            <button
                              type="button"
                              onClick={() => moveDraftSlot(slotIdx, 1)}
                              title="Mover después"
                              className="rounded bg-black/80 p-1 text-slate-200 hover:bg-cyan-500 hover:text-slate-950"
                            >
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeDraftSlot(slotIdx)}
                            title="Quitar de la galería"
                            className="rounded bg-black/80 p-1 text-rose-300 hover:bg-rose-500 hover:text-white"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-slate-500">
                        <Plus className="h-4 w-4" />
                        <span className="font-mono2 text-[10px]">Hueco #{slotIdx + 1} libre</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Catálogo de capturas encontradas para elegir cuáles mostrar */}
          <div className="space-y-2 border-t border-cyan-500/15 pt-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-cyan-300">
                Catálogo de capturas disponibles para elegir (clic para añadir o sustituir la posición marcada):
              </p>
              {loadingCandidates && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                  <Loader2 className="h-3 w-3 animate-spin text-cyan-400" /> Buscando más capturas del juego…
                </span>
              )}
            </div>

            {candidatePool.length === 0 && !loadingCandidates ? (
              <p className="text-xs text-slate-500">
                No se encontraron capturas adicionales en catálogos externos. Puedes arrastrar o subir las tuyas arriba.
              </p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-60 overflow-y-auto pr-1">
                {candidatePool.map((candUrl, cIdx) => {
                  const chosenPos = draftImages.indexOf(candUrl);
                  const isChosen = chosenPos !== -1;
                  return (
                    <button
                      key={`${cIdx}-${candUrl.slice(0, 45)}`}
                      type="button"
                      onClick={() => handlePickCandidateInModal(candUrl)}
                      className={cn(
                        "group relative aspect-video overflow-hidden rounded-lg border bg-[#05080f] transition-all",
                        isChosen
                          ? "border-emerald-400 ring-2 ring-emerald-400/40"
                          : "border-slate-800 hover:border-cyan-400",
                      )}
                    >
                      <SafeCoverImage
                        src={candUrl}
                        width={320}
                        alt={`Candidata ${cIdx + 1}`}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      {isChosen ? (
                        <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-0.5 rounded-full bg-emerald-500 px-1.5 py-0.5 text-[9px] font-bold text-slate-950">
                          <Check className="h-2.5 w-2.5" /> #{chosenPos + 1}
                        </span>
                      ) : activeReplaceSlot !== null ? (
                        <span className="absolute inset-x-0 bottom-0 bg-amber-400/90 py-0.5 text-[9px] font-bold text-slate-950 opacity-0 transition-opacity group-hover:opacity-100">
                          Usar en #{activeReplaceSlot + 1}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-cyan-500/15 pt-3">
            <button
              type="button"
              onClick={() => setManagerOpen(false)}
              className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={savingShots}
              data-testid="save-screenshots-selection-button"
              onClick={handleSaveModalChanges}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              {savingShots ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Guardar selección ({draftImages.length}/9)
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
