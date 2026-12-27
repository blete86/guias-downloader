import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Gamepad2,
  Heart,
  Trash2,
  Trophy,
} from "lucide-react";
import SafeCoverImage from "./SafeCoverImage";
import {
  getAllFavorites,
  getAllPlaying,
  getAllProgressMap,
  getAllRecentGames,
  removeFavorite,
  removePlaying,
  removeRecentGame,
} from "../lib/api";
import { cn } from "../lib/utils";

const COLLAPSE_PLAYING_KEY = "guias_collapse_playing_section";
const COLLAPSE_FAVS_KEY = "guias_collapse_favorites_section";
const COLLAPSE_RECENTS_KEY = "guias_collapse_recents_section";
const LIBRARY_SORT_PREFS_KEY = "guias_home_library_sort_v1";

const SORT_OPTIONS = [
  { id: "recent", label: "Orden reciente", defaultDir: "desc" },
  { id: "name", label: "Nombre", defaultDir: "asc" },
  { id: "release", label: "Lanzamiento", defaultDir: "desc" },
  { id: "score", label: "Puntuación (MC)", defaultDir: "desc" },
  { id: "hltb", label: "Horas HLTB (Historia)", defaultDir: "asc" },
];

const DEFAULT_SORT_PREFS = {
  playing: { by: "recent", dir: "desc" },
  favorites: { by: "recent", dir: "desc" },
  recents: { by: "recent", dir: "desc" },
};

const MONTH_INDEX_MAP = {
  ene: 0, enero: 0, jan: 0, january: 0,
  feb: 1, febrero: 1, february: 1,
  mar: 2, marzo: 2, march: 2,
  abr: 3, abril: 3, apr: 3, april: 3,
  may: 4, mayo: 4,
  jun: 5, junio: 5, june: 5,
  jul: 6, julio: 6, july: 6,
  ago: 7, agosto: 7, aug: 7, august: 7,
  sep: 8, sept: 8, septiembre: 8, setiembre: 8, september: 8,
  oct: 9, octubre: 9, october: 9,
  nov: 10, noviembre: 10, november: 10,
  dic: 11, diciembre: 11, dec: 11, december: 11,
};

function parseReleaseDateToTimestamp(rawRelease) {
  if (!rawRelease || typeof rawRelease !== "string") return null;
  const clean = rawRelease
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  if (!clean || /^(?:--|null|n\/a|tba|tbd|por anunciar|proximamente|sin fecha)$/i.test(clean)) {
    return null;
  }

  // 1) ISO YYYY-MM-DD o YYYY/MM/DD
  const isoM = clean.match(/\b(19\d{2}|20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/);
  if (isoM) {
    return Date.UTC(Number(isoM[1]), Number(isoM[2]) - 1, Number(isoM[3]));
  }

  // 2) DD/MM/YYYY o DD-MM-YYYY
  const dmyNumM = clean.match(/\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](19\d{2}|20\d{2})\b/);
  if (dmyNumM) {
    return Date.UTC(Number(dmyNumM[3]), Number(dmyNumM[2]) - 1, Number(dmyNumM[1]));
  }

  // 3) Español / Inglés con nombre de mes: "24 febrero 2023", "24 de febrero de 2023", "24 feb 2023"
  const esDayMonthYear = clean.match(
    /\b(\d{1,2})\s*(?:de\s+)?([a-z]{3,12})\.?[,]?\s*(?:de\s+|del\s+)?(19\d{2}|20\d{2})\b/,
  );
  if (esDayMonthYear) {
    const mKey = esDayMonthYear[2].replace(/\.$/, "");
    const mIdx = MONTH_INDEX_MAP[mKey] ?? MONTH_INDEX_MAP[mKey.slice(0, 3)];
    if (mIdx !== undefined) {
      return Date.UTC(Number(esDayMonthYear[3]), mIdx, Number(esDayMonthYear[1]));
    }
  }

  // 4) Inglés "Feb 24, 2023" / "February 24 2023"
  const enMonthDayYear = clean.match(/\b([a-z]{3,12})\.?\s+(\d{1,2})[,]?\s+(19\d{2}|20\d{2})\b/);
  if (enMonthDayYear) {
    const mKey = enMonthDayYear[1].replace(/\.$/, "");
    const mIdx = MONTH_INDEX_MAP[mKey] ?? MONTH_INDEX_MAP[mKey.slice(0, 3)];
    if (mIdx !== undefined) {
      return Date.UTC(Number(enMonthDayYear[3]), mIdx, Number(enMonthDayYear[2]));
    }
  }

  // 5) Mes + Año sin día ("octubre 2026", "oct 2026")
  const monthYearOnly = clean.match(/\b([a-z]{3,12})\.?[,]?\s*(?:de\s+)?(19\d{2}|20\d{2})\b/);
  if (monthYearOnly) {
    const mKey = monthYearOnly[1].replace(/\.$/, "");
    const mIdx = MONTH_INDEX_MAP[mKey] ?? MONTH_INDEX_MAP[mKey.slice(0, 3)];
    if (mIdx !== undefined) {
      return Date.UTC(Number(monthYearOnly[2]), mIdx, 15);
    }
  }

  // 6) Trimestres ("Q1 2026" .. "Q4 2026")
  const quarterM = clean.match(/\bq([1-4])\s*(19\d{2}|20\d{2})\b/);
  if (quarterM) {
    const qMonth = (Number(quarterM[1]) - 1) * 3 + 1;
    return Date.UTC(Number(quarterM[2]), qMonth, 15);
  }

  // 7) Solo Año ("2026")
  const yearOnly = clean.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearOnly) {
    return Date.UTC(Number(yearOnly[1]), 6, 1);
  }

  const parsedNative = Date.parse(rawRelease);
  return Number.isNaN(parsedNative) ? null : parsedNative;
}

function formatShortReleaseLabel(rawRelease) {
  if (!rawRelease || typeof rawRelease !== "string") return null;
  const trimmed = rawRelease.trim();
  if (!trimmed || trimmed === "--") return null;
  return trimmed.length > 18 ? trimmed.replace(/\s+de\s+/gi, " ") : trimmed;
}

function sortLibraryItems(items, sortCfg, sectionMode) {
  if (!Array.isArray(items) || items.length <= 1) return items || [];
  const by = sortCfg?.by || "recent";
  const dir = sortCfg?.dir === "asc" ? 1 : -1;

  const compareNameAsc = (a, b) =>
    String(a?.name || "").localeCompare(String(b?.name || ""), "es", {
      sensitivity: "base",
      numeric: true,
    });

  return [...items].sort((a, b) => {
    if (by === "name") {
      return compareNameAsc(a, b) * dir;
    }

    if (by === "release") {
      const tsA = parseReleaseDateToTimestamp(a?.release);
      const tsB = parseReleaseDateToTimestamp(b?.release);
      const hasA = tsA !== null;
      const hasB = tsB !== null;
      if (hasA && !hasB) return -1;
      if (!hasA && hasB) return 1;
      if (!hasA && !hasB) return compareNameAsc(a, b);
      if (tsA !== tsB) return (tsA - tsB) * dir;
      return compareNameAsc(a, b);
    }

    if (by === "score") {
      const scA = typeof a?.metacritic_score === "number" && !Number.isNaN(a.metacritic_score) ? a.metacritic_score : null;
      const scB = typeof b?.metacritic_score === "number" && !Number.isNaN(b.metacritic_score) ? b.metacritic_score : null;
      const hasA = scA !== null;
      const hasB = scB !== null;
      if (hasA && !hasB) return -1;
      if (!hasA && hasB) return 1;
      if (!hasA && !hasB) return compareNameAsc(a, b);
      if (scA !== scB) return (scA - scB) * dir;
      return compareNameAsc(a, b);
    }

    if (by === "hltb") {
      const hA = typeof a?.hltb_main === "number" && a.hltb_main > 0 ? a.hltb_main : null;
      const hB = typeof b?.hltb_main === "number" && b.hltb_main > 0 ? b.hltb_main : null;
      const hasA = hA !== null;
      const hasB = hB !== null;
      if (hasA && !hasB) return -1;
      if (!hasA && hasB) return 1;
      if (!hasA && !hasB) return compareNameAsc(a, b);
      if (hA !== hB) return (hA - hB) * dir;
      return compareNameAsc(a, b);
    }

    // by === "recent" (orden en que se añadió / consultó)
    const getRecentTs = (it) => {
      if (sectionMode === "recent") {
        return Number(it?.visited_ts) || (it?.visited_at ? Date.parse(it.visited_at) : 0) || 0;
      }
      return (
        (it?.added_at ? Date.parse(it.added_at) : 0) ||
        Number(it?.updated_ts) ||
        (it?.updated_at ? Date.parse(it.updated_at) : 0) ||
        0
      );
    };
    const rA = getRecentTs(a);
    const rB = getRecentTs(b);
    if (rA !== rB) return (rA - rB) * dir;
    return compareNameAsc(a, b);
  });
}

function readCollapsedPref(key) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeCollapsedPref(key, val) {
  try {
    localStorage.setItem(key, val ? "1" : "0");
  } catch {
    // ignore
  }
}

function readLibrarySortPrefs() {
  try {
    const raw = localStorage.getItem(LIBRARY_SORT_PREFS_KEY);
    if (!raw) return DEFAULT_SORT_PREFS;
    const parsed = JSON.parse(raw);
    const sanitize = (sec) => {
      const by = SORT_OPTIONS.some((o) => o.id === parsed?.[sec]?.by) ? parsed[sec].by : "recent";
      const dir = parsed?.[sec]?.dir === "asc" || parsed?.[sec]?.dir === "desc"
        ? parsed[sec].dir
        : (SORT_OPTIONS.find((o) => o.id === by)?.defaultDir || "desc");
      return { by, dir };
    };
    return {
      playing: sanitize("playing"),
      favorites: sanitize("favorites"),
      recents: sanitize("recents"),
    };
  } catch {
    return DEFAULT_SORT_PREFS;
  }
}

function writeLibrarySortPrefs(prefs) {
  try {
    localStorage.setItem(LIBRARY_SORT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function SectionSortControls({ sectionId, sortCfg, accent = "cyan", onChangeSortBy, onToggleSortDir }) {
  const borderCls =
    accent === "emerald"
      ? "border-emerald-500/35 focus:border-emerald-400 text-emerald-200"
      : accent === "pink"
        ? "border-pink-500/35 focus:border-pink-400 text-pink-200"
        : "border-cyan-500/35 focus:border-cyan-400 text-cyan-200";

  const btnCls =
    accent === "emerald"
      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
      : accent === "pink"
        ? "border-pink-500/35 bg-pink-500/10 text-pink-300 hover:bg-pink-500/20"
        : "border-cyan-500/35 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20";

  const dirHint =
    sortCfg.by === "name"
      ? sortCfg.dir === "asc"
        ? "A → Z"
        : "Z → A"
      : sortCfg.by === "hltb"
        ? sortCfg.dir === "asc"
          ? "Menos h"
          : "Más h"
        : sortCfg.by === "score"
          ? sortCfg.dir === "desc"
            ? "Mayor"
            : "Menor"
          : sortCfg.by === "release"
            ? sortCfg.dir === "desc"
              ? "Nuevos"
              : "Antiguos"
            : sortCfg.dir === "desc"
              ? "Reciente"
              : "Antiguo";

  return (
    <div className="inline-flex items-center gap-1.5" data-testid={`sort-controls-${sectionId}`}>
      <div className="relative inline-flex items-center">
        <ArrowUpDown className="pointer-events-none absolute left-2 h-3 w-3 opacity-70 text-slate-300" />
        <select
          aria-label={`Ordenar sección ${sectionId}`}
          data-testid={`sort-select-${sectionId}`}
          value={sortCfg.by}
          onChange={(e) => onChangeSortBy(sectionId, e.target.value)}
          className={cn(
            "rounded-full border bg-[#080d17]/95 pl-6 pr-2.5 py-0.5 text-[11px] font-semibold outline-none transition-colors cursor-pointer",
            borderCls,
          )}
        >
          {SORT_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id} className="bg-[#080d17] text-slate-100">
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <button
        type="button"
        data-testid={`sort-dir-${sectionId}`}
        onClick={() => onToggleSortDir(sectionId)}
        title={`Cambiar sentido de orden (${dirHint})`}
        aria-label={`Sentido de orden: ${dirHint}`}
        className={cn(
          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-mono2 font-semibold transition-colors",
          btnCls,
        )}
      >
        {sortCfg.dir === "asc" ? (
          <ArrowUp className="h-3 w-3 shrink-0" />
        ) : (
          <ArrowDown className="h-3 w-3 shrink-0" />
        )}
        <span className="hidden sm:inline">{dirHint}</span>
      </button>
    </div>
  );
}

function GameLibraryCard({ item, mode, progressInfo, activeSortBy, onOpen, onRemove }) {
  const isPlaying = mode === "playing";
  const isFavorite = mode === "favorite";
  const completedCount = progressInfo?.completedSections?.length || 0;
  const completedTrophiesCount = progressInfo?.completedTrophies?.length || 0;
  const totalSec = item.total_sections || 0;
  const pct = totalSec > 0 ? Math.min(100, Math.round((completedCount / totalSec) * 100)) : 0;
  const shortRelease = formatShortReleaseLabel(item.release);

  return (
    <div
      data-testid={
        isPlaying ? "playing-game-card" : isFavorite ? "favorite-game-card" : "recent-game-card"
      }
      className="panel group relative flex w-full max-w-full min-w-0 items-center gap-2.5 sm:gap-3.5 overflow-hidden p-2.5 sm:p-3 text-left hover:border-cyan-400/50 transition-all"
    >
      <button
        type="button"
        onClick={() => onOpen({ name: item.name, url: item.url, slug: item.slug })}
        className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3.5 overflow-hidden text-left"
      >
        <div className="relative h-14 w-10 sm:h-16 sm:w-12 shrink-0 overflow-hidden rounded-lg border border-cyan-400/25 bg-[#070a10]/80 shadow-[0_0_12px_rgba(0,240,255,0.12)] flex items-center justify-center">
          {item.cover ? (
            <SafeCoverImage
              src={item.cover}
              width={160}
              alt=""
              className="h-full w-full object-cover"
            />
          ) : (
            <Gamepad2 className="h-5 w-5 text-cyan-500/50" />
          )}
        </div>

        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-1.5">
            {isPlaying && <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
            {isFavorite && <Heart className="h-3.5 w-3.5 shrink-0 fill-pink-500 text-pink-500" />}
            <p className="block w-full truncate font-heading text-xs sm:text-sm font-bold uppercase tracking-tight text-white group-hover:text-cyan-300 transition-colors">
              {item.name}
            </p>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-mono2 text-slate-400">
            {item.has_guide === false ? (
              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                Ficha / Sin guía
              </span>
            ) : isPlaying && item.offline_ready ? (
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                <CheckCircle2 className="h-2.5 w-2.5 shrink-0" /> {item.cached_pdfs || totalSec} PDF offline
              </span>
            ) : isPlaying && totalSec > 0 ? (
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-cyan-300">
                {item.cached_pdfs || 0}/{totalSec} PDF
              </span>
            ) : null}

            {isPlaying && item.trophies_cached && (
              <span className="inline-flex items-center gap-1 rounded border border-sky-400/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
                <Trophy className="h-2.5 w-2.5 shrink-0" /> Trofeos local
              </span>
            )}

            {typeof item.metacritic_score === "number" && (
              <span
                className={cn(
                  "rounded border px-1.5 py-0.5",
                  activeSortBy === "score"
                    ? "border-emerald-400/65 bg-emerald-500/15 font-bold text-emerald-300"
                    : "border-emerald-500/30 text-emerald-400",
                )}
              >
                MC {item.metacritic_score}
              </span>
            )}

            {typeof item.hltb_main === "number" && item.hltb_main > 0 && (
              <span
                title="Duración Historia Principal (HowLongToBeat)"
                className={cn(
                  "inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5",
                  activeSortBy === "hltb"
                    ? "border-cyan-400/65 bg-cyan-500/15 font-bold text-cyan-200"
                    : "border-cyan-500/25 text-cyan-300/90",
                )}
              >
                <Clock className="h-2.5 w-2.5 shrink-0" /> {item.hltb_main}h
              </span>
            )}

            {shortRelease && (activeSortBy === "release" || !isPlaying) && (
              <span
                title={`Lanzamiento: ${item.release}`}
                className={cn(
                  "inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 truncate max-w-[135px]",
                  activeSortBy === "release"
                    ? "border-indigo-400/65 bg-indigo-500/15 font-bold text-indigo-200"
                    : "border-slate-700/80 text-slate-400",
                )}
              >
                <Calendar className="h-2.5 w-2.5 shrink-0" /> {shortRelease}
              </span>
            )}

            {completedTrophiesCount > 0 && !isPlaying && (
              <span className="inline-flex items-center gap-0.5 rounded border border-amber-400/30 px-1.5 py-0.5 text-amber-300">
                <Trophy className="h-2.5 w-2.5" /> {completedTrophiesCount}
              </span>
            )}
          </div>

          {totalSec > 0 && completedCount > 0 && (
            <div className="mt-2 w-full">
              <div className="flex justify-between text-[9px] font-mono2 text-cyan-400">
                <span>Progreso</span>
                <span>
                  {completedCount}/{totalSec} ({pct}%)
                </span>
              </div>
              <div className="mt-0.5 h-1 rounded-full bg-slate-800 overflow-hidden">
                <div className="h-full bg-emerald-400 transition-all" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </div>
      </button>

      <button
        type="button"
        onClick={() => onRemove(item.url)}
        title={
          isPlaying
            ? "Quitar de Jugando (sus PDFs se borrarán tras 1 semana sin estar en Jugando)"
            : isFavorite
              ? "Quitar de favoritos"
              : "Quitar de recientes"
        }
        className="shrink-0 rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 transition-colors"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default function PersonalLibrary({ onSelectGame, refreshRev = 0 }) {
  const [playing, setPlaying] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [recents, setRecents] = useState([]);
  const [progressMap, setProgressMap] = useState(new Map());

  const [playingCollapsed, setPlayingCollapsed] = useState(() => readCollapsedPref(COLLAPSE_PLAYING_KEY));
  const [favsCollapsed, setFavsCollapsed] = useState(() => readCollapsedPref(COLLAPSE_FAVS_KEY));
  const [recentsCollapsed, setRecentsCollapsed] = useState(() => readCollapsedPref(COLLAPSE_RECENTS_KEY));
  const [sortPrefs, setSortPrefs] = useState(() => readLibrarySortPrefs());

  const reload = async () => {
    try {
      const [playList, favs, recs, pMap] = await Promise.all([
        getAllPlaying(),
        getAllFavorites(),
        getAllRecentGames(20),
        getAllProgressMap(),
      ]);
      setPlaying(playList);
      setFavorites(favs);
      const pinnedUrls = new Set([...playList.map((p) => p.url), ...favs.map((f) => f.url)]);
      setRecents(recs.filter((r) => !pinnedUrls.has(r.url)).slice(0, 9));
      setProgressMap(pMap);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    reload();
  }, [refreshRev]);

  const handleChangeSortBy = (sectionKey, nextBy) => {
    const opt = SORT_OPTIONS.find((o) => o.id === nextBy);
    setSortPrefs((prev) => {
      const next = {
        ...prev,
        [sectionKey]: {
          by: nextBy,
          dir: opt?.defaultDir || "desc",
        },
      };
      writeLibrarySortPrefs(next);
      return next;
    });
  };

  const handleToggleSortDir = (sectionKey) => {
    setSortPrefs((prev) => {
      const cur = prev[sectionKey] || { by: "recent", dir: "desc" };
      const next = {
        ...prev,
        [sectionKey]: {
          ...cur,
          dir: cur.dir === "asc" ? "desc" : "asc",
        },
      };
      writeLibrarySortPrefs(next);
      return next;
    });
  };

  const togglePlayingCollapse = () => {
    setPlayingCollapsed((prev) => {
      const next = !prev;
      writeCollapsedPref(COLLAPSE_PLAYING_KEY, next);
      return next;
    });
  };

  const toggleFavsCollapse = () => {
    setFavsCollapsed((prev) => {
      const next = !prev;
      writeCollapsedPref(COLLAPSE_FAVS_KEY, next);
      return next;
    });
  };

  const toggleRecentsCollapse = () => {
    setRecentsCollapsed((prev) => {
      const next = !prev;
      writeCollapsedPref(COLLAPSE_RECENTS_KEY, next);
      return next;
    });
  };

  const handleRemovePlaying = async (url) => {
    await removePlaying(url);
    reload();
  };

  const handleRemoveFav = async (url) => {
    await removeFavorite(url);
    reload();
  };

  const handleRemoveRecent = async (url) => {
    await removeRecentGame(url);
    reload();
  };

  const sortedPlaying = useMemo(
    () => sortLibraryItems(playing, sortPrefs.playing, "playing"),
    [playing, sortPrefs.playing],
  );
  const sortedFavorites = useMemo(
    () => sortLibraryItems(favorites, sortPrefs.favorites, "favorite"),
    [favorites, sortPrefs.favorites],
  );
  const sortedRecents = useMemo(
    () => sortLibraryItems(recents, sortPrefs.recents, "recent"),
    [recents, sortPrefs.recents],
  );

  if (playing.length === 0 && favorites.length === 0 && recents.length === 0) return null;

  const visiblePlaying = sortedPlaying.length > 3 && playingCollapsed ? sortedPlaying.slice(0, 3) : sortedPlaying;
  const visibleFavorites = sortedFavorites.length > 3 && favsCollapsed ? sortedFavorites.slice(0, 3) : sortedFavorites;
  const visibleRecents = sortedRecents.length > 3 && recentsCollapsed ? sortedRecents.slice(0, 3) : sortedRecents;

  return (
    <div
      className="mt-10 sm:mt-14 w-full max-w-5xl min-w-0 mx-auto overflow-hidden text-left space-y-7 sm:space-y-8"
      data-testid="personal-library"
    >
      {/* 1. JUGANDO (Debajo del buscador, con guías PDF y trofeos almacenados en local) */}
      {sortedPlaying.length > 0 && (
        <section className="w-full min-w-0" data-testid="playing-section">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 text-[11px] sm:text-xs font-mono2 uppercase tracking-[0.16em] sm:tracking-[0.26em] text-emerald-400">
              <Gamepad2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="truncate">Jugando</span>
              <span className="hidden lg:inline text-emerald-400/75">(Guías PDF y trofeos en local)</span>
            </h2>

            <div className="flex flex-wrap shrink-0 items-center gap-2">
              {sortedPlaying.length > 1 && (
                <SectionSortControls
                  sectionId="playing"
                  sortCfg={sortPrefs.playing}
                  accent="emerald"
                  onChangeSortBy={handleChangeSortBy}
                  onToggleSortDir={handleToggleSortDir}
                />
              )}
              <span className="text-[11px] font-mono2 text-slate-500">{sortedPlaying.length}</span>
              {sortedPlaying.length > 3 && (
                <button
                  type="button"
                  data-testid="toggle-playing-collapse"
                  onClick={togglePlayingCollapse}
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20 transition-colors"
                >
                  {playingCollapsed ? (
                    <>
                      Expandir ({sortedPlaying.length}) <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Contraer <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:gap-3 sm:grid-cols-2 lg:grid-cols-3 w-full min-w-0">
            {visiblePlaying.map((play) => (
              <GameLibraryCard
                key={play.url}
                item={play}
                mode="playing"
                activeSortBy={sortPrefs.playing?.by}
                progressInfo={progressMap.get(play.url)}
                onOpen={onSelectGame}
                onRemove={handleRemovePlaying}
              />
            ))}
          </div>
        </section>
      )}

      {/* 2. FAVORITOS (Independiente de Jugando, sin descargar guías PDF) */}
      {sortedFavorites.length > 0 && (
        <section className="w-full min-w-0" data-testid="favorites-section">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 text-[11px] sm:text-xs font-mono2 uppercase tracking-[0.16em] sm:tracking-[0.26em] text-pink-400">
              <Heart className="h-3.5 w-3.5 shrink-0 fill-pink-500 text-pink-500" />
              <span className="truncate">Favoritos</span>
            </h2>

            <div className="flex flex-wrap shrink-0 items-center gap-2">
              {sortedFavorites.length > 1 && (
                <SectionSortControls
                  sectionId="favorites"
                  sortCfg={sortPrefs.favorites}
                  accent="pink"
                  onChangeSortBy={handleChangeSortBy}
                  onToggleSortDir={handleToggleSortDir}
                />
              )}
              <span className="text-[11px] font-mono2 text-slate-500">{sortedFavorites.length}</span>
              {sortedFavorites.length > 3 && (
                <button
                  type="button"
                  data-testid="toggle-favorites-collapse"
                  onClick={toggleFavsCollapse}
                  className="inline-flex items-center gap-1 rounded-full border border-pink-500/35 bg-pink-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-pink-300 hover:bg-pink-500/20 transition-colors"
                >
                  {favsCollapsed ? (
                    <>
                      Expandir ({sortedFavorites.length}) <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Contraer <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:gap-3 sm:grid-cols-2 lg:grid-cols-3 w-full min-w-0">
            {visibleFavorites.map((fav) => (
              <GameLibraryCard
                key={fav.url}
                item={fav}
                mode="favorite"
                activeSortBy={sortPrefs.favorites?.by}
                progressInfo={progressMap.get(fav.url)}
                onOpen={onSelectGame}
                onRemove={handleRemoveFav}
              />
            ))}
          </div>
        </section>
      )}

      {/* 3. CONSULTADAS RECIENTEMENTE */}
      {sortedRecents.length > 0 && (
        <section className="w-full min-w-0" data-testid="recents-section">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 text-[11px] sm:text-xs font-mono2 uppercase tracking-[0.16em] sm:tracking-[0.26em] text-cyan-400">
              <Clock className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Consultadas recientemente</span>
            </h2>

            <div className="flex flex-wrap shrink-0 items-center gap-2">
              {sortedRecents.length > 1 && (
                <SectionSortControls
                  sectionId="recents"
                  sortCfg={sortPrefs.recents}
                  accent="cyan"
                  onChangeSortBy={handleChangeSortBy}
                  onToggleSortDir={handleToggleSortDir}
                />
              )}
              <span className="text-[11px] font-mono2 text-slate-500">{sortedRecents.length}</span>
              {sortedRecents.length > 3 && (
                <button
                  type="button"
                  data-testid="toggle-recents-collapse"
                  onClick={toggleRecentsCollapse}
                  className="inline-flex items-center gap-1 rounded-full border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors"
                >
                  {recentsCollapsed ? (
                    <>
                      Expandir ({sortedRecents.length}) <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Contraer <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:gap-3 sm:grid-cols-2 lg:grid-cols-3 w-full min-w-0">
            {visibleRecents.map((rec) => (
              <GameLibraryCard
                key={rec.url}
                item={rec}
                mode="recent"
                activeSortBy={sortPrefs.recents?.by}
                progressInfo={progressMap.get(rec.url)}
                onOpen={onSelectGame}
                onRemove={handleRemoveRecent}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
