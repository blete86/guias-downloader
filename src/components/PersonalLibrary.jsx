import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Clock, Gamepad2, Heart, Trash2, Trophy } from "lucide-react";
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

const COLLAPSE_PLAYING_KEY = "guias_collapse_playing_section";
const COLLAPSE_FAVS_KEY = "guias_collapse_favorites_section";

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

function GameLibraryCard({ item, mode, progressInfo, onOpen, onRemove }) {
  const isPlaying = mode === "playing";
  const isFavorite = mode === "favorite";
  const completedCount = progressInfo?.completedSections?.length || 0;
  const completedTrophiesCount = progressInfo?.completedTrophies?.length || 0;
  const totalSec = item.total_sections || 0;
  const pct = totalSec > 0 ? Math.min(100, Math.round((completedCount / totalSec) * 100)) : 0;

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
              <span className="rounded border border-emerald-500/30 px-1.5 py-0.5 text-emerald-400">
                MC {item.metacritic_score}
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

export default function PersonalLibrary({ onSelectGame }) {
  const [playing, setPlaying] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [recents, setRecents] = useState([]);
  const [progressMap, setProgressMap] = useState(new Map());

  const [playingCollapsed, setPlayingCollapsed] = useState(() => readCollapsedPref(COLLAPSE_PLAYING_KEY));
  const [favsCollapsed, setFavsCollapsed] = useState(() => readCollapsedPref(COLLAPSE_FAVS_KEY));

  const reload = async () => {
    try {
      const [playList, favs, recs, pMap] = await Promise.all([
        getAllPlaying(),
        getAllFavorites(),
        getAllRecentGames(14),
        getAllProgressMap(),
      ]);
      setPlaying(playList);
      setFavorites(favs);
      const pinnedUrls = new Set([...playList.map((p) => p.url), ...favs.map((f) => f.url)]);
      setRecents(recs.filter((r) => !pinnedUrls.has(r.url)).slice(0, 6));
      setProgressMap(pMap);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    reload();
  }, []);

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

  if (playing.length === 0 && favorites.length === 0 && recents.length === 0) return null;

  const visiblePlaying = playing.length > 3 && playingCollapsed ? playing.slice(0, 3) : playing;
  const visibleFavorites = favorites.length > 3 && favsCollapsed ? favorites.slice(0, 3) : favorites;

  return (
    <div
      className="mt-10 sm:mt-14 w-full max-w-5xl min-w-0 mx-auto overflow-hidden text-left space-y-7 sm:space-y-8"
      data-testid="personal-library"
    >
      {/* 1. JUGANDO (Debajo del buscador, con guías PDF y trofeos almacenados en local) */}
      {playing.length > 0 && (
        <section className="w-full min-w-0" data-testid="playing-section">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 text-[11px] sm:text-xs font-mono2 uppercase tracking-[0.16em] sm:tracking-[0.26em] text-emerald-400">
              <Gamepad2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="truncate">Jugando</span>
              <span className="hidden md:inline text-emerald-400/75">(Guías PDF y trofeos en local)</span>
            </h2>

            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-[11px] font-mono2 text-slate-500">{playing.length}</span>
              {playing.length > 3 && (
                <button
                  type="button"
                  data-testid="toggle-playing-collapse"
                  onClick={togglePlayingCollapse}
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20 transition-colors"
                >
                  {playingCollapsed ? (
                    <>
                      Expandir ({playing.length}) <ChevronDown className="h-3.5 w-3.5" />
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
                  progressInfo={progressMap.get(play.url)}
                  onOpen={onSelectGame}
                  onRemove={handleRemovePlaying}
                />
              ))}
          </div>
        </section>
      )}

      {/* 2. FAVORITOS (Independiente de Jugando, sin descargar guías PDF) */}
      {favorites.length > 0 && (
        <section className="w-full min-w-0" data-testid="favorites-section">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-2 text-[11px] sm:text-xs font-mono2 uppercase tracking-[0.16em] sm:tracking-[0.26em] text-pink-400">
              <Heart className="h-3.5 w-3.5 shrink-0 fill-pink-500 text-pink-500" />
              <span className="truncate">Favoritos</span>
            </h2>

            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-[11px] font-mono2 text-slate-500">{favorites.length}</span>
              {favorites.length > 3 && (
                <button
                  type="button"
                  data-testid="toggle-favorites-collapse"
                  onClick={toggleFavsCollapse}
                  className="inline-flex items-center gap-1 rounded-full border border-pink-500/35 bg-pink-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-pink-300 hover:bg-pink-500/20 transition-colors"
                >
                  {favsCollapsed ? (
                    <>
                      Expandir ({favorites.length}) <ChevronDown className="h-3.5 w-3.5" />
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
                  progressInfo={progressMap.get(fav.url)}
                  onOpen={onSelectGame}
                  onRemove={handleRemoveFav}
                />
              ))}
          </div>
        </section>
      )}

      {/* 3. CONSULTADAS RECIENTEMENTE */}
      {recents.length > 0 && (
        <section className="w-full min-w-0" data-testid="recents-section">
          <h2 className="mb-3 flex items-center gap-2 text-[11px] sm:text-xs font-mono2 uppercase tracking-[0.16em] sm:tracking-[0.26em] text-cyan-400">
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Consultadas recientemente</span>
          </h2>
          <div className="grid grid-cols-1 gap-2.5 sm:gap-3 sm:grid-cols-2 lg:grid-cols-3 w-full min-w-0">
            {recents.map((rec) => (
              <GameLibraryCard
                key={rec.url}
                item={rec}
                mode="recent"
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
