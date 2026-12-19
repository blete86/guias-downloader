import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  enrichCachedTrophiesIconsInBackground,
  fetchAndSaveSingleTrophyHowTo,
  fetchSingleTrophyHowTo,
  getOrFetchGameTrophies,
  reviewMissingTrophyIconsInteractive,
  saveSingleTrophyIconChoice,
} from "../lib/api";
import { getManualAiOnlyMode, hasGeminiApiKey } from "../lib/geminiAi";
import { notifyAppEvent } from "../lib/appLogger";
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
  if (sourceType === "guide") {
    return (
      <span
        data-testid="provenance-guide-symbol"
        title="Guía verificada"
        aria-label="Guía verificada"
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-emerald-400/35 bg-emerald-500/10 text-emerald-300 shadow-[0_0_10px_rgba(52,211,153,0.18)]"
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

  const handleAskSingleAi = async () => {
    if (askingSingleAi || !onRequestSingleAiHowTo) return;
    setAskingSingleAi(true);
    setExpanded(true);
    try {
      await onRequestSingleAiHowTo(trophy);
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

  const fullExplanation = trophy.howTo || extraText || "";
  const hasGuideOrExplanation = Boolean(trophy.howTo || trophy.detailUrl || extraText);
  const provenanceType = hasGuideOrExplanation
    ? trophy.howToSource || (trophy.detailUrl || extraText ? "guide" : "ai")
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
            onDragOver={handleIconDragOver}
            onDragLeave={handleIconDragLeave}
            onDrop={handleIconDrop}
            title={trophy.iconLocked ? "Icono bloqueado manualmente (solo editable a mano)" : "Arrastra aquí un icono o haz clic para asignarlo manualmente"}
            className={cn(
              "group/icon relative h-11 w-11 sm:h-12 sm:w-12 shrink-0 overflow-hidden rounded-xl border bg-[#070a10] shadow-[0_4px_12px_rgba(0,0,0,0.65)] flex items-center justify-center transition-all cursor-pointer focus:outline-none",
              isDragOverIcon
                ? "scale-110 border-cyan-300 ring-2 ring-cyan-400 shadow-[0_0_20px_rgba(0,240,255,0.6)]"
                : justDroppedOk
                  ? "border-emerald-400 ring-2 ring-emerald-400/60"
                  : "border-cyan-400/25 hover:border-cyan-400/75",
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
            ) : (
              <>
                {trophy.iconLocked && trophy.iconUrl && (
                  <span
                    data-testid="locked-trophy-icon-badge"
                    className="pointer-events-none absolute bottom-0.5 right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-slate-950/85 border border-cyan-400/50 text-cyan-300"
                  >
                    <Lock className="h-2 w-2" />
                  </span>
                )}
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition-opacity group-hover/icon:opacity-100">
                  <ImageIcon className="h-3.5 w-3.5 text-cyan-300" />
                </span>
              </>
            )}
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
            onClick={handleAskSingleAi}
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
        <div className="mt-3 sm:ml-14 rounded-xl border border-cyan-500/20 bg-[#070a10]/85 p-3 sm:p-3.5 text-xs text-slate-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
              Cómo conseguir este trofeo
            </p>
            {provenanceType && <ProvenanceSymbolBadge sourceType={provenanceType} />}
          </div>
          {loadingExtra || askingSingleAi ? (
            <div className="flex items-center gap-2 py-2 text-cyan-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Consultando explicación verificada…</span>
            </div>
          ) : fullExplanation ? (
            <p className="whitespace-pre-line leading-relaxed text-slate-300 break-words">{fullExplanation}</p>
          ) : (
            <p className="text-slate-400">
              {trophy.requirement || "No se encontró guía verificada adicional para este trofeo."}
            </p>
          )}
          {trophy.detailUrl && (
            <div className="pt-1">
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

export default function TrophiesSection({
  game,
  explicitPsConsole,
  fullRefreshRev = 0,
  manualTrophiesAiRev = 0,
  manualIconsOnlyRev = 0,
  completedTrophies = [],
  onToggleTrophyItem,
  onOpenSettings,
}) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updatingMissing, setUpdatingMissing] = useState(false);
  const [searchingIcons, setSearchingIcons] = useState(false);
  const [query, setQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("all");

  // Ventana Emergente Interactiva de Selección / Aprendizaje de Iconos Reales de PlayStation
  const [iconReviewOpen, setIconReviewOpen] = useState(false);
  const [iconReviewQueue, setIconReviewQueue] = useState([]);
  const [iconReviewStep, setIconReviewStep] = useState(0);
  const [allPoolIcons, setAllPoolIcons] = useState([]);
  const [showFullIconPool, setShowFullIconPool] = useState(false);
  const [selectedCandidateUrl, setSelectedCandidateUrl] = useState("");
  const [manualIconUrlInput, setManualIconUrlInput] = useState("");
  const [customSourcePageUrl, setCustomSourcePageUrl] = useState("");
  const [loadingCustomSource, setLoadingCustomSource] = useState(false);
  const [modalDragActive, setModalDragActive] = useState(false);
  const [savingIconChoice, setSavingIconChoice] = useState(false);

  const aiReady = hasGeminiApiKey();

  useEffect(() => {
    let cancelled = false;
    const isFullReset = fullRefreshRev > 0;
    setLoading(true);
    if (isFullReset) setData(null);
    setLoadError(null);
    setQuery("");
    setGradeFilter("all");
    setIconReviewOpen(false);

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
        // Solo enriquecer en 2.º plano los trofeos que NO tengan icono ni estén bloqueados manualmente
        if (res && !res.iconsResolved && res.trophies?.some((t) => !t.iconUrl && !t.iconLocked)) {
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
  }, [game?.url, fullRefreshRev]);

  // Conjunto en vivo de TODOS los iconos ya asignados a algún trofeo para no volver a ofrecerlos repetidos
  const usedIconsSet = useMemo(() => {
    const s = new Set();
    for (const t of data?.trophies || []) {
      if (t?.iconUrl) s.add(t.iconUrl);
      if (t?.iconSourceUrl) s.add(t.iconSourceUrl);
    }
    return s;
  }, [data]);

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
    setSelectedCandidateUrl(queue[0]?.suggestions?.[0]?.iconUrl || "");
    setIconReviewOpen(true);
  };

  // Arrastrar y soltar directo sobre cualquier tarjeta de trofeo -> bloquea el icono permanentemente!
  const handleDirectCardIconDrop = async (trophyId, extractedIconUrl) => {
    if (!data || !trophyId || !extractedIconUrl) return;
    const targetName = data.trophies.find((t) => t.id === trophyId)?.name || "trofeo";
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
    notifyAppEvent(`Icono fijado y bloqueado manualmente en «${targetName}».`, "ok");
  };

  // Clic sobre el icono de un trofeo concreto para cambiarlo manualmente
  const handleOpenQuickSingleIconEditor = (trophy) => {
    if (!data?.trophies?.length || !trophy) return;
    const idx = data.trophies.findIndex((t) => t.id === trophy.id);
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
      dlcGroup: trophy.dlcGroup || null,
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
    setSelectedCandidateUrl(unusedPool[0]?.iconUrl || "");
    setIconReviewOpen(true);
  };

  // Acción 1 (GRATIS, 0 tokens IA): Buscar iconos en Exophase ES / LaPS4 / PSN + abrir asistente respetando iconos bloqueados
  const handleManualIconsOnly = async (explicitSourceUrl = "") => {
    if (searchingIcons || updatingMissing || loading || !data?.trophies?.length) return;
    const cleanExplicit = typeof explicitSourceUrl === "string" ? explicitSourceUrl.trim() : "";
    setSearchingIcons(true);
    if (cleanExplicit) setLoadingCustomSource(true);
    setLoadError(null);

    try {
      const missingBefore = data.trophies.filter((t) => !t.iconUrl && !t.iconLocked).length;
      if (missingBefore === 0 && !cleanExplicit) {
        notifyAppEvent("Todos los trofeos tienen ya su icono asignado (los manuales están bloqueados).", "info");
        return;
      }

      const reviewRes = await reviewMissingTrophyIconsInteractive(game, data, {
        customSourceUrl: cleanExplicit,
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
            : "Pega en la ventana el enlace del juego en Exophase, LaPS4 o psn.gg para extraer todos sus iconos.",
          foundAnyCandidates ? "ok" : "info",
        );
      } else if (reviewRes.autoMatchedCount > 0) {
        notifyAppEvent(`Completados automáticamente ${reviewRes.autoMatchedCount} iconos oficiales en español.`, "ok");
        setIconReviewOpen(false);
      } else {
        notifyAppEvent("No quedaron iconos pendientes por asignar.", "info");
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

  // Acción 2 (MANUAL CON IA): Buscar o completar trofeos bajo clic expreso
  const handleManualSearchTrophiesAi = async () => {
    if (updatingMissing || searchingIcons || loading) return;
    const isManualFicha = Boolean(data?.manual_override || game?.manual_json_override);
    if (isManualFicha && data?.trophies?.length > 0) {
      return handleManualIconsOnly("");
    }

    setUpdatingMissing(true);
    setLoadError(null);
    const haveCount = data?.trophies?.length || 0;

    try {
      const res = await getOrFetchGameTrophies(game, "missing_only", {
        manualAi: true,
        onPartialData: (partial) => {
          if (partial?.trophies?.length) {
            setData(partial);
          }
        },
      });

      if (res?.trophies?.length) {
        let currentRes = res;
        setData(currentRes);
        const addedCount = Math.max(0, currentRes.trophies.length - haveCount);
        if (!currentRes.iconsResolved && currentRes.trophies.some((t) => !t.iconUrl && !t.iconLocked)) {
          const withIcons = await enrichCachedTrophiesIconsInBackground(game, currentRes);
          if (withIcons) {
            currentRes = withIcons;
            setData(currentRes);
          }
        }
        notifyAppEvent(
          addedCount > 0
            ? `Completados +${addedCount} trofeos (${currentRes.trophies.length} en total).`
            : "Lista de trofeos verificada.",
          "ok",
        );
      } else {
        notifyAppEvent("No se encontraron trofeos oficiales publicados para este título todavía.", "warn");
      }
    } catch (err) {
      const msg = err?.message || "No se pudo completar la consulta de trofeos.";
      setLoadError(msg);
      notifyAppEvent(msg, "err");
    } finally {
      setUpdatingMissing(false);
    }
  };

  useEffect(() => {
    if (manualTrophiesAiRev > 0) {
      handleManualSearchTrophiesAi();
    }
  }, [manualTrophiesAiRev]);

  useEffect(() => {
    if (manualIconsOnlyRev > 0) {
      handleManualIconsOnly("");
    }
  }, [manualIconsOnlyRev]);

  useEffect(() => {
    if (!iconReviewOpen) return undefined;
    const onWindowPaste = async (e) => {
      if (e.target?.dataset?.sourceUrlInput === "1") return;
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

  const handleSingleTrophyAiLookup = async (trophy) => {
    const res = await fetchAndSaveSingleTrophyHowTo(game, data, trophy);
    if (res?.updatedData) {
      setData(res.updatedData);
      notifyAppEvent(`Explicación añadida para «${trophy.name}».`, "ok");
    }
  };

  const currentReviewItem = iconReviewQueue[iconReviewStep] || null;

  // Filtrar en vivo las sugerencias del paso actual para que NINGÚN icono ya seleccionado aparezca de nuevo!
  const currentVisibleSuggestions = useMemo(() => {
    if (!currentReviewItem?.suggestions?.length) return [];
    return currentReviewItem.suggestions.filter((s) => s?.iconUrl && !usedIconsSet.has(s.iconUrl));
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
    const nextSugs = (iconReviewQueue[clamped]?.suggestions || []).filter(
      (s) => s?.iconUrl && !usedIconsSet.has(s.iconUrl),
    );
    setSelectedCandidateUrl(nextSugs[0]?.iconUrl || availablePoolIcons[0]?.iconUrl || "");
  };

  const saveAndAdvanceModalIcon = async (explicitUrl = "") => {
    if (!currentReviewItem || !data || savingIconChoice) return;
    const chosenUrl = (explicitUrl || manualIconUrlInput.trim() || selectedCandidateUrl || "").trim();
    if (!chosenUrl || (!/^https?:\/\//i.test(chosenUrl) && !chosenUrl.startsWith("data:image/"))) return;

    // Buscar metadatos del candidato elegido para que el cerebro adaptativo aprenda el emparejamiento!
    const matchedCand =
      (currentReviewItem.suggestions || []).find((s) => s.iconUrl === chosenUrl) ||
      allPoolIcons.find((p) => p.iconUrl === chosenUrl) ||
      null;

    setSavingIconChoice(true);
    try {
      const updated = await saveSingleTrophyIconChoice(game.url, data, currentReviewItem.trophyId, chosenUrl, {
        chosenCandidate: matchedCand,
      });
      setData(updated);

      // Eliminar este trofeo de la cola Y quitar `chosenUrl` de todos los siguientes pasos para que jamás vuelva a salir repetido!
      const nextUsed = new Set(usedIconsSet);
      nextUsed.add(chosenUrl);

      const remainingQueue = iconReviewQueue
        .filter((_, idx) => idx !== iconReviewStep)
        .map((item) => ({
          ...item,
          suggestions: (item.suggestions || []).filter((s) => s?.iconUrl && !nextUsed.has(s.iconUrl)),
        }));

      if (remainingQueue.length === 0) {
        setIconReviewQueue([]);
        setIconReviewOpen(false);
        notifyAppEvent("Iconos guardados, bloqueados y aprendidos en memoria local.", "ok");
      } else {
        const nextIdx = Math.min(iconReviewStep, remainingQueue.length - 1);
        setIconReviewQueue(remainingQueue);
        setIconReviewStep(nextIdx);
        setShowFullIconPool(false);
        setManualIconUrlInput("");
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

  const allTrophiesList = data?.trophies || [];
  const baseTrophiesAll = useMemo(() => allTrophiesList.filter((t) => !t.dlcGroup), [allTrophiesList]);
  const dlcTrophiesAll = useMemo(() => allTrophiesList.filter((t) => Boolean(t.dlcGroup)), [allTrophiesList]);

  const filteredTrophies = useMemo(() => {
    const term = normalize(query);
    const words = term ? term.split(/\s+/).filter(Boolean) : [];

    return allTrophiesList.filter((t) => {
      if (gradeFilter === "dlc" && !t.dlcGroup) return false;
      if (gradeFilter === "base" && t.dlcGroup) return false;
      if (gradeFilter === "pending" && completedSet.has(t.id)) return false;
      if (
        gradeFilter !== "all" &&
        gradeFilter !== "pending" &&
        gradeFilter !== "dlc" &&
        gradeFilter !== "base" &&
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

  // Separar los trofeos filtrados en Juego Base vs Grupos por nombre de cada DLC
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

  if (!loading && !data && !explicitPsConsole && !game?.is_catalog_only) {
    return null;
  }

  const badgeConsole = explicitPsConsole || data?.consoleBadge || "PS5";
  const isManualProtected = Boolean(data?.manual_override || game?.manual_json_override);
  const missingIconsCount = allTrophiesList.filter((t) => !t.iconUrl && !t.iconLocked).length;

  const platinumRows = data
    ? [
        { label: "Horas del Platino", value: data.specs.hours },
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
  const isStreamingMore = Boolean(data?.partialLoading || updatingMissing || searchingIcons);

  return (
    <section className="space-y-5 min-w-0" data-testid="ps-trophies-section">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-heading text-2xl sm:text-3xl font-black uppercase tracking-tight text-white">
            Trofeos PlayStation
          </h2>
          <span className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 text-xs font-mono2 font-bold uppercase tracking-wider text-sky-300">
            {badgeConsole}
          </span>
          {isManualProtected && (
            <span
              title="Trofeos blindados por JSON manual: protegidos frente a cambios de texto y gasto de IA"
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
                : `Cargando lote (${totalTrophies}/${expectedTotal > totalTrophies ? expectedTotal : "…"})`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!loading && iconReviewQueue.length > 0 && !iconReviewOpen && (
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

          {!loading && data && (
            <button
              type="button"
              data-testid="trophies-icons-only-button"
              disabled={searchingIcons || updatingMissing}
              onClick={() => handleManualIconsOnly("")}
              title="Buscar iconos reales pendientes en Exophase ES / LaPS4 (respeta intactos los iconos puestos a mano)"
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 transition-colors disabled:opacity-55"
            >
              {searchingIcons ? (
                <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
              ) : (
                <ImageIcon className="h-3 w-3 text-cyan-300" />
              )}
              <span>{missingIconsCount > 0 ? `Iconos (${missingIconsCount})` : "Iconos"}</span>
            </button>
          )}

          {!loading && !isManualProtected && (
            <button
              type="button"
              data-testid="trophies-manual-ai-button"
              disabled={updatingMissing || searchingIcons}
              onClick={handleManualSearchTrophiesAi}
              title="Buscar o completar manualmente los trofeos faltantes usando IA"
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

          {data?.sourceUrl && (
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
          {!aiReady ? (
            <>
              <span>
                No hay lista web directa disponible. Configura una API Key gratuita en Configuración para poder buscar
                trofeos manualmente con IA cuando lo necesites.
              </span>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 transition-colors"
                >
                  Configurar APIs
                </button>
              )}
            </>
          ) : (
            <>
              <span className="text-slate-400">
                {loadError ||
                  (getManualAiOnlyMode()
                    ? `Modo «IA solo manual» activo: pulsa el botón de la derecha si quieres consultar los trofeos de «${game.title}» con IA.`
                    : `Búsqueda automática bloqueada tras el primer intento sin trofeos publicados para «${game.title}» (0 gasto de tokens al abrir la ficha).`)}
              </span>
              <button
                type="button"
                onClick={handleManualSearchTrophiesAi}
                disabled={updatingMissing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-fuchsia-400/45 bg-fuchsia-500/15 px-3.5 py-1.5 text-xs font-semibold text-fuchsia-200 hover:bg-fuchsia-500/25 transition-colors"
              >
                {updatingMissing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GeminiStarGlyph className="h-3.5 w-3.5" />
                )}
                <span>Buscar trofeos con IA</span>
              </button>
            </>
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
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-block bg-slate-950 border border-cyan-500/30 px-3.5 py-1.5 font-heading text-sm font-black italic uppercase tracking-wider text-white">
                  Datos del Platino
                </span>
                <span className="flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-sky-400/45 bg-sky-500/15 shadow-[0_0_16px_rgba(96,165,250,0.28)]">
                  <TrophyCupIcon grade="platinum" className="h-7 w-7" />
                </span>
              </div>

              <dl className="divide-y divide-cyan-500/15 text-sm">
                {platinumRows.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-4 py-2.5">
                    <dt className="text-slate-300 leading-snug">{row.label}</dt>
                    <dd className="shrink-0 font-heading font-bold text-cyan-300 text-right">{row.value || "--"}</dd>
                  </div>
                ))}
              </dl>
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

                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    {
                      id: "all",
                      label: `Todos (${totalTrophies}${expectedTotal > totalTrophies ? `/${expectedTotal}` : ""})`,
                    },
                    ...(dlcTrophiesAll.length > 0
                      ? [{ id: "base", label: `Juego Base (${baseTrophiesAll.length})` }]
                      : []),
                    { id: "platinum", label: "Platino", cup: "platinum" },
                    { id: "gold", label: "Oro", cup: "gold" },
                    { id: "silver", label: "Plata", cup: "silver" },
                    { id: "bronze", label: "Bronce", cup: "bronze" },
                    { id: "pending", label: "Pendientes" },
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
                            : "border-cyan-400 bg-cyan-500/20 text-white"
                          : f.isDlcBtn
                            ? "border-indigo-400/35 bg-indigo-500/10 text-indigo-200 hover:border-indigo-300"
                            : "border-cyan-500/20 bg-[#070a10]/60 text-slate-400 hover:text-slate-200",
                      )}
                    >
                      {f.cup && <TrophyCupIcon grade={f.cup} className="h-3.5 w-3.5" />}
                      {f.isDlcBtn && <Layers className="h-3 w-3 text-indigo-300" />}
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredTrophies.length === 0 ? (
                <div className="panel p-6 text-center text-sm text-slate-400">
                  No hay trofeos que coincidan con «{query}» en este filtro.
                </div>
              ) : (
                <div className="max-h-[680px] overflow-y-auto overflow-x-hidden space-y-5 pr-0.5">
                  {/* Trofeos del Juego Base */}
                  {filteredBaseTrophies.length > 0 && (
                    <div className="space-y-2.5">
                      {filteredBaseTrophies.map((t) => (
                        <TrophyItemCard
                          key={t.id}
                          trophy={t}
                          completed={completedSet.has(t.id)}
                          sourceLabel="guía verificada"
                          aiAvailable={aiReady && !isManualProtected}
                          onToggleDone={(tr) => onToggleTrophyItem(tr, allTrophiesList)}
                          onRequestSingleAiHowTo={!isManualProtected ? handleSingleTrophyAiLookup : null}
                          onDirectIconDrop={handleDirectCardIconDrop}
                          onOpenQuickIconEditor={handleOpenQuickSingleIconEditor}
                        />
                      ))}
                    </div>
                  )}

                  {/* Trofeos de Expansiones / DLCs ligeramente separados y agrupados por el nombre de cada DLC */}
                  {filteredDlcGroups.length > 0 && (
                    <div
                      data-testid="dlc-trophies-groups"
                      className={cn(
                        "space-y-5",
                        filteredBaseTrophies.length > 0 && "border-t border-indigo-400/25 pt-5 mt-5",
                      )}
                    >
                      {filteredDlcGroups.map((grp) => (
                        <div
                          key={grp.dlcName}
                          className="rounded-2xl border border-indigo-400/25 bg-indigo-950/15 p-3 sm:p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-400/20 pb-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1 rounded-md border border-indigo-400/45 bg-indigo-500/20 px-2 py-0.5 text-[10px] font-mono2 font-bold uppercase tracking-wider text-indigo-200">
                                <Layers className="h-3 w-3 text-indigo-300" />
                                DLC
                              </span>
                              <h3 className="font-heading text-base sm:text-lg font-black uppercase tracking-tight text-white">
                                {grp.dlcName}
                              </h3>
                            </div>
                            <span className="text-[11px] font-mono2 text-indigo-300">
                              {grp.doneInDlc}/{grp.items.length} trofeos
                            </span>
                          </div>

                          <div className="space-y-2.5">
                            {grp.items.map((t) => (
                              <TrophyItemCard
                                key={t.id}
                                trophy={t}
                                completed={completedSet.has(t.id)}
                                sourceLabel="guía verificada"
                                aiAvailable={aiReady && !isManualProtected}
                                onToggleDone={(tr) => onToggleTrophyItem(tr, allTrophiesList)}
                                onRequestSingleAiHowTo={!isManualProtected ? handleSingleTrophyAiLookup : null}
                                onDirectIconDrop={handleDirectCardIconDrop}
                                onOpenQuickIconEditor={handleOpenQuickSingleIconEditor}
                              />
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* VENTANA EMERGENTE INTERACTIVA PARA CONFIRMAR, APRENDER, ARRASTRAR O IMPORTAR ICONOS (EXCLUYENDO YA USADOS) */}
      <Dialog open={iconReviewOpen && Boolean(currentReviewItem)} onOpenChange={setIconReviewOpen}>
        <DialogContent
          className="max-w-2xl max-h-[90vh] overflow-y-auto border-cyan-400/35 bg-[#070b14] p-4 sm:p-6"
          data-testid="trophy-icon-review-modal"
        >
          <DialogTitle className="flex items-center justify-between gap-3 font-heading text-lg sm:text-xl font-black uppercase tracking-tight text-white">
            <span className="flex items-center gap-2">
              <ImageIcon className="h-5 w-5 text-cyan-400" />
              Asignar Icono Real de Trofeo
            </span>
            {iconReviewQueue.length > 0 && (
              <span className="rounded-full border border-cyan-400/40 bg-cyan-500/15 px-3 py-0.5 text-xs font-mono2 text-cyan-300">
                {iconReviewStep + 1} / {iconReviewQueue.length}
              </span>
            )}
          </DialogTitle>

          {currentReviewItem && (
            <div className="mt-3 space-y-4">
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
                  ¿Tienes el enlace del juego en Exophase ES, LaPS4, PSNProfiles o psn.gg? Pégalo para cargar todos sus iconos:
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    data-source-url-input="1"
                    value={customSourcePageUrl}
                    onChange={(e) => setCustomSourcePageUrl(e.target.value)}
                    placeholder="Ej: https://www.exophase.com/game/.../trophies/es/ o https://www.laps4.com/trofeos/..."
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
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-mono2 uppercase tracking-wider text-amber-300">
                        Trofeo #{currentReviewItem.trophyIndex}
                      </span>
                      {currentReviewItem.dlcGroup && (
                        <span className="rounded border border-indigo-400/40 bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-mono2 text-indigo-200">
                          DLC: {currentReviewItem.dlcGroup}
                        </span>
                      )}
                      <h4 className="font-heading text-base font-black text-white">
                        {currentReviewItem.trophyName}
                      </h4>
                      {currentReviewItem.trophyEnName && (
                        <span className="text-xs text-slate-400">({currentReviewItem.trophyEnName})</span>
                      )}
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
                        ? `Iconos disponibles sin asignar (${availablePoolIcons.length}):`
                        : "Iconos candidatos disponibles (los ya usados se ocultan automáticamente):"}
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
                  Pega arriba la URL de <strong>Exophase ES</strong>, <strong>LaPS4</strong> o <strong>psn.gg</strong> para extraer los iconos pendientes, o suelta un icono directamente en el recuadro superior.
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
                    disabled={savingIconChoice || !(manualIconUrlInput.trim() || selectedCandidateUrl)}
                    onClick={() => saveAndAdvanceModalIcon("")}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
                  >
                    {savingIconChoice ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    Aceptar y bloquear icono
                  </button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
