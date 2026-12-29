import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Image as ImageIcon,
  Download,
  Edit3,
  FileJson,
  ExternalLink,
  Gamepad2,
  Globe,
  Heart,
  ImagePlus,
  Languages,
  Loader2,
  Lock,
  LockOpen,
  RefreshCw,
  RotateCcw,
  Sparkles,
  SquarePlay,
  Upload,
  X,
} from "lucide-react";
import {
  apiErrorMessage,
  applyCustomCoverArt,
  applyCustomGameFichaFields,
  applyCustomGameTitle,
  applyCustomHltb,
  applyCustomMetacritic,
  applyCustomScreenshots,
  fetchGameplayScreenshotCandidates,
  detectPlayStationPlatform,
  enrichGameExtras,
  getFavorite,
  getGame,
  getGameProgress,
  getPlaying,
  pinGameToPlaying,
  preloadPdfFonts,
  removeFavorite,
  removePlaying,
  saveGameAsFavorite,
  saveGameProgress,
  shouldCheckTrophiesForGame,
  toggleGameFichaLock,
  triggerDownload,
} from "../lib/api";
import { GeminiStarGlyph, HltbDeck, InfoPanel, MetacriticBadge } from "./Stats";
import Gallery from "./Gallery";
import DownloadAll from "./DownloadAll";
import PdfSections from "./PdfSections";
import GuideSearchBox from "./GuideSearchBox";
import TrophiesSection from "./TrophiesSection";
import CoverPickerModal from "./CoverPickerModal";
import AiCompletionModal from "./AiCompletionModal";
import JsonBypassConfirmDialog from "./JsonBypassConfirmDialog";
import JsonImportPreviewModal from "./JsonImportPreviewModal";
import { buildSingleGameRequestTemplate, prepareManualGamesJsonPreview } from "../lib/manualGameImporter";
import { hasGeminiApiKey } from "../lib/geminiAi";
import SafeCoverImage from "./SafeCoverImage";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { scheduleAutoCloudSync } from "../lib/cloudSync";
import { APP_VERSION, notifyAppEvent } from "../lib/appLogger";
import { cn, isNintendoExclusiveGame, unifyLanguagesDisplay, unifyPlatformDisplay, unifyReleaseDateDisplay } from "../lib/utils";

const PdfViewer = lazy(() => import("./PdfViewer"));
const sessionEnrichedUrls = new Set();

export default function GameDetail({ game: picked, syncRev = 0, onBack, onOpenSettings }) {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const [sectionBusy, setSectionBusy] = useState(null); // "screenshots" | "video" | "scores" | "metadata" | null
  const [fullRefreshRev, setFullRefreshRev] = useState(0);
  const [manualTrophiesAiRev, setManualTrophiesAiRev] = useState(0);
  const [manualIconsOnlyRev, setManualIconsOnlyRev] = useState(0);
  const [trophiesSnapshot, setTrophiesSnapshot] = useState(null);
  const [aiModalState, setAiModalState] = useState({ open: false, mode: "trophies" });
  const [aiTasksRequest, setAiTasksRequest] = useState(null);
  const [fichaBypassPrompt, setFichaBypassPrompt] = useState(null);
  const [fichaJsonModalOpen, setFichaJsonModalOpen] = useState(false);
  const [fichaJsonDropActive, setFichaJsonDropActive] = useState(false);
  const [importingFichaJsonBusy, setImportingFichaJsonBusy] = useState(false);
  const [fichaJsonPreviewDrafts, setFichaJsonPreviewDrafts] = useState(null);
  const [fichaJsonRev, setFichaJsonRev] = useState(0);
  const fichaJsonInputRef = useRef(null);
  const refreshMenuRef = useRef(null);
  const [loadingExtras, setLoadingExtras] = useState(false);
  const [refreshError, setRefreshError] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [viewingVideo, setViewingVideo] = useState(null);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [coverFailedUrls, setCoverFailedUrls] = useState(new Set());

  // Editor manual unificado de Nombre y Ficha Técnica (Plataforma, Desarrollador, Distribuidor, Lanzamiento, Voces y Texto)
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState("");
  const [metaForm, setMetaForm] = useState({
    platform: "",
    developer: "",
    publisher: "",
    release: "",
    voices_languages: "",
    text_languages: "",
  });
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleFeedback, setTitleFeedback] = useState(null);
  const fichaEditorRef = useRef(null);

  const [favoriteRecord, setFavoriteRecord] = useState(null);
  const [playingRecord, setPlayingRecord] = useState(null);
  const [pinningProgress, setPinningProgress] = useState(null);
  const [completedSections, setCompletedSections] = useState([]);
  const [completedTrophies, setCompletedTrophies] = useState([]);
  const [prePlatinumTrophies, setPrePlatinumTrophies] = useState(null);
  const [readingPositions, setReadingPositions] = useState({});

  const enrichingUrlRef = useRef(null);

  useEffect(() => {
    preloadPdfFonts();
  }, []);

  useEffect(() => {
    setCoverFailedUrls(new Set());
    setFullRefreshRev(0);
    setPinningProgress(null);
    setCoverPickerOpen(false);
    setEditingTitle(false);
    setTitleFeedback(null);
    setRefreshMenuOpen(false);
    setManualTrophiesAiRev(0);
    setManualIconsOnlyRev(0);
    setTrophiesSnapshot(null);
    setAiModalState({ open: false, mode: "trophies" });
    setAiTasksRequest(null);
    setFichaBypassPrompt(null);
    setFichaJsonModalOpen(false);
    setFichaJsonDropActive(false);
    setFichaJsonPreviewDrafts(null);
    setFichaJsonRev(0);
  }, [picked.url]);

  useEffect(() => {
    getFavorite(picked.url)
      .then((fav) => setFavoriteRecord(fav || null))
      .catch(() => setFavoriteRecord(null));
    getPlaying(picked.url)
      .then((play) => setPlayingRecord(play || null))
      .catch(() => setPlayingRecord(null));
    getGameProgress(picked.url)
      .then((prog) => {
        setCompletedSections(prog.completedSections || []);
        setCompletedTrophies(prog.completedTrophies || []);
        setPrePlatinumTrophies(Array.isArray(prog.prePlatinumTrophies) ? prog.prePlatinumTrophies : null);
        setReadingPositions(prog.readingPositions || {});
      })
      .catch(() => {
        setCompletedSections([]);
        setCompletedTrophies([]);
        setPrePlatinumTrophies(null);
        setReadingPositions({});
      });
  }, [picked.url, syncRev]);

  const { data: game, isLoading, error } = useQuery({
    queryKey: ["game", picked.url],
    queryFn: () => getGame(picked.url, false, picked.name || ""),
  });

  useEffect(() => {
    if (!game || enrichingUrlRef.current === game.url) return;
    // PROTECCIÓN ESTRICTA DE CUOTA DE IA Y RED:
    // 1) Si el juego fue importado manualmente por plantilla JSON (manual_json_override), jamás re-buscar al abrir la ficha.
    // 2) Si la ficha ya se cargó una vez (extras_loaded && extras_version === 10), NO volver a ejecutar búsquedas ni gastar tokens de IA
    //    cada vez que entres aunque le falte fecha/Metacritic/HLTB (ej. juegos aún no lanzados): solo se vuelve a consultar si pulsas "Actualizar".
    if (game.manual_json_override || game.ficha_locked) return;
    // CERROJO PERMANENTE: Solo buscar automáticamente la PRIMERA vez en la historia que se crea la ficha (!game.extras_loaded).
    // Si ya se cargó una vez en el pasado, 0 llamadas automáticas al volver a entrar; todo reintento posterior es 100% manual.
    if (game.extras_loaded) return;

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

  const handleToggleFichaLock = async () => {
    if (!game) return;
    const nextLock = !game.ficha_locked;
    try {
      const updated = await toggleGameFichaLock(game, nextLock);
      qc.setQueryData(["game", picked.url], updated);
      if (nextLock) {
        setEditingTitle(false);
        setCoverPickerOpen(false);
        setRefreshMenuOpen(false);
        notifyAppEvent(
          `Ficha de «${updated.title}» bloqueada: portada, puntuaciones, horas, multimedia y trofeos protegidos.`,
          "ok",
        );
      } else {
        notifyAppEvent(`Ficha de «${updated.title}» desbloqueada: edición habilitada.`, "info");
      }
    } catch (err) {
      notifyAppEvent(apiErrorMessage(err), "err");
    }
  };

  const handleOpenTitleEditor = () => {
    if (!game || game.ficha_locked) return;
    setTitleInput(game.title || "");
    setMetaForm({
      platform: unifyPlatformDisplay(game.platform) || "",
      developer: game.developer || "",
      publisher: game.publisher || "",
      release: unifyReleaseDateDisplay(game.release) || "",
      voices_languages: unifyLanguagesDisplay(game.voices_languages, { isVoices: true }) || "",
      text_languages: unifyLanguagesDisplay(game.text_languages, { isVoices: false }) || "",
    });
    setTitleFeedback(null);
    setEditingTitle((wasOpen) => !wasOpen);
    setTimeout(() => {
      fichaEditorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 60);
  };

  const handleSaveManualTitle = async (e) => {
    e?.preventDefault();
    if (!game || !titleInput.trim() || savingTitle) return;
    setSavingTitle(true);
    setTitleFeedback(null);
    try {
      const updated = await applyCustomGameFichaFields(game, {
        title: titleInput.trim(),
        platform: metaForm.platform,
        developer: metaForm.developer,
        publisher: metaForm.publisher,
        release: metaForm.release,
        voices_languages: metaForm.voices_languages,
        text_languages: metaForm.text_languages,
      });
      qc.setQueryData(["game", picked.url], updated);
      getFavorite(picked.url)
        .then((fav) => setFavoriteRecord(fav || null))
        .catch(() => {});
      getPlaying(picked.url)
        .then((play) => setPlayingRecord(play || null))
        .catch(() => {});
      setEditingTitle(false);
      notifyAppEvent(`Datos de «${updated.title}» guardados correctamente.`, "ok");
    } catch (err) {
      setTitleFeedback(apiErrorMessage(err));
    } finally {
      setSavingTitle(false);
    }
  };

  const handleUseMetacriticTitle = async () => {
    if (!game || savingTitle) return;
    setSavingTitle(true);
    setTitleFeedback(null);
    try {
      const updated = await applyCustomGameTitle(game, "", { useMetacritic: true });
      qc.setQueryData(["game", picked.url], updated);
      setTitleInput(updated.title);
      setEditingTitle(false);
    } catch (err) {
      setTitleFeedback(apiErrorMessage(err));
    } finally {
      setSavingTitle(false);
    }
  };

  const handleResetOriginalTitle = async () => {
    if (!game || savingTitle) return;
    setSavingTitle(true);
    setTitleFeedback(null);
    try {
      const updated = await applyCustomGameTitle(game, "", { useMetacritic: false });
      qc.setQueryData(["game", picked.url], updated);
      setEditingTitle(false);
    } finally {
      setSavingTitle(false);
    }
  };

  // Favorito: independiente y ligero (añade/quita de Favoritos al instante SIN descargar las guías PDF)
  const handleToggleFavorite = async () => {
    if (!game) return;
    try {
      if (favoriteRecord) {
        await removeFavorite(game.url);
        setFavoriteRecord(null);
      } else {
        const savedFav = await saveGameAsFavorite(game);
        setFavoriteRecord(savedFav);
      }
    } catch (err) {
      setRefreshError(apiErrorMessage(err));
    }
  };

  // Jugando: independiente (descarga todas las guías PDF + guarda los trofeos en local; al quitarlo caducan los PDFs tras 7 días)
  const handleTogglePlaying = async () => {
    if (!game || pinningProgress) return;
    if (playingRecord) {
      await removePlaying(game.url);
      setPlayingRecord(null);
      return;
    }

    const totalTextSecs = allItems.filter((i) => i.kind !== "video" && i.kind !== "external_web").length;
    setPinningProgress({ done: 0, total: totalTextSecs });
    try {
      const savedPlay = await pinGameToPlaying(game, (p) => {
        setPinningProgress({ done: p.done, total: p.total, current: p.current });
      });
      setPlayingRecord(savedPlay);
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

  const handleClearSectionBookmark = async (sectionUrl) => {
    if (!sectionUrl || !picked?.url) return;
    const prevEntry = readingPositions?.[sectionUrl];
    const clearedEntry = {
      cleared: true,
      manual: false,
      page: 1,
      totalPages: Math.max(1, Number(prevEntry?.totalPages) || 1),
      ratio: 0,
      pageYRatio: null,
      lineNumber: null,
      totalPageLines: null,
      linePreview: "",
      ts: Date.now(),
    };
    setReadingPositions((prev) => ({
      ...(prev || {}),
      [sectionUrl]: clearedEntry,
    }));
    await saveGameProgress(picked.url, {
      readingPositionPatch: {
        sectionUrl,
        ...clearedEntry,
        forceOverwriteManual: true,
      },
    });
    scheduleAutoCloudSync();
    notifyAppEvent("Continuación y marca de lectura eliminadas del capítulo.", "info");
  };

  const handleClearAllSectionBookmarks = async () => {
    if (!picked?.url) return;
    const nowTs = Date.now();
    setReadingPositions((prev) => {
      const next = {};
      for (const [secUrl, old] of Object.entries(prev || {})) {
        next[secUrl] = {
          cleared: true,
          manual: false,
          page: 1,
          totalPages: Math.max(1, Number(old?.totalPages) || 1),
          ratio: 0,
          pageYRatio: null,
          lineNumber: null,
          totalPageLines: null,
          linePreview: "",
          ts: nowTs,
        };
      }
      return next;
    });
    await saveGameProgress(picked.url, { clearAllReadingPositions: true });
    scheduleAutoCloudSync();
    notifyAppEvent("Todas las marcas y continuaciones de lectura de esta guía se han eliminado.", "info");
  };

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
        nextPrePlatinum = completedTrophies.filter((id) => id !== trophy.id);
        nextCompleted = allIds.length > 0 ? Array.from(new Set([...completedTrophies, ...allIds])) : [trophy.id];
      } else {
        nextCompleted = Array.isArray(prePlatinumTrophies)
          ? prePlatinumTrophies.filter((id) => id !== trophy.id)
          : [];
        nextPrePlatinum = null;
      }
    } else {
      if (currentSet.has(trophy.id)) {
        currentSet.delete(trophy.id);
        if (platTrophy && currentSet.has(platTrophy.id)) {
          currentSet.delete(platTrophy.id);
        }
        nextPrePlatinum = null;
        nextCompleted = Array.from(currentSet);
      } else {
        const snapshotBeforeLast = Array.from(currentSet);
        currentSet.add(trophy.id);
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

  useEffect(() => {
    if (!refreshMenuOpen) return undefined;
    const onDocClick = (ev) => {
      if (refreshMenuRef.current && !refreshMenuRef.current.contains(ev.target)) {
        setRefreshMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [refreshMenuOpen]);

  const openAiCompletionSelector = (mode = "trophies") => {
    setRefreshMenuOpen(false);
    if (!game || game.ficha_locked) return;
    setAiModalState({ open: true, mode });
  };

  const handleConfirmAiModalTasks = async (selectedOpts, bypassInfo = {}) => {
    if (!game || game.ficha_locked) return;
    const bypassMap = bypassInfo?.bypassMap || {};
    const needsAi = Boolean(
      selectedOpts.metadata ||
        selectedOpts.platinumSpecs ||
        selectedOpts.missingTrophies ||
        selectedOpts.expandHowTo ||
        selectedOpts.verifyNames,
    );
    if (needsAi && !hasGeminiApiKey()) {
      setAiModalState({ open: false, mode: "trophies" });
      notifyAppEvent("Configura primero al menos una API Key de IA en Configuración.", "warn");
      onOpenSettings?.();
      return;
    }

    setAiModalState({ open: false, mode: "trophies" });

    // 1) Despachar tareas seleccionadas de Trofeos (con su mapa puntual de salto de protección JSON)
    const hasAnyTrophyTask = Boolean(
      checkTrophies &&
        (selectedOpts.platinumSpecs ||
          selectedOpts.missingTrophies ||
          selectedOpts.icons ||
          selectedOpts.expandHowTo ||
          selectedOpts.verifyNames),
    );
    if (hasAnyTrophyTask) {
      setAiTasksRequest({
        reqId: Date.now(),
        bypassMap,
        tasks: {
          platinumSpecs: Boolean(selectedOpts.platinumSpecs),
          missingTrophies: Boolean(selectedOpts.missingTrophies),
          icons: Boolean(selectedOpts.icons),
          expandHowTo: Boolean(selectedOpts.expandHowTo),
          verifyNames: Boolean(selectedOpts.verifyNames),
        },
      });
    }

    // 2) Ejecutar apartados seleccionados de la Ficha General (aplicando salto puntual solo donde el usuario lo autorizó)
    const normalSections = [];
    const bypassedSections = [];

    if (selectedOpts.metadata) {
      (bypassMap.metadata ? bypassedSections : normalSections).push("metadata");
    }
    if (selectedOpts.scores) {
      (bypassMap.scores ? bypassedSections : normalSections).push("scores");
    }
    if (selectedOpts.media) {
      (bypassMap.media ? bypassedSections : normalSections).push("screenshots", "video");
    }

    if (normalSections.length > 0 || bypassedSections.length > 0) {
      setRefreshing(true);
      setLoadingExtras(true);
      setRefreshError(null);
      try {
        let latestGame = game;
        if (normalSections.length > 0) {
          latestGame = await enrichGameExtras(
            latestGame,
            (updated) => {
              latestGame = updated;
              qc.setQueryData(["game", picked.url], updated);
            },
            { sections: normalSections, manualAi: normalSections.includes("metadata"), bypassJsonProtection: false },
          );
        }
        if (bypassedSections.length > 0) {
          await enrichGameExtras(
            latestGame,
            (updated) => {
              qc.setQueryData(["game", picked.url], updated);
            },
            { sections: bypassedSections, manualAi: bypassedSections.includes("metadata"), bypassJsonProtection: true },
          );
        }
        if (!hasAnyTrophyTask) {
          notifyAppEvent("Apartados seleccionados de la ficha actualizados.", "ok");
        }
      } catch (err) {
        setRefreshError(apiErrorMessage(err));
      } finally {
        setLoadingExtras(false);
        setRefreshing(false);
      }
    }
  };

  const runDirectSectionRefreshNow = async (sectionKey, { bypassJson = false } = {}) => {
    setSectionBusy(sectionKey);
    setRefreshError(null);
    try {
      await enrichGameExtras(
        game,
        (updated) => {
          qc.setQueryData(["game", picked.url], updated);
        },
        { sections: [sectionKey], manualAi: false, bypassJsonProtection: bypassJson },
      );
      notifyAppEvent(`Apartado actualizado correctamente (${sectionKey}).`, "ok");
    } catch (err) {
      setRefreshError(apiErrorMessage(err));
    } finally {
      setSectionBusy(null);
    }
  };

  const handleSelectiveSectionRefresh = async (sectionKey, { manualAi = false } = {}) => {
    setRefreshMenuOpen(false);
    if (!game || game.ficha_locked || refreshing || sectionBusy) return;

    if (sectionKey === "trophies_ai") {
      openAiCompletionSelector("trophies");
      return;
    }
    if (sectionKey === "metadata" && manualAi) {
      openAiCompletionSelector("metadata");
      return;
    }
    if (sectionKey === "trophies_icons") {
      setManualIconsOnlyRev((r) => r + 1);
      return;
    }

    const jp = game.json_protected_fields || {};
    const isLegacyFull = Boolean(game.manual_json_override && Object.keys(jp).length === 0);
    const sectionLabels = {
      metadata: "Ficha Técnica e Idiomas",
      screenshots: "Imágenes Gameplay",
      video: "Vídeo Gameplay de YouTube",
      scores: "Metacritic y Duración HowLongToBeat",
    };
    const allSixMetaJsonLocked =
      Boolean(
        jp.platform &&
          jp.developer &&
          jp.publisher &&
          jp.release &&
          jp.voices_languages &&
          jp.text_languages,
      ) ||
      (isLegacyFull &&
        Boolean(
          game.platform &&
            game.developer &&
            game.publisher &&
            game.release &&
            game.voices_languages &&
            game.text_languages,
        ));
    const isSectionJsonProtected =
      (sectionKey === "metadata" && allSixMetaJsonLocked) ||
      (sectionKey === "screenshots" && Boolean(jp.screenshots || game.custom_screenshots || (isLegacyFull && game.screenshots?.length))) ||
      (sectionKey === "video" && Boolean(jp.youtube_embed || (isLegacyFull && game.youtube_embed))) ||
      (sectionKey === "scores" && Boolean((jp.metacritic_score || jp.hltb) || (isLegacyFull && (game.metacritic_score != null || game.hltb))));

    if (isSectionJsonProtected) {
      setFichaBypassPrompt({
        label: `${sectionLabels[sectionKey] || sectionKey} protegido por JSON`,
        detail: `Los datos actuales de «${sectionLabels[sectionKey] || sectionKey}» proceden de un archivo JSON. Si confirmas, la app actualizará este apartado ahora de manera puntual.`,
        onConfirm: () => runDirectSectionRefreshNow(sectionKey, { bypassJson: true }),
      });
      return;
    }

    await runDirectSectionRefreshNow(sectionKey, { bypassJson: false });
  };

  const handleDownloadGameAiTemplate = () => {
    if (!game) return;
    const tpl = buildSingleGameRequestTemplate(game.title || "");
    const blob = new Blob([JSON.stringify(tpl, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const slug = (game.title || "juego")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    triggerDownload(url, `plantilla-ficha-ia-${slug || "juego"}-${APP_VERSION}.json`);
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    notifyAppEvent(`Plantilla IA con el nombre de «${game.title}» descargada.`, "ok");
  };

  const processUploadedGameJsonFile = async (file) => {
    if (!file || !game || importingFichaJsonBusy) return;
    if (game.ficha_locked) {
      notifyAppEvent("La ficha está bloqueada con el candado: desbloquéala para subir un JSON.", "err");
      return;
    }

    setImportingFichaJsonBusy(true);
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
        throw new Error(firstErr || "El JSON no contiene datos válidos para esta ficha.");
      }
      setFichaJsonModalOpen(false);
      setRefreshMenuOpen(false);
      setFichaJsonPreviewDrafts(prep.draftGames);
    } catch (err) {
      notifyAppEvent(`Error al leer JSON: ${err?.message || "Formato inválido"}`, "err");
    } finally {
      setImportingFichaJsonBusy(false);
    }
  };

  const handleUploadGameJsonInput = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) await processUploadedGameJsonFile(file);
  };

  const handleGameJsonDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setFichaJsonDropActive(false);
    const file =
      Array.from(e.dataTransfer?.files || []).find(
        (f) => f && (/\.json$/i.test(f.name) || f.type.includes("json") || f.type.startsWith("text/")),
      ) || e.dataTransfer?.files?.[0];
    if (file) await processUploadedGameJsonFile(file);
  };

  const refresh = () => {
    openAiCompletionSelector("full_refresh");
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
  const isNintendoExclusive = isNintendoExclusiveGame(game);
  const checkTrophies = !isNintendoExclusive && (shouldCheckTrophiesForGame(game) || Boolean(game.custom_trophies_query));
  const extrasBusy = loadingExtras || refreshing;
  const isFichaLocked = Boolean(game.ficha_locked);
  const jpFields = game.json_protected_fields || {};
  const isLegacyFullJson = Boolean(game.manual_json_override && Object.keys(jpFields).length === 0);
  const isMetaJsonLocked =
    (jpFields.platform &&
      jpFields.developer &&
      jpFields.publisher &&
      jpFields.release &&
      jpFields.voices_languages &&
      jpFields.text_languages) ||
    (isLegacyFullJson &&
      Boolean(
        game.platform &&
          game.developer &&
          game.publisher &&
          game.release &&
          game.voices_languages &&
          game.text_languages,
      ));
  const isVideoJsonLocked = Boolean(jpFields.youtube_embed || (isLegacyFullJson && game.youtube_embed));
  const isShotsJsonLocked = Boolean(jpFields.screenshots || (isLegacyFullJson && game.screenshots?.length));

  const coverCandidates = [game.custom_cover_art, game.cover_art, game.cover, game.banner].filter(
    (u) => u && !coverFailedUrls.has(u),
  );
  const activeCoverSrc = coverCandidates[0] || game.banner || game.cover;

  return (
    <div className="space-y-7 sm:space-y-8 w-full min-w-0" data-testid="game-detail">
      <div>
        {back}
        <div className="grid gap-6 sm:gap-7 md:grid-cols-[1.08fr_1.92fr] md:items-center min-w-0">
          {/* Portada con bordes redondeados y efecto luminoso de borde ceñido exactamente al contorno de la imagen */}
          <div className="flex items-center justify-center w-full max-w-[295px] sm:max-w-[335px] mx-auto md:max-w-none md:h-full">
            <button
              type="button"
              data-testid="cover-picker-trigger"
              onClick={() => {
                if (!isFichaLocked) setCoverPickerOpen(true);
              }}
              title={
                isFichaLocked
                  ? "Ficha bloqueada (pulsa el candado para desbloquear cambios)"
                  : "Pulsa para elegir otra portada desde SteamGridDB o URL"
              }
              className={cn(
                "group relative inline-flex max-w-full items-center justify-center focus:outline-none",
                isFichaLocked ? "cursor-default" : "cursor-pointer",
              )}
            >
              {activeCoverSrc ? (
                <div className="relative inline-flex overflow-hidden rounded-2xl p-[2.5px] bg-gradient-to-br from-cyan-400/85 via-sky-400/25 to-fuchsia-500/80 shadow-[0_0_28px_rgba(0,240,255,0.28),0_18px_44px_rgba(0,0,0,0.86)] ring-1 ring-white/15 transition-all duration-300 group-hover:scale-[1.015] group-hover:from-cyan-300 group-hover:via-cyan-400/45 group-hover:to-fuchsia-400 group-hover:shadow-[0_0_40px_rgba(0,240,255,0.48),0_22px_50px_rgba(0,0,0,0.92)]">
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
                    className="block w-auto max-w-full h-auto max-h-[420px] sm:max-h-[460px] md:max-h-[505px] rounded-[13.5px] object-contain bg-[#070a10]"
                  />
                  {/* Brillo especular sutil sobre el bisel interior */}
                  <div className="pointer-events-none absolute inset-[2.5px] rounded-[13.5px] ring-1 ring-inset ring-white/20 bg-gradient-to-tr from-transparent via-white/[0.03] to-white/[0.11]" />
                  {!isFichaLocked && (
                    <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-cyan-400/50 bg-[#070a10]/85 px-3 py-1.5 text-xs font-semibold text-cyan-300 opacity-0 backdrop-blur-md transition-opacity duration-200 group-hover:opacity-100">
                      <ImagePlus className="h-3.5 w-3.5" /> Elegir portada
                    </span>
                  )}
                </div>
              ) : (
                <div className="flex min-h-[280px] sm:min-h-[320px] w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-cyan-500/35 bg-[#0b111c]/50 p-6 text-center text-xs font-mono2 uppercase tracking-widest text-slate-400 hover:border-cyan-400 hover:text-cyan-300 transition-colors">
                  <ImagePlus className="h-6 w-6 text-cyan-400" />
                  <span>Elegir portada (SteamGridDB)</span>
                </div>
              )}
            </button>
          </div>

          <div className="flex flex-col justify-between gap-4 min-w-0 w-full">
            <div className="w-full min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2 w-full">
                <div className="flex min-w-0 items-center gap-2">
                  <p className="min-w-0 truncate text-[10px] sm:text-[11px] font-mono2 uppercase tracking-[0.22em] sm:tracking-[0.3em] text-cyan-400">
                    {game.is_catalog_only ? "Ficha · Sin guía escrita" : "Guía de videojuego"}
                  </p>
                  {!isFichaLocked && (
                    <button
                      type="button"
                      data-testid="edit-game-title-trigger"
                      onClick={handleOpenTitleEditor}
                      title="Editar manualmente nombre, plataforma, desarrollador, distribuidor, lanzamiento e idiomas"
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors"
                    >
                      <Edit3 className="h-2.5 w-2.5" />
                      <span>Editar datos</span>
                    </button>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                  {/* Botón JUGANDO: solo icono en reposo; en PC se expande suavemente con el texto al pasar el ratón por encima */}
                  <button
                    type="button"
                    data-testid="playing-toggle-button"
                    onClick={handleTogglePlaying}
                    disabled={!!pinningProgress}
                    aria-label={playingRecord ? "Quitar de Jugando" : "Marcar como Jugando"}
                    title={
                      playingRecord
                        ? "En Jugando: guías PDF y trofeos guardados en local (clic para quitar)"
                        : "Añadir a Jugando: descarga las guías PDF y guarda los trofeos en local"
                    }
                    className={cn(
                      "group/play flex items-center justify-center rounded-full border p-2.5 sm:hover:px-4 sm:hover:py-2 text-sm font-semibold transition-all duration-300 ease-out disabled:opacity-75",
                      pinningProgress && "sm:px-4 sm:py-2",
                      playingRecord
                        ? "border-emerald-400/65 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                        : "border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15",
                    )}
                  >
                    {pinningProgress ? (
                      <>
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-300" />
                        <span className="hidden sm:inline ml-2 text-xs whitespace-nowrap">
                          Descargando ({pinningProgress.done}/{pinningProgress.total})…
                        </span>
                      </>
                    ) : (
                      <>
                        <Gamepad2 className={cn("h-4 w-4 shrink-0", playingRecord ? "text-emerald-300" : "")} />
                        <span className="hidden sm:inline-block max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-300 ease-out sm:group-hover/play:ml-2 sm:group-hover/play:max-w-[96px] sm:group-hover/play:opacity-100">
                          Jugando
                        </span>
                      </>
                    )}
                  </button>

                  {/* Botón FAVORITO: solo icono en reposo; en PC se expande suavemente con el texto al pasar el ratón por encima */}
                  <button
                    type="button"
                    data-testid="favorite-toggle-button"
                    onClick={handleToggleFavorite}
                    aria-label={favoriteRecord ? "Quitar de favoritos" : "Guardar favorito"}
                    title={
                      favoriteRecord
                        ? "En Favoritos (clic para quitar)"
                        : "Añadir a Favoritos (sin descargar guías PDF)"
                    }
                    className={cn(
                      "group/fav flex items-center justify-center rounded-full border p-2.5 sm:hover:px-4 sm:hover:py-2 text-sm font-semibold transition-all duration-300 ease-out",
                      favoriteRecord
                        ? "border-pink-400/60 bg-pink-500/20 text-pink-200 hover:bg-pink-500/30"
                        : "border-pink-500/40 text-pink-300 hover:bg-pink-500/15",
                    )}
                  >
                    <Heart className={cn("h-4 w-4 shrink-0", favoriteRecord ? "fill-pink-400 text-pink-400" : "")} />
                    <span className="hidden sm:inline-block max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-300 ease-out sm:group-hover/fav:ml-2 sm:group-hover/fav:max-w-[96px] sm:group-hover/fav:opacity-100">
                      Favorito
                    </span>
                  </button>

                  {/* Botón CANDADO DE BLOQUEO INTEGRAL DE LA FICHA: solo icono en reposo; en PC se expande suavemente con el texto al pasar el ratón */}
                  <button
                    type="button"
                    data-testid="ficha-lock-toggle-button"
                    onClick={handleToggleFichaLock}
                    aria-label={isFichaLocked ? "Desbloquear ficha del juego" : "Bloquear ficha del juego"}
                    title={
                      isFichaLocked
                        ? "Ficha bloqueada: portada, puntuaciones, horas, vídeo, imágenes y trofeos protegidos (clic para desbloquear)"
                        : "Bloquear ficha para impedir cambios en portada, puntuaciones, horas, vídeo, imágenes y trofeos"
                    }
                    className={cn(
                      "group/lock flex items-center justify-center rounded-full border p-2.5 sm:hover:px-4 sm:hover:py-2 text-sm font-semibold transition-all duration-300 ease-out",
                      isFichaLocked
                        ? "border-amber-400/70 bg-amber-500/20 text-amber-200 shadow-[0_0_16px_rgba(251,191,36,0.22)] hover:bg-amber-500/30"
                        : "border-cyan-500/35 text-slate-300 hover:border-amber-400/55 hover:text-amber-200 hover:bg-amber-500/10",
                    )}
                  >
                    {isFichaLocked ? (
                      <Lock className="h-4 w-4 shrink-0 text-amber-300" />
                    ) : (
                      <LockOpen className="h-4 w-4 shrink-0 text-slate-300" />
                    )}
                    <span className="hidden sm:inline-block max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-300 ease-out sm:group-hover/lock:ml-2 sm:group-hover/lock:max-w-[110px] sm:group-hover/lock:opacity-100">
                      {isFichaLocked ? "Bloqueada" : "Bloquear"}
                    </span>
                  </button>

                  {!isFichaLocked && (
                  <div className="relative" ref={refreshMenuRef}>
                    <button
                      type="button"
                      onClick={() => setRefreshMenuOpen((o) => !o)}
                      disabled={refreshing || Boolean(sectionBusy)}
                      data-testid="refresh-button"
                      aria-label="Menú de actualización manual por apartados"
                      title="Elegir qué apartado buscar o actualizar manualmente"
                      className="flex items-center justify-center gap-1.5 rounded-full border border-cyan-500/40 p-2.5 sm:px-3.5 sm:py-2 text-sm text-cyan-300 hover:bg-cyan-500/15 transition-colors disabled:opacity-60"
                    >
                      <RefreshCw className={refreshing || sectionBusy ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
                      <span className="hidden lg:inline">Actualizar</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-80" />
                    </button>

                    {refreshMenuOpen && (
                      <div
                        data-testid="selective-refresh-menu"
                        className="absolute right-0 z-40 mt-2 w-64 rounded-2xl border border-cyan-400/35 bg-[#070b14]/98 p-1.5 shadow-[0_18px_45px_rgba(0,0,0,0.9)] backdrop-blur-xl space-y-0.5 text-xs"
                      >
                        <p className="px-2.5 py-1.5 text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                          Reintento manual por apartado
                        </p>
                        <button
                          type="button"
                          data-testid="refresh-menu-metadata-0ai-btn"
                          onClick={() => handleSelectiveSectionRefresh("metadata", { manualAi: false })}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-cyan-500/15 hover:text-cyan-200 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <Languages className="h-3.5 w-3.5 text-cyan-400" />
                            Solo Ficha Técnica e Idiomas
                          </span>
                          <span className="text-[10px] font-mono2 text-emerald-400">0 IA</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectiveSectionRefresh("screenshots")}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-cyan-500/15 hover:text-cyan-200 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <ImageIcon className="h-3.5 w-3.5 text-cyan-400" />
                            Solo Imágenes Gameplay
                          </span>
                          <span className="text-[10px] font-mono2 text-emerald-400">0 IA</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectiveSectionRefresh("video")}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-cyan-500/15 hover:text-cyan-200 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <SquarePlay className="h-3.5 w-3.5 text-cyan-400" />
                            Solo Vídeo YouTube
                          </span>
                          <span className="text-[10px] font-mono2 text-emerald-400">0 IA</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectiveSectionRefresh("scores")}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-cyan-500/15 hover:text-cyan-200 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <RotateCcw className="h-3.5 w-3.5 text-cyan-400" />
                            Metacritic y Duración HLTB
                          </span>
                          <span className="text-[10px] font-mono2 text-emerald-400">0 IA</span>
                        </button>
                        {checkTrophies && (
                          <button
                            type="button"
                            onClick={() => handleSelectiveSectionRefresh("trophies_icons")}
                            className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-slate-200 hover:bg-cyan-500/15 hover:text-cyan-200 transition-colors"
                          >
                            <span className="flex items-center gap-2">
                              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                              Solo Iconos de Trofeos
                            </span>
                            <span className="text-[10px] font-mono2 text-emerald-400">0 IA</span>
                          </button>
                        )}

                        <div className="my-1 border-t border-cyan-500/15" />

                        <button
                          type="button"
                          onClick={() => handleSelectiveSectionRefresh("metadata", { manualAi: true })}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-fuchsia-200 hover:bg-fuchsia-500/15 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <GeminiStarGlyph className="h-3.5 w-3.5" />
                            Completar Ficha con IA…
                          </span>
                        </button>

                        {checkTrophies && (
                          <button
                            type="button"
                            onClick={() => handleSelectiveSectionRefresh("trophies_ai", { manualAi: true })}
                            className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-fuchsia-200 hover:bg-fuchsia-500/15 transition-colors"
                          >
                            <span className="flex items-center gap-2">
                              <GeminiStarGlyph className="h-3.5 w-3.5" />
                              Completar Trofeos con IA…
                            </span>
                          </button>
                        )}

                        <div className="my-1 border-t border-cyan-500/15" />

                        <button
                          type="button"
                          data-testid="refresh-menu-upload-json-btn"
                          onClick={() => {
                            setRefreshMenuOpen(false);
                            setFichaJsonModalOpen(true);
                          }}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-amber-200 hover:bg-amber-500/15 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                            <span>Plantilla IA y Subir JSON…</span>
                          </span>
                          <span className="text-[10px] font-mono2 text-emerald-400">0 IA</span>
                        </button>

                        <div className="my-1 border-t border-cyan-500/15" />

                        <button
                          type="button"
                          onClick={refresh}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left font-bold text-cyan-300 hover:bg-cyan-500/15 transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <RefreshCw className="h-3.5 w-3.5" />
                            Seleccionar qué completar / actualizar…
                          </span>
                          <GeminiStarGlyph className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                  )}
                </div>
              </div>

              <h1
                data-testid="game-title"
                className="w-full text-left font-heading text-3xl sm:text-5xl font-black uppercase tracking-tight text-white text-glow-cyan leading-[1.02] break-words"
              >
                {game.title}
              </h1>

              {/* Panel desplegable unificado para editar Nombre + Plataforma, Desarrollador, Distribuidor, Lanzamiento, Voces y Texto */}
              {editingTitle && (
                <form
                  ref={fichaEditorRef}
                  onSubmit={handleSaveManualTitle}
                  className="panel mt-2 p-3.5 sm:p-4 space-y-3 border-cyan-400/35"
                  data-testid="edit-game-title-form"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-cyan-300 flex items-center gap-1.5">
                      <Edit3 className="h-3.5 w-3.5" />
                      Edición manual de la ficha
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={savingTitle}
                        onClick={handleUseMetacriticTitle}
                        data-testid="use-metacritic-title-button"
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 transition-colors"
                      >
                        {savingTitle ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                        Usar nombre Metacritic{game.metacritic_title ? ` (${game.metacritic_title})` : ""}
                      </button>
                      {game.custom_title && (
                        <button
                          type="button"
                          disabled={savingTitle}
                          onClick={handleResetOriginalTitle}
                          title="Restaurar título original"
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/15"
                        >
                          <RotateCcw className="h-3 w-3" /> Título original
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEditingTitle(false)}
                        className="rounded-lg border border-slate-700 p-1 text-slate-400 hover:text-white"
                        aria-label="Cerrar edición de ficha"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                      Nombre del juego
                    </label>
                    <input
                      type="text"
                      data-testid="manual-game-title-input"
                      value={titleInput}
                      onChange={(e) => setTitleInput(e.target.value)}
                      placeholder="Nombre del juego…"
                      className="w-full rounded-xl border border-cyan-500/30 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                    />
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                        Plataforma
                      </label>
                      <input
                        type="text"
                        data-testid="manual-game-platform-input"
                        value={metaForm.platform}
                        onChange={(e) => setMetaForm((f) => ({ ...f, platform: e.target.value }))}
                        placeholder="Ej. PlayStation 5, Nintendo Switch 2, PC"
                        className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                        Lanzamiento (Día Mes Año)
                      </label>
                      <input
                        type="text"
                        data-testid="manual-game-release-input"
                        value={metaForm.release}
                        onChange={(e) => setMetaForm((f) => ({ ...f, release: e.target.value }))}
                        placeholder="Ej. 20 Noviembre 2025"
                        className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                        Desarrollador
                      </label>
                      <input
                        type="text"
                        data-testid="manual-game-developer-input"
                        value={metaForm.developer}
                        onChange={(e) => setMetaForm((f) => ({ ...f, developer: e.target.value }))}
                        placeholder="Estudio desarrollador…"
                        className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                        Distribuidor
                      </label>
                      <input
                        type="text"
                        data-testid="manual-game-publisher-input"
                        value={metaForm.publisher}
                        onChange={(e) => setMetaForm((f) => ({ ...f, publisher: e.target.value }))}
                        placeholder="Editora / Distribuidora…"
                        className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                        Voces (idiomas)
                      </label>
                      <input
                        type="text"
                        data-testid="manual-game-voices-input"
                        value={metaForm.voices_languages}
                        onChange={(e) => setMetaForm((f) => ({ ...f, voices_languages: e.target.value }))}
                        placeholder="Ej. Español (España), Inglés  o  Sin voces"
                        className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[10px] font-mono2 uppercase tracking-wider text-slate-400">
                        Texto (idiomas)
                      </label>
                      <input
                        type="text"
                        data-testid="manual-game-text-input"
                        value={metaForm.text_languages}
                        onChange={(e) => setMetaForm((f) => ({ ...f, text_languages: e.target.value }))}
                        placeholder="Ej. Español (España), Inglés, Francés…"
                        className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setEditingTitle(false)}
                      className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      data-testid="save-manual-ficha-fields-btn"
                      disabled={!titleInput.trim() || savingTitle}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                    >
                      {savingTitle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Guardar cambios
                    </button>
                  </div>

                  {titleFeedback && <p className="text-xs text-amber-300">{titleFeedback}</p>}
                </form>
              )}
            </div>

            {pinningProgress && (
              <div className="inline-flex items-center gap-2 text-xs text-emerald-300 sm:hidden">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>
                  Guardando guías y trofeos en Jugando ({pinningProgress.done}/{pinningProgress.total})…
                </span>
              </div>
            )}

            {playingRecord?.offline_ready && (hasAnyTextSection || playingRecord.trophies_cached) && (
              <div className="inline-flex items-start sm:items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="mt-0.5 sm:mt-0 h-3.5 w-3.5 shrink-0" />
                <span>
                  En Jugando: {hasAnyTextSection ? `${playingRecord.cached_pdfs} guías PDF` : "ficha"}
                  {playingRecord.trophies_cached ? " y trofeos" : ""} almacenados en local para acceso instantáneo.
                </span>
              </div>
            )}

            {refreshError && <p className="text-xs text-rose-400">{refreshError}</p>}

            <div className="space-y-4 min-w-0">
              <InfoPanel
                game={game}
                loading={extrasBusy}
                refreshingMetadata={sectionBusy === "metadata"}
                onOpenManualEdit={!isFichaLocked ? handleOpenTitleEditor : null}
                onManualCompleteAi={
                  !isFichaLocked
                    ? () => openAiCompletionSelector("metadata")
                    : null
                }
              />
              <MetacriticBadge
                score={game.metacritic_score}
                link={game.metacritic_link}
                loading={extrasBusy}
                customQuery={game.custom_metacritic_query || null}
                onApplyCustom={isFichaLocked ? null : handleApplyCustomMetacritic}
              />
            </div>
          </div>
        </div>
      </div>

      <HltbDeck
        hltb={game.hltb}
        hltbId={game.hltb_id || game.hltb?.hltbId || null}
        gameTitle={game.title}
        loading={extrasBusy}
        customQuery={game.custom_hltb_query || null}
        onApplyCustom={isFichaLocked ? null : handleApplyCustomHltb}
      />

      <div className="grid gap-6 lg:grid-cols-[1.35fr_1.05fr] min-w-0">
        <section className="min-w-0">
          <h3 className="mb-3 flex items-center justify-between gap-2 text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">
            <span className="flex items-center gap-2">
              <SquarePlay className="h-3.5 w-3.5 shrink-0" /> Gameplay en español
            </span>
            {!isFichaLocked && (
              <button
                type="button"
                disabled={extrasBusy || sectionBusy === "video"}
                onClick={() => handleSelectiveSectionRefresh("video")}
                data-testid="manual-refresh-video-button"
                title="Buscar o recargar manualmente solo el vídeo gameplay (0 tokens IA)"
                className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-sans font-semibold normal-case tracking-normal text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 transition-colors"
              >
                <RotateCcw className={cn("h-2.5 w-2.5", sectionBusy === "video" ? "animate-spin" : "")} />
                <span>{game.youtube_embed ? "Recargar" : "Buscar vídeo"}</span>
              </button>
            )}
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
        <Gallery
          images={game.screenshots}
          title={game.title}
          loading={extrasBusy}
          refreshingSection={sectionBusy === "screenshots"}
          onManualRefresh={isFichaLocked ? null : () => handleSelectiveSectionRefresh("screenshots")}
          onUpdateScreenshots={
            isFichaLocked
              ? null
              : async (nextShots) => {
                  const updated = await applyCustomScreenshots(game, nextShots);
                  qc.setQueryData(["game", picked.url], updated);
                  return updated;
                }
          }
          onFetchCandidateScreenshots={
            isFichaLocked ? null : () => fetchGameplayScreenshotCandidates(game, 18)
          }
        />
      </div>

      {checkTrophies && (
        <TrophiesSection
          game={game}
          fichaLocked={isFichaLocked}
          onGameFichaUpdated={(updatedG) => {
            qc.setQueryData(["game", picked.url], updatedG);
            getGameProgress(picked.url)
              .then((prog) => {
                setCompletedTrophies(prog.completedTrophies || []);
                setPrePlatinumTrophies(Array.isArray(prog.prePlatinumTrophies) ? prog.prePlatinumTrophies : null);
              })
              .catch(() => {});
          }}
          onTrophiesStateChange={setTrophiesSnapshot}
          onOpenAiCompletionModal={(m) => openAiCompletionSelector(m || "trophies")}
          aiTasksRequest={aiTasksRequest}
          explicitPsConsole={explicitPsConsole}
          fullRefreshRev={fullRefreshRev}
          manualTrophiesAiRev={manualTrophiesAiRev}
          manualIconsOnlyRev={manualIconsOnlyRev}
          fichaJsonRev={fichaJsonRev}
          completedTrophies={completedTrophies}
          onToggleTrophyItem={handleToggleTrophyItem}
          onOpenSettings={onOpenSettings}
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
                    ? (isNintendoExclusive ? "Este título exclusivo de Nintendo no figura todavía con guía escrita en Eliteguías, pero puedes consultar aquí su carátula, datos técnicos e idiomas, Metacritic, duración HowLongToBeat y 9 imágenes gameplay." : "Este título no figura todavía con guía escrita en Eliteguías, pero puedes consultar aquí su carátula, datos técnicos, Metacritic, duración HowLongToBeat, 9 imágenes gameplay y trofeos PlayStation.")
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
          readingPositions={readingPositions}
          onClearBookmark={handleClearSectionBookmark}
          onClearAllBookmarks={handleClearAllSectionBookmarks}
          onToggleCompleted={handleToggleSectionCompleted}
          onView={setViewing}
          onPlayVideo={setViewingVideo}
        />
      )}

      {viewing && (
        <Suspense fallback={null}>
          <PdfViewer
            item={viewing}
            gameTitle={game.title}
            gameUrl={game.url}
            initialBookmark={readingPositions?.[viewing.url] || null}
            onReadingPositionSaved={(secUrl, pos) => {
              setReadingPositions((prev) => ({
                ...(prev || {}),
                [secUrl]: {
                  ...pos,
                  ts: pos.ts || Date.now(),
                },
              }));
            }}
            onClose={() => setViewing(null)}
          />
        </Suspense>
      )}

      <JsonBypassConfirmDialog
        open={!isFichaLocked && Boolean(fichaBypassPrompt)}
        titleLabel={fichaBypassPrompt?.label || "Apartado protegido por JSON"}
        detailText={fichaBypassPrompt?.detail || ""}
        onCancel={() => setFichaBypassPrompt(null)}
        onConfirmBypass={() => {
          const cb = fichaBypassPrompt?.onConfirm;
          setFichaBypassPrompt(null);
          cb?.();
        }}
      />

      <AiCompletionModal
        open={!isFichaLocked && aiModalState.open}
        mode={aiModalState.mode}
        showTrophiesOptions={checkTrophies}
        game={game}
        trophiesData={trophiesSnapshot}
        busy={refreshing || Boolean(sectionBusy)}
        onClose={() => setAiModalState((s) => ({ ...s, open: false }))}
        onConfirmRun={handleConfirmAiModalTasks}
      />

      <input
        ref={fichaJsonInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleUploadGameJsonInput}
        className="hidden"
      />

      <Dialog open={!isFichaLocked && fichaJsonModalOpen} onOpenChange={setFichaJsonModalOpen}>
        <DialogContent
          data-testid="ficha-ai-json-upload-modal"
          className="max-w-lg border-cyan-400/35 bg-[#070b14] p-5 sm:p-6 space-y-4"
        >
          <DialogTitle className="flex items-center gap-2 font-heading text-lg font-black uppercase tracking-tight text-white">
            <FileJson className="h-5 w-5 text-amber-300" />
            Plantilla IA y Subir JSON del Juego
          </DialogTitle>

          <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.06] p-3.5 space-y-2.5">
              <p className="font-bold text-amber-200">Paso 1: Descargar plantilla individual para cualquier IA</p>
              <p className="text-slate-300">
                Incluye todas las instrucciones y estructura oficial (datos técnicos, carátula, Metacritic, HLTB, vídeo
                YouTube, capturas gameplay y trofeos con DLCs) pre-rellenada con <strong>{game.title}</strong>.
              </p>
              <button
                type="button"
                data-testid="download-ficha-ai-template-btn"
                onClick={handleDownloadGameAiTemplate}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-500/20 px-3.5 py-2 text-xs font-bold text-amber-100 hover:bg-amber-500/30 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Descargar plantilla del juego para IA (.json)
              </button>
            </div>

            <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/[0.06] p-3.5 space-y-2.5">
              <p className="font-bold text-cyan-200">Paso 2: Subir o arrastrar el JSON que te devuelve la IA</p>
              <p className="text-slate-300">
                Pincha o arrastra aquí el archivo <code>.json</code> con los datos del juego (o de trofeos/iconos). Se
                abrirá la vista previa para que elijas exactamente qué campos aplicar en <strong>{game.title}</strong>.
              </p>
              <button
                type="button"
                data-testid="upload-ficha-ai-json-btn"
                disabled={importingFichaJsonBusy}
                onClick={() => fichaJsonInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!importingFichaJsonBusy) setFichaJsonDropActive(true);
                }}
                onDragLeave={() => setFichaJsonDropActive(false)}
                onDrop={handleGameJsonDrop}
                className={cn(
                  "w-full flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-5 text-center transition-all disabled:opacity-50 cursor-pointer",
                  fichaJsonDropActive
                    ? "border-cyan-300 bg-cyan-500/25 ring-2 ring-cyan-400 text-white scale-[1.01]"
                    : "border-cyan-400/45 bg-[#05080f]/80 text-cyan-200 hover:border-cyan-300 hover:bg-cyan-500/15",
                )}
              >
                {importingFichaJsonBusy ? (
                  <Loader2 className="h-5 w-5 animate-spin text-cyan-300" />
                ) : (
                  <Upload className="h-5 w-5 text-cyan-400" />
                )}
                <span className="text-xs font-black uppercase tracking-wider">
                  {importingFichaJsonBusy
                    ? "Analizando archivo JSON…"
                    : fichaJsonDropActive
                      ? "Suelta aquí el archivo .JSON"
                      : "Pincha aquí o arrastra el archivo .JSON"}
                </span>
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <JsonImportPreviewModal
        open={!isFichaLocked && Boolean(fichaJsonPreviewDrafts?.length)}
        initialDraftGames={fichaJsonPreviewDrafts || []}
        onClose={() => setFichaJsonPreviewDrafts(null)}
        onCommitted={async (res) => {
          setFichaJsonPreviewDrafts(null);
          if (res.lastUpdatedGame) {
            qc.setQueryData(["game", picked.url], res.lastUpdatedGame);
          } else {
            qc.invalidateQueries({ queryKey: ["game", picked.url] });
          }
          if (res.lastUpdatedTrophies) {
            setTrophiesSnapshot(res.lastUpdatedTrophies);
          }
          setFichaJsonRev((r) => r + 1);
          getGameProgress(picked.url)
            .then((prog) => {
              setCompletedTrophies(prog.completedTrophies || []);
              setPrePlatinumTrophies(Array.isArray(prog.prePlatinumTrophies) ? prog.prePlatinumTrophies : null);
            })
            .catch(() => {});
          getFavorite(picked.url)
            .then((fav) => setFavoriteRecord(fav || null))
            .catch(() => {});
          getPlaying(picked.url)
            .then((play) => setPlayingRecord(play || null))
            .catch(() => {});
          if (res.ok) {
            notifyAppEvent(`Datos del JSON aplicados correctamente en «${game.title}».`, "ok");
          }
        }}
      />

      <CoverPickerModal
        open={!isFichaLocked && coverPickerOpen}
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
