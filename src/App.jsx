import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Cloud, Download, Gamepad2, Loader2, Settings, X, Zap } from "lucide-react";
import SearchBar from "./components/SearchBar";
import GameDetail from "./components/GameDetail";
import StorageModal from "./components/StorageModal";
import PersonalLibrary from "./components/PersonalLibrary";
import { getCloudSyncStatus, onCloudSyncStateChange, runEncryptedCloudSync } from "./lib/cloudSync";
import { cn } from "./lib/utils";

export default function App() {
  const [selected, setSelected] = useState(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [focusSyncSection, setFocusSyncSection] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [libraryRev, setLibraryRev] = useState(0);
  const [syncStatus, setSyncStatus] = useState(() => getCloudSyncStatus());
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  const showSyncToast = (text, tone = "ok") => {
    clearTimeout(toastTimerRef.current);
    setToast({ text, tone });
    toastTimerRef.current = setTimeout(() => setToast(null), 5500);
  };

  useEffect(() => {
    const unsub = onCloudSyncStateChange((st) => setSyncStatus(st));
    return () => {
      unsub();
      clearTimeout(toastTimerRef.current);
    };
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
    setSelected(null);
    setLibraryRev((r) => r + 1);
    window.scrollTo({ top: 0 });
  };

  const openGame = (game) => {
    setSelected(game);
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
      showSyncToast(
        "Configura tu Worker, SYNC_SECRET y Contraseña Maestra en el apartado 3 para sincronizar PC ↔ Móvil.",
        "info",
      );
      return;
    }

    try {
      const msg = await runEncryptedCloudSync("merge");
      setLibraryRev((r) => r + 1);
      showSyncToast(msg, "ok");
    } catch (err) {
      if (err?.needsSetup) {
        openSettings(true);
      }
      showSyncToast(err?.message || "Error al sincronizar con Cloudflare KV.", "err");
    }
  };

  return (
    <div className="min-h-screen grid-overlay">
      <header className="sticky top-0 z-40 border-b border-cyan-500/15 bg-[#070a10]/85 backdrop-blur-xl">
        <div className="mx-auto max-w-6xl px-4 sm:px-5 py-3 flex items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={goHome}
            data-testid="logo-home"
            aria-label="Guías Downloader"
            className="flex items-center gap-2.5 min-w-0"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 glow-cyan">
              <Gamepad2 className="h-5 w-5" />
            </span>
            <span className="truncate font-heading text-base sm:text-lg font-black uppercase tracking-tight text-white">
              Guías <span className="text-cyan-400">Downloader</span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-2">
            {installPrompt && (
              <button
                type="button"
                onClick={installPwa}
                data-testid="pwa-install-button"
                className="flex items-center gap-1.5 rounded-full bg-cyan-500/15 border border-cyan-400/40 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Instalar App</span>
              </button>
            )}

            {/* Botón directo de Sincronización Cifrada PC <-> Móvil */}
            <button
              type="button"
              onClick={handleHeaderQuickSync}
              disabled={syncStatus.syncing}
              data-testid="header-sync-button"
              title={
                syncStatus.ready
                  ? `Sincronizar ahora PC ↔ Móvil (${syncStatus.badgeText})`
                  : "Configurar Sincronización Cifrada PC ↔ Móvil"
              }
              className={cn(
                "relative flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-70",
                syncStatus.ready
                  ? "border-indigo-400/50 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
                  : "border-cyan-500/25 text-slate-300 hover:border-indigo-400/50 hover:text-indigo-200",
              )}
            >
              {syncStatus.syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
              ) : (
                <Cloud className="h-3.5 w-3.5 text-sky-400" />
              )}
              <span>{syncStatus.syncing ? "Sincronizando…" : "Sincronizar"}</span>
              {syncStatus.configured && !syncStatus.syncing && (
                <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => openSettings(false)}
              data-testid="local-storage-button"
              title="Configuración, Memoria IndexedDB y Sincronización"
              className="flex items-center gap-1.5 rounded-full border border-cyan-500/25 px-3 py-1.5 text-xs text-slate-300 hover:border-cyan-400/60 hover:text-cyan-300 transition-colors"
            >
              <Settings className="h-3.5 w-3.5 text-cyan-400" />
              <span className="hidden md:inline">Configuración</span>
            </button>

            <span className="hidden lg:flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-500/70">
              <Zap className="h-3 w-3" /> PDF Engine
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-8">
        <AnimatePresence mode="wait">
          {selected ? (
            <motion.div
              key={selected.url}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.25 }}
            >
              <GameDetail game={selected} syncRev={libraryRev} onBack={goHome} />
            </motion.div>
          ) : (
            <motion.section
              key="home"
              className="py-10 sm:py-20 text-center"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.3 }}
            >
              <p
                data-testid="home-eyebrow"
                className="text-[11px] font-mono2 uppercase tracking-[0.4em] text-cyan-400 mb-4"
              >
                Guías de videojuegos
              </p>
              <h1 className="font-heading text-4xl sm:text-6xl font-black uppercase tracking-tight text-white text-glow-cyan leading-[0.95]">
                Encuentra tu guía.
                <span className="block text-cyan-400">Descárgala en PDF.</span>
              </h1>
              <p className="mt-5 text-slate-400 max-w-xl mx-auto">
                Busca cualquier juego (con o sin guía), consulta Metacritic, duración, trofeos de PS5/PS4, gameplay e
                imágenes, sincroniza tus favoritos entre PC y móvil y descarga sus secciones en PDF.
              </p>
              <div className="mt-10">
                <SearchBar onSelect={openGame} />
              </div>
              <p className="mt-6 text-[11px] font-mono2 uppercase tracking-[0.25em] text-slate-500">
                + 1300 guías + catálogo universal · sincronización cifrada PC ↔ Móvil
              </p>

              <PersonalLibrary key={libraryRev} onSelectGame={openGame} />
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <footer className="border-t border-cyan-500/10 py-6 text-center text-xs text-slate-600">
        <span data-testid="creator-credit">
          Datos y guías: eliteguias.com · Trofeos: trofeospsn.com · Duraciones: HowLongToBeat · Puntuación: Metacritic · Creado por Blete
        </span>
      </footer>

      {/* Aviso flotante no bloqueante de sincronización */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 18 }}
            className={cn(
              "fixed bottom-5 right-5 left-5 sm:left-auto sm:max-w-md z-50 flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-xs shadow-2xl backdrop-blur-xl",
              toast.tone === "ok"
                ? "border-emerald-400/45 bg-[#071512]/95 text-emerald-200"
                : toast.tone === "err"
                  ? "border-rose-500/45 bg-[#19090e]/95 text-rose-200"
                  : "border-indigo-400/45 bg-[#0b1022]/95 text-indigo-200",
            )}
          >
            <span className="leading-relaxed">{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="shrink-0 text-slate-400 hover:text-white"
              aria-label="Cerrar aviso"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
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
        onSyncMessage={(m) => showSyncToast(m, "ok")}
      />
    </div>
  );
}
