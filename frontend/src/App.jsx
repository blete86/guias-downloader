import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Gamepad2, Zap } from "lucide-react";
import SearchBar from "./components/SearchBar";
import GameDetail from "./components/GameDetail";

export default function App() {
  // La app original no usa rutas: la ficha se muestra en la misma página.
  const [selected, setSelected] = useState(null);

  const goHome = () => {
    setSelected(null);
    window.scrollTo({ top: 0 });
  };

  const openGame = (game) => {
    setSelected(game);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-screen grid-overlay">
      <header className="sticky top-0 z-40 border-b border-cyan-500/15 bg-[#070a10]/85 backdrop-blur-xl">
        <div className="mx-auto max-w-6xl px-5 py-3 flex items-center justify-between">
          <button
            type="button"
            onClick={goHome}
            data-testid="logo-home"
            aria-label="EliteGuías Downloader"
            className="flex items-center gap-2.5"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 glow-cyan">
              <Gamepad2 className="h-5 w-5" />
            </span>
            <span className="font-heading text-lg font-black uppercase tracking-tight text-white">
              EliteGuías <span className="text-cyan-400">Downloader</span>
            </span>
          </button>
          <span className="hidden sm:flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-500/70">
            <Zap className="h-3 w-3" /> PDF Engine
          </span>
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
              <p className="text-[11px] font-mono2 uppercase tracking-[0.4em] text-cyan-400 mb-4">
                Guías de videojuegos · EliteGuías
              </p>
              <h1 className="font-heading text-4xl sm:text-6xl font-black uppercase tracking-tight text-white text-glow-cyan leading-[0.95]">
                Encuentra tu guía.
                <span className="block text-cyan-400">Descárgala en PDF.</span>
              </h1>
              <p className="mt-5 text-slate-400 max-w-xl mx-auto">
                Busca cualquier juego, consulta su puntuación de Metacritic, duración, trailer e imágenes, y
                descarga cada sección de la guía como PDF.
              </p>
              <div className="mt-10">
                <SearchBar onSelect={openGame} />
              </div>
              <p className="mt-6 text-[11px] font-mono2 uppercase tracking-[0.25em] text-slate-500">
                + 1300 guías · escribe para ver sugerencias en tiempo real
              </p>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <footer className="border-t border-cyan-500/10 py-6 text-center text-xs text-slate-600">
        <span data-testid="creator-credit">
          Datos y guías: eliteguias.com · Duraciones: HowLongToBeat · Puntuación: Metacritic · Creado por Blete
        </span>
      </footer>
    </div>
  );
}
