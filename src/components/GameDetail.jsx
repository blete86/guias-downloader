import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronLeft,
  ExternalLink,
  Globe,
  Heart,
  ImagePlus,
  Loader2,
  RefreshCw,
  SquarePlay,
} from "lucide-react";
import {
  apiErrorMessage,
  applyCustomCoverArt,
  applyCustomHltb,
  applyCustomMetacritic,
  detectPlayStationPlatform,
  enrichGameExtras,
  getFavorite,
  getGame,
  getGameProgress,
  pinGameToFavorites,
  preloadPdfFonts,
  removeFavorite,
  saveGameProgress,
  shouldCheckTrophiesForGame,
} from "../lib/api";
import { HltbDeck, InfoPanel, MetacriticBadge } from "./Stats";
import Gallery from "./Gallery";
import DownloadAll from "./DownloadAll";
import PdfSections from "./PdfSections";
import GuideSearchBox from "./GuideSearchBox";
import TrophiesSection from "./TrophiesSection";
import CoverPickerModal from "./CoverPickerModal";
import SafeCoverImage from "./SafeCoverImage";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { cn } from "../lib/utils";

const PdfViewer = lazy(() => import("./PdfViewer"));
const sessionEnrichedUrls = new Set();

export default function GameDetail({ game: picked, syncRev = 0, onBack }) {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [loadingExtras, setLoadingExtras] = useState(false);
  const [refreshError, setRefreshError] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [viewingVideo, setViewingVideo] = useState(null);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [coverFailedUrls, setCoverFailedUrls] = useState(new Set());

  const [favoriteRecord, setFavoriteRecord] = useState(null);
  const [pinningProgress, setPinningProgress] = useState(null);
  const [completedSections, setCompletedSections] = useState([]);
  const [completedTrophies, setCompletedTrophies] = useState([]);
  const [prePlatinumTrophies, setPrePlatinumTrophies] = useState(null);

  const enrichingUrlRef = useRef(null);

  useEffect(() => {
    preloadPdfFonts();
  }, []);

  useEffect(() => {
    setCoverFailedUrls(new Set());
    setPinningProgress(null);
    setCoverPickerOpen(false);
    getFavorite(picked.url)
      .then((fav) => setFavoriteRecord(fav || null))
      .catch(() => setFavoriteRecord(null));
    getGameProgress(picked.url)
      .then((prog) => {
        setCompletedSections(prog.completedSections || []);
        setCompletedTrophies(prog.completedTrophies || []);
        setPrePlatinumTrophies(Array.isArray(prog.prePlatinumTrophies) ? prog.prePlatinumTrophies : null);
      })
      .catch(() => {
        setCompletedSections([]);
        setCompletedTrophies([]);
        setPrePlatinumTrophies(null);
      });
  }, [picked.url, syncRev]);

  const { data: game, isLoading, error } = useQuery({
    queryKey: ["game", picked.url],
    queryFn: () => getGame(picked.url, false, picked.name || ""),
  });

  useEffect(() => {
    if (!game || enrichingUrlRef.current === game.url) return;
    const missingAnyMetric = game.metacritic_score == null || !game.hltb || !game.cover_art;
    const needsEnrich =
      !game.extras_loaded ||
      game.extras_version !== 5 ||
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
    const pdfCapable = allItems.filter((i) => i.kind !== "video" && i.kind !== "external_web");
    setSelected(new Set(pdfCapable.map((i) => i.index)));
  }, [allItems]);

  const handleToggleFavorite = async () => {
    if (!game || pinningProgress) return;
    if (favoriteRecord) {
      await removeFavorite(game.url);
      setFavoriteRecord(null);
      return;
    }

    setPinningProgress({
      done: 0,
      total: allItems.filter((i) => i.kind !== "video" && i.kind !== "external_web").length,
    });
    try {
      const savedFav = await pinGameToFavorites(game, (p) => {
        setPinningProgress({ done: p.done, total: p.total, current: p.current });
      });
      setFavoriteRecord(savedFav);
    } catch (err) {
      setRefreshError(apiErrorMessage(err));
    } finally {
      setPinningProgress(null);
    }
  };

  const handleApplyCustomCover = async (newCoverUrl) => {
    if (!game) return;
    setCoverFailedUrls(new Set());
    const updated = await applyCustomCoverArt(game, newCoverUrl);
    qc.setQueryData(["game", picked.url], updated);
  };

  const handleApplyCustomMetacritic = async (customInput) => {
    if (!game) return null;
    const updated = await applyCustomMetacritic(game, customInput);
    qc.setQueryData(["game", picked.url], updated);
    return updated;
  };

  const handleApplyCustomHltb = async (customInput) => {
    if (!game) return null;
    const updated = await applyCustomHltb(game, customInput);
    qc.setQueryData(["game", picked.url], updated);
    return updated;
  };

  const handleToggleSectionCompleted = async (sectionIndex) => {
    const set = new Set(completedSections);
    if (set.has(sectionIndex)) set.delete(sectionIndex);
    else set.add(sectionIndex);
    const next = Array.from(set).sort((a, b) => a - b);
    setCompletedSections(next);
    await saveGameProgress(picked.url, { completedSections: next });
  };

  /**
   * Lógica inteligente del Trofeo de Platino:
   * - Si marcas el Platino: guarda cómo estaban los trofeos justo antes (ej. 5 de 20) y marca TODOS los trofeos (20/20).
   * - Si desmarcas el Platino: restaura exactamente los trofeos que tenías marcados antes de marcar el Platino (esos 5).
   * - Si desmarcas un trofeo normal teniendo el Platino activo: desmarca ese trofeo y el Platino.
   */
  const handleToggleTrophyItem = async (trophy, allTrophiesList = []) => {
    const currentSet = new Set(completedTrophies);
    const allIds = allTrophiesList.map((t) => t.id);
    const platTrophy = allTrophiesList.find((t) => t.grade === "platinum");
    const isClickingPlatinum = trophy.grade === "platinum" || (platTrophy && trophy.id === platTrophy.id);

    let nextCompleted = [];
    let nextPrePlatinum = prePlatinumTrophies;

    if (isClickingPlatinum) {
      const wasCompleted = currentSet.has(trophy.id);
      if (!wasCompleted) {
        // Guardar foto exacta de los trofeos previos (sin el platino) y marcar todos
        nextPrePlatinum = completedTrophies.filter((id) => id !== trophy.id);
        nextCompleted = allIds.length > 0 ? Array.from(new Set([...completedTrophies, ...allIds])) : [trophy.id];
      } else {
        // Restaurar exactamente la lista previa que había justo antes de marcar el Platino
        nextCompleted = Array.isArray(prePlatinumTrophies)
          ? prePlatinumTrophies.filter((id) => id !== trophy.id)
          : [];
        nextPrePlatinum = null;
      }
    } else {
      if (currentSet.has(trophy.id)) {
        currentSet.delete(trophy.id);
        // Si estaba marcado el Platino y quitamos un trofeo, el Platino deja de estar conseguido
        if (platTrophy && currentSet.has(platTrophy.id)) {
          currentSet.delete(platTrophy.id);
        }
        nextPrePlatinum = null;
        nextCompleted = Array.from(currentSet);
      } else {
        const snapshotBeforeLast = Array.from(currentSet);
        currentSet.add(trophy.id);
        // Si con este trofeo ya están todos los demás trofeos conseguidos, marcar también el Platino automáticamente
        if (platTrophy && allIds.length > 1) {
          const nonPlatIds = allIds.filter((id) => id !== platTrophy.id);
          if (nonPlatIds.every((id) => currentSet.has(id))) {
            nextPrePlatinum = snapshotBeforeLast.filter((id) => id !== platTrophy.id);
            currentSet.add(platTrophy.id);
          }
        }
        nextCompleted = Array.from(currentSet);
      }
    }

    setCompletedTrophies(nextCompleted);
    setPrePlatinumTrophies(nextPrePlatinum);
    await saveGameProgress(picked.url, {
      completedTrophies: nextCompleted,
      prePlatinumTrophies: nextPrePlatinum,
    });
  };

  const refresh = async () => {
    setRefreshing(true);
    setLoadingExtras(true);
    setRefreshError(null);
    setCoverFailedUrls(new Set());
    enrichingUrlRef.current = picked.url;
    try {
      const freshBase = await getGame(picked.url, true, picked.name || "");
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
      className="mb-5 sm:mb-6 inline-flex items-center gap-1.5 text-sm text-cyan-400 hover:text-cyan-300"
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
          No se pudo cargar la ficha: {apiErrorMessage(error)}
        </div>
      </div>
    );
  }

  const chosen = allItems.filter((i) => selected.has(i.index) && i.kind !== "video");
  const hasAnyTextSection = allItems.some((i) => i.kind !== "video" && i.kind !== "external_web");
  const explicitPsConsole = detectPlayStationPlatform(game.platform || "");
  const checkTrophies = shouldCheckTrophiesForGame(game) || Boolean(game.custom_trophies_query);
  const extrasBusy = loadingExtras || refreshing;

  const coverCandidates = [game.custom_cover_art, game.cover_art, game.cover, game.banner].filter(
    (u) => u && !coverFailedUrls.has(u),
  );
  const activeCoverSrc = coverCandidates[0] || game.banner || game.cover;

  return (
    <div className="space-y-7 sm:space-y-8 w-full min-w-0" data-testid="game-detail">
      <div>
        {back}
        <div className="grid gap-6 sm:gap-7 md:grid-cols-[1.08fr_1.92fr] md:items-center min-w-0">
          {/* Portada sin recuadro alrededor: clicable para elegir carátula en SteamGridDB o por URL */}
          <div className="flex items-center justify-center w-full max-w-[300px] sm:max-w-[340px] mx-auto md:max-w-none md:h-full">
            <button
              type="button"
              data-testid="cover-picker-trigger"
              onClick={() => setCoverPickerOpen(true)}
              title="Pulsa para elegir otra portada desde SteamGridDB o URL"
              className="group relative flex w-full items-center justify-center focus:outline-none cursor-pointer"
            >
              {activeCoverSrc ? (
                <>
                  <SafeCoverImage
                    key={activeCoverSrc}
                    src={activeCoverSrc}
                    onAllFailed={(failedUrl) => {
                      setCoverFailedUrls((prev) => {
                        const next = new Set(prev);
                        next.add(failedUrl);
                        return next;
                      });
                    }}
                    alt={`Carátula de ${game.title}`}
                    data-testid="game-cover"
                    className="w-full h-auto max-h-[420px] sm:max-h-[460px] md:max-h-[510px] object-contain rounded-2xl drop-shadow-[0_18px_42px_rgba(0,0,0,0.82)] transition-transform duration-300 group-hover:scale-[1.015]"
                  />
                  <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-cyan-400/50 bg-[#070a10]/85 px-3 py-1.5 text-xs font-semibold text-cyan-300 opacity-0 backdrop-blur-md transition-opacity duration-200 group-hover:opacity-100">
                    <ImagePlus className="h-3.5 w-3.5" /> Elegir portada
                  </span>
                </>
              ) : (
                <div className="flex min-h-[280px] sm:min-h-[320px] w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-cyan-500/30 p-6 text-center text-xs font-mono2 uppercase tracking-widest text-slate-400 hover:border-cyan-400 hover:text-cyan-300 transition-colors">
                  <ImagePlus className="h-6 w-6 text-cyan-400" />
                  <span>Elegir portada (SteamGridDB)</span>
                </div>
              )}
            </button>
          </div>

          <div className="flex flex-col justify-between gap-4 min-w-0 w-full">
            {/* Cabecera alineada a todo el ancho en móvil: etiqueta + iconos arriba, y título ocupando el 100% del ancho debajo */}
            <div className="w-full min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2 w-full">
                <p className="min-w-0 truncate text-[10px] sm:text-[11px] font-mono2 uppercase tracking-[0.22em] sm:tracking-[0.3em] text-cyan-400">
                  {game.is_catalog_only ? "Ficha · Sin guía escrita" : "Guía de videojuego"}
                </p>

                <div className="flex shrink-0 items-center gap-2">
                  {/* En móvil muestra únicamente el icono del corazón; en escritorio incluye el texto */}
                  <button
                    type="button"
                    data-testid="favorite-toggle-button"
                    onClick={handleToggleFavorite}
                    disabled={!!pinningProgress}
                    aria-label={favoriteRecord ? "Quitar de favoritos" : "Guardar favorito"}
                    title={
                      favoriteRecord
                        ? "Guardado en Favoritos con PDFs listos en memoria local (clic para quitar)"
                        : "Guardar en Favoritos y pre-guardar todos los PDFs para acceso instantáneo sin regenerar"
                    }
                    className={cn(
                      "flex items-center justify-center gap-2 rounded-full border p-2.5 sm:px-4 sm:py-2 text-sm font-semibold transition-colors disabled:opacity-70",
                      favoriteRecord
                        ? "border-pink-400/60 bg-pink-500/20 text-pink-200 hover:bg-pink-500/30"
                        : "border-pink-500/40 text-pink-300 hover:bg-pink-500/15",
                    )}
                  >
                    {pinningProgress ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin text-pink-300" />
                        <span className="text-xs">
                          <span className="hidden sm:inline">Guardando PDF </span>({pinningProgress.done}/{pinningProgress.total})
                        </span>
                      </>
                    ) : (
                      <>
                        <Heart className={cn("h-4 w-4", favoriteRecord ? "fill-pink-400 text-pink-400" : "")} />
                        <span className="hidden sm:inline">{favoriteRecord ? "Favorito" : "Guardar Favorito"}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={refresh}
                    disabled={refreshing}
                    data-testid="refresh-button"
                    aria-label="Actualizar carátula, Metacritic, duración, gameplay e imágenes"
                    title="Actualizar carátula, Metacritic, duración, gameplay e imágenes"
                    className="flex items-center justify-center gap-2 rounded-full border border-cyan-500/40 p-2.5 sm:px-4 sm:py-2 text-sm text-cyan-300 hover:bg-cyan-500/15 transition-colors disabled:opacity-60"
                  >
                    <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
                    <span className="hidden lg:inline">Actualizar</span>
                  </button>
                </div>
              </div>

              <h1
                data-testid="game-title"
                className="w-full text-left font-heading text-3xl sm:text-5xl font-black uppercase tracking-tight text-white text-glow-cyan leading-[1.02] break-words"
              >
                {game.title}
              </h1>
            </div>

            {favoriteRecord?.offline_ready && hasAnyTextSection && (
              <div className="inline-flex items-start sm:items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="mt-0.5 sm:mt-0 h-3.5 w-3.5 shrink-0" />
                <span>
                  Ficha y {favoriteRecord.cached_pdfs} PDF guardados en Favoritos: accesibles al instante sin volver a
                  generar.
                </span>
              </div>
            )}

            {refreshError && <p className="text-xs text-rose-400">{refreshError}</p>}

            <div className="space-y-4 min-w-0">
              <InfoPanel game={game} />
              <MetacriticBadge
                score={game.metacritic_score}
                link={game.metacritic_link}
                loading={extrasBusy}
                customQuery={game.custom_metacritic_query || null}
                onApplyCustom={handleApplyCustomMetacritic}
              />
            </div>
          </div>
        </div>
      </div>

      <HltbDeck
        hltb={game.hltb}
        loading={extrasBusy}
        customQuery={game.custom_hltb_query || null}
        onApplyCustom={handleApplyCustomHltb}
      />

      <div className="grid gap-6 lg:grid-cols-[1.42fr_1fr] min-w-0">
        <section className="min-w-0">
          <h3 className="mb-3 flex items-center gap-2 text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">
            <SquarePlay className="h-3.5 w-3.5 shrink-0" /> Gameplay en español
          </h3>
          <div className="panel scanlines relative overflow-hidden aspect-video w-full" data-testid="youtube-embed">
            {game.youtube_embed ? (
              <iframe
                title="gameplay"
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
                Buscar gameplay en YouTube →
              </a>
            )}
          </div>
        </section>
        <Gallery images={game.screenshots} title={game.title} />
      </div>

      {checkTrophies && (
        <TrophiesSection
          game={game}
          explicitPsConsole={explicitPsConsole}
          completedTrophies={completedTrophies}
          onToggleTrophyItem={handleToggleTrophyItem}
          onGameUpdated={(upd) => qc.setQueryData(["game", picked.url], upd)}
        />
      )}

      {!hasAnyTextSection && (
        <div className="panel border-amber-500/30 bg-amber-500/5 p-4 sm:p-5" data-testid="no-text-guide-notice">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Globe className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <h3 className="font-heading text-base font-black uppercase tracking-tight text-amber-300">
                  {game.is_catalog_only
                    ? "Juego sin guía en Eliteguías (Ficha informativa)"
                    : "Sin guía de texto en PDF disponible"}
                </h3>
                <p className="mt-0.5 text-xs text-slate-300">
                  {game.is_catalog_only
                    ? "Este título no figura todavía con guía escrita en Eliteguías, pero puedes consultar aquí su carátula, datos técnicos, Metacritic, duración HowLongToBeat, gameplay y trofeos PlayStation."
                    : allItems.length > 0
                      ? "Esta entrada no dispone de capítulos propios redactados en texto, sino enlaces directos a una web externa o videoguía."
                      : "Esta ficha todavía no tiene secciones de guía redactadas."}
                </p>
              </div>
            </div>
            {!game.is_catalog_only && (
              <a
                href={game.source_url || game.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/25 transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Abrir ficha original
              </a>
            )}
          </div>
        </div>
      )}

      {hasAnyTextSection && <GuideSearchBox game={game} onViewSection={setViewing} />}

      {(hasAnyTextSection || chosen.length > 0) && (
        <DownloadAll items={chosen} title={game.title} gameUrl={game.url} />
      )}

      {sections.length > 0 && (
        <PdfSections
          sections={sections}
          gameTitle={game.title}
          gameUrl={game.url}
          selected={selected}
          setSelected={setSelected}
          completedSections={completedSections}
          onToggleCompleted={handleToggleSectionCompleted}
          onView={setViewing}
          onPlayVideo={setViewingVideo}
        />
      )}

      {viewing && (
        <Suspense fallback={null}>
          <PdfViewer item={viewing} gameTitle={game.title} gameUrl={game.url} onClose={() => setViewing(null)} />
        </Suspense>
      )}

      <CoverPickerModal
        open={coverPickerOpen}
        onClose={() => setCoverPickerOpen(false)}
        game={game}
        onSelectCover={handleApplyCustomCover}
      />

      <Dialog open={!!viewingVideo} onOpenChange={(o) => !o && setViewingVideo(null)}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden bg-black">
          <div className="flex items-center justify-between gap-3 border-b border-cyan-500/20 bg-[#0b111c] px-4 py-3 pr-12">
            <DialogTitle className="truncate font-heading text-base font-bold text-cyan-300">
              {viewingVideo?.name || viewingVideo?.filename}
            </DialogTitle>
            {viewingVideo?.url && (
              <a
                href={viewingVideo.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-cyan-500/50 px-3 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Abrir en {viewingVideo.host || "origen"}
              </a>
            )}
          </div>
          {viewingVideo?.embedUrl && (
            <div className="relative aspect-video w-full bg-black">
              <iframe
                title={viewingVideo.name || "Vídeo"}
                src={viewingVideo.embedUrl}
                className="absolute inset-0 h-full w-full"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
