import { useEffect, useState } from "react";
import { CheckCircle2, Clock, Gamepad2, Heart, Trash2 } from "lucide-react";
import SafeCoverImage from "./SafeCoverImage";
import {
  getAllFavorites,
  getAllProgressMap,
  getAllRecentGames,
  removeFavorite,
  removeRecentGame,
} from "../lib/api";

function GameLibraryCard({ item, isFavorite, progressInfo, onOpen, onRemove }) {
  const completedCount = progressInfo?.completedSections?.length || 0;
  const totalSec = item.total_sections || 0;
  const pct = totalSec > 0 ? Math.min(100, Math.round((completedCount / totalSec) * 100)) : 0;

  return (
    <div
      data-testid={isFavorite ? "favorite-game-card" : "recent-game-card"}
      className="panel group relative flex items-center gap-3.5 p-3 text-left hover:border-cyan-400/50 transition-all"
    >
      <button
        type="button"
        onClick={() => onOpen({ name: item.name, url: item.url, slug: item.slug })}
        className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
      >
        <div className="relative h-16 w-12 shrink-0 overflow-hidden rounded-md flex items-center justify-center">
          {item.cover ? (
            <SafeCoverImage
              src={item.cover}
              width={160}
              alt=""
              className="h-full w-full object-contain"
            />
          ) : (
            <Gamepad2 className="h-5 w-5 text-cyan-500/50" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {isFavorite && <Heart className="h-3.5 w-3.5 shrink-0 fill-pink-500 text-pink-500" />}
            <p className="truncate font-heading text-sm font-bold uppercase tracking-tight text-white group-hover:text-cyan-300 transition-colors">
              {item.name}
            </p>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-mono2 text-slate-400">
            {item.has_guide === false ? (
              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                Ficha / Sin guía
              </span>
            ) : isFavorite && item.offline_ready ? (
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                <CheckCircle2 className="h-2.5 w-2.5" /> {item.cached_pdfs || totalSec} PDF offline
              </span>
            ) : isFavorite && totalSec > 0 ? (
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-cyan-300">
                {item.cached_pdfs || 0}/{totalSec} PDF
              </span>
            ) : null}

            {typeof item.metacritic_score === "number" && (
              <span className="rounded border border-emerald-500/30 px-1.5 py-0.5 text-emerald-400">
                MC {item.metacritic_score}
              </span>
            )}
          </div>

          {totalSec > 0 && completedCount > 0 && (
            <div className="mt-2">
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
        title={isFavorite ? "Quitar de favoritos" : "Quitar de recientes"}
        className="shrink-0 rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 transition-colors"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default function PersonalLibrary({ onSelectGame }) {
  const [favorites, setFavorites] = useState([]);
  const [recents, setRecents] = useState([]);
  const [progressMap, setProgressMap] = useState(new Map());

  const reload = async () => {
    try {
      const [favs, recs, pMap] = await Promise.all([
        getAllFavorites(),
        getAllRecentGames(9),
        getAllProgressMap(),
      ]);
      setFavorites(favs);
      const favUrls = new Set(favs.map((f) => f.url));
      setRecents(recs.filter((r) => !favUrls.has(r.url)).slice(0, 6));
      setProgressMap(pMap);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    reload();
  }, []);

  const handleRemoveFav = async (url) => {
    await removeFavorite(url);
    reload();
  };

  const handleRemoveRecent = async (url) => {
    await removeRecentGame(url);
    reload();
  };

  if (favorites.length === 0 && recents.length === 0) return null;

  return (
    <div className="mt-14 text-left space-y-8 max-w-5xl mx-auto" data-testid="personal-library">
      {favorites.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-xs font-mono2 uppercase tracking-[0.3em] text-pink-400">
              <Heart className="h-3.5 w-3.5 fill-pink-500 text-pink-500" /> Mis Guías Favoritas (Acceso instantáneo sin regenerar)
            </h2>
            <span className="text-[11px] font-mono2 text-slate-500">{favorites.length} guardadas</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {favorites.map((fav) => (
              <GameLibraryCard
                key={fav.url}
                item={fav}
                isFavorite
                progressInfo={progressMap.get(fav.url)}
                onOpen={onSelectGame}
                onRemove={handleRemoveFav}
              />
            ))}
          </div>
        </section>
      )}

      {recents.length > 0 && (
        <section>
          <h2 className="mb-3 flex items-center gap-2 text-xs font-mono2 uppercase tracking-[0.3em] text-cyan-400">
            <Clock className="h-3.5 w-3.5" /> Consultadas recientemente
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {recents.map((rec) => (
              <GameLibraryCard
                key={rec.url}
                item={rec}
                isFavorite={false}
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
