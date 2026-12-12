import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Loader2, RefreshCw, SquarePlay } from "lucide-react";
import { apiErrorMessage, enrichGameExtras, getGame, preloadPdfFonts } from "../lib/api";
import { HltbDeck, InfoPanel, MetacriticBadge } from "./Stats";
import Gallery from "./Gallery";
import DownloadAll from "./DownloadAll";
import PdfSections from "./PdfSections";

const PdfViewer = lazy(() => import("./PdfViewer"));
const sessionEnrichedUrls = new Set();

export default function GameDetail({ game: picked, onBack }) {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [loadingExtras, setLoadingExtras] = useState(false);
  const [refreshError, setRefreshError] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [coverFailedUrls, setCoverFailedUrls] = useState(new Set());
  const enrichingUrlRef = useRef(null);

  useEffect(() => {
    preloadPdfFonts();
  }, []);

  useEffect(() => {
    setCoverFailedUrls(new Set());
  }, [picked.url]);

  const { data: game, isLoading, error } = useQuery({
    queryKey: ["game", picked.url],
    queryFn: () => getGame(picked.url, false),
  });

  useEffect(() => {
    if (!game || enrichingUrlRef.current === game.url) return;
    const missingAnyMetric = game.metacritic_score == null || !game.hltb || !game.cover_art;
    const needsEnrich =
      !game.extras_loaded ||
      game.extras_version !== 3 ||
      (missingAnyMetric && !sessionEnrichedUrls.has(game.url));

    if (!needsEnrich) return;

    enrichingUrlRef.current = game.url;
    sessionEnrichedUrls.add(game.url);
    setLoadingExtras(true);

    enrichGameExtras(game, (updated) => {
      qc.setQueryData(["game", picked.url], updated);
    }).finally(() => {
      if (enrichingUrlRef.current === game.url) {
        enrichingUrlRef.current = null;
      }
      setLoadingExtras(false);
    });
  }, [game, picked.url, qc]);

  const sections = useMemo(() => game?.sections || [], [game]);
  const allItems = useMemo(() => sections.flatMap((g) => g.items), [sections]);

  useEffect(() => {
    setSelected(new Set(allItems.map((i) => i.index)));
  }, [allItems]);

  const refresh = async () => {
    setRefreshing(true);
    setLoadingExtras(true);
    setRefreshError(null);
    setCoverFailedUrls(new Set());
    enrichingUrlRef.current = picked.url;
    try {
      const freshBase = await getGame(picked.url, true);
      qc.setQueryData(["game", picked.url], freshBase);
      await enrichGameExtras(freshBase, (updated) => {
        qc.setQueryData(["game", picked.url], updated);
      });
    } catch (err) {
      setRefreshError(apiErrorMessage(err));
    } finally {
      enrichingUrlRef.current = null;
      setLoadingExtras(false);
      setRefreshing(false);
    }
  };

  const back = (
    <button
      type="button"
      onClick={onBack}
      data-testid="back-button"
      className="mb-6 inline-flex items-center gap-1.5 text-sm text-cyan-400 hover:text-cyan-300"
    >
      <ChevronLeft className="h-4 w-4" /> Volver al buscador
    </button>
  );

  if (isLoading) {
    return (
      <div>
        {back}
        <div className="flex flex-col items-center justify-center gap-3 py-32 text-cyan-400" data-testid="game-loading">
          <Loader2 className="h-8 w-8 animate-spin" />
          <p className="text-[11px] font-mono2 uppercase tracking-[0.3em]">Cargando {picked.name}…</p>
        </div>
      </div>
    );
  }

  if (error || !game) {
    return (
      <div>
        {back}
        <div className="panel p-6 text-center text-rose-400" data-testid="game-error">
          No se pudo cargar la guía: {apiErrorMessage(error)}
        </div>
      </div>
    );
  }

  const chosen = allItems.filter((i) => selected.has(i.index));
  const extrasBusy = loadingExtras || refreshing;

  // Priorizar siempre la carátula/portada vertical del juego (cover_art -> cover -> banner de respaldo)
  const coverCandidates = [game.cover_art, game.cover, game.banner].filter(
    (u) => u && !coverFailedUrls.has(u),
  );
  const activeCoverSrc = coverCandidates[0] || game.banner || game.cover;

  return (
    <div className="space-y-8" data-testid="game-detail">
      <div>
        {back}
        <div className="grid gap-6 md:grid-cols-3 md:items-stretch">
          <div className="panel relative overflow-hidden aspect-[3/4] max-w-[320px] mx-auto w-full md:max-w-none md:aspect-auto md:min-h-[410px] md:h-full">
            {activeCoverSrc ? (
              <img
                key={activeCoverSrc}
                src={activeCoverSrc}
                referrerPolicy="no-referrer"
                onError={() => {
                  setCoverFailedUrls((prev) => {
                    const next = new Set(prev);
                    next.add(activeCoverSrc);
                    return next;
                  });
                }}
                alt={`Carátula de ${game.title}`}
                data-testid="game-cover"
                className="h-full w-full md:absolute md:inset-0 object-cover object-top transition-opacity duration-300"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center p-6 text-center text-xs font-mono2 uppercase tracking-widest text-slate-500">
                {game.title}
              </div>
            )}
          </div>

          <div className="md:col-span-2 flex flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">Guía de videojuego</p>
                <h1
                  data-testid="game-title"
                  className="font-heading text-4xl sm:text-5xl font-black uppercase tracking-tight text-white text-glow-cyan"
                >
                  {game.title}
                </h1>
              </div>
              <button
                type="button"
                onClick={refresh}
                disabled={refreshing}
                data-testid="refresh-button"
                aria-label="Actualizar carátula, Metacritic, duración, trailer e imágenes"
                title="Actualizar carátula, Metacritic, duración, trailer e imágenes"
                className="shrink-0 flex items-center gap-2 rounded-full border border-cyan-500/40 px-4 py-2 text-sm text-cyan-300 hover:bg-cyan-500/15 transition-colors disabled:opacity-60"
              >
                <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
                <span className="hidden sm:inline">Actualizar datos</span>
              </button>
            </div>
            {refreshError && <p className="text-xs text-rose-400">{refreshError}</p>}
            <div className="space-y-4">
              <InfoPanel game={game} />
              <MetacriticBadge
                score={game.metacritic_score}
                link={game.metacritic_link}
                loading={extrasBusy}
              />
            </div>
          </div>
        </div>
      </div>

      <HltbDeck hltb={game.hltb} loading={extrasBusy} />

      <div className="grid gap-6 lg:grid-cols-[1.42fr_1fr]">
        <section>
          <h3 className="mb-3 flex items-center gap-2 text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">
            <SquarePlay className="h-3.5 w-3.5" /> Trailer / Gameplay en español
          </h3>
          <div className="panel scanlines relative overflow-hidden aspect-video" data-testid="youtube-embed">
            {game.youtube_embed ? (
              <iframe
                title="trailer"
                src={game.youtube_embed}
                className="absolute inset-0 h-full w-full"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            ) : (
              <a
                href={game.youtube_link}
                target="_blank"
                rel="noreferrer"
                className="absolute inset-0 flex items-center justify-center text-sm text-cyan-300 hover:text-cyan-200"
              >
                Buscar tráiler en YouTube →
              </a>
            )}
          </div>
        </section>
        <Gallery images={game.screenshots} title={game.title} />
      </div>

      <DownloadAll items={chosen} title={game.title} />

      <PdfSections
        sections={sections}
        gameTitle={game.title}
        selected={selected}
        setSelected={setSelected}
        onView={setViewing}
      />

      {viewing && (
        <Suspense fallback={null}>
          <PdfViewer item={viewing} gameTitle={game.title} onClose={() => setViewing(null)} />
        </Suspense>
      )}
    </div>
  );
}
