import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, Cloud, Download, Gamepad2, Loader2, Settings, X, Zap } from "lucide-react";
import SearchBar from "./components/SearchBar";
import GameDetail from "./components/GameDetail";
import StorageModal from "./components/StorageModal";
import PersonalLibrary from "./components/PersonalLibrary";
import { purgeExpiredPlayingCaches } from "./lib/api";
import { APP_VERSION, notifyAppEvent, onAppToastEvent } from "./lib/appLogger";
import {
  getCloudSyncStatus,
  initAutomaticCloudSyncLifecycle,
  onCloudSyncStateChange,
  runEncryptedCloudSync,
} from "./lib/cloudSync";
import { cn } from "./lib/utils";

const ACTIVE_GAME_SESSION_KEY = "guias_active_game_session_v1";

function readSessionSelectedGame() {
  try {
    if (typeof window !== "undefined" && window.history.state?.guiasView === "game" && window.history.state?.game?.url) {
      return window.history.state.game;
    }
    const raw = sessionStorage.getItem(ACTIVE_GAME_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.url ? parsed : null;
  } catch {
    return null;
  }
}

function writeSessionSelectedGame(game) {
  try {
    if (game?.url) {
      sessionStorage.setItem(
        ACTIVE_GAME_SESSION_KEY,
        JSON.stringify({ url: game.url, name: game.name || game.title || "", slug: game.slug || "" }),
      );
    } else {
      sessionStorage.removeItem(ACTIVE_GAME_SESSION_KEY);
    }
  } catch {
    // ignore
  }
}

export default function App() {
  const [selected, setSelected] = useState(() => readSessionSelectedGame());
  const [storageOpen, setStorageOpen] = useState(false);
  const [focusSyncSection, setFocusSyncSection] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [libraryRev, setLibraryRev] = useState(0);
  const [syncStatus, setSyncStatus] = useState(() => getCloudSyncStatus());

  const [toast, setToast] = useState(null);
  const [toastFading, setToastFading] = useState(false);
  const fadeTimerRef = useRef(null);
  const closeTimerRef = useRef(null);

  const [showScrollTop, setShowScrollTop] = useState(false);

  const selectedRef = useRef(selected);
  const storageOpenRef = useRef(storageOpen);
  useEffect(() => {
    selectedRef.current = selected;
    writeSessionSelectedGame(selected);
  }, [selected]);
  useEffect(() => {
    storageOpenRef.current = storageOpen;
  }, [storageOpen]);

  const dismissToastNow = () => {
    clearTimeout(fadeTimerRef.current);
    clearTimeout(closeTimerRef.current);
    setToastFading(false);
    setToast(null);
  };

  useEffect(() => {
    const unsubToast = onAppToastEvent((entry) => {
      clearTimeout(fadeTimerRef.current);
      clearTimeout(closeTimerRef.current);
      setToastFading(false);
      setToast(entry);
      fadeTimerRef.current = setTimeout(() => {
        setToastFading(true);
      }, 7800);
      closeTimerRef.current = setTimeout(() => {
        setToastFading(false);
        setToast(null);
      }, 10000);
    });

    return () => {
      unsubToast();
      clearTimeout(fadeTimerRef.current);
      clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onScroll = () => {
      setShowScrollTop(window.scrollY > 360);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    purgeExpiredPlayingCaches().catch(() => {});
    initAutomaticCloudSyncLifecycle(() => setLibraryRev((r) => r + 1));
    const unsub = onCloudSyncStateChange((st) => setSyncStatus(st));
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!window.history.state || !window.history.state.guiasView) {
      if (selectedRef.current) {
        window.history.replaceState({ guiasView: "game", game: selectedRef.current }, "");
      } else {
        window.history.replaceState({ guiasView: "home" }, "");
      }
    }

    const onPopState = (event) => {
      const st = event.state;
      if (storageOpenRef.current) {
        setStorageOpen(false);
        setFocusSyncSection(false);
        if (selectedRef.current && (!st || st.guiasView !== "game")) {
          window.history.pushState({ guiasView: "game", game: selectedRef.current }, "");
        }
        return;
      }

      if (st?.guiasView === "game" && st.game) {
        setSelected(st.game);
        window.scrollTo({ top: 0 });
      } else {
        setSelected(null);
        setLibraryRev((r) => r + 1);
        window.scrollTo({ top: 0 });
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const handler = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const installPwa = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  const goHome = () => {
    if (window.history.state?.guiasView === "game") {
      window.history.back();
      return;
    }
    setSelected(null);
    setLibraryRev((r) => r + 1);
    window.scrollTo({ top: 0 });
  };

  const openGame = (game) => {
    setSelected(game);
    if (window.history.state?.guiasView === "game") {
      window.history.replaceState({ guiasView: "game", game }, "");
    } else {
      window.history.pushState({ guiasView: "game", game }, "");
    }
    window.scrollTo({ top: 0 });
  };

  const openSettings = (scrollToSync = false) => {
    setFocusSyncSection(scrollToSync);
    setStorageOpen(true);
  };

  const handleHeaderQuickSync = async () => {
    if (syncStatus.syncing) return;
    if (!syncStatus.ready) {
      openSettings(true);
      notifyAppEvent(
        "Configura tu Worker, SYNC_SECRET y Contraseña Maestra en el apartado 3 para sincronizar PC ↔ Móvil.",
        "info",
      );
      return;
    }

    try {
      const msg = await runEncryptedCloudSync("merge");
      setLibraryRev((r) => r + 1);
      notifyAppEvent(msg, "ok");
    } catch (err) {
      if (err?.needsSetup) {
        openSettings(true);
      }
      notifyAppEvent(err?.message || "Error al sincronizar con Cloudflare KV.", "err");
    }
  };

  const scrollToTopSmooth = () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip grid-overlay">
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            data-testid="top-event-toast"
            initial={{ opacity: 0, y: -22, scale: 0.97 }}
            animate={{ opacity: toastFading ? 0.05 : 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.97 }}
            transition={{ duration: toastFading ? 2.1 : 0.24, ease: "easeOut" }}
            onMouseEnter={() => {
              if (toastFading) setToastFading(false);
            }}
            className={cn(
              "fixed top-3.5 left-1/2 -translate-x-1/2 z-[120] w-[calc(100%-1.5rem)] max-w-xl overflow-hidden rounded-2xl border px-4 py-3 text-xs sm:text-sm shadow-[0_12px_36px_rgba(0,0,0,0.75)] backdrop-blur-xl",
              toast.tone === "err"
                ? "border-rose-500/55 bg-[#19090e]/95 text-rose-100 shadow-[0_0_24px_rgba(244,63,94,0.25)]"
                : toast.tone === "warn"
                  ? "border-amber-400/55 bg-[#191206]/95 text-amber-100 shadow-[0_0_24px_rgba(251,191,36,0.22)]"
                  : toast.tone === "info"
                    ? "border-indigo-400/55 bg-[#0b1022]/95 text-indigo-100 shadow-[0_0_24px_rgba(99,102,241,0.25)]"
                    : "border-cyan-400/55 bg-[#06121c]/95 text-cyan-100 shadow-[0_0_26px_rgba(0,240,255,0.25)]",
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1 leading-relaxed break-words">
                <span className="mr-2 font-mono2 text-[10px] uppercase tracking-wider opacity-70">
                  [{toast.time}]
                </span>
                <span>{toast.text}</span>
              </div>
              <button
                type="button"
                onClick={dismissToastNow}
                data-testid="close-top-toast-button"
                className="shrink-0 rounded-lg p-1 text-slate-300 hover:bg-white/10 hover:text-white transition-colors"
                aria-label="Cerrar aviso"
                title="Cerrar aviso"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <motion.div
              initial={{ width: "100%" }}
              animate={{ width: "0%" }}
              transition={{ duration: 10, ease: "linear" }}
              className={cn(
                "absolute bottom-0 left-0 h-[2px]",
                toast.tone === "err"
                  ? "bg-rose-400"
                  : toast.tone === "warn"
                    ? "bg-amber-400"
                    : toast.tone === "info"
                      ? "bg-indigo-400"
                      : "bg-cyan-400",
              )}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <header className="sticky top-0 z-40 border-b border-cyan-500/15 bg-[#070a10]/85 backdrop-blur-xl">
        <div className="mx-auto max-w-6xl px-3.5 sm:px-5 py-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={goHome}
            data-testid="logo-home"
            aria-label="Guías Downloader"
            className="flex items-center gap-2 min-w-0"
          >
            <span className="flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 glow-cyan">
              <Gamepad2 className="h-4 w-4 sm:h-5 sm:w-5" />
            </span>
            <span className="truncate font-heading text-base sm:text-lg font-black uppercase tracking-tight text-white">
              Guías <span className="text-cyan-400">Downloader</span>
            </span>
            <span
              data-testid="app-version-badge"
              className="shrink-0 rounded-md border border-cyan-400/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono2 text-[10px] font-bold tracking-wider text-cyan-300"
            >
              {APP_VERSION}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {installPrompt && (
              <button
                type="button"
                onClick={installPwa}
                data-testid="pwa-install-button"
                aria-label="Instalar App"
                className="flex items-center gap-1.5 rounded-full bg-cyan-500/15 border border-cyan-400/40 p-2 sm:px-3 sm:py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Instalar App</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleHeaderQuickSync}
              disabled={syncStatus.syncing}
              data-testid="header-sync-button"
              aria-label="Sincronizar"
              title={
                syncStatus.ready
                  ? `Sincronizar ahora (${syncStatus.badgeText})`
                  : "Configurar Sincronización"
              }
              className={cn(
                "relative flex items-center justify-center gap-1.5 rounded-full border p-2 sm:px-3 sm:py-1.5 text-xs font-semibold transition-colors disabled:opacity-70",
                syncStatus.ready
                  ? "border-indigo-400/50 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
                  : "border-cyan-500/25 text-slate-300 hover:border-indigo-400/50 hover:text-indigo-200",
              )}
            >
              {syncStatus.syncing ? (
                <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin text-indigo-300" />
              ) : (
                <Cloud className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-sky-400" />
              )}
              <span className="hidden sm:inline">{syncStatus.syncing ? "Sincronizando…" : "Sincronizar"}</span>
              {syncStatus.configured && !syncStatus.syncing && (
                <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => openSettings(false)}
              data-testid="local-storage-button"
              aria-label="Configuración"
              title="Configuración y Memoria IndexedDB"
              className="flex items-center justify-center gap-1.5 rounded-full border border-cyan-500/25 p-2 sm:px-3 sm:py-1.5 text-xs text-slate-300 hover:border-cyan-400/60 hover:text-cyan-300 transition-colors"
            >
              <Settings className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-cyan-400" />
              <span className="hidden md:inline">Configuración</span>
            </button>

            <span className="hidden lg:flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-500/70">
              <Zap className="h-3 w-3" /> PDF Engine
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-3.5 sm:px-5 py-6 sm:py-8">
        <AnimatePresence mode="wait">
          {selected ? (
            <motion.div
              key={selected.url}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.25 }}
              className="w-full min-w-0"
            >
              <GameDetail
                game={selected}
                syncRev={libraryRev}
                onBack={goHome}
                onOpenSettings={() => openSettings(false)}
              />
            </motion.div>
          ) : (
            <motion.section
              key="home"
              className="py-8 sm:py-20 text-center w-full min-w-0"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.3 }}
            >
              <p
                data-testid="home-eyebrow"
                className="text-[11px] font-mono2 uppercase tracking-[0.3em] sm:tracking-[0.4em] text-cyan-400 mb-4"
              >
                Guías de videojuegos
              </p>
              <h1 className="font-heading text-3xl sm:text-6xl font-black uppercase tracking-tight text-white text-glow-cyan leading-[0.98]">
                Encuentra tu guía.
                <span className="block text-cyan-400">Descárgala en PDF.</span>
              </h1>
              <p className="mt-4 sm:mt-5 text-sm sm:text-base text-slate-400 max-w-xl mx-auto px-1">
                Busca cualquier juego (con o sin guía), consulta Metacritic, duración, trofeos de PS5/PS4, gameplay e
                imágenes, guarda tus favoritos en memoria local y descarga sus secciones en PDF.
              </p>
              <div className="mt-8 sm:mt-10">
                <SearchBar onSelect={openGame} />
              </div>
              <p className="mt-5 sm:mt-6 text-[10px] sm:text-[11px] font-mono2 uppercase tracking-[0.2em] sm:tracking-[0.25em] text-slate-500">
                + 1300 guías + catálogo universal · escribe para ver sugerencias en tiempo real
              </p>

              <PersonalLibrary refreshRev={libraryRev} onSelectGame={openGame} />
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <footer className="border-t border-cyan-500/10 px-4 py-6 text-center text-xs text-slate-600">
        <span data-testid="creator-credit">
          Datos y guías: eliteguias.com · Duraciones: HowLongToBeat · Puntuación: Metacritic · Creado por Blete · {APP_VERSION}
        </span>
      </footer>

      <AnimatePresence>
        {showScrollTop && (
          <motion.button
            type="button"
            data-testid="scroll-to-top-button"
            initial={{ opacity: 0, scale: 0.85, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.85, y: 12 }}
            transition={{ duration: 0.18 }}
            onClick={scrollToTopSmooth}
            aria-label="Subir arriba"
            title="Subir al inicio de la página"
            className="fixed bottom-6 right-5 sm:bottom-8 sm:right-7 z-40 flex h-11 w-11 sm:h-12 sm:w-12 items-center justify-center rounded-full border border-cyan-400/55 bg-[#08121e]/90 text-cyan-300 shadow-[0_0_22px_rgba(0,240,255,0.32)] backdrop-blur-md hover:border-cyan-300 hover:bg-cyan-500/25 hover:text-white transition-colors"
          >
            <ArrowUp className="h-5 w-5" />
          </motion.button>
        )}
      </AnimatePresence>

      <StorageModal
        open={storageOpen}
        focusSyncSection={focusSyncSection}
        onClose={() => {
          setStorageOpen(false);
          setFocusSyncSection(false);
        }}
        onMemoryChanged={() => setLibraryRev((r) => r + 1)}
        onSyncMessage={(m) => notifyAppEvent(m, "ok")}
      />
    </div>
  );
}
