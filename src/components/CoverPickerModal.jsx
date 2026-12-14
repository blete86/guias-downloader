import { useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  ImagePlus,
  KeyRound,
  Link2,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import {
  getSteamGridDbApiKey,
  getSteamGridDbCoversForGame,
  searchSteamGridDbGames,
  setSteamGridDbApiKey,
} from "../lib/steamGridDb";
import { cn, extractNumeralTokens } from "../lib/utils";

export default function CoverPickerModal({ open, onClose, game, onSelectCover }) {
  const [savedKey, setSavedKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [editingKey, setEditingKey] = useState(false);

  const [searchTerm, setSearchTerm] = useState("");
  const [gamesList, setGamesList] = useState([]);
  const [selectedGameId, setSelectedGameId] = useState(null);
  const [covers, setCovers] = useState([]);

  const [searchingGames, setSearchingGames] = useState(false);
  const [loadingCovers, setLoadingCovers] = useState(false);
  const [applying, setApplying] = useState(false);
  const [directUrl, setDirectUrl] = useState("");
  const [errorMsg, setErrorMsg] = useState(null);

  useEffect(() => {
    if (!open) return;
    const currentKey = getSteamGridDbApiKey();
    setSavedKey(currentKey);
    setKeyInput(currentKey);
    setEditingKey(!currentKey);
    const defaultTitle = game?.title || "";
    setSearchTerm(defaultTitle);
    setDirectUrl(game?.custom_cover_art || "");
    setErrorMsg(null);
    setGamesList([]);
    setCovers([]);
    setSelectedGameId(null);

    if (currentKey && defaultTitle) {
      runGameSearch(defaultTitle, currentKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, game?.url]);

  const loadCoversForGame = async (sgdbId, keyToUse = savedKey) => {
    if (!sgdbId) return;
    setSelectedGameId(sgdbId);
    setLoadingCovers(true);
    setErrorMsg(null);
    try {
      const list = await getSteamGridDbCoversForGame(sgdbId, keyToUse);
      setCovers(list);
      if (list.length === 0) {
        setErrorMsg("Este juego no tiene portadas estáticas en SteamGridDB. Prueba otro resultado o pega una URL directa.");
      }
    } catch (err) {
      setErrorMsg(err?.message || "No se pudieron cargar las portadas.");
    } finally {
      setLoadingCovers(false);
    }
  };

  const runGameSearch = async (term, keyToUse = savedKey) => {
    const clean = (term || "").trim();
    if (!clean || !keyToUse) return;
    setSearchingGames(true);
    setErrorMsg(null);
    setCovers([]);
    try {
      const found = await searchSteamGridDbGames(clean, keyToUse);
      setGamesList(found);
      if (found.length > 0) {
        // Priorizar el resultado que comparta numeración con el título buscado
        const qNums = extractNumeralTokens(clean);
        const best =
          found.find((g) => {
            const gNums = extractNumeralTokens(g.name);
            return gNums.length === qNums.length && qNums.every((n) => gNums.includes(n));
          }) || found[0];
        await loadCoversForGame(best.id, keyToUse);
      } else {
        setSelectedGameId(null);
        setErrorMsg(`No se encontraron juegos en SteamGridDB para «${clean}». Prueba con el título en inglés.`);
      }
    } catch (err) {
      setErrorMsg(err?.message || "Error al buscar en SteamGridDB.");
    } finally {
      setSearchingGames(false);
    }
  };

  const handleSaveKey = async (e) => {
    e?.preventDefault();
    const clean = keyInput.trim();
    if (!clean) {
      setSteamGridDbApiKey("");
      setSavedKey("");
      setGamesList([]);
      setCovers([]);
      return;
    }
    setSteamGridDbApiKey(clean);
    setSavedKey(clean);
    setEditingKey(false);
    if (searchTerm.trim()) {
      await runGameSearch(searchTerm, clean);
    }
  };

  const handleRemoveKey = () => {
    setSteamGridDbApiKey("");
    setSavedKey("");
    setKeyInput("");
    setEditingKey(true);
    setGamesList([]);
    setCovers([]);
    setErrorMsg(null);
  };

  const handlePickCover = async (url) => {
    if (applying) return;
    setApplying(true);
    try {
      await onSelectCover(url);
      onClose();
    } catch (err) {
      setErrorMsg(err?.message || "No se pudo guardar la portada.");
    } finally {
      setApplying(false);
    }
  };

  const handleApplyDirectUrl = async (e) => {
    e?.preventDefault();
    const clean = directUrl.trim();
    if (!clean) return;
    await handlePickCover(clean);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl p-6 max-h-[92vh] overflow-y-auto" data-testid="cover-picker-modal">
        <div className="flex flex-wrap items-center justify-between gap-3 pr-8">
          <div className="flex items-center gap-2.5 text-cyan-400">
            <ImagePlus className="h-5 w-5" />
            <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
              Elegir portada · {game?.title}
            </DialogTitle>
          </div>

          {savedKey && !editingKey && (
            <button
              type="button"
              onClick={() => setEditingKey(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/35 px-3 py-1 text-xs text-cyan-300 hover:bg-cyan-500/15"
            >
              <KeyRound className="h-3.5 w-3.5" /> API Key SteamGridDB activa (local)
            </button>
          )}
        </div>

        <DialogDescription className="mt-1 text-xs text-slate-400">
          Selecciona cualquier carátula de <strong>SteamGridDB</strong> o pega una URL de imagen directa. Tu elección y
          tu API Key se guardan exclusivamente en tu navegador local.
        </DialogDescription>

        {/* Configuración local de la API Key de SteamGridDB (nunca en código) */}
        {(!savedKey || editingKey) && (
          <form
            onSubmit={handleSaveKey}
            className="mt-4 rounded-2xl border border-cyan-500/30 bg-[#070a10]/90 p-4 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-mono2 uppercase tracking-wider text-cyan-400">
                <KeyRound className="h-3.5 w-3.5" /> API Key de SteamGridDB (Solo en local)
              </label>
              <a
                href="https://www.steamgriddb.com/profile/preferences/api"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
              >
                Obtener mi API Key en SteamGridDB <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <p className="text-xs text-slate-400">
              La clave se almacena únicamente en <code className="text-cyan-300">localStorage</code> de este dispositivo
              y nunca se sube a GitHub ni queda en el código fuente.
            </p>
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showKey ? "text" : "password"}
                  data-testid="sgdb-api-key-input"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="Pega aquí tu API Key de SteamGridDB…"
                  autoComplete="off"
                  className="w-full rounded-xl border border-cyan-500/30 bg-[#0b111c] pl-3.5 pr-10 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label={showKey ? "Ocultar clave" : "Mostrar clave"}
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
              >
                <Check className="h-3.5 w-3.5" /> Guardar en local
              </button>
              {savedKey && (
                <>
                  <button
                    type="button"
                    onClick={handleRemoveKey}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Borrar
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingKey(false)}
                    className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Cerrar
                  </button>
                </>
              )}
            </div>
          </form>
        )}

        {/* Buscador y galería visual de SteamGridDB */}
        {savedKey && (
          <div className="mt-4 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runGameSearch(searchTerm, savedKey);
              }}
              className="flex gap-2"
            >
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-cyan-400" />
                <input
                  type="text"
                  data-testid="sgdb-game-search-input"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Nombre del juego en SteamGridDB (ej. Dragon Quest VII Reimagined)…"
                  className="w-full rounded-xl border border-cyan-500/30 bg-[#070a10] pl-10 pr-3 py-2.5 text-sm text-slate-100 outline-none focus:border-cyan-400"
                />
              </div>
              <button
                type="submit"
                disabled={searchingGames || !searchTerm.trim()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                {searchingGames ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                Buscar
              </button>
            </form>

            {gamesList.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {gamesList.slice(0, 8).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => loadCoversForGame(g.id, savedKey)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                      selectedGameId === g.id
                        ? "border-cyan-400 bg-cyan-500/20 text-white"
                        : "border-cyan-500/20 bg-[#070a10] text-slate-400 hover:text-slate-200",
                    )}
                  >
                    {g.name}
                    {g.releaseYear ? <span className="ml-1 opacity-70">({g.releaseYear})</span> : null}
                  </button>
                ))}
              </div>
            )}

            {(searchingGames || loadingCovers) && (
              <div className="flex items-center justify-center gap-2.5 py-12 text-sm text-cyan-300">
                <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
                <span>Cargando portadas desde SteamGridDB…</span>
              </div>
            )}

            {!searchingGames && !loadingCovers && covers.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-[430px] overflow-y-auto pr-1">
                {covers.map((cov) => {
                  const isCurrent = game?.cover_art === cov.url || game?.custom_cover_art === cov.url;
                  return (
                    <button
                      key={cov.id}
                      type="button"
                      disabled={applying}
                      onClick={() => handlePickCover(cov.url)}
                      className={cn(
                        "group relative flex flex-col overflow-hidden rounded-xl border bg-[#070a10] p-1.5 text-left transition-all hover:scale-[1.02]",
                        isCurrent
                          ? "border-emerald-400 ring-2 ring-emerald-400/40"
                          : "border-cyan-500/20 hover:border-cyan-400",
                      )}
                    >
                      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-lg bg-slate-900 flex items-center justify-center">
                        <img
                          src={cov.thumb}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-contain"
                        />
                        {isCurrent && (
                          <span className="absolute right-1.5 top-1.5 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-bold text-slate-950">
                            Actual
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] font-mono2 text-slate-400">
                        <span>
                          {cov.width}×{cov.height}
                        </span>
                        <span className="truncate max-w-[90px]">{cov.author || cov.style}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {errorMsg && <p className="mt-3 text-xs text-amber-300">{errorMsg}</p>}

        {/* Opción para pegar cualquier URL de imagen directa o restablecer portada automática */}
        <div className="mt-5 border-t border-cyan-500/15 pt-4 space-y-2.5">
          <label className="flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-slate-400">
            <Link2 className="h-3.5 w-3.5 text-cyan-400" /> O usar URL directa de imagen
          </label>
          <form onSubmit={handleApplyDirectUrl} className="flex flex-wrap gap-2">
            <input
              type="url"
              value={directUrl}
              onChange={(e) => setDirectUrl(e.target.value)}
              placeholder="https://ejemplo.com/caratula.jpg"
              className="min-w-0 flex-1 rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={!directUrl.trim() || applying}
              className="rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-50"
            >
              Usar URL
            </button>
            {game?.custom_cover_art && (
              <button
                type="button"
                disabled={applying}
                onClick={() => handlePickCover("")}
                className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/15 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Automática
              </button>
            )}
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
