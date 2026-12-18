import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Edit3,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  Trophy,
  X,
} from "lucide-react";
import {
  applyCustomTrophies,
  enrichCachedTrophiesIconsInBackground,
  fetchSingleTrophyHowTo,
  getOrFetchGameTrophies,
} from "../lib/api";
import { hasGeminiApiKey } from "../lib/geminiAi";
import SafeCoverImage from "./SafeCoverImage";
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

function TrophyItemCard({ trophy, completed, sourceLabel, onToggleDone }) {
  const [expanded, setExpanded] = useState(false);
  const [extraText, setExtraText] = useState(null);
  const [loadingExtra, setLoadingExtra] = useState(false);
  const [iconFailed, setIconFailed] = useState(false);
  const [iconLoaded, setIconLoaded] = useState(false);

  const meta = GRADE_META[trophy.grade] || GRADE_META.bronze;

  useEffect(() => {
    setIconFailed(false);
    setIconLoaded(false);
    if (!trophy.iconUrl) return undefined;
    // Si un icono externo tarda más de 3.5s, mantener directamente la copa metálica sin hacer esperar al usuario
    const timer = setTimeout(() => {
      setIconLoaded((loaded) => {
        if (!loaded) setIconFailed(true);
        return loaded;
      });
    }, 3500);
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

  const fullExplanation = trophy.howTo || extraText || "";

  return (
    <div
      data-testid="trophy-card"
      className={cn(
        "rounded-xl border px-3 sm:px-4 py-3 sm:py-3.5 transition-colors",
        completed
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
            {completed ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-400" />
            ) : (
              <Circle className="h-5 w-5" />
            )}
          </button>

          {/* Icono propio del trofeo con copa metálica instantánea de respaldo si tarda o no está disponible */}
          <div className="relative h-11 w-11 sm:h-12 sm:w-12 shrink-0 overflow-hidden rounded-xl border border-cyan-400/25 bg-[#070a10] shadow-[0_4px_12px_rgba(0,0,0,0.65)] flex items-center justify-center">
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
                  "absolute inset-0 h-full w-full object-cover transition-opacity duration-200",
                  iconLoaded ? "opacity-100" : "opacity-0",
                )}
              />
            )}
          </div>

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
              {/* Etiqueta de grado (Platino, Oro, Plata, Bronce) conservada junto al nombre */}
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
            </div>

            {trophy.requirement && (
              <p className="mt-1 text-xs sm:text-sm text-slate-300 break-words">{trophy.requirement}</p>
            )}


          </div>
        </div>

        {(trophy.howTo || trophy.detailUrl) && (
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
        )}
      </div>

      {expanded && (
        <div className="mt-3 sm:ml-14 rounded-xl border border-cyan-500/20 bg-[#070a10]/85 p-3 sm:p-3.5 text-xs text-slate-200 space-y-2">
          <p className="text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
            Cómo conseguir este trofeo
          </p>
          {loadingExtra ? (
            <div className="flex items-center gap-2 py-2 text-cyan-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Cargando explicación detallada…</span>
            </div>
          ) : fullExplanation ? (
            <p className="whitespace-pre-line leading-relaxed text-slate-300 break-words">{fullExplanation}</p>
          ) : (
            <p className="text-slate-400">
              {trophy.requirement || "Consulta la fuente original para ver vídeos o detalles adicionales de este trofeo."}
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
  completedTrophies = [],
  onToggleTrophyItem,
  onGameUpdated,
  onOpenSettings,
}) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updatingMissing, setUpdatingMissing] = useState(false);
  const [missingNotice, setMissingNotice] = useState(null);
  const [query, setQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("all");

  const [editingCustom, setEditingCustom] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [savingCustom, setSavingCustom] = useState(false);
  const [customFeedback, setCustomFeedback] = useState(null);

  const aiReady = hasGeminiApiKey();

  useEffect(() => {
    let cancelled = false;
    const isFullReset = fullRefreshRev > 0;
    setLoading(true);
    if (isFullReset) setData(null);
    setLoadError(null);
    setMissingNotice(null);
    setQuery("");
    setGradeFilter("all");
    setEditingCustom(false);
    setCustomFeedback(null);

    getOrFetchGameTrophies(game, isFullReset ? "full_reset" : "cached", {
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
        if (res && !res.iconsResolved) {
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
  }, [game?.url, game?.english_title, game?.custom_trophies_query, aiReady, fullRefreshRev]);

  // Botón inferior "Actualizar" de Trofeos: completa ÚNICAMENTE lo que falte (trofeos restantes, Datos del Platino "--" o iconos) sin tocar lo que ya está bien
  const handleUpdateMissingOnly = async () => {
    if (updatingMissing || loading) return;
    setUpdatingMissing(true);
    setLoadError(null);
    setMissingNotice(null);
    const prevCount = data?.trophies?.length || 0;

    try {
      const res = await getOrFetchGameTrophies(game, "missing_only", {
        onPartialData: (partial) => {
          if (partial?.trophies?.length) {
            setData(partial);
          }
        },
      });

      if (res) {
        setData(res);
        const addedCount = Math.max(0, (res.trophies?.length || 0) - prevCount);
        if (!res.iconsResolved) {
          const withIcons = await enrichCachedTrophiesIconsInBackground(game, res);
          if (withIcons) setData(withIcons);
        }
        setMissingNotice(
          addedCount > 0
            ? `Completados +${addedCount} trofeos que faltaban (conservando intactos los ${prevCount} anteriores).`
            : prevCount > 0
              ? "La lista de trofeos y Datos del Platino ya están completos."
              : null,
        );
      }
    } catch (err) {
      setLoadError(err?.message || "No se pudo completar la información faltante.");
    } finally {
      setUpdatingMissing(false);
    }
  };

  const completedSet = useMemo(() => new Set(completedTrophies), [completedTrophies]);

  const filteredTrophies = useMemo(() => {
    const list = data?.trophies || [];
    const term = normalize(query);
    const words = term ? term.split(/\s+/).filter(Boolean) : [];

    return list.filter((t) => {
      if (gradeFilter === "pending" && completedSet.has(t.id)) return false;
      if (gradeFilter !== "all" && gradeFilter !== "pending" && t.grade !== gradeFilter) return false;
      if (!words.length) return true;
      const hay = normalize(`${t.name} ${t.requirement || ""} ${t.howTo || ""} ${(t.tags || []).join(" ")}`);
      return words.every((w) => hay.includes(w));
    });
  }, [data, query, gradeFilter, completedSet]);

  const handleApplyCustom = async (valToUse) => {
    setSavingCustom(true);
    setCustomFeedback(null);
    try {
      const { updatedGame, trophiesData } = await applyCustomTrophies(game, valToUse);
      onGameUpdated?.(updatedGame);
      setData(trophiesData);
      if (trophiesData && !trophiesData.iconsResolved) {
        enrichCachedTrophiesIconsInBackground(updatedGame, trophiesData).then((withIcons) => {
          if (withIcons) setData(withIcons);
        });
      }
      if (trophiesData) {
        setEditingCustom(false);
      } else {
        setCustomFeedback(
          hasGeminiApiKey()
            ? "No se encontraron trofeos de PlayStation con ese nombre. Verifica que el juego tenga versión en PS5 o PS4."
            : "Configura al menos una API Key (Google AI Studio, Groq, Mistral o NVIDIA) en Configuración.",
        );
      }
    } catch (err) {
      setCustomFeedback(err?.message || "No se pudo consultar la lista de trofeos.");
    } finally {
      setSavingCustom(false);
    }
  };

  if (!loading && !data && !explicitPsConsole && !game?.custom_trophies_query && !editingCustom) {
    return null;
  }

  if (loading && !data && !explicitPsConsole && !game?.custom_trophies_query && !aiReady) {
    return null;
  }

  const badgeConsole = explicitPsConsole || data?.consoleBadge || "PS5";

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

  const allTrophiesList = data?.trophies || [];
  const totalTrophies = allTrophiesList.length;
  const expectedTotal = Number(data?.expectedTotalTrophies) || totalTrophies;
  const doneCount = allTrophiesList.filter((t) => completedSet.has(t.id)).length;
  const isStreamingMore = Boolean(data?.partialLoading || updatingMissing);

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
          {isStreamingMore && totalTrophies > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200">
              <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
              Cargando lote ({totalTrophies}/{expectedTotal > totalTrophies ? expectedTotal : "…"})
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!loading && (
            <button
              type="button"
              data-testid="trophies-update-missing-button"
              disabled={updatingMissing}
              onClick={handleUpdateMissingOnly}
              title="Completar únicamente los trofeos, iconos o datos del Platino que falten sin volver a descargar lo que ya está bien"
              className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900/70 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:border-cyan-400/50 hover:text-cyan-300 transition-colors disabled:opacity-60"
            >
              <RotateCcw className={cn("h-3 w-3", updatingMissing ? "animate-spin text-cyan-300" : "")} />
              <span>{updatingMissing ? "Completando…" : "Actualizar"}</span>
            </button>
          )}
          {!loading && (
            <button
              type="button"
              data-testid="trophies-custom-trigger"
              onClick={() => {
                setCustomInput(game?.custom_trophies_query || "");
                setCustomFeedback(null);
                setEditingCustom((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors"
            >
              <Edit3 className="h-3 w-3" />
              <span>{data ? "Ajustar búsqueda" : "Indicar título exacto"}</span>
            </button>
          )}
          {data?.sourceUrl && (
            <a
              href={data.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-400 hover:text-cyan-300"
            >
              Eliteguías <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>

      {missingNotice && (
        <p className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300">
          {missingNotice}
        </p>
      )}

      {editingCustom && (
        <div className="panel p-4 space-y-3" data-testid="trophies-source-panel">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (customInput.trim()) handleApplyCustom(customInput.trim());
            }}
            className="space-y-2"
          >
            <label className="block text-xs text-slate-300">
              Indica el título exacto del juego (o edición PS5/PS4) para consultar sus trofeos en español:
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                data-testid="trophies-custom-input"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder="Ej: Control Ultimate Edition, The Witcher 3: Wild Hunt…"
                className="min-w-0 flex-1 rounded-xl border border-cyan-500/30 bg-[#070a10] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                disabled={!customInput.trim() || savingCustom}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                {savingCustom ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                Buscar
              </button>
              {game?.custom_trophies_query && (
                <button
                  type="button"
                  disabled={savingCustom}
                  onClick={() => handleApplyCustom("")}
                  className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 px-3 py-2 text-xs text-amber-300 hover:bg-amber-500/15"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Auto
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditingCustom(false)}
                className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-400 hover:text-white"
              >
                Cerrar
              </button>
            </div>
          </form>

          {savingCustom && (
            <div className="flex items-center gap-2 text-xs text-cyan-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Consultando trofeos en español y datos del Platino…</span>
            </div>
          )}
          {customFeedback && <p className="text-xs text-amber-300">{customFeedback}</p>}
        </div>
      )}

      {loading && !data ? (
        <div className="panel p-5 flex items-center gap-3 text-sm text-cyan-300">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-cyan-400" />
          <span>Obteniendo Datos del Platino y primer lote de trofeos en español de {game.title}…</span>
        </div>
      ) : !data ? (
        <div className="panel p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-slate-300">
          {!hasGeminiApiKey() ? (
            <>
              <span>
                Añade al menos una API Key gratuita (<strong>Google AI Studio, Groq, Mistral o NVIDIA</strong>) en
                Configuración (solo en local) para cargar los trofeos en español.
              </span>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 transition-colors"
                >
                  Configurar APIs en local
                </button>
              )}
            </>
          ) : (
            <>
              <span className="text-slate-400">
                {loadError || `No se pudo obtener la lista de trofeos para «${game.title}». Pulsa reintentar o ajusta el título arriba.`}
              </span>
              <button
                type="button"
                onClick={handleUpdateMissingOnly}
                disabled={updatingMissing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-cyan-500/40 px-3.5 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15"
              >
                <RotateCcw className={cn("h-3.5 w-3.5", updatingMissing ? "animate-spin" : "")} /> Reintentar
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
              <div className="text-xs font-mono2 text-emerald-400">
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
                    placeholder="Buscar trofeo por nombre o cómo conseguirlo…"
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
                    { id: "all", label: `Todos (${totalTrophies}${expectedTotal > totalTrophies ? `/${expectedTotal}` : ""})` },
                    { id: "platinum", label: "Platino", cup: "platinum" },
                    { id: "gold", label: "Oro", cup: "gold" },
                    { id: "silver", label: "Plata", cup: "silver" },
                    { id: "bronze", label: "Bronce", cup: "bronze" },
                    { id: "pending", label: "Pendientes" },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setGradeFilter(f.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 sm:px-3 py-1 text-xs font-semibold transition-colors",
                        gradeFilter === f.id
                          ? "border-cyan-400 bg-cyan-500/20 text-white"
                          : "border-cyan-500/20 bg-[#070a10]/60 text-slate-400 hover:text-slate-200",
                      )}
                    >
                      {f.cup && <TrophyCupIcon grade={f.cup} className="h-3.5 w-3.5" />}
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
                <div className="max-h-[620px] overflow-y-auto overflow-x-hidden space-y-2.5 pr-0.5">
                  {filteredTrophies.map((t) => (
                    <TrophyItemCard
                      key={t.id}
                      trophy={t}
                      completed={completedSet.has(t.id)}
                      sourceLabel="Eliteguías"
                      onToggleDone={(tr) => onToggleTrophyItem(tr, allTrophiesList)}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
