import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Database, Download, Gamepad2, Zap } from "lucide-react";
import SearchBar from "./components/SearchBar";
import GameDetail from "./components/GameDetail";
import StorageModal from "./components/StorageModal";
import PersonalLibrary from "./components/PersonalLibrary";

export default function App() {
  const [selected, setSelected] = useState(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [libraryRev, setLibraryRev] = useState(0);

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

  return (
    <div className="min-h-screen grid-overlay">
      <header className="sticky top-0 z-40 border-b border-cyan-500/15 bg-[#070a10]/85 backdrop-blur-xl">
        <div className="mx-auto max-w-6xl px-5 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={goHome}
            data-testid="logo-home"
            aria-label="Guías Downloader"
            className="flex items-center gap-2.5"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 glow-cyan">
              <Gamepad2 className="h-5 w-5" />
            </span>
            <span className="font-heading text-lg font-black uppercase tracking-tight text-white">
              Guías <span className="text-cyan-400">Downloader</span>
            </span>
          </button>

          <div className="flex items-center gap-2.5">
            {installPrompt && (
              <button
                type="button"
                onClick={installPwa}
                data-testid="pwa-install-button"
                className="flex items-center gap-1.5 rounded-full bg-cyan-500/15 border border-cyan-400/40 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors"
              >
                <Download className="h-3.5 w-3.5" /> Instalar App
              </button>
            )}
            <button
              type="button"
              onClick={() => setStorageOpen(true)}
              data-testid="local-storage-button"
              title="Limpiar memoria local IndexedDB y proxy CORS"
              className="flex items-center gap-1.5 rounded-full border border-cyan-500/25 px-3 py-1.5 text-xs text-slate-300 hover:border-cyan-400/60 hover:text-cyan-300 transition-colors"
            >
              <Database className="h-3.5 w-3.5 text-cyan-400" />
              <span className="hidden md:inline">Memoria / DB</span>
            </button>
            <span className="hidden sm:flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-500/70">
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
              <GameDetail game={selected} onBack={goHome} />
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
                imágenes, guarda tus favoritos en memoria local y descarga sus secciones en PDF.
              </p>
              <div className="mt-10">
                <SearchBar onSelect={openGame} />
              </div>
              <p className="mt-6 text-[11px] font-mono2 uppercase tracking-[0.25em] text-slate-500">
                + 1300 guías + catálogo universal · escribe para ver sugerencias en tiempo real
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

      <StorageModal
        open={storageOpen}
        onClose={() => setStorageOpen(false)}
        onMemoryChanged={() => setLibraryRev((r) => r + 1)}
      />
    </div>
  );
}
