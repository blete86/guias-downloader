import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Download,
  FileJson,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Copy,
  Edit3,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Search,
  Sparkles,
  Upload,
  Wifi,
  X,
} from "lucide-react";
import {
  applyConfirmedTrophyNameFixes,
  applyImportedTrophyIconsPayload,
  buildFallbackTrophySiteUrls,
  resolveDirectTrophySiteUrls,
  completeAndExpandTrophiesWithAi,
  enrichCachedTrophiesIconsInBackground,
  extractAndApplyTrophiesFromSourceUrl,
  fetchAndSaveSingleTrophyHowTo,
  fetchSingleTrophyHowTo,
  getOrFetchGameTrophies,
  reviewMissingTrophyIconsInteractive,
  saveManualPlatinumSpecs,
  saveSingleTrophyIconChoice,
  toggleLockDetectedGameTrophies,
  triggerDownload,
} from "../lib/api";
import { buildIconExtractionAiTemplate, prepareManualGamesJsonPreview } from "../lib/manualGameImporter";
import JsonImportPreviewModal from "./JsonImportPreviewModal";
import JsonBypassConfirmDialog from "./JsonBypassConfirmDialog";
import { getManualAiOnlyMode, hasGeminiApiKey } from "../lib/geminiAi";
import { APP_VERSION, notifyAppEvent } from "../lib/appLogger";
import SafeCoverImage from "./SafeCoverImage";
import { GeminiStarGlyph } from "./Stats";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { cn, normalize } from "../lib/utils";

export function TrophyCupIcon({ grade = "bronze", className = "h-6 w-6" }) {
  if (grade === "platinum") {
    return (
      <svg viewBox="0 0 36 36" className={className} aria-label="Copa Platino">
        <defs>
          <linearGradient id="plat-outer" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#e0f2fe" />
            <stop offset="45%" stopColor="#60a5fa" />
            <stop offset="80%" stopColor="#1d4ed8" />
            <stop offset="100%" stopColor="#dbeafe" />
          </linearGradient>
          <radialGradient id="plat-orb" cx="40%" cy="35%" r="60%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="55%" stopColor="#bae6fd" />
            <stop offset="100%" stopColor="#2563eb" />
          </radialGradient>
        </defs>
        <path
          d="M9 8C5.5 11 5.5 19.5 11.5 23.5L15 25.5L13 30H23L21 25.5L24.5 23.5C30.5 19.5 30.5 11 27 8C25 13 24 18 18 21C12 18 11 13 9 8Z"
          fill="url(#plat-outer)"
          stroke="#1e3a8a"
          strokeWidth="1"
        />
        <circle cx="18" cy="14" r="6.2" fill="url(#plat-orb)" stroke="#93c5fd" strokeWidth="0.9" />
        <path d="M14 12.5C16 10.5 20 10.5 22 12.5" stroke="#ffffff" strokeWidth="1.1" fill="none" strokeLinecap="round" />
        <rect x="11.5" y="30" width="13" height="2.8" rx="1.2" fill="#cbd5e1" stroke="#475569" strokeWidth="0.8" />
      </svg>
    );
  }

  const palettes = {
    gold: { id: "gold-cup", c1: "#fef08a", c2: "#eab308", c3: "#a16207", stroke: "#854d0e" },
    silver: { id: "silver-cup", c1: "#f8fafc", c2: "#cbd5e1", c3: "#64748b", stroke: "#475569" },
    bronze: { id: "bronze-cup", c1: "#fed7aa", c2: "#ea580c", c3: "#7c2d12", stroke: "#7c2d12" },
  };
  const p = palettes[grade] || palettes.bronze;

  return (
    <svg viewBox="0 0 36 36" className={className} aria-label={`Copa ${grade}`}>
      <defs>
        <linearGradient id={p.id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={p.c1} />
          <stop offset="50%" stopColor={p.c2} />
          <stop offset="100%" stopColor={p.c3} />
        </linearGradient>
      </defs>
      <path
        d="M11 9H7.5C5.6 9 4.8 11.2 5.5 13.5C6.3 16.2 8.8 18.5 12 18.8"
        fill="none"
        stroke={`url(#${p.id})`}
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <path
        d="M25 9H28.5C30.4 9 31.2 11.2 30.5 13.5C29.7 16.2 27.2 18.5 24 18.8"
        fill="none"
        stroke={`url(#${p.id})`}
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <path
        d="M10.5 6.5H25.5V14.5C25.5 19.5 22.2 22.8 18 23.2C13.8 22.8 10.5 19.5 10.5 14.5V6.5Z"
        fill={`url(#${p.id})`}
        stroke={p.stroke}
        strokeWidth="0.9"
      />
      <path d="M13.5 8.5V15C13.5 17.5 14.6 19.5 16 20.5" stroke="#ffffff" strokeOpacity="0.65" strokeWidth="1.3" fill="none" strokeLinecap="round" />
      <path d="M16.3 23H19.7L21 28.5H15L16.3 23Z" fill={`url(#${p.id})`} stroke={p.stroke} strokeWidth="0.8" />
      <rect x="12" y="28.5" width="12" height="3" rx="1.2" fill={`url(#${p.id})`} stroke={p.stroke} strokeWidth="0.8" />
    </svg>
  );
}

const GRADE_META = {
  platinum: { label: "Platino", badge: "border-sky-400/40 bg-sky-500/10 text-sky-300" },
  gold: { label: "Oro", badge: "border-amber-400/40 bg-amber-500/10 text-amber-300" },
  silver: { label: "Plata", badge: "border-slate-300/40 bg-slate-400/10 text-slate-200" },
  bronze: { label: "Bronce", badge: "border-orange-500/40 bg-orange-500/10 text-orange-300" },
};

// ----------------------------------------------------------------------------
// Extractor Universal de Icono Arrastrado o Pegado desde otra web (ej. psn.gg) o Archivo Local
// ----------------------------------------------------------------------------

function cleanExtractedImageUrl(rawUrl = "") {
  let u = String(rawUrl || "").trim();
  if (!u) return "";
  if (u.startsWith("data:image/")) return u;
  if (u.startsWith("//")) u = `https:${u}`;
  if (!/^https?:\/\//i.test(u)) return "";

  try {
    const parsed = new URL(u);
    // Si la web origen (ej. psn.gg con Next.js) usa /_next/image?url=..., extraer la URL real de máxima calidad
    if (parsed.pathname.includes("/_next/image") && parsed.searchParams.get("url")) {
      const inner = parsed.searchParams.get("url");
      return new URL(inner, parsed.origin).href;
    }
    return parsed.href;
  } catch {
    return "";
  }
}

function resizeImageFileToCompactWebpDataUrl(file, targetSize = 112) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error("Formato de imagen no soportado."));
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = targetSize;
          canvas.height = targetSize;
          const ctx = canvas.getContext("2d");
          // Recorte centrado cuadrado (object-cover) para que encaje exacto en el marco del trofeo
          const scale = Math.max(targetSize / img.width, targetSize / img.height);
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          const dx = (targetSize - drawW) / 2;
          const dy = (targetSize - drawH) / 2;
          ctx.clearRect(0, 0, targetSize, targetSize);
          ctx.drawImage(img, dx, dy, drawW, drawH);
          const webp = canvas.toDataURL("image/webp", 0.88);
          resolve(webp.startsWith("data:image/") ? webp : canvas.toDataURL("image/png"));
        } catch (err) {
          reject(err);
        }
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

async function extractIconFromDataTransfer(dt) {
  if (!dt) return "";

  // 1) PRIORIDAD MÁXIMA: Leer `text/html` primero!
  // Si en psn.gg u otra web el icono está dentro de un enlace `<a href="..."><img src="..." srcset="..."></a>`,
  // `text/uri-list` trae la página HTML en lugar del PNG, mientras que `text/html` SIEMPRE contiene el `<img>` real!
  const htmlData = dt.getData?.("text/html") || "";
  if (htmlData && /<img\b/i.test(htmlData)) {
    try {
      const doc = new DOMParser().parseFromString(htmlData, "text/html");
      const img = doc.querySelector("img");
      if (img) {
        const bestFromSrcset = (img.getAttribute("srcset") || "")
          .split(",")
          .map((s) => s.trim().split(/\s+/)[0])
          .filter(Boolean)
          .pop();
        const rawCandidate =
          bestFromSrcset ||
          img.getAttribute("data-src") ||
          img.getAttribute("src") ||
          "";
        const cleaned = cleanExtractedImageUrl(rawCandidate);
        if (cleaned) return cleaned;
      }
    } catch {
      // continuar
    }
  }

  // 2) Si arrastró o pegó un archivo de imagen real (desde escritorio o portapapeles de imagen)
  const files = Array.from(dt.files || []);
  const imgFile = files.find((f) => f?.type?.startsWith("image/"));
  if (imgFile) {
    try {
      return await resizeImageFileToCompactWebpDataUrl(imgFile, 112);
    } catch {
      // continuar
    }
  }

  // 3) Leer `text/uri-list` o `text/plain` (URL directa de imagen arrastrada o copiada)
  const rawUri = (dt.getData?.("text/uri-list") || dt.getData?.("text/plain") || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));

  if (rawUri) {
    const cleaned = cleanExtractedImageUrl(rawUri);
    // Evitar guardar por error la URL de una página web completa que no sea imagen si arrastró un enlace de texto
    if (
      cleaned &&
      (cleaned.startsWith("data:image/") ||
        /\.(?:png|jpe?g|webp|gif|avif)(?:\?|$)/i.test(cleaned) ||
        /image\.api\.playstation\.com|playstation\.net|psnprofiles\.com|exophase\.com|psn\.gg|wsrv\.nl|truetrophies\.com/i.test(
          cleaned,
        ))
    ) {
      return cleaned;
    }
  }

  return "";
}

function ProvenanceSymbolBadge({ sourceType }) {
  if (!sourceType) return null;
  if (sourceType === "both") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1" data-testid="provenance-both-symbols">
        <span
          title="Contiene explicación de Guía verificada"
          aria-label="Guía verificada"
          className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-cyan-400/40 bg-cyan-500/10 text-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.18)]"
        >
          <BookOpen className="h-3 w-3" />
        </span>
        <span
          title="Contiene ampliación generada con IA"
          aria-label="Ampliado con IA"
          className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-fuchsia-400/40 bg-fuchsia-500/10 shadow-[0_0_10px_rgba(168,85,247,0.22)]"
        >
          <GeminiStarGlyph className="h-3 w-3" />
        </span>
      </span>
    );
  }
  if (sourceType === "guide") {
    return (
      <span
        data-testid="provenance-guide-symbol"
        title="Guía verificada"
        aria-label="Guía verificada"
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-cyan-400/40 bg-cyan-500/10 text-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.18)]"
      >
        <BookOpen className="h-3 w-3" />
      </span>
    );
  }
  return (
    <span
      data-testid="provenance-ai-symbol"
      title="Generado con IA"
      aria-label="Generado con IA"
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-fuchsia-400/35 bg-fuchsia-500/10 shadow-[0_0_10px_rgba(168,85,247,0.22)]"
    >
      <GeminiStarGlyph className="h-3 w-3" />
    </span>
  );
}

function TrophyItemCard({
  trophy,
  completed,
  sourceLabel,
  aiAvailable,
  isJsonListProtected = false,
  onToggleDone,
  onRequestSingleAiHowTo,
  onDirectIconDrop,
  onOpenQuickIconEditor,
}) {
  const [expanded, setExpanded] = useState(false);
  const [extraText, setExtraText] = useState(null);
  const [loadingExtra, setLoadingExtra] = useState(false);
  const [askingSingleAi, setAskingSingleAi] = useState(false);
  const [iconFailed, setIconFailed] = useState(false);
  const [iconLoaded, setIconLoaded] = useState(false);
  const [isDragOverIcon, setIsDragOverIcon] = useState(false);
  const [justDroppedOk, setJustDroppedOk] = useState(false);

  const meta = GRADE_META[trophy.grade] || GRADE_META.bronze;

  useEffect(() => {
    setIconFailed(false);
    setIconLoaded(false);
    if (!trophy.iconUrl) return undefined;
    if (trophy.iconUrl.startsWith("data:image/")) {
      setIconLoaded(true);
      return undefined;
    }
    const timer = setTimeout(() => {
      setIconLoaded((loaded) => {
        if (!loaded) setIconFailed(true);
        return loaded;
      });
    }, 4000);
    return () => clearTimeout(timer);
  }, [trophy.iconUrl]);

  const handleExpand = async () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !trophy.howTo && trophy.detailUrl && extraText === null && !loadingExtra) {
      setLoadingExtra(true);
      try {
        const detailed = await fetchSingleTrophyHowTo(trophy.detailUrl, trophy.name);
        setExtraText(detailed || "");
      } catch {
        setExtraText("");
      } finally {
        setLoadingExtra(false);
      }
    }
  };

  const handleAskSingleAi = async (expandGuide = false) => {
    if (askingSingleAi || !onRequestSingleAiHowTo) return;
    setAskingSingleAi(true);
    setExpanded(true);
    try {
      await onRequestSingleAiHowTo(trophy, { expandExistingGuide: expandGuide });
    } catch (err) {
      notifyAppEvent(err?.message || "No se pudo ampliar la explicación con IA.", "err");
    } finally {
      setAskingSingleAi(false);
    }
  };

  const handleIconDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (!isDragOverIcon) setIsDragOverIcon(true);
  };

  const handleIconDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOverIcon(false);
  };

  const handleIconDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOverIcon(false);
    if (!onDirectIconDrop) return;
    const extracted = await extractIconFromDataTransfer(e.dataTransfer);
    if (extracted) {
      await onDirectIconDrop(trophy.id, extracted);
      setJustDroppedOk(true);
      setTimeout(() => setJustDroppedOk(false), 1600);
    }
  };

  const isPureAiLegacy = trophy.howToSource === "ai" && !trophy.guideHowTo && !trophy.detailUrl && !extraText;
  const guideExplanation = (
    trophy.guideHowTo ||
    extraText ||
    (!isPureAiLegacy ? trophy.howTo : "") ||
    ""
  ).trim();
  const aiExplanation = (
    trophy.aiHowTo ||
    (isPureAiLegacy ? trophy.howTo : "") ||
    ""
  ).trim();

  const hasGuideOrExplanation = Boolean(guideExplanation || aiExplanation || trophy.detailUrl);
  const provenanceType =
    guideExplanation && aiExplanation
      ? "both"
      : guideExplanation || trophy.detailUrl
        ? "guide"
        : aiExplanation
          ? "ai"
          : null;

  return (
    <div
      data-testid="trophy-card"
      onDragOver={handleIconDragOver}
      onDragLeave={handleIconDragLeave}
      onDrop={handleIconDrop}
      className={cn(
        "rounded-xl border px-3 sm:px-4 py-3 sm:py-3.5 transition-all",
        isDragOverIcon
          ? "border-cyan-300 bg-cyan-500/15 ring-2 ring-cyan-400/60 shadow-[0_0_24px_rgba(0,240,255,0.35)]"
          : completed
            ? "border-emerald-500/40 bg-emerald-500/5"
            : "border-cyan-500/15 bg-[#0b111c]/75 hover:border-cyan-500/35",
      )}
    >
      <div className="flex items-start justify-between gap-2.5 sm:gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => onToggleDone(trophy)}
            aria-label={completed ? `Desmarcar ${trophy.name}` : `Marcar ${trophy.name}`}
            title={
              trophy.grade === "platinum"
                ? completed
                  ? "Desmarcar Platino y restaurar trofeos previos"
                  : "Marcar Platino (marca todos los trofeos)"
                : completed
                  ? "Marcar trofeo como pendiente"
                  : "Marcar trofeo como conseguido"
            }
            className="mt-1 shrink-0 text-slate-400 hover:text-emerald-400 transition-colors"
          >
            {completed ? <CheckCircle2 className="h-5 w-5 text-emerald-400" /> : <Circle className="h-5 w-5" />}
          </button>

          {/* Recuadro del icono: soporta ARRASTRAR Y SOLTAR directo desde psn.gg u otra web + CLIC para cambiar/pegar icono */}
          <button
            type="button"
            data-testid="trophy-icon-dropzone"
            onClick={() => onOpenQuickIconEditor?.(trophy)}
            onDragOver={onDirectIconDrop ? handleIconDragOver : undefined}
            onDragLeave={onDirectIconDrop ? handleIconDragLeave : undefined}
            onDrop={onDirectIconDrop ? handleIconDrop : undefined}
            title={
              onOpenQuickIconEditor
                ? "Arrastra aquí un icono o haz clic para asignarlo manualmente"
                : trophy.name
            }
            className={cn(
              "group/icon relative h-11 w-11 sm:h-12 sm:w-12 shrink-0 overflow-hidden rounded-xl border bg-[#070a10] shadow-[0_4px_12px_rgba(0,0,0,0.65)] flex items-center justify-center transition-all focus:outline-none",
              onOpenQuickIconEditor ? "cursor-pointer" : "cursor-default",
              isDragOverIcon
                ? "scale-110 border-cyan-300 ring-2 ring-cyan-400 shadow-[0_0_20px_rgba(0,240,255,0.6)]"
                : justDroppedOk
                  ? "border-emerald-400 ring-2 ring-emerald-400/60"
                  : onOpenQuickIconEditor
                    ? "border-cyan-400/25 hover:border-cyan-400/75"
                    : "border-cyan-400/20",
            )}
          >
            {(!trophy.iconUrl || iconFailed || !iconLoaded) && (
              <TrophyCupIcon grade={trophy.grade} className="h-7 w-7" />
            )}
            {trophy.iconUrl && !iconFailed && (
              <SafeCoverImage
                src={trophy.iconUrl}
                width={128}
                alt={trophy.name}
                loading="lazy"
                onLoad={() => setIconLoaded(true)}
                onAllFailed={() => setIconFailed(true)}
                className={cn(
                  "absolute inset-0 h-full w-full object-cover transition-opacity duration-200 pointer-events-none",
                  iconLoaded ? "opacity-100" : "opacity-0",
                )}
              />
            )}
            {isDragOverIcon ? (
              <span className="absolute inset-0 flex items-center justify-center bg-cyan-950/80 text-cyan-200">
                <Upload className="h-4 w-4 animate-bounce" />
              </span>
            ) : justDroppedOk ? (
              <span className="absolute inset-0 flex items-center justify-center bg-emerald-950/75 text-emerald-300">
                <Check className="h-4 w-4" />
              </span>
            ) : onOpenQuickIconEditor ? (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition-opacity group-hover/icon:opacity-100">
                <ImageIcon className="h-3.5 w-3.5 text-cyan-300" />
              </span>
            ) : null}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h4
                className={cn(
                  "font-heading text-sm sm:text-base font-bold tracking-tight break-words",
                  completed ? "line-through text-slate-400" : "text-white",
                )}
              >
                {trophy.name}
              </h4>
              <span className={cn("rounded-md border px-1.5 py-0.5 text-[10px] font-mono2 uppercase", meta.badge)}>
                {meta.label}
              </span>
              {trophy.tags?.map((tag) => (
                <span
                  key={tag}
                  className={cn(
                    "rounded-md border px-1.5 py-0.5 text-[10px] font-mono2 uppercase",
                    tag === "Perdible"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      : "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
                  )}
                >
                  {tag}
                </span>
              ))}
              {provenanceType && <ProvenanceSymbolBadge sourceType={provenanceType} />}
            </div>

            {trophy.requirement && (
              <p className="mt-1 text-xs sm:text-sm text-slate-300 break-words">{trophy.requirement}</p>
            )}
          </div>
        </div>

        {hasGuideOrExplanation ? (
          <button
            type="button"
            onClick={handleExpand}
            data-testid="trophy-expand-button"
            aria-label={expanded ? "Ocultar explicación" : "Cómo lograrlo"}
            className="shrink-0 inline-flex items-center justify-center gap-1 rounded-full border border-cyan-500/35 p-2 sm:px-2.5 sm:py-1 text-xs text-cyan-300 hover:bg-cyan-500/15 transition-colors"
          >
            {expanded ? (
              <>
                <span className="hidden sm:inline">Ocultar</span>
                <ChevronUp className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              </>
            ) : (
              <>
                <span className="hidden sm:inline">Cómo lograrlo</span>
                <ChevronDown className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              </>
            )}
          </button>
        ) : aiAvailable && onRequestSingleAiHowTo ? (
          <button
            type="button"
            onClick={() => handleAskSingleAi(false)}
            disabled={askingSingleAi}
            data-testid="trophy-ask-single-ai-button"
            title="Consultar cómo lograr este trofeo concreto (Web / IA)"
            aria-label="Consultar cómo lograr este trofeo"
            className="shrink-0 inline-flex items-center justify-center gap-1 rounded-full border border-fuchsia-400/35 bg-fuchsia-500/10 p-2 sm:px-2.5 sm:py-1 text-xs text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-50 transition-colors"
          >
            {askingSingleAi ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
            ) : (
              <GeminiStarGlyph className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Consultar</span>
          </button>
        ) : null}
      </div>

      {expanded && (
        <div className="mt-3 sm:ml-14 rounded-xl border border-cyan-500/20 bg-[#070a10]/85 p-3 sm:p-3.5 text-xs text-slate-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
              Cómo conseguir este trofeo
            </p>
            <div className="flex items-center gap-2">
              {aiAvailable && onRequestSingleAiHowTo && !askingSingleAi && trophy.grade !== "platinum" && (
                <button
                  type="button"
                  data-testid="expand-single-guide-with-ai-btn"
                  onClick={() => handleAskSingleAi(true)}
                  className="inline-flex items-center gap-1 rounded-full border border-fuchsia-400/40 bg-fuchsia-500/12 px-2.5 py-0.5 text-[10px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/25 transition-colors"
                >
                  <GeminiStarGlyph className="h-3 w-3" />
                  <span>{aiExplanation ? "Ampliar más con IA" : "Ampliar con IA"}</span>
                </button>
              )}
              {provenanceType && <ProvenanceSymbolBadge sourceType={provenanceType} />}
            </div>
          </div>

          {loadingExtra && !guideExplanation && (
            <div className="flex items-center gap-2 py-1.5 text-cyan-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Cargando explicación de la guía…</span>
            </div>
          )}

          {guideExplanation && (
            <div
              data-testid="howto-guide-block"
              className="rounded-lg border border-cyan-400/30 bg-cyan-500/[0.06] p-2.5 space-y-1.5"
            >
              <div className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded border border-cyan-400/40 bg-cyan-500/15 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase tracking-wider text-cyan-200">
                  <BookOpen className="h-2.5 w-2.5 text-cyan-300" />
                  Parte de Guía
                </span>
              </div>
              <p className="whitespace-pre-line leading-relaxed text-slate-200 break-words">{guideExplanation}</p>
            </div>
          )}

          {aiExplanation && (
            <div
              data-testid="howto-ai-block"
              className="rounded-lg border border-fuchsia-400/35 bg-fuchsia-500/[0.07] p-2.5 space-y-1.5"
            >
              <div className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded border border-fuchsia-400/45 bg-fuchsia-500/15 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase tracking-wider text-fuchsia-200">
                  <GeminiStarGlyph className="h-2.5 w-2.5" />
                  {guideExplanation ? "Ampliación IA" : "Parte de IA"}
                </span>
              </div>
              <p className="whitespace-pre-line leading-relaxed text-slate-200 break-words">{aiExplanation}</p>
            </div>
          )}

          {askingSingleAi && (
            <div className="flex items-center gap-2 py-1.5 text-fuchsia-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{guideExplanation ? "Ampliando información con IA (conservando la guía)…" : "Consultando con IA…"}</span>
            </div>
          )}

          {!loadingExtra && !askingSingleAi && !guideExplanation && !aiExplanation && (
            <p className="text-slate-400">
              {trophy.requirement || "No se encontró guía verificada adicional para este trofeo."}
            </p>
          )}

          {trophy.detailUrl && (
            <div className="pt-0.5">
              <a
                href={trophy.detailUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
              >
                Ver detalle en {sourceLabel || "fuente original"} <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function parseEffectiveDlcAndCleanTrophy(t) {
  if (!t) return t;
  if (t.dlcGroup) return t;
  const req = String(t.requirement || "");
  const how = String(t.howTo || "");
  const m =
    req.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i) ||
    how.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i);
  if (!m) return t;
  const extractedDlc = (m[1] || "Contenido descargable").trim();
  return {
    ...t,
    dlcGroup: extractedDlc,
    requirement: req.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim(),
    howTo: how.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim(),
  };
}

export default function TrophiesSection({
  game,
  fichaLocked = false,
  onGameFichaUpdated = null,
  onTrophiesStateChange = null,
  onOpenAiCompletionModal = null,
  aiTasksRequest = null,
  explicitPsConsole,
  fullRefreshRev = 0,
  manualTrophiesAiRev = 0,
  manualIconsOnlyRev = 0,
  fichaJsonRev = 0,
  completedTrophies = [],
  onToggleTrophyItem,
  onOpenSettings,
}) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updatingMissing, setUpdatingMissing] = useState(false);
  const [aiExpandProgress, setAiExpandProgress] = useState(null);
  const [searchingIcons, setSearchingIcons] = useState(false);
  const [query, setQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("all");

  // Estado de expansión/contracción de cada bloque DLC (por defecto expandidos)
  const [collapsedDlcs, setCollapsedDlcs] = useState({});

  // Menú desplegable del botón "Iconos" + Modales de Opción 1 (JSON/IA) y Opción 2 (Extractor URL LaPS4)
  const [iconsMenuOpen, setIconsMenuOpen] = useState(false);
  const iconsMenuRef = useRef(null);
  const jsonUploadInputRef = useRef(null);
  const [directSiteUrls, setDirectSiteUrls] = useState(() =>
    buildFallbackTrophySiteUrls(game, null, explicitPsConsole || "PS5"),
  );
  const [resolvingSiteUrls, setResolvingSiteUrls] = useState(false);
  const [copiedSiteKey, setCopiedSiteKey] = useState(null);

  const [option1Open, setOption1Open] = useState(false);
  const [option1DropActive, setOption1DropActive] = useState(false);
  const [importingJsonBusy, setImportingJsonBusy] = useState(false);
  const [option1PreviewDrafts, setOption1PreviewDrafts] = useState(null);

  const [option2Open, setOption2Open] = useState(false);
  const [extractorInput, setExtractorInput] = useState("");
  const [extractorConsole, setExtractorConsole] = useState("PS5");
  const [extractorBusy, setExtractorBusy] = useState(false);
  const [lastExtractedPayload, setLastExtractedPayload] = useState(null);

  // Ventana Emergente Interactiva "Asignar Icono Real de Trofeo"
  const [iconReviewOpen, setIconReviewOpen] = useState(false);
  const [iconReviewQueue, setIconReviewQueue] = useState([]);
  const [iconReviewStep, setIconReviewStep] = useState(0);
  const [allPoolIcons, setAllPoolIcons] = useState([]);
  const [showFullIconPool, setShowFullIconPool] = useState(false);
  const [selectedCandidateUrl, setSelectedCandidateUrl] = useState("");
  const [manualIconUrlInput, setManualIconUrlInput] = useState("");
  const [editableTrophyName, setEditableTrophyName] = useState("");
  const [editableTrophyTags, setEditableTrophyTags] = useState([]);
  const [customSourcePageUrl, setCustomSourcePageUrl] = useState("");
  const [loadingCustomSource, setLoadingCustomSource] = useState(false);
  const [modalDragActive, setModalDragActive] = useState(false);
  const [savingIconChoice, setSavingIconChoice] = useState(false);

  // Ventana emergente de confirmación de nombres de trofeos detectados por IA como incorrectos
  const [nameReviewOpen, setNameReviewOpen] = useState(false);
  const [nameSuggestionsQueue, setNameSuggestionsQueue] = useState([]);
  const [nameDecisions, setNameDecisions] = useState({});
  const [savingNameFixes, setSavingNameFixes] = useState(false);

  // Edición manual de "Datos del Platino"
  const [editingPlatSpecs, setEditingPlatSpecs] = useState(false);
  const [platSpecsForm, setPlatSpecsForm] = useState({
    hours: "",
    difficulty: "",
    minPlaythroughs: "",
    onlineTrophies: "",
    missableTrophies: "",
    difficultyAffects: "",
    cheatsAffect: "",
    requiresPsPlus: "",
  });
  const [savingPlatSpecs, setSavingPlatSpecs] = useState(false);

  const mountedRef = useRef(true);
  const activeGameUrlRef = useRef(game?.url || "");
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    activeGameUrlRef.current = game?.url || "";
    setEditingPlatSpecs(false);
  }, [game?.url]);
  const [trophyBypassPrompt, setTrophyBypassPrompt] = useState(null);

  const aiReady = hasGeminiApiKey();

  useEffect(() => {
    onTrophiesStateChange?.(data);
  }, [data]);

  useEffect(() => {
    if (fichaLocked) {
      setIconsMenuOpen(false);
      setOption1Open(false);
      setOption1PreviewDrafts(null);
      setOption2Open(false);
      setIconReviewOpen(false);
      setNameReviewOpen(false);
      setTrophyBypassPrompt(null);
      setEditingPlatSpecs(false);
    }
  }, [fichaLocked]);

  // Cerrar desplegable de Iconos al hacer clic fuera
  useEffect(() => {
    if (!iconsMenuOpen) return undefined;
    const onDocClick = (e) => {
      if (iconsMenuRef.current && !iconsMenuRef.current.contains(e.target)) {
        setIconsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [iconsMenuOpen]);

  // Actualizar URLs base al cambiar de juego/consola y verificar URLs exactas de Exophase.com y LaPS4 al abrir el desplegable
  useEffect(() => {
    const pref = explicitPsConsole || data?.consoleBadge || "PS5";
    setDirectSiteUrls(buildFallbackTrophySiteUrls(game, data, pref));
    setCopiedSiteKey(null);
  }, [game?.url, game?.title, game?.english_title, data?.sourceUrl, data?.psnEnglishTitle, data?.consoleBadge, explicitPsConsole]);

  useEffect(() => {
    if (!iconsMenuOpen || !game?.title) return undefined;
    let cancelled = false;
    const pref = explicitPsConsole || data?.consoleBadge || "PS5";
    setResolvingSiteUrls(true);
    resolveDirectTrophySiteUrls(game, data, pref)
      .then((res) => {
        if (!cancelled && res) setDirectSiteUrls(res);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setResolvingSiteUrls(false);
      });
    return () => {
      cancelled = true;
    };
  }, [iconsMenuOpen, game, data, explicitPsConsole]);

  const handleCopyTrophySiteUrl = async (e, key, urlValue) => {
    e.preventDefault();
    e.stopPropagation();
    if (!urlValue) return;
    try {
      await navigator.clipboard.writeText(urlValue);
      setCopiedSiteKey(key);
      setTimeout(() => setCopiedSiteKey((cur) => (cur === key ? null : cur)), 2000);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    let cancelled = false;
    const isFullReset = fullRefreshRev > 0;
    setLoading(true);
    if (isFullReset) setData(null);
    setLoadError(null);
    setQuery("");
    setGradeFilter("all");
    setCollapsedDlcs({});
    setIconReviewOpen(false);
    setIconsMenuOpen(false);
    setLastExtractedPayload(null);

    getOrFetchGameTrophies(game, isFullReset ? "full_reset" : "cached", {
      manualAi: isFullReset,
      onPartialData: (partial) => {
        if (!cancelled && partial?.trophies?.length) {
          setData(partial);
          setLoading(false);
        }
      },
    })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        // No lanzar enriquecimiento automático si el juego está bloqueado o si todos los huecos están bloqueados
        if (
          res &&
          !fichaLocked &&
          !res.auto_locked &&
          !res.manual_override &&
          !game?.manual_json_override &&
          !res.iconsResolved &&
          res.trophies?.some((t) => !t.iconUrl && !t.iconLocked)
        ) {
          enrichCachedTrophiesIconsInBackground(game, res).then((withIcons) => {
            if (!cancelled && withIcons) setData(withIcons);
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err?.message || null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [game?.url, fullRefreshRev, fichaJsonRev]);

  // Normalizar en memoria cualquier trofeo previo que llevara `[DLC: Nombre]` dentro del texto
  const allTrophiesList = useMemo(
    () => (data?.trophies || []).map(parseEffectiveDlcAndCleanTrophy),
    [data],
  );

  const usedIconsSet = useMemo(() => {
    const s = new Set();
    for (const t of allTrophiesList) {
      if (t?.iconUrl) s.add(t.iconUrl);
      if (t?.iconSourceUrl) s.add(t.iconSourceUrl);
    }
    return s;
  }, [allTrophiesList]);

  const availablePoolIcons = useMemo(
    () => allPoolIcons.filter((item) => item?.iconUrl && !usedIconsSet.has(item.iconUrl)),
    [allPoolIcons, usedIconsSet],
  );

  const openInteractiveIconQueue = (queue, poolIcons) => {
    if (!queue?.length) return;
    setIconReviewQueue(queue);
    setAllPoolIcons(poolIcons || []);
    setIconReviewStep(0);
    setShowFullIconPool(false);
    setManualIconUrlInput("");
    setEditableTrophyName(queue[0]?.trophyName || "");
    setEditableTrophyTags(Array.isArray(queue[0]?.trophyTags) ? queue[0].trophyTags : (allTrophiesList.find((t) => t.id === queue[0]?.trophyId)?.tags || []));
    setSelectedCandidateUrl(queue[0]?.suggestions?.[0]?.iconUrl || "");
    setIconReviewOpen(true);
  };

  const handleDirectCardIconDrop = async (trophyId, extractedIconUrl) => {
    if (!data || !trophyId || !extractedIconUrl) return;
    const targetName = allTrophiesList.find((t) => t.id === trophyId)?.name || "trofeo";
    const updated = await saveSingleTrophyIconChoice(game.url, data, trophyId, extractedIconUrl);
    setData(updated);
    setIconReviewQueue((prev) =>
      prev
        .filter((item) => item.trophyId !== trophyId)
        .map((item) => ({
          ...item,
          suggestions: (item.suggestions || []).filter((s) => s.iconUrl !== extractedIconUrl),
        })),
    );
    notifyAppEvent(`Icono guardado y bloqueado internamente en «${targetName}».`, "ok");
  };

  // Al pinchar en el icono de un trofeo concreto se abre "Asignar Icono Real de Trofeo", único lugar donde se informa si está bloqueado
  const handleOpenQuickSingleIconEditor = (trophy) => {
    if (!allTrophiesList.length || !trophy) return;
    const idx = allTrophiesList.findIndex((t) => t.id === trophy.id);
    const unusedPool = allPoolIcons.filter(
      (p) => p?.iconUrl && (!usedIconsSet.has(p.iconUrl) || p.iconUrl === trophy.iconSourceUrl || p.iconUrl === trophy.iconUrl),
    );
    const singleQueueItem = {
      trophyId: trophy.id,
      trophyIndex: idx >= 0 ? idx + 1 : 1,
      trophyName: trophy.name,
      trophyEnName: trophy.enName || "",
      trophyGrade: trophy.grade,
      trophyRequirement: trophy.requirement || "",
      trophyTags: Array.isArray(trophy.tags) ? [...trophy.tags] : [],
      dlcGroup: trophy.dlcGroup || null,
      isLocked: Boolean(trophy.iconLocked || data?.auto_locked),
      currentIconUrl: trophy.iconUrl || "",
      suggestions: unusedPool.slice(0, 8).map((p) => ({
        name: p.name || "Icono PSN",
        requirement: p.requirement || "",
        iconUrl: p.iconUrl,
        score: 0.85,
        reason: "Catálogo disponible de este juego",
      })),
    };
    setIconReviewQueue([singleQueueItem]);
    setIconReviewStep(0);
    setShowFullIconPool(unusedPool.length > 0);
    setManualIconUrlInput("");
    setEditableTrophyName(trophy.name || "");
    setEditableTrophyTags(Array.isArray(trophy.tags) ? [...trophy.tags] : []);
    setSelectedCandidateUrl(unusedPool[0]?.iconUrl || trophy.iconUrl || "");
    setIconReviewOpen(true);
  };

  const handleManualIconsOnly = async (explicitSourceUrl = "", { bypassJson = false } = {}) => {
    setIconsMenuOpen(false);
    if (searchingIcons || updatingMissing || loading || !allTrophiesList.length) return;
    const cleanExplicit = typeof explicitSourceUrl === "string" ? explicitSourceUrl.trim() : "";

    const missingUnlocked = allTrophiesList.filter(
      (t) => !t.iconUrl && !t.iconLocked && !t.jsonProtectedFields?.iconUrl,
    ).length;
    const hasJsonIcons = Boolean(
      data?.manual_override || allTrophiesList.some((t) => Boolean(t.iconUrl && t.jsonProtectedFields?.iconUrl)),
    );

    if (!bypassJson && missingUnlocked === 0 && hasJsonIcons && !cleanExplicit) {
      setTrophyBypassPrompt({
        label: "Iconos de trofeos protegidos por JSON",
        detail:
          "Los iconos actuales de esta ficha proceden de un archivo JSON y están protegidos. Puedes saltarte la protección puntualmente para volver a buscarlos/emparejarlos ahora.",
        onConfirm: () => handleManualIconsOnly(cleanExplicit, { bypassJson: true }),
      });
      return;
    }

    setSearchingIcons(true);
    if (cleanExplicit) setLoadingCustomSource(true);
    setLoadError(null);

    try {
      if (!bypassJson && missingUnlocked === 0 && !cleanExplicit) {
        handleOpenQuickSingleIconEditor(allTrophiesList[0]);
        return;
      }

      const reviewRes = await reviewMissingTrophyIconsInteractive(game, data, {
        customSourceUrl: cleanExplicit,
        bypassJsonProtection: bypassJson,
      });
      const latestData = reviewRes.updatedData || data;
      setData(latestData);
      if (reviewRes.allPoolIcons?.length) {
        setAllPoolIcons(reviewRes.allPoolIcons);
      }

      if (reviewRes.ambiguousQueue?.length > 0) {
        openInteractiveIconQueue(reviewRes.ambiguousQueue, reviewRes.allPoolIcons);
        const foundAnyCandidates = (reviewRes.allPoolIcons?.length || 0) > 0;
        notifyAppEvent(
          foundAnyCandidates
            ? reviewRes.autoMatchedCount > 0
              ? `Asignados ${reviewRes.autoMatchedCount} iconos exactos (Exophase/LaPS4). Confirma los ${reviewRes.ambiguousQueue.length} restantes.`
              : `Catálogo de ${reviewRes.allPoolIcons.length} iconos cargado. Elige cada icono en la ventana.`
            : "Usa la Opción 2 (URL LaPS4) o pega arriba el enlace del juego para cargar sus iconos.",
          foundAnyCandidates ? "ok" : "info",
        );
      } else if (reviewRes.autoMatchedCount > 0) {
        notifyAppEvent(`Completados automáticamente ${reviewRes.autoMatchedCount} iconos oficiales en español.`, "ok");
        setIconReviewOpen(false);
      } else {
        notifyAppEvent("No quedaron iconos pendientes sin bloquear.", "info");
      }
    } catch (err) {
      const msg = err?.message || "No se pudieron consultar los iconos en PSN.";
      setLoadError(msg);
      notifyAppEvent(msg, "err");
    } finally {
      setSearchingIcons(false);
      setLoadingCustomSource(false);
    }
  };

  // OPCIÓN 1.A: Descargar plantilla JSON con todas las instrucciones para cualquier IA
  const handleDownloadOption1AiTemplate = () => {
    const badge = explicitPsConsole || data?.consoleBadge || "PS5";
    const tpl = buildIconExtractionAiTemplate(game?.title || "", badge, "");
    const blob = new Blob([JSON.stringify(tpl, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const slug = (game?.title || "juego")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    triggerDownload(url, `plantilla-iconos-ia-${slug || "juego"}-${APP_VERSION}.json`);
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    notifyAppEvent("Plantilla de instrucciones IA para iconos/trofeos descargada.", "ok");
  };

  // OPCIÓN 1.B: Subir el archivo .JSON generado por la IA (o por el extractor) y cargar/relacionar los trofeos e iconos en el juego
  const handleUploadIconsJsonFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) await processOption1JsonFile(file);
  };

  const handleOption1JsonDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOption1DropActive(false);
    const file = Array.from(e.dataTransfer?.files || []).find(
      (f) => f && (/\.json$/i.test(f.name) || f.type.includes("json") || f.type.startsWith("text/")),
    ) || e.dataTransfer?.files?.[0];
    if (file) await processOption1JsonFile(file);
  };

  const processOption1JsonFile = async (file) => {
    if (!file || importingJsonBusy) return;
    if (fichaLocked || game?.ficha_locked) {
      notifyAppEvent("La ficha está bloqueada con el candado: desbloquéala para subir un JSON.", "err");
      return;
    }

    setImportingJsonBusy(true);
    try {
      const rawText = await file.text();
      const prep = await prepareManualGamesJsonPreview(rawText, {
        mode: "single",
        targetGameUrl: game.url,
        forcedSingleGame: game,
      });
      if (prep.blockedByLock) {
        notifyAppEvent(prep.lockMessage || "La ficha está bloqueada con el candado.", "err");
        return;
      }
      if (!prep.ok || !prep.draftGames?.length) {
        const firstErr = prep.logs?.find((l) => l.level === "ERR" || l.level === "WARN")?.msg;
        throw new Error(firstErr || "El JSON no contiene datos válidos.");
      }
      setOption1Open(false);
      setIconsMenuOpen(false);
      setOption1PreviewDrafts(prep.draftGames);
    } catch (err) {
      notifyAppEvent(`Error al leer JSON: ${err?.message || "Formato inválido"}`, "err");
    } finally {
      setImportingJsonBusy(false);
    }
  };

  // OPCIÓN 2: Pasar URL de LaPS4 / Exophase (o código HTML Ctrl+U) para extraer, relacionar en la app y/o descargar su .JSON
  const handleRunOption2Extractor = async (applyToCurrentGame = true) => {
    if (!extractorInput.trim() || extractorBusy) return;
    setExtractorBusy(true);
    try {
      const res = await extractAndApplyTrophiesFromSourceUrl(game, data, extractorInput.trim(), {
        applyToGame: applyToCurrentGame,
        preferredConsole: extractorConsole,
      });
      setLastExtractedPayload(res.jsonPayload);

      if (applyToCurrentGame && res.updatedData) {
        setData(res.updatedData);
        notifyAppEvent(
          `Extraídos y relacionados ${res.matchedCount} iconos oficiales (${res.totalCount} trofeos). También puedes descargar el JSON abajo.`,
          "ok",
        );
      } else {
        notifyAppEvent(
          `Extraídos ${res.jsonPayload.totalTrophies} trofeos con icono desde la URL. Pulsa «Descargar JSON» o «Aplicar al juego».`,
          "ok",
        );
      }
    } catch (err) {
      notifyAppEvent(err?.message || "No se pudo extraer la lista desde esa URL.", "err");
    } finally {
      setExtractorBusy(false);
    }
  };

  const handleDownloadExtractedJson = (payloadObj = lastExtractedPayload) => {
    if (!payloadObj) return;
    const blob = new Blob([JSON.stringify(payloadObj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const slug = (payloadObj.gameTitle || game?.title || "trofeos")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    triggerDownload(url, `${slug}-iconos-${(payloadObj.console || "ps5").toLowerCase()}.json`);
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    notifyAppEvent("Archivo JSON de trofeos e iconos descargado.", "ok");
  };

  // BLOQUEAR / DESBLOQUEAR TROFEOS DETECTADOS AUTOMÁTICAMENTE
  const handleToggleLockAllDetected = async () => {
    setIconsMenuOpen(false);
    if (!data?.trophies?.length) return;
    const nextLock = !data.auto_locked;
    const updated = await toggleLockDetectedGameTrophies(game.url, data, nextLock);
    setData(updated);
    notifyAppEvent(
      nextLock
        ? `Trofeos e iconos de «${game.title}» bloqueados: solo podrán modificarse manualmente.`
        : `Desbloqueada la actualización automática de trofeos generales en «${game.title}» (los iconos editados a mano siguen protegidos).`,
      nextLock ? "ok" : "info",
    );
  };

  const executeSelectedTrophyAiTasks = async (tasksObj, bypassMap = {}) => {
    if (updatingMissing || searchingIcons || fichaLocked) return;
    const needsAiKey = Boolean(
      tasksObj?.platinumSpecs || tasksObj?.missingTrophies || tasksObj?.expandHowTo || tasksObj?.verifyNames,
    );
    if (needsAiKey && !aiReady) {
      notifyAppEvent("Configura primero una API Key de IA en Configuración para completar con IA.", "warn");
      onOpenSettings?.();
      return;
    }

    // Si el usuario SOLO marcó "Iconos oficiales de Trofeos" (0 IA), ejecutar el buscador/asistente de iconos
    if (
      tasksObj?.icons &&
      !tasksObj?.platinumSpecs &&
      !tasksObj?.missingTrophies &&
      !tasksObj?.expandHowTo &&
      !tasksObj?.verifyNames
    ) {
      await handleManualIconsOnly("", { bypassJson: Boolean(bypassMap?.icons) });
      return;
    }

    const jobGame = game;
    const jobGameUrl = game?.url || "";
    const isStillViewingThisGame = () => mountedRef.current && activeGameUrlRef.current === jobGameUrl;

    setUpdatingMissing(true);
    setAiExpandProgress(null);
    setLoadError(null);

    try {
      const {
        updatedData,
        addedCount,
        expandedCount,
        specsFilled,
        iconsAddedCount = 0,
        nameSuggestions = [],
      } = await completeAndExpandTrophiesWithAi(jobGame, data, {
        tasks: tasksObj,
        bypassJsonProtection: bypassMap,
        onProgress: (prog) => {
          if (isStillViewingThisGame()) setAiExpandProgress(prog);
        },
        onPartialData: (partial) => {
          if (isStillViewingThisGame() && partial?.trophies?.length) {
            setData(partial);
          }
        },
      });

      if (updatedData?.trophies?.length) {
        if (isStillViewingThisGame()) {
          setData(updatedData);
        }
        if (isStillViewingThisGame() && Array.isArray(nameSuggestions) && nameSuggestions.length > 0) {
          const initialMap = {};
          for (const sug of nameSuggestions) {
            initialMap[sug.trophyId] = {
              change: true,
              text: sug.suggestedName,
            };
          }
          setNameSuggestionsQueue(nameSuggestions);
          setNameDecisions(initialMap);
          setNameReviewOpen(true);
          notifyAppEvent(
            `Detectados ${nameSuggestions.length} posibles nombres de trofeos a revisar en «${jobGame.title}».`,
            "info",
          );
        } else {
          const summary = [];
          if (specsFilled) summary.push("Datos del Platino");
          if (addedCount > 0) summary.push(`+${addedCount} trofeos`);
          if (expandedCount > 0) summary.push(`${expandedCount} «Cómo lograrlo» ampliados`);
          if (iconsAddedCount > 0) summary.push(`+${iconsAddedCount} iconos`);
          if (summary.length > 0) {
            notifyAppEvent(`«${jobGame.title}» completado: ${summary.join(" · ")}.`, "ok");
          } else if (isStillViewingThisGame()) {
            notifyAppEvent("Los apartados seleccionados ya estaban completos o protegidos por JSON.", "info");
          }
        }
      } else if (isStillViewingThisGame()) {
        notifyAppEvent("No se encontraron trofeos oficiales publicados para este título todavía.", "warn");
      }
    } catch (err) {
      const msg = err?.message || "No se pudo completar la consulta seleccionada con IA.";
      if (isStillViewingThisGame()) setLoadError(msg);
      notifyAppEvent(msg, "err");
    } finally {
      if (isStillViewingThisGame()) {
        setUpdatingMissing(false);
        setAiExpandProgress(null);
      }
    }
  };

  const handleManualSearchTrophiesAi = () => {
    if (updatingMissing || searchingIcons || loading || fichaLocked) return;
    if (onOpenAiCompletionModal) {
      onOpenAiCompletionModal("trophies");
      return;
    }
    executeSelectedTrophyAiTasks({
      platinumSpecs: true,
      missingTrophies: true,
      icons: true,
      expandHowTo: true,
      verifyNames: true,
    });
  };


  const handleApplyNameReviewDecisions = async () => {
    if (savingNameFixes || !data) return;
    const acceptedMap = {};
    for (const sug of nameSuggestionsQueue) {
      const dec = nameDecisions[sug.trophyId];
      if (dec?.change && dec?.text && dec.text.trim() && dec.text.trim() !== sug.currentName) {
        acceptedMap[sug.trophyId] = dec.text.trim();
      }
    }
    const countToChange = Object.keys(acceptedMap).length;
    if (countToChange === 0) {
      setNameReviewOpen(false);
      setNameSuggestionsQueue([]);
      notifyAppEvent("Se han mantenido todos los nombres actuales sin cambios.", "info");
      return;
    }

    setSavingNameFixes(true);
    try {
      const updated = await applyConfirmedTrophyNameFixes(game.url, data, acceptedMap);
      setData(updated);
      setNameReviewOpen(false);
      setNameSuggestionsQueue([]);
      notifyAppEvent(
        `Actualizados ${countToChange} ${countToChange === 1 ? "nombre de trofeo" : "nombres de trofeos"} correctamente.`,
        "ok",
      );
    } catch (err) {
      notifyAppEvent(err?.message || "No se pudieron guardar los cambios de nombre.", "err");
    } finally {
      setSavingNameFixes(false);
    }
  };

  useEffect(() => {
    if (manualTrophiesAiRev > 0) {
      handleManualSearchTrophiesAi();
    }
  }, [manualTrophiesAiRev]);

  useEffect(() => {
    if (aiTasksRequest?.reqId && aiTasksRequest?.tasks) {
      executeSelectedTrophyAiTasks(aiTasksRequest.tasks, aiTasksRequest.bypassMap || {});
    }
  }, [aiTasksRequest?.reqId]);

  useEffect(() => {
    if (manualIconsOnlyRev > 0) {
      handleManualIconsOnly("");
    }
  }, [manualIconsOnlyRev]);

  useEffect(() => {
    if (!iconReviewOpen) return undefined;
    const onWindowPaste = async (e) => {
      if (e.target?.dataset?.sourceUrlInput === "1" || e.target?.dataset?.trophyNameInput === "1") return;
      const extracted = await extractIconFromDataTransfer(e.clipboardData);
      if (extracted) {
        e.preventDefault();
        setManualIconUrlInput(extracted);
        setSelectedCandidateUrl(extracted);
      }
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [iconReviewOpen]);

  const runSingleTrophyAiLookupNow = async (trophy, { expandExistingGuide = false, bypassJson = false } = {}) => {
    const res = await fetchAndSaveSingleTrophyHowTo(game, data, trophy, {
      expandExistingGuide,
      bypassJsonProtection: bypassJson,
    });
    if (res?.updatedData) {
      setData(res.updatedData);
      notifyAppEvent(
        expandExistingGuide
          ? `Ampliación IA añadida a «${trophy.name}» conservando la guía.`
          : `Explicación añadida para «${trophy.name}».`,
        "ok",
      );
    } else if (expandExistingGuide) {
      notifyAppEvent(`La explicación actual de «${trophy.name}» ya está completa.`, "info");
    }
  };

  const handleSingleTrophyAiLookup = async (trophy, { expandExistingGuide = false } = {}) => {
    const isProtectedByJson = Boolean(
      trophy?.jsonProtectedFields?.howTo ||
        (data?.manual_override && Boolean(trophy?.guideHowTo || trophy?.howTo)),
    );
    if (isProtectedByJson) {
      return new Promise((resolve) => {
        setTrophyBypassPrompt({
          label: `Trofeo «${trophy.name}» protegido por JSON`,
          detail:
            "La explicación actual de este trofeo se cargó desde un archivo JSON. Si confirmas el salto puntual, la IA añadirá una ampliación complementaria sin borrar el texto de la guía.",
          onConfirm: async () => {
            try {
              await runSingleTrophyAiLookupNow(trophy, { expandExistingGuide, bypassJson: true });
            } finally {
              resolve();
            }
          },
          onCancel: () => resolve(),
        });
      });
    }
    await runSingleTrophyAiLookupNow(trophy, { expandExistingGuide, bypassJson: false });
  };

  const currentReviewItem = iconReviewQueue[iconReviewStep] || null;

  const currentVisibleSuggestions = useMemo(() => {
    if (!currentReviewItem?.suggestions?.length) return [];
    return currentReviewItem.suggestions.filter(
      (s) => s?.iconUrl && (!usedIconsSet.has(s.iconUrl) || s.iconUrl === currentReviewItem.currentIconUrl),
    );
  }, [currentReviewItem, usedIconsSet]);

  const moveReviewStep = (nextIdx) => {
    if (nextIdx >= iconReviewQueue.length) {
      setIconReviewOpen(false);
      return;
    }
    const clamped = Math.max(0, nextIdx);
    setIconReviewStep(clamped);
    setShowFullIconPool(false);
    setManualIconUrlInput("");
    setEditableTrophyName(iconReviewQueue[clamped]?.trophyName || "");
    setEditableTrophyTags(Array.isArray(iconReviewQueue[clamped]?.trophyTags) ? iconReviewQueue[clamped].trophyTags : (allTrophiesList.find((t) => t.id === iconReviewQueue[clamped]?.trophyId)?.tags || []));
    const nextSugs = (iconReviewQueue[clamped]?.suggestions || []).filter(
      (s) => s?.iconUrl && !usedIconsSet.has(s.iconUrl),
    );
    setSelectedCandidateUrl(nextSugs[0]?.iconUrl || availablePoolIcons[0]?.iconUrl || "");
  };

  const currentOrigTags = useMemo(() => {
    if (!currentReviewItem) return [];
    if (Array.isArray(currentReviewItem.trophyTags)) return currentReviewItem.trophyTags;
    return allTrophiesList.find((t) => t.id === currentReviewItem.trophyId)?.tags || [];
  }, [currentReviewItem, allTrophiesList]);

  const tagsWereEditedInModal = useMemo(() => {
    if (!currentReviewItem) return false;
    const normSort = (arr) => [...(arr || [])].map((x) => String(x || "").trim()).filter(Boolean).sort().join("|");
    return normSort(editableTrophyTags) !== normSort(currentOrigTags);
  }, [editableTrophyTags, currentOrigTags, currentReviewItem]);

  const toggleEditableTag = (canonicalTag) => {
    setEditableTrophyTags((prev) => {
      const re = canonicalTag === "Perdible" ? /^(?:perdible|missable)$/i : /^(?:online|multijugador|multiplayer)$/i;
      const hasIt = (prev || []).some((tg) => re.test(tg));
      if (hasIt) {
        return (prev || []).filter((tg) => !re.test(tg));
      }
      return [...(prev || []), canonicalTag];
    });
  };

  const openPlatinumSpecsEditor = () => {
    if (fichaLocked || !data) return;
    const sp = data.specs || {};
    const cleanVal = (v) => (v && v !== "--" ? String(v) : "");
    setPlatSpecsForm({
      hours: cleanVal(sp.hours || effectivePlatHours),
      difficulty: cleanVal(sp.difficulty),
      minPlaythroughs: cleanVal(sp.minPlaythroughs),
      onlineTrophies: cleanVal(sp.onlineTrophies),
      missableTrophies: cleanVal(sp.missableTrophies),
      difficultyAffects: cleanVal(sp.difficultyAffects),
      cheatsAffect: cleanVal(sp.cheatsAffect),
      requiresPsPlus: cleanVal(sp.requiresPsPlus),
    });
    setEditingPlatSpecs(true);
  };

  const handleSavePlatinumSpecs = async (e) => {
    e?.preventDefault();
    if (!data || savingPlatSpecs || fichaLocked) return;
    setSavingPlatSpecs(true);
    try {
      const updated = await saveManualPlatinumSpecs(game.url, data, platSpecsForm);
      if (mountedRef.current) {
        setData(updated);
        setEditingPlatSpecs(false);
      }
      notifyAppEvent("Datos del Platino guardados manualmente.", "ok");
    } catch (err) {
      notifyAppEvent(err?.message || "No se pudieron guardar los Datos del Platino.", "err");
    } finally {
      if (mountedRef.current) setSavingPlatSpecs(false);
    }
  };

  const saveAndAdvanceModalIcon = async (explicitUrl = "") => {
    if (!currentReviewItem || !data || savingIconChoice) return;
    const rawChosenUrl = (explicitUrl || manualIconUrlInput.trim() || selectedCandidateUrl || "").trim();
    const validIconUrl =
      rawChosenUrl && (/^https?:\/\//i.test(rawChosenUrl) || rawChosenUrl.startsWith("data:image/"))
        ? rawChosenUrl
        : "";
    const cleanNewName = editableTrophyName.replace(/\s+/g, " ").trim();
    const nameWasEdited = Boolean(cleanNewName && cleanNewName !== currentReviewItem.trophyName);

    if (!validIconUrl && !nameWasEdited && !tagsWereEditedInModal) return;

    const matchedCand =
      validIconUrl
        ? (currentReviewItem.suggestions || []).find((s) => s.iconUrl === validIconUrl) ||
          allPoolIcons.find((p) => p.iconUrl === validIconUrl) ||
          null
        : null;

    setSavingIconChoice(true);
    try {
      const updated = await saveSingleTrophyIconChoice(game.url, data, currentReviewItem.trophyId, validIconUrl, {
        chosenCandidate: matchedCand,
        customName: cleanNewName || currentReviewItem.trophyName,
        customTags: editableTrophyTags,
      });
      setData(updated);

      const nextUsed = new Set(usedIconsSet);
      if (validIconUrl) nextUsed.add(validIconUrl);

      const remainingQueue = iconReviewQueue
        .filter((_, idx) => idx !== iconReviewStep)
        .map((item) => ({
          ...item,
          suggestions: (item.suggestions || []).filter((s) => s?.iconUrl && !nextUsed.has(s.iconUrl)),
        }));

      if (remainingQueue.length === 0) {
        setIconReviewQueue([]);
        setIconReviewOpen(false);
        notifyAppEvent(
          nameWasEdited || tagsWereEditedInModal
            ? `Cambios del trofeo «${cleanNewName || currentReviewItem.trophyName}» guardados correctamente.`
            : "Icono guardado y bloqueado internamente en tu memoria local.",
          "ok",
        );
      } else {
        const nextIdx = Math.min(iconReviewStep, remainingQueue.length - 1);
        setIconReviewQueue(remainingQueue);
        setIconReviewStep(nextIdx);
        setShowFullIconPool(false);
        setManualIconUrlInput("");
        setEditableTrophyName(remainingQueue[nextIdx]?.trophyName || "");
        setEditableTrophyTags(
          Array.isArray(remainingQueue[nextIdx]?.trophyTags)
            ? remainingQueue[nextIdx].trophyTags
            : (updated?.trophies?.find((t) => t.id === remainingQueue[nextIdx]?.trophyId)?.tags || []),
        );
        const nextAvailPool = allPoolIcons.filter((p) => p?.iconUrl && !nextUsed.has(p.iconUrl));
        setSelectedCandidateUrl(
          remainingQueue[nextIdx]?.suggestions?.[0]?.iconUrl || nextAvailPool[0]?.iconUrl || "",
        );
      }
    } finally {
      setSavingIconChoice(false);
    }
  };

  const handleModalDropZone = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setModalDragActive(false);
    const extracted = await extractIconFromDataTransfer(e.dataTransfer);
    if (extracted) {
      await saveAndAdvanceModalIcon(extracted);
    }
  };

  const completedSet = useMemo(() => new Set(completedTrophies), [completedTrophies]);

  const baseTrophiesAll = useMemo(() => allTrophiesList.filter((t) => !t.dlcGroup), [allTrophiesList]);
  const dlcTrophiesAll = useMemo(() => allTrophiesList.filter((t) => Boolean(t.dlcGroup)), [allTrophiesList]);
  const missableTrophiesAll = useMemo(
    () => allTrophiesList.filter((t) => t.tags?.some((tg) => /perdible|missable/i.test(tg))),
    [allTrophiesList],
  );

  const isOnlineTrophy = (t) =>
    Boolean(
      t?.tags?.some((tg) => /online|multijugador|multiplayer|coop/i.test(tg)) ||
        (/\b(?:online|multijugador|en\s+l[íi]nea|cooperativo\s+online)\b/i.test(
          `${t?.requirement || ""} ${t?.howTo || ""}`,
        ) &&
          !/\b(?:sin\s+online|offline|no\s+requiere\s+online)\b/i.test(
            `${t?.requirement || ""} ${t?.howTo || ""}`,
          )),
    );

  const onlineTrophiesAll = useMemo(
    () => allTrophiesList.filter(isOnlineTrophy),
    [allTrophiesList],
  );

  const filteredTrophies = useMemo(() => {
    const term = normalize(query);
    const words = term ? term.split(/\s+/).filter(Boolean) : [];

    return allTrophiesList.filter((t) => {
      if (gradeFilter === "dlc" && !t.dlcGroup) return false;
      if (gradeFilter === "base" && t.dlcGroup) return false;
      if (gradeFilter === "missable" && !t.tags?.some((tg) => /perdible|missable/i.test(tg))) return false;
      if (gradeFilter === "online" && !isOnlineTrophy(t)) return false;
      if (gradeFilter === "pending" && completedSet.has(t.id)) return false;
      if (
        !["all", "pending", "dlc", "base", "missable", "online"].includes(gradeFilter) &&
        t.grade !== gradeFilter
      ) {
        return false;
      }
      if (!words.length) return true;
      const hay = normalize(
        `${t.name} ${t.requirement || ""} ${t.howTo || ""} ${(t.tags || []).join(" ")} ${t.dlcGroup || ""}`,
      );
      return words.every((w) => hay.includes(w));
    });
  }, [allTrophiesList, query, gradeFilter, completedSet]);

  const { filteredBaseTrophies, filteredDlcGroups } = useMemo(() => {
    const base = [];
    const dlcMap = new Map();
    for (const t of filteredTrophies) {
      if (!t.dlcGroup) {
        base.push(t);
      } else {
        const gName = String(t.dlcGroup).trim();
        if (!dlcMap.has(gName)) dlcMap.set(gName, []);
        dlcMap.get(gName).push(t);
      }
    }
    const groups = Array.from(dlcMap.entries()).map(([dlcName, items]) => ({
      dlcName,
      items,
      doneInDlc: items.filter((x) => completedSet.has(x.id)).length,
    }));
    return { filteredBaseTrophies: base, filteredDlcGroups: groups };
  }, [filteredTrophies, completedSet]);

  const toggleDlcCollapse = (dlcName) => {
    setCollapsedDlcs((prev) => ({ ...prev, [dlcName]: !prev[dlcName] }));
  };

  if (!loading && !data && !explicitPsConsole && !game?.is_catalog_only) {
    return null;
  }

  const badgeConsole = explicitPsConsole || data?.consoleBadge || "PS5";
  const isManualProtected = Boolean(fichaLocked || data?.manual_override || data?.auto_locked || game?.manual_json_override);
  const isAutoLocked = Boolean(data?.auto_locked);
  const missingIconsCount = allTrophiesList.filter((t) => !t.iconUrl && !t.iconLocked).length;

  const effectivePlatHours =
    data?.specs?.hours && data.specs.hours !== "--"
      ? data.specs.hours
      : game?.hltb?.completionist || game?.hltb?.main_extra || game?.hltb?.main
        ? `~${Math.round(game.hltb.completionist || game.hltb.main_extra || game.hltb.main)}h`
        : "--";

  const platinumRows = data
    ? [
        { label: "Horas del Platino", value: effectivePlatHours },
        { label: "Dificultad", value: data.specs.difficulty },
        { label: "Mínimo de Partidas para el Platino", value: data.specs.minPlaythroughs },
        { label: "Trofeos Online", value: data.specs.onlineTrophies },
        { label: "Trofeos Perdibles", value: data.specs.missableTrophies },
        { label: "¿Influye la dificultad en los trofeos?", value: data.specs.difficultyAffects },
        { label: "¿Activar los trucos afecta a los trofeos?", value: data.specs.cheatsAffect },
        { label: "Requiere PS Plus", value: data.specs.requiresPsPlus },
      ]
    : [];

  const totalTrophies = allTrophiesList.length;
  const expectedTotal = Number(data?.expectedTotalTrophies) || totalTrophies;
  const doneCount = allTrophiesList.filter((t) => completedSet.has(t.id)).length;
  const pendingCount = Math.max(0, totalTrophies - doneCount);
  const isStreamingMore = Boolean(data?.partialLoading || updatingMissing || searchingIcons);

  return (
    <section className="space-y-5 min-w-0" data-testid="ps-trophies-section">
      {/* Input oculto para subir JSON directo de la Opción 1 */}
      <input
        ref={jsonUploadInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleUploadIconsJsonFile}
        className="hidden"
      />

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-heading text-2xl sm:text-3xl font-black uppercase tracking-tight text-white">
            Trofeos PlayStation
          </h2>
          <span className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 text-xs font-mono2 font-bold uppercase tracking-wider text-sky-300">
            {badgeConsole}
          </span>
          {data?.manual_override && (
            <span
              title="Trofeos importados por JSON manual"
              className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-mono2 font-bold uppercase tracking-wider text-amber-300"
            >
              JSON Manual
            </span>
          )}
          {isStreamingMore && totalTrophies > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200">
              <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
              {searchingIcons
                ? "Buscando iconos en Exophase / LaPS4…"
                : aiExpandProgress
                  ? `Ampliando «Cómo lograrlo» con IA (${aiExpandProgress.done}/${aiExpandProgress.total})…`
                  : updatingMissing
                    ? "Analizando y ampliando trofeos con IA…"
                    : `Cargando lote (${totalTrophies}/${expectedTotal > totalTrophies ? expectedTotal : "…"})`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!fichaLocked && !loading && iconReviewQueue.length > 0 && !iconReviewOpen && (
            <button
              type="button"
              data-testid="reopen-icon-review-button"
              onClick={() => setIconReviewOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-200 hover:bg-amber-500/25 transition-colors"
            >
              <Sparkles className="h-3 w-3 text-amber-300" />
              <span>Elegir iconos ({iconReviewQueue.length})</span>
            </button>
          )}

          {/* BOTÓN DESPLEGABLE UNIFICADO DE ICONOS (oculto mientras el candado de la ficha esté bloqueado) */}
          {!fichaLocked && !loading && (
            <div ref={iconsMenuRef} className="relative">
              <button
                type="button"
                data-testid="trophies-icons-dropdown-button"
                disabled={searchingIcons || updatingMissing || importingJsonBusy}
                onClick={() => setIconsMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/45 bg-cyan-500/12 px-3 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/22 transition-colors disabled:opacity-55"
              >
                {searchingIcons || importingJsonBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
                ) : (
                  <ImageIcon className="h-3 w-3 text-cyan-300" />
                )}
                <span>{data && missingIconsCount > 0 ? `Iconos (${missingIconsCount})` : "Iconos"}</span>
                <ChevronDown className={cn("h-3.5 w-3.5 text-cyan-300 transition-transform", iconsMenuOpen && "rotate-180")} />
              </button>

              {iconsMenuOpen && (
                <div
                  data-testid="trophies-icons-dropdown-menu"
                  className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl border border-cyan-400/35 bg-[#080e1a]/98 p-1.5 shadow-[0_16px_42px_rgba(0,0,0,0.85)] backdrop-blur-xl z-50 space-y-1"
                >
                  {/* Enlaces directos con la URL del juego en Exophase.com y en LaPS4 */}
                  <div
                    data-testid="trophy-direct-sites-box"
                    className="rounded-xl border border-cyan-500/25 bg-[#050912]/90 p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-mono2 font-bold uppercase tracking-wider text-cyan-300">
                        Webs directas de trofeos del juego
                      </span>
                      {resolvingSiteUrls && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                          <Loader2 className="h-2.5 w-2.5 animate-spin text-cyan-400" />
                          Verificando URL…
                        </span>
                      )}
                    </div>

                    {/* URL directa en Exophase.com */}
                    <div className="rounded-lg border border-slate-800 bg-[#0a101d] px-2.5 py-1.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <a
                          href={directSiteUrls.exophaseUrl}
                          target="_blank"
                          rel="noreferrer"
                          data-testid="direct-exophase-link"
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-300 hover:text-amber-200 transition-colors"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span>Exophase.com (Trofeos ES)</span>
                        </a>
                        <button
                          type="button"
                          onClick={(e) => handleCopyTrophySiteUrl(e, "exophase", directSiteUrls.exophaseUrl)}
                          title="Copiar URL de Exophase.com"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/40 hover:text-cyan-200 transition-colors"
                        >
                          {copiedSiteKey === "exophase" ? (
                            <>
                              <Check className="h-2.5 w-2.5 text-emerald-400" />
                              <span className="text-emerald-300">Copiada</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5" />
                              <span>Copiar</span>
                            </>
                          )}
                        </button>
                      </div>
                      <a
                        href={directSiteUrls.exophaseUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={directSiteUrls.exophaseUrl}
                        className="block truncate font-mono2 text-[10px] text-cyan-300/90 hover:text-cyan-200 underline underline-offset-2"
                      >
                        {directSiteUrls.exophaseUrl}
                      </a>
                    </div>

                    {/* URL directa en LaPS4.com */}
                    <div className="rounded-lg border border-slate-800 bg-[#0a101d] px-2.5 py-1.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <a
                          href={directSiteUrls.laps4Url}
                          target="_blank"
                          rel="noreferrer"
                          data-testid="direct-laps4-link"
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-300 hover:text-sky-200 transition-colors"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span>LaPS4.com (Trofeos PSN)</span>
                        </a>
                        <button
                          type="button"
                          onClick={(e) => handleCopyTrophySiteUrl(e, "laps4", directSiteUrls.laps4Url)}
                          title="Copiar URL de LaPS4.com"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/40 hover:text-cyan-200 transition-colors"
                        >
                          {copiedSiteKey === "laps4" ? (
                            <>
                              <Check className="h-2.5 w-2.5 text-emerald-400" />
                              <span className="text-emerald-300">Copiada</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5" />
                              <span>Copiar</span>
                            </>
                          )}
                        </button>
                      </div>
                      <a
                        href={directSiteUrls.laps4Url}
                        target="_blank"
                        rel="noreferrer"
                        title={directSiteUrls.laps4Url}
                        className="block truncate font-mono2 text-[10px] text-cyan-300/90 hover:text-cyan-200 underline underline-offset-2"
                      >
                        {directSiteUrls.laps4Url}
                      </a>
                    </div>
                  </div>

                  <div className="border-t border-cyan-500/15 pt-0.5" />

                  <button
                    type="button"
                    onClick={() => {
                      setIconsMenuOpen(false);
                      setOption1Open(true);
                    }}
                    className="w-full flex items-start gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-cyan-500/15 transition-colors"
                  >
                    <FileJson className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white">Opción 1 · Plantilla IA y Subir JSON</p>
                      <p className="text-[11px] text-slate-400 leading-snug">
                        Descarga instrucciones para cualquier IA o sube el JSON resultante para cargar trofeos e iconos.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIconsMenuOpen(false);
                      setExtractorConsole(badgeConsole === "PS4" ? "PS4" : "PS5");
                      setOption2Open(true);
                    }}
                    className="w-full flex items-start gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-cyan-500/15 transition-colors"
                  >
                    <Globe className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white">Opción 2 · Extraer desde URL (LaPS4)</p>
                      <p className="text-[11px] text-slate-400 leading-snug">
                        Pega la URL de LaPS4 / Exophase para extraer, relacionar trofeos e iconos y crear el JSON.
                      </p>
                    </div>
                  </button>

                  {allTrophiesList.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleManualIconsOnly("")}
                        className="w-full flex items-start gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-cyan-500/15 transition-colors"
                      >
                        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-white">
                            Buscar y emparejar iconos ({missingIconsCount} pendientes)
                          </p>
                          <p className="text-[11px] text-slate-400 leading-snug">
                            Busca automáticamente en Exophase ES / LaPS4 y abre el selector paso a paso.
                          </p>
                        </div>
                      </button>

                      <div className="border-t border-cyan-500/15 pt-1">
                        <button
                          type="button"
                          data-testid="toggle-lock-detected-trophies-button"
                          onClick={handleToggleLockAllDetected}
                          className="w-full flex items-start gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-indigo-500/15 transition-colors"
                        >
                          <Lock className={cn("mt-0.5 h-4 w-4 shrink-0", isAutoLocked ? "text-cyan-300" : "text-slate-400")} />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white">
                              {isAutoLocked
                                ? "Trofeos bloqueados (clic para desbloquear)"
                                : "Bloquear trofeos e iconos detectados"}
                            </p>
                            <p className="text-[11px] text-slate-400 leading-snug">
                              {isAutoLocked
                                ? "Protegidos: la app no los cambiará sola (solo editables manualmente)."
                                : "Fija la lista e iconos actuales para que nunca cambien automáticamente."}
                            </p>
                          </div>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {!loading && !fichaLocked && (
            <button
              type="button"
              data-testid="trophies-manual-ai-button"
              disabled={updatingMissing || searchingIcons}
              onClick={handleManualSearchTrophiesAi}
              title="Completar trofeos y ampliar «Cómo lograrlo» con IA (conservando intacta la parte de guía)"
              className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/40 bg-fuchsia-500/10 px-3 py-1 text-xs font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20 transition-colors disabled:opacity-55"
            >
              {updatingMissing ? (
                <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
              ) : (
                <GeminiStarGlyph className="h-3.5 w-3.5" />
              )}
              <span>{data ? "Completar con IA" : "Buscar con IA"}</span>
            </button>
          )}

          {data?.sourceUrl && /^https?:\/\//i.test(data.sourceUrl) && (
            <a
              href={data.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-400 hover:text-cyan-300"
            >
              Fuente <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>

      {loading && !data ? (
        <div className="panel p-5 flex items-center gap-3 text-sm text-cyan-300">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-cyan-400" />
          <span>Comprobando trofeos oficiales de {game.title}…</span>
        </div>
      ) : !data ? (
        <div className="panel p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-slate-300">
          <span className="text-slate-400">
            {loadError ||
              `No hay lista automática cargada todavía para «${game.title}». Puedes usar el menú «Iconos» (Opción 1 JSON o Opción 2 URL de LaPS4) o buscar con IA.`}
          </span>
          {!fichaLocked && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setOption2Open(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/45 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 transition-colors"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Cargar desde URL LaPS4</span>
            </button>
            {aiReady ? (
              <button
                type="button"
                onClick={handleManualSearchTrophiesAi}
                disabled={updatingMissing}
                className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/45 bg-fuchsia-500/15 px-3.5 py-1.5 text-xs font-semibold text-fuchsia-200 hover:bg-fuchsia-500/25 transition-colors"
              >
                {updatingMissing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GeminiStarGlyph className="h-3.5 w-3.5" />}
                <span>Buscar con IA</span>
              </button>
            ) : (
              onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 transition-colors"
                >
                  Configurar APIs
                </button>
              )
            )}
          </div>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              data-testid="trophy-cups-bar"
              className="inline-flex flex-wrap items-center justify-center gap-4 sm:gap-8 rounded-2xl sm:rounded-full border border-cyan-400/25 bg-[#0d1422]/95 px-4 sm:px-6 py-2.5 sm:py-3 shadow-[0_0_25px_rgba(0,240,255,0.1)] max-w-full"
            >
              <div className="flex items-center gap-2" title="Trofeo Platino">
                <TrophyCupIcon grade="platinum" className="h-7 w-7 sm:h-8 sm:w-8" />
                <span className="font-heading text-lg sm:text-xl font-black text-sky-200">{data.counts.platinum ?? 1}</span>
              </div>
              <div className="flex items-center gap-2" title="Trofeos de Oro">
                <TrophyCupIcon grade="gold" className="h-7 w-7 sm:h-8 sm:w-8" />
                <span className="font-heading text-lg sm:text-xl font-black text-amber-300">{data.counts.gold ?? 0}</span>
              </div>
              <div className="flex items-center gap-2" title="Trofeos de Plata">
                <TrophyCupIcon grade="silver" className="h-7 w-7 sm:h-8 sm:w-8" />
                <span className="font-heading text-lg sm:text-xl font-black text-slate-200">{data.counts.silver ?? 0}</span>
              </div>
              <div className="flex items-center gap-2" title="Trofeos de Bronce">
                <TrophyCupIcon grade="bronze" className="h-7 w-7 sm:h-8 sm:w-8" />
                <span className="font-heading text-lg sm:text-xl font-black text-orange-300">{data.counts.bronze ?? 0}</span>
              </div>
            </div>

            {totalTrophies > 0 && (
              <div className="text-xs font-mono2 text-cyan-300">
                Conseguidos: {doneCount}/{totalTrophies} ({Math.round((doneCount / totalTrophies) * 100)}%)
              </div>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-[350px_1fr] min-w-0">
            <div className="panel p-4 sm:p-5 min-w-0" data-testid="platinum-specs-card">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-block bg-slate-950 border border-cyan-500/30 px-3.5 py-1.5 font-heading text-sm font-black italic uppercase tracking-wider text-white">
                    Datos del Platino
                  </span>
                  {!fichaLocked && !editingPlatSpecs && (
                    <button
                      type="button"
                      data-testid="edit-platinum-specs-button"
                      onClick={openPlatinumSpecsEditor}
                      title="Editar manualmente los Datos del Platino"
                      className="inline-flex items-center gap-1 rounded-full border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors"
                    >
                      <Edit3 className="h-3 w-3" />
                      <span>Editar</span>
                    </button>
                  )}
                </div>
                <span className="flex h-10 w-10 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-full border border-sky-400/45 bg-sky-500/15 shadow-[0_0_16px_rgba(96,165,250,0.28)]">
                  <TrophyCupIcon grade="platinum" className="h-7 w-7" />
                </span>
              </div>

              {editingPlatSpecs && !fichaLocked ? (
                <form
                  onSubmit={handleSavePlatinumSpecs}
                  data-testid="edit-platinum-specs-form"
                  className="space-y-2.5 text-xs"
                >
                  {[
                    { key: "hours", label: "Horas del Platino", placeholder: "Ej: 45h o 60-70h" },
                    { key: "difficulty", label: "Dificultad", placeholder: "Ej: 4/10" },
                    { key: "minPlaythroughs", label: "Mínimo de Partidas", placeholder: "Ej: 1" },
                    { key: "onlineTrophies", label: "Trofeos Online", placeholder: "Ej: 0" },
                    { key: "missableTrophies", label: "Trofeos Perdibles", placeholder: "Ej: 2" },
                    { key: "difficultyAffects", label: "¿Influye la dificultad?", type: "bool" },
                    { key: "cheatsAffect", label: "¿Activar trucos afecta?", type: "bool" },
                    { key: "requiresPsPlus", label: "Requiere PS Plus", type: "bool" },
                  ].map((field) => (
                    <div key={field.key} className="flex items-center justify-between gap-2">
                      <label className="text-slate-300 leading-snug">{field.label}</label>
                      {field.type === "bool" ? (
                        <select
                          data-testid={`plat-spec-input-${field.key}`}
                          value={platSpecsForm[field.key] || ""}
                          onChange={(e) =>
                            setPlatSpecsForm((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          className="w-28 shrink-0 rounded-lg border border-cyan-500/35 bg-[#05080f] px-2.5 py-1.5 text-right font-heading font-bold text-cyan-200 outline-none focus:border-cyan-400"
                        >
                          <option value="">--</option>
                          <option value="SI">SI</option>
                          <option value="NO">NO</option>
                        </select>
                      ) : (
                        <input
                          type="text"
                          data-testid={`plat-spec-input-${field.key}`}
                          value={platSpecsForm[field.key] || ""}
                          onChange={(e) =>
                            setPlatSpecsForm((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          placeholder={field.placeholder}
                          className="w-28 sm:w-32 shrink-0 rounded-lg border border-cyan-500/35 bg-[#05080f] px-2.5 py-1.5 text-right font-heading font-bold text-cyan-200 placeholder:font-sans placeholder:font-normal placeholder:text-slate-600 outline-none focus:border-cyan-400"
                        />
                      )}
                    </div>
                  ))}

                  <div className="flex items-center justify-end gap-2 border-t border-cyan-500/15 pt-3">
                    <button
                      type="button"
                      disabled={savingPlatSpecs}
                      onClick={() => setEditingPlatSpecs(false)}
                      className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      data-testid="save-platinum-specs-button"
                      disabled={savingPlatSpecs}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-3.5 py-1.5 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
                    >
                      {savingPlatSpecs ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Guardar
                    </button>
                  </div>
                </form>
              ) : (
                <dl className="divide-y divide-cyan-500/15 text-sm">
                  {platinumRows.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-4 py-2.5">
                      <dt className="text-slate-300 leading-snug">{row.label}</dt>
                      <dd className="shrink-0 font-heading font-bold text-cyan-300 text-right">{row.value || "--"}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            <div className="space-y-4 min-w-0">
              <div className="panel p-3.5 sm:p-4 space-y-3">
                <div className="relative">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-cyan-400" />
                  <input
                    type="text"
                    data-testid="trophy-search-input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar trofeo por nombre, DLC o cómo conseguirlo…"
                    className="w-full rounded-xl border border-cyan-500/30 bg-[#070a10] pl-10 pr-9 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                      aria-label="Limpiar búsqueda de trofeos"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                {/* BARRA DE FILTROS COMPLETA: Todos, Platino, Oro, Plata, Bronce, Perdibles, Pendientes, DLC */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    {
                      id: "all",
                      label: `Todos (${totalTrophies}${expectedTotal > totalTrophies ? `/${expectedTotal}` : ""})`,
                    },
                    ...(dlcTrophiesAll.length > 0
                      ? [{ id: "base", label: `Base (${baseTrophiesAll.length})` }]
                      : []),
                    { id: "platinum", label: "Platino", cup: "platinum" },
                    { id: "gold", label: "Oro", cup: "gold" },
                    { id: "silver", label: "Plata", cup: "silver" },
                    { id: "bronze", label: "Bronce", cup: "bronze" },
                    {
                      id: "missable",
                      label: missableTrophiesAll.length > 0 ? `Perdibles (${missableTrophiesAll.length})` : "Perdibles",
                      isMissableBtn: true,
                    },
                    {
                      id: "online",
                      label: onlineTrophiesAll.length > 0 ? `Online (${onlineTrophiesAll.length})` : "Online",
                      isOnlineBtn: true,
                    },
                    { id: "pending", label: `Pendientes (${pendingCount})` },
                    ...(dlcTrophiesAll.length > 0
                      ? [{ id: "dlc", label: `DLC (${dlcTrophiesAll.length})`, isDlcBtn: true }]
                      : []),
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      data-testid={`trophy-filter-${f.id}`}
                      onClick={() => setGradeFilter(f.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 sm:px-3 py-1 text-xs font-semibold transition-colors",
                        gradeFilter === f.id
                          ? f.isDlcBtn
                            ? "border-indigo-400 bg-indigo-500/25 text-white"
                            : f.isMissableBtn
                              ? "border-rose-400 bg-rose-500/25 text-white"
                              : f.isOnlineBtn
                                ? "border-sky-400 bg-sky-500/25 text-white"
                                : "border-cyan-400 bg-cyan-500/20 text-white"
                          : f.isDlcBtn
                            ? "border-indigo-400/35 bg-indigo-500/10 text-indigo-200 hover:border-indigo-300"
                            : f.isMissableBtn
                              ? "border-rose-500/30 bg-rose-500/[0.08] text-rose-200 hover:border-rose-400/60"
                              : f.isOnlineBtn
                                ? "border-sky-400/30 bg-sky-500/[0.08] text-sky-200 hover:border-sky-400/60"
                                : "border-cyan-500/20 bg-[#070a10]/60 text-slate-400 hover:text-slate-200",
                      )}
                    >
                      {f.cup && <TrophyCupIcon grade={f.cup} className="h-3.5 w-3.5" />}
                      {f.isMissableBtn && <AlertTriangle className="h-3 w-3 text-rose-300" />}
                      {f.isOnlineBtn && <Wifi className="h-3 w-3 text-sky-300" />}
                      {f.isDlcBtn && <Layers className="h-3 w-3 text-indigo-300" />}
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredTrophies.length === 0 ? (
                <div className="panel p-6 text-center text-sm text-slate-400">
                  {gradeFilter === "missable" && !query
                    ? "Este juego no tiene trofeos marcados como Perdibles."
                    : gradeFilter === "online" && !query
                      ? "Este juego no tiene trofeos marcados como Online / Multijugador."
                      : `No hay trofeos que coincidan${query ? ` con «${query}»` : ""} en este filtro.`}
                </div>
              ) : (
                <div className="max-h-[720px] overflow-y-auto overflow-x-hidden space-y-6 pr-0.5">
                  {/* TROFEOS DEL JUEGO BASE */}
                  {filteredBaseTrophies.length > 0 && (
                    <div className="space-y-2.5">
                      {filteredBaseTrophies.map((t) => (
                        <TrophyItemCard
                          key={t.id}
                          trophy={t}
                          completed={completedSet.has(t.id)}
                          sourceLabel="guía verificada"
                          aiAvailable={aiReady && !fichaLocked}
                          isJsonListProtected={Boolean(data?.manual_override)}
                          onToggleDone={(tr) => onToggleTrophyItem(tr, allTrophiesList)}
                          onRequestSingleAiHowTo={!fichaLocked ? handleSingleTrophyAiLookup : null}
                          onDirectIconDrop={fichaLocked ? null : handleDirectCardIconDrop}
                          onOpenQuickIconEditor={fichaLocked ? null : handleOpenQuickSingleIconEditor}
                        />
                      ))}
                    </div>
                  )}

                  {/* SECCIÓN SEPARADA Y PLEGABLE / EXPANDIBLE PARA CADA DLC (ESTILO LAPS4 EN TONOS NEÓN OSCUROS) */}
                  {filteredDlcGroups.length > 0 && (
                    <div
                      data-testid="dlc-trophies-groups"
                      className={cn("space-y-4", filteredBaseTrophies.length > 0 && "pt-2")}
                    >
                      {filteredDlcGroups.map((grp) => {
                        const isCollapsed = Boolean(collapsedDlcs[grp.dlcName]);
                        return (
                          <div
                            key={grp.dlcName}
                            data-testid="dlc-group-card"
                            className="overflow-hidden rounded-2xl border border-indigo-400/35 border-l-4 border-l-indigo-400 bg-[#0b1020]/90 shadow-[0_6px_22px_rgba(30,41,59,0.45)]"
                          >
                            <button
                              type="button"
                              data-testid="dlc-group-toggle"
                              onClick={() => toggleDlcCollapse(grp.dlcName)}
                              className="w-full flex items-center justify-between gap-3 bg-indigo-500/[0.11] hover:bg-indigo-500/[0.17] px-4 py-3 text-left transition-colors"
                            >
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="inline-flex items-center gap-1 rounded-md border border-indigo-300/45 bg-indigo-500/25 px-2 py-0.5 text-[10px] font-mono2 font-bold uppercase tracking-wider text-indigo-100">
                                  <Layers className="h-3 w-3 text-indigo-200" />
                                  Trofeos DLC
                                </span>
                                <h3 className="font-heading text-sm sm:text-base font-black tracking-tight text-white break-words">
                                  {grp.dlcName}{" "}
                                  <span className="font-mono2 text-xs font-normal text-indigo-200/80">
                                    ({grp.items.length})
                                  </span>
                                </h3>
                              </div>

                              <div className="flex shrink-0 items-center gap-2.5">
                                <span className="text-[11px] font-mono2 text-indigo-200">
                                  {grp.doneInDlc}/{grp.items.length}
                                </span>
                                {isCollapsed ? (
                                  <ChevronDown className="h-4 w-4 text-indigo-200" />
                                ) : (
                                  <ChevronUp className="h-4 w-4 text-indigo-200" />
                                )}
                              </div>
                            </button>

                            {!isCollapsed && (
                              <div className="p-3 sm:p-3.5 space-y-2.5 border-t border-indigo-400/20">
                                {grp.items.map((t) => (
                                  <TrophyItemCard
                                    key={t.id}
                                    trophy={t}
                                    completed={completedSet.has(t.id)}
                                    sourceLabel="guía verificada"
                                    aiAvailable={aiReady && !fichaLocked}
                                    isJsonListProtected={Boolean(data?.manual_override)}
                                    onToggleDone={(tr) => onToggleTrophyItem(tr, allTrophiesList)}
                                    onRequestSingleAiHowTo={!fichaLocked ? handleSingleTrophyAiLookup : null}
                                    onDirectIconDrop={fichaLocked ? null : handleDirectCardIconDrop}
                                    onOpenQuickIconEditor={fichaLocked ? null : handleOpenQuickSingleIconEditor}
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* MODAL OPCIÓN 1: PLANTILLA DE INSTRUCCIONES PARA CUALQUIER IA + SUBIR JSON RESULTANTE */}
      <Dialog open={option1Open} onOpenChange={setOption1Open}>
        <DialogContent
          data-testid="option1-ai-json-icons-modal"
          className="max-w-lg border-cyan-400/35 bg-[#070b14] p-5 sm:p-6 space-y-4"
        >
          <DialogTitle className="flex items-center gap-2 font-heading text-lg font-black uppercase tracking-tight text-white">
            <FileJson className="h-5 w-5 text-amber-300" />
            Opción 1 · Plantilla IA y Cargar JSON de Trofeos
          </DialogTitle>

          <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.06] p-3.5 space-y-2.5">
              <p className="font-bold text-amber-200">Paso 1: Descargar plantilla lista para cualquier IA</p>
              <p className="text-slate-300">
                Incluye todas las instrucciones técnicas (estructura HTML de LaPS4, trofeos ocultos, separación PS5/PS4,
                etiquetas Perdible y agrupación por DLC) pre-rellenada con <strong>{game.title}</strong>. Adjúntasela a
                cualquier IA junto con la URL o el código fuente HTML de los trofeos.
              </p>
              <button
                type="button"
                data-testid="download-option1-template-btn"
                onClick={handleDownloadOption1AiTemplate}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-500/20 px-3.5 py-2 text-xs font-bold text-amber-100 hover:bg-amber-500/30 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Descargar plantilla para IA (.json)
              </button>
            </div>

            <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/[0.06] p-3.5 space-y-2.5">
              <p className="font-bold text-cyan-200">Paso 2: Subir o arrastrar el JSON resultante a la ficha</p>
              <p className="text-slate-300">
                Pincha o arrastra aquí el archivo <code>.json</code> que te haya devuelto la IA (o el descargado con la
                Opción 2). La app cargará los trofeos, vinculará cada icono oficial y los dejará bloqueados.
              </p>
              <button
                type="button"
                data-testid="upload-option1-json-btn"
                disabled={importingJsonBusy}
                onClick={() => jsonUploadInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!importingJsonBusy) setOption1DropActive(true);
                }}
                onDragLeave={() => setOption1DropActive(false)}
                onDrop={handleOption1JsonDrop}
                className={cn(
                  "w-full flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-5 text-center transition-all disabled:opacity-50 cursor-pointer",
                  option1DropActive
                    ? "border-cyan-300 bg-cyan-500/25 ring-2 ring-cyan-400 text-white scale-[1.01]"
                    : "border-cyan-400/45 bg-[#05080f]/80 text-cyan-200 hover:border-cyan-300 hover:bg-cyan-500/15",
                )}
              >
                {importingJsonBusy ? (
                  <Loader2 className="h-5 w-5 animate-spin text-cyan-300" />
                ) : (
                  <Upload className="h-5 w-5 text-cyan-400" />
                )}
                <span className="text-xs font-black uppercase tracking-wider">
                  {importingJsonBusy
                    ? "Procesando e incrustando iconos…"
                    : option1DropActive
                      ? "Suelta aquí el archivo .JSON"
                      : "Pincha aquí o arrastra el archivo .JSON"}
                </span>
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* MODAL OPCIÓN 2: EXTRAER Y RELACIONAR DIRECTAMENTE DESDE URL DE LAPS4 / EXOPHASE (O HTML) */}
      <Dialog open={option2Open} onOpenChange={setOption2Open}>
        <DialogContent
          data-testid="option2-url-extractor-modal"
          className="max-w-xl border-cyan-400/35 bg-[#070b14] p-5 sm:p-6 space-y-4"
        >
          <DialogTitle className="flex items-center gap-2 font-heading text-lg font-black uppercase tracking-tight text-white">
            <Globe className="h-5 w-5 text-cyan-400" />
            Opción 2 · Extraer y Relacionar desde URL (LaPS4 / Exophase)
          </DialogTitle>

          <div className="space-y-3 text-xs text-slate-300">
            <p className="leading-relaxed text-slate-300">
              Pega la URL de <strong>laps4.com/trofeos/...</strong> (ej.{" "}
              <code className="text-cyan-300">https://www.laps4.com/trofeos/octopath-traveler-ii/#trofeos-ps5</code>) o de
              Exophase. Si alguna red bloquea el acceso directo, también puedes pegar aquí el código fuente HTML (
              <code>Ctrl + U</code>).
            </p>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-400">Lista preferida si hay varias consolas:</span>
              {["PS5", "PS4"].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setExtractorConsole(c)}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs font-mono2 font-bold transition-colors",
                    extractorConsole === c
                      ? "border-cyan-400 bg-cyan-500/20 text-white"
                      : "border-slate-700 bg-[#0b111c] text-slate-400 hover:text-white",
                  )}
                >
                  {c}
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              data-testid="option2-url-or-html-input"
              value={extractorInput}
              onChange={(e) => setExtractorInput(e.target.value)}
              placeholder="https://www.laps4.com/trofeos/...#trofeos-ps5  (o pega el código HTML de Ctrl+U)"
              className="w-full rounded-xl border border-cyan-500/30 bg-[#05080f] p-3 text-xs text-slate-100 outline-none focus:border-cyan-400"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={!extractorInput.trim() || extractorBusy}
                onClick={() => handleRunOption2Extractor(false)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-3.5 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
              >
                {extractorBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileJson className="h-3.5 w-3.5" />}
                Solo extraer para JSON
              </button>

              <button
                type="button"
                data-testid="option2-extract-and-apply-btn"
                disabled={!extractorInput.trim() || extractorBusy}
                onClick={() => handleRunOption2Extractor(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
              >
                {extractorBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Extraer y relacionar en el juego
              </button>
            </div>

            {lastExtractedPayload && (
              <div className="rounded-xl border border-cyan-400/30 bg-cyan-500/[0.08] p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-cyan-200">
                    {lastExtractedPayload.totalTrophies} trofeos extraídos ({lastExtractedPayload.console})
                  </p>
                  <p className="text-[11px] text-slate-300">
                    Con nombres exactos en español, ocultos destapados e iconos oficiales PSN.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="option2-download-json-btn"
                  onClick={() => handleDownloadExtractedJson(lastExtractedPayload)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-300/50 bg-cyan-400/20 px-3 py-1.5 text-xs font-bold text-cyan-100 hover:bg-cyan-400/30"
                >
                  <Download className="h-3.5 w-3.5" />
                  Descargar .JSON
                </button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* VENTANA EMERGENTE "ASIGNAR ICONO REAL DE TROFEO" (ÚNICO LUGAR DONDE SE MUESTRA SI ESTÁ BLOQUEADO INTERNAMENTE) */}
      <Dialog open={iconReviewOpen && Boolean(currentReviewItem)} onOpenChange={setIconReviewOpen}>
        <DialogContent
          className="max-w-2xl max-h-[90vh] overflow-y-auto border-cyan-400/35 bg-[#070b14] p-4 sm:p-6"
          data-testid="trophy-icon-review-modal"
        >
          <DialogTitle className="flex items-center justify-between gap-3 font-heading text-lg sm:text-xl font-black uppercase tracking-tight text-white pr-6">
            <span className="flex items-center gap-2">
              <ImageIcon className="h-5 w-5 text-cyan-400" />
              Icono y Nombre del Trofeo
            </span>
            {iconReviewQueue.length > 0 && (
              <span className="rounded-full border border-cyan-400/40 bg-cyan-500/15 px-3 py-0.5 text-xs font-mono2 text-cyan-300">
                {iconReviewStep + 1} / {iconReviewQueue.length}
              </span>
            )}
          </DialogTitle>

          {currentReviewItem && (
            <div className="mt-3 space-y-4">
              {/* Indicador interno exclusivo de esta ventana emergente en ROJO con CANDADO cuando el icono está bloqueado */}
              {currentReviewItem.isLocked && (
                <div
                  data-testid="modal-internal-lock-status"
                  className="rounded-xl border border-rose-500/60 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200 shadow-[0_0_16px_rgba(244,63,94,0.18)] flex items-center gap-2.5"
                >
                  <Lock className="h-4 w-4 shrink-0 text-rose-400" />
                  <span className="leading-relaxed">
                    Estado interno: <strong className="text-rose-100">Icono bloqueado frente a cambios automáticos</strong> (solo cambiará si aceptas o sueltas otro aquí).
                  </span>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (customSourcePageUrl.trim()) {
                    handleManualIconsOnly(customSourcePageUrl.trim());
                  }
                }}
                className="rounded-xl border border-cyan-500/25 bg-[#0b111c]/90 p-2.5 space-y-1.5"
              >
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-cyan-300">
                  <Globe className="h-3.5 w-3.5 text-cyan-400" />
                  ¿Tienes el enlace del juego en Exophase ES, LaPS4, PSNProfiles o psn.gg? Pégalo para cargar sus iconos disponibles:
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    data-source-url-input="1"
                    value={customSourcePageUrl}
                    onChange={(e) => setCustomSourcePageUrl(e.target.value)}
                    placeholder="Ej: https://www.laps4.com/trofeos/...#trofeos-ps5 o https://www.exophase.com/..."
                    className="min-w-0 flex-1 rounded-lg border border-cyan-500/30 bg-[#05080f] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                  />
                  <button
                    type="submit"
                    disabled={!customSourcePageUrl.trim() || loadingCustomSource}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                  >
                    {loadingCustomSource ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    Cargar iconos
                  </button>
                </div>
              </form>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setModalDragActive(true);
                }}
                onDragLeave={() => setModalDragActive(false)}
                onDrop={handleModalDropZone}
                className={cn(
                  "rounded-2xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all",
                  modalDragActive
                    ? "border-cyan-300 bg-cyan-500/20 ring-2 ring-cyan-400"
                    : "border-amber-400/35 bg-amber-500/[0.07]",
                )}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-amber-400/30 bg-[#05080f]">
                    {(manualIconUrlInput.trim() || selectedCandidateUrl) ? (
                      <SafeCoverImage
                        src={manualIconUrlInput.trim() || selectedCandidateUrl}
                        width={128}
                        alt={currentReviewItem.trophyName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <TrophyCupIcon grade={currentReviewItem.trophyGrade} className="h-7 w-7" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-mono2 uppercase tracking-wider text-amber-300">
                        Trofeo #{currentReviewItem.trophyIndex}
                      </span>
                      {currentReviewItem.dlcGroup && (
                        <span className="rounded border border-indigo-400/40 bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-mono2 text-indigo-200">
                          DLC: {currentReviewItem.dlcGroup}
                        </span>
                      )}
                      {currentReviewItem.trophyEnName && (
                        <span className="text-xs text-slate-400">({currentReviewItem.trophyEnName})</span>
                      )}
                    </div>

                    {/* Campo directo para editar el nombre del trofeo */}
                    <div className="relative">
                      <Edit3 className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-cyan-400" />
                      <input
                        type="text"
                        data-trophy-name-input="1"
                        data-testid="edit-single-trophy-name-input"
                        value={editableTrophyName}
                        onChange={(e) => setEditableTrophyName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            saveAndAdvanceModalIcon("");
                          }
                        }}
                        placeholder="Nombre del trofeo…"
                        aria-label="Editar nombre del trofeo"
                        className="w-full rounded-lg border border-cyan-400/40 bg-[#05080f]/95 pl-8 pr-3 py-1.5 font-heading text-sm sm:text-base font-bold text-white outline-none focus:border-cyan-300 focus:ring-1 focus:ring-cyan-400/50"
                      />
                    </div>

                    {/* Selectores directos para marcar o desmarcar Perdible y Online en este trofeo */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5" data-testid="edit-single-trophy-tags">
                      <span className="text-[10.5px] font-mono2 uppercase tracking-wider text-slate-400 mr-0.5">
                        Etiquetas:
                      </span>
                      {(() => {
                        const isMissableActive = (editableTrophyTags || []).some((tg) => /^(?:perdible|missable)$/i.test(tg));
                        const isOnlineActive = (editableTrophyTags || []).some((tg) => /^(?:online|multijugador|multiplayer)$/i.test(tg));
                        return (
                          <>
                            <button
                              type="button"
                              data-testid="toggle-trophy-tag-perdible"
                              onClick={() => toggleEditableTag("Perdible")}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors",
                                isMissableActive
                                  ? "border-rose-400 bg-rose-500/25 text-rose-100 shadow-[0_0_10px_rgba(244,63,94,0.2)]"
                                  : "border-slate-700 bg-[#05080f]/90 text-slate-400 hover:border-rose-400/50 hover:text-rose-200",
                              )}
                            >
                              <AlertTriangle className={cn("h-3 w-3", isMissableActive ? "text-rose-300" : "text-slate-500")} />
                              <span>Perdible: {isMissableActive ? "Sí" : "No"}</span>
                            </button>

                            <button
                              type="button"
                              data-testid="toggle-trophy-tag-online"
                              onClick={() => toggleEditableTag("Online")}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors",
                                isOnlineActive
                                  ? "border-sky-400 bg-sky-500/25 text-sky-100 shadow-[0_0_10px_rgba(56,189,248,0.2)]"
                                  : "border-slate-700 bg-[#05080f]/90 text-slate-400 hover:border-sky-400/50 hover:text-sky-200",
                              )}
                            >
                              <Wifi className={cn("h-3 w-3", isOnlineActive ? "text-sky-300" : "text-slate-500")} />
                              <span>Online: {isOnlineActive ? "Sí" : "No"}</span>
                            </button>
                          </>
                        );
                      })()}
                    </div>

                    {currentReviewItem.trophyRequirement && (
                      <p className="text-xs text-slate-300 leading-relaxed">
                        {currentReviewItem.trophyRequirement}
                      </p>
                    )}
                  </div>
                </div>

                <div className="shrink-0 rounded-xl border border-dashed border-cyan-400/45 bg-[#05080f]/80 px-3 py-2 text-center text-[11px] text-cyan-200">
                  <Upload className="mx-auto mb-0.5 h-3.5 w-3.5 text-cyan-400" />
                  <span>Suelta aquí el icono</span>
                  <span className="block text-[10px] text-slate-400">o pulsa Ctrl+V</span>
                </div>
              </div>

              {(currentVisibleSuggestions.length > 0 || availablePoolIcons.length > 0) ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-cyan-300">
                      {showFullIconPool
                        ? `Iconos disponibles sin usar (${availablePoolIcons.length}):`
                        : "Iconos candidatos disponibles (los ya asignados se ocultan automáticamente):"}
                    </p>
                    {availablePoolIcons.length > currentVisibleSuggestions.length && (
                      <button
                        type="button"
                        onClick={() => setShowFullIconPool((v) => !v)}
                        className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 underline underline-offset-2"
                      >
                        {showFullIconPool
                          ? "Ver sugerencias más parecidas"
                          : `Ver todos los disponibles (${availablePoolIcons.length})`}
                      </button>
                    )}
                  </div>

                  {!showFullIconPool && currentVisibleSuggestions.length > 0 ? (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {currentVisibleSuggestions.slice(0, 6).map((sug) => {
                        const isPicked = !manualIconUrlInput.trim() && selectedCandidateUrl === sug.iconUrl;
                        return (
                          <button
                            key={sug.iconUrl}
                            type="button"
                            onClick={() => {
                              setManualIconUrlInput("");
                              setSelectedCandidateUrl(sug.iconUrl);
                            }}
                            onDoubleClick={() => saveAndAdvanceModalIcon(sug.iconUrl)}
                            className={cn(
                              "flex items-center gap-3 rounded-xl border p-2.5 text-left transition-all",
                              isPicked
                                ? "border-cyan-400 bg-cyan-500/15 ring-1 ring-cyan-400/50"
                                : "border-slate-800 bg-[#0b111c]/85 hover:border-cyan-500/40",
                            )}
                          >
                            <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-cyan-500/25 bg-[#05080f]">
                              <SafeCoverImage
                                src={sug.iconUrl}
                                width={128}
                                alt={sug.name}
                                className="h-full w-full object-cover"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-bold text-slate-100">{sug.name}</p>
                              {sug.requirement && (
                                <p className="truncate text-[10px] text-slate-400" title={sug.requirement}>
                                  {sug.requirement}
                                </p>
                              )}
                              <p className="truncate text-[10px] text-cyan-300">{sug.reason}</p>
                              <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
                                <span>Afinidad: {Math.round((sug.score || 0) * 100)}%</span>
                              </div>
                            </div>
                            {isPicked && <Check className="h-4 w-4 shrink-0 text-cyan-300" />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-60 overflow-y-auto pr-1">
                      {availablePoolIcons.map((item) => {
                        const isPicked = !manualIconUrlInput.trim() && selectedCandidateUrl === item.iconUrl;
                        return (
                          <button
                            key={item.iconUrl}
                            type="button"
                            onClick={() => {
                              setManualIconUrlInput("");
                              setSelectedCandidateUrl(item.iconUrl);
                            }}
                            onDoubleClick={() => saveAndAdvanceModalIcon(item.iconUrl)}
                            title={item.requirement ? `${item.name} — ${item.requirement}` : item.name}
                            className={cn(
                              "flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition-all",
                              isPicked
                                ? "border-cyan-400 bg-cyan-500/15 ring-1 ring-cyan-400/50"
                                : "border-slate-800 bg-[#0b111c]/80 hover:border-cyan-500/40",
                            )}
                          >
                            <div className="h-11 w-11 overflow-hidden rounded-lg border border-cyan-500/20 bg-[#05080f]">
                              <SafeCoverImage
                                src={item.iconUrl}
                                width={128}
                                alt={item.name}
                                className="h-full w-full object-cover"
                              />
                            </div>
                            <span className="w-full truncate text-[10px] text-slate-300">{item.name || "Icono PSN"}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <p className="rounded-xl border border-cyan-500/25 bg-cyan-500/5 px-3 py-2 text-xs text-cyan-200">
                  Pega arriba la URL de <strong>LaPS4</strong>, <strong>Exophase ES</strong> o <strong>psn.gg</strong> para extraer los iconos disponibles, o suelta un icono directamente en el recuadro superior.
                </p>
              )}

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  O pega aquí la URL directa de un icono PNG/JPG/WebP individual:
                </label>
                <input
                  type="text"
                  value={manualIconUrlInput}
                  onChange={(e) => setManualIconUrlInput(e.target.value)}
                  placeholder="https://... (o pega una imagen copiada con Ctrl+V)"
                  className="w-full rounded-xl border border-cyan-500/25 bg-[#05080f] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cyan-500/15 pt-3">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={iconReviewStep === 0 || savingIconChoice}
                    onClick={() => moveReviewStep(iconReviewStep - 1)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-2 text-xs text-slate-300 hover:text-white disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Anterior
                  </button>
                  <button
                    type="button"
                    disabled={savingIconChoice}
                    onClick={() => moveReviewStep(iconReviewStep + 1)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300 hover:text-white"
                  >
                    Saltar <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIconReviewOpen(false)}
                    className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-400 hover:text-white"
                  >
                    Cerrar
                  </button>
                  <button
                    type="button"
                    data-testid="accept-trophy-icon-button"
                    disabled={
                      savingIconChoice ||
                      (!(manualIconUrlInput.trim() || selectedCandidateUrl) &&
                        !(editableTrophyName.trim() && editableTrophyName.trim() !== currentReviewItem.trophyName) &&
                        !tagsWereEditedInModal)
                    }
                    onClick={() => saveAndAdvanceModalIcon("")}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
                  >
                    {savingIconChoice ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    {(editableTrophyName.trim() && editableTrophyName.trim() !== currentReviewItem.trophyName) ||
                    tagsWereEditedInModal
                      ? "Guardar cambios"
                      : "Aceptar"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>


      {/* VENTANA EMERGENTE DE CONFIRMACIÓN DE NOMBRES DE TROFEOS DETECTADOS POR IA */}
      <Dialog open={!fichaLocked && nameReviewOpen && nameSuggestionsQueue.length > 0} onOpenChange={setNameReviewOpen}>
        <DialogContent
          data-testid="trophy-name-corrections-modal"
          className="max-w-2xl max-h-[90vh] overflow-y-auto border-fuchsia-400/40 bg-[#070b14] p-4 sm:p-6 space-y-4"
        >
          <DialogTitle className="flex items-center gap-2 font-heading text-lg sm:text-xl font-black uppercase tracking-tight text-white pr-6">
            <GeminiStarGlyph className="h-5 w-5 shrink-0" />
            <span>Revisión de Nombres Oficiales de Trofeos ({nameSuggestionsQueue.length})</span>
          </DialogTitle>

          <p className="text-xs text-slate-300 leading-relaxed">
            La IA ha detectado posibles diferencias entre el nombre actual de algunos trofeos y su nombre oficial en PlayStation España. Elige en cada uno si quieres <strong>cambiarlo</strong> (incluso puedes retocar el texto sugerido) o <strong>dejarlo así</strong>:
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() =>
                setNameDecisions((prev) => {
                  const next = { ...prev };
                  for (const s of nameSuggestionsQueue) {
                    next[s.trophyId] = { text: next[s.trophyId]?.text || s.suggestedName, change: true };
                  }
                  return next;
                })
              }
              className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25"
            >
              Marcar todos para cambiar
            </button>
            <button
              type="button"
              onClick={() =>
                setNameDecisions((prev) => {
                  const next = { ...prev };
                  for (const s of nameSuggestionsQueue) {
                    next[s.trophyId] = { text: next[s.trophyId]?.text || s.suggestedName, change: false };
                  }
                  return next;
                })
              }
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white"
            >
              Dejar todos como están
            </button>
          </div>

          <div className="max-h-[420px] overflow-y-auto space-y-2.5 pr-1">
            {nameSuggestionsQueue.map((item) => {
              const decision = nameDecisions[item.trophyId] || { change: true, text: item.suggestedName };
              return (
                <div
                  key={item.trophyId}
                  data-testid="trophy-name-suggestion-card"
                  className={cn(
                    "rounded-xl border p-3 text-xs space-y-2.5 transition-colors",
                    decision.change
                      ? "border-cyan-400/45 bg-cyan-500/[0.07]"
                      : "border-slate-800 bg-[#05080f]/85 opacity-80",
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-cyan-500/25 bg-[#05080f]">
                        {item.iconUrl ? (
                          <SafeCoverImage
                            src={item.iconUrl}
                            width={80}
                            alt={item.currentName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <TrophyCupIcon grade={item.grade} className="h-6 w-6" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <span className="text-[10px] font-mono2 uppercase text-amber-300">
                          Trofeo #{item.trophyIndex}
                        </span>
                        {item.requirement && (
                          <p className="text-[11px] text-slate-400 leading-snug">{item.requirement}</p>
                        )}
                        {item.reason && (
                          <p className="text-[10.5px] text-fuchsia-300">{item.reason}</p>
                        )}
                      </div>
                    </div>

                    {/* Selector Cambiar vs Dejar así */}
                    <div className="inline-flex shrink-0 rounded-lg border border-slate-700 bg-[#05080f] p-0.5 gap-0.5">
                      <button
                        type="button"
                        data-testid="choose-change-trophy-name-btn"
                        onClick={() =>
                          setNameDecisions((prev) => ({
                            ...prev,
                            [item.trophyId]: { text: decision.text, change: true },
                          }))
                        }
                        className={cn(
                          "rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors",
                          decision.change
                            ? "bg-cyan-400 text-slate-950"
                            : "text-slate-400 hover:text-white",
                        )}
                      >
                        Cambiar
                      </button>
                      <button
                        type="button"
                        data-testid="choose-keep-trophy-name-btn"
                        onClick={() =>
                          setNameDecisions((prev) => ({
                            ...prev,
                            [item.trophyId]: { text: decision.text, change: false },
                          }))
                        }
                        className={cn(
                          "rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors",
                          !decision.change
                            ? "bg-slate-700 text-white"
                            : "text-slate-400 hover:text-white",
                        )}
                      >
                        Dejar así
                      </button>
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2 items-center">
                    <div className="rounded-lg border border-slate-800 bg-[#05080f] px-2.5 py-1.5">
                      <span className="block text-[9.5px] font-mono2 uppercase text-slate-500">
                        Nombre actual en la App
                      </span>
                      <span className="block font-semibold text-slate-300 break-words">
                        {item.currentName}
                      </span>
                    </div>

                    <div
                      className={cn(
                        "rounded-lg border px-2.5 py-1.5",
                        decision.change
                          ? "border-cyan-400/50 bg-[#05080f]"
                          : "border-slate-800 bg-[#05080f]/50",
                      )}
                    >
                      <span className="block text-[9.5px] font-mono2 uppercase text-cyan-400">
                        Nombre propuesto (editable)
                      </span>
                      <input
                        type="text"
                        disabled={!decision.change}
                        value={decision.text}
                        onChange={(e) =>
                          setNameDecisions((prev) => ({
                            ...prev,
                            [item.trophyId]: { change: true, text: e.target.value },
                          }))
                        }
                        className="mt-0.5 w-full bg-transparent font-bold text-cyan-100 outline-none disabled:text-slate-500"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cyan-500/15 pt-3">
            <button
              type="button"
              disabled={savingNameFixes}
              onClick={() => setNameReviewOpen(false)}
              className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Dejar todos así y cerrar
            </button>

            <button
              type="button"
              data-testid="confirm-trophy-name-fixes-btn"
              disabled={savingNameFixes}
              onClick={handleApplyNameReviewDecisions}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
            >
              {savingNameFixes ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Aplicar decisiones
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <JsonBypassConfirmDialog
        open={!fichaLocked && Boolean(trophyBypassPrompt)}
        titleLabel={trophyBypassPrompt?.label || "Dato protegido por JSON"}
        detailText={trophyBypassPrompt?.detail || ""}
        onCancel={() => {
          const cancelCb = trophyBypassPrompt?.onCancel;
          setTrophyBypassPrompt(null);
          cancelCb?.();
        }}
        onConfirmBypass={() => {
          const confirmCb = trophyBypassPrompt?.onConfirm;
          setTrophyBypassPrompt(null);
          confirmCb?.();
        }}
      />

      <JsonImportPreviewModal
        open={!fichaLocked && Boolean(option1PreviewDrafts?.length)}
        initialDraftGames={option1PreviewDrafts || []}
        onClose={() => setOption1PreviewDrafts(null)}
        onCommitted={(res) => {
          setOption1PreviewDrafts(null);
          if (res.lastUpdatedTrophies) {
            setData(res.lastUpdatedTrophies);
          }
          if (res.lastUpdatedGame) {
            onGameFichaUpdated?.(res.lastUpdatedGame);
          }
          if (res.ok) {
            notifyAppEvent("Datos seleccionados del JSON aplicados correctamente en la ficha.", "ok");
          }
        }}
      />
    </section>
  );
}
