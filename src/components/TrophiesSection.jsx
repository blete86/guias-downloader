import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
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
import { applyCustomTrophies, fetchSingleTrophyHowTo, getOrFetchGameTrophies } from "../lib/api";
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

            {trophy.howTo && !expanded && (
              <p className="mt-1.5 line-clamp-2 text-xs text-slate-400 whitespace-pre-line break-words">
                {trophy.howTo}
              </p>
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
  completedTrophies = [],
  onToggleTrophyItem,
  onGameUpdated,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("all");

  const [editingCustom, setEditingCustom] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [selectedSource, setSelectedSource] = useState(game?.trophies_source || "psn_es");
  const [savingCustom, setSavingCustom] = useState(false);
  const [customFeedback, setCustomFeedback] = useState(null);

  useEffect(() => {
    setSelectedSource(game?.trophies_source || "psn_es");
  }, [game?.url, game?.trophies_source]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setData(null);
    setQuery("");
    setGradeFilter("all");
    setEditingCustom(false);
    setCustomFeedback(null);

    getOrFetchGameTrophies(game, false)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [game?.url, game?.english_title, game?.custom_trophies_query, game?.trophies_source]);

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

  const handleApplySourceOrCustom = async (valToUse, sourceToUse) => {
    setSavingCustom(true);
    setCustomFeedback(null);
    try {
      const { updatedGame, trophiesData } = await applyCustomTrophies(game, valToUse, sourceToUse);
      onGameUpdated?.(updatedGame);
      setData(trophiesData);
      setSelectedSource(sourceToUse);
      if (trophiesData) {
        if (valToUse !== undefined) setEditingCustom(false);
      } else {
        setCustomFeedback(
          `No se encontraron trofeos en ${sourceToUse === "gamerbase" ? "GamerBase.net" : "LaPS4.com"} con esa consulta. Prueba cambiando a la otra web o pegando la URL directa.`,
        );
      }
    } catch (err) {
      setCustomFeedback(err?.message || "No se pudo consultar la guía de trofeos.");
    } finally {
      setSavingCustom(false);
    }
  };

  const handleQuickSwitchSource = async (targetSource) => {
    if (savingCustom) return;
    setSelectedSource(targetSource);
    await handleApplySourceOrCustom(undefined, targetSource);
  };

  // Si es un juego de catálogo sin PS explícito y no se encontraron trofeos en ninguna fuente ni se abrió el buscador manual, ocultar
  if (!loading && !data && !explicitPsConsole && !game?.custom_trophies_query && !editingCustom) {
    return null;
  }

  if (loading && !explicitPsConsole && !game?.custom_trophies_query) {
    return null;
  }

  const badgeConsole = explicitPsConsole || data?.consoleBadge || "PS5";
  const activeSourceId = data?.sourceId || selectedSource || "psn_es";
  const activeSourceLabel =
    data?.sourceName || (activeSourceId === "gamerbase" ? "GamerBase.net" : activeSourceId === "psn_es" ? "PSN Oficial (ES)" : "LaPS4.com");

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
  const doneCount = allTrophiesList.filter((t) => completedSet.has(t.id)).length;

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
          {data && (
            <span className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-mono2 uppercase text-cyan-300">
              {activeSourceLabel}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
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
              <span>{data ? "Nombre / URL / Cambiar web" : "Indicar nombre o URL"}</span>
            </button>
          )}
          {data?.sourceUrl && (
            <a
              href={data.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-400 hover:text-cyan-300"
            >
              {activeSourceLabel} <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Panel para intercambiar entre LaPS4.com y GamerBase.net o indicar nombre / URL manual */}
      {editingCustom && (
        <div className="panel p-4 space-y-3.5" data-testid="trophies-source-panel">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
              <ArrowLeftRight className="h-3.5 w-3.5 text-cyan-400" />
              Intercambiar fuente de trofeos:
            </span>

            <div className="inline-flex flex-wrap rounded-xl border border-cyan-500/30 bg-[#070a10] p-1 gap-1">
              <button
                type="button"
                disabled={savingCustom}
                onClick={() => handleQuickSwitchSource("laps4")}
                data-testid="switch-source-laps4"
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-bold transition-colors disabled:opacity-50",
                  selectedSource === "laps4"
                    ? "bg-cyan-500 text-slate-950"
                    : "text-slate-300 hover:text-cyan-300",
                )}
              >
                LaPS4.com
              </button>
              <button
                type="button"
                disabled={savingCustom}
                onClick={() => handleQuickSwitchSource("gamerbase")}
                data-testid="switch-source-gamerbase"
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-bold transition-colors disabled:opacity-50",
                  selectedSource === "gamerbase"
                    ? "bg-cyan-500 text-slate-950"
                    : "text-slate-300 hover:text-cyan-300",
                )}
              >
                GamerBase.net
              </button>
              <button
                type="button"
                disabled={savingCustom}
                onClick={() => handleQuickSwitchSource("psn_es")}
                data-testid="switch-source-psnes"
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-bold transition-colors disabled:opacity-50",
                  selectedSource === "psn_es"
                    ? "bg-cyan-500 text-slate-950"
                    : "text-slate-300 hover:text-cyan-300",
                )}
              >
                PSN Oficial (ES)
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (customInput.trim()) handleApplySourceOrCustom(customInput.trim(), selectedSource);
            }}
            className="border-t border-cyan-500/15 pt-3 space-y-2"
          >
            <label className="block text-xs text-slate-400">
              O busca por otro nombre de juego o pega directamente la URL de <strong>laps4.com</strong> o <strong>gamerbase.net</strong>:
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                data-testid="trophies-custom-input"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder="Nombre del juego o https://www.laps4.com/... o https://gamerbase.net/..."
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
                  onClick={() => handleApplySourceOrCustom("", selectedSource)}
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
              <span>Consultando {selectedSource === "gamerbase" ? "GamerBase.net" : selectedSource === "psn_es" ? "PSN Oficial (Español)" : "LaPS4.com"} y completando datos…</span>
            </div>
          )}
          {customFeedback && <p className="text-xs text-amber-300">{customFeedback}</p>}
        </div>
      )}

      {loading ? (
        <div className="panel p-5 flex items-center gap-3 text-sm text-cyan-300">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-cyan-400" />
          <span>Cargando trofeos verificados en español de {game.title}…</span>
        </div>
      ) : !data ? (
        <div className="panel p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-slate-400">
          <span>No se encontró automáticamente la guía de trofeos para «{game.title}».</span>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`https://www.laps4.com/?s=${encodeURIComponent(`trofeos ${game.title || ""}`)}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-cyan-500/40 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15"
            >
              Buscar en LaPS4 <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <a
              href={`https://gamerbase.net/?s=${encodeURIComponent(game.title || "")}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-cyan-500/40 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15"
            >
              Buscar en GamerBase <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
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
                <span className="flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-amber-400/35 bg-amber-500/10 text-amber-400">
                  <Trophy className="h-5 w-5" />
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
                    { id: "all", label: `Todos (${totalTrophies})` },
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

              {totalTrophies === 0 ? (
                <div className="panel p-5 text-xs text-slate-300 space-y-2">
                  {data.roadmap?.map((p, idx) => (
                    <p key={idx} className="leading-relaxed">
                      {p}
                    </p>
                  ))}
                  {data.sourceUrl && (
                    <a
                      href={data.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-cyan-400 hover:text-cyan-300 font-semibold pt-1"
                    >
                      Abrir guía completa en {activeSourceLabel} <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              ) : filteredTrophies.length === 0 ? (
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
                      sourceLabel={activeSourceLabel}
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
