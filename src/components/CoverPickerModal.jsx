import { useEffect, useState } from "react";
import {
  Check,
  Copy,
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
  Zap,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import SafeCoverImage from "./SafeCoverImage";
import { WORKER_SNIPPET } from "./StorageModal";
import { getCustomProxy, normalizeWorkerProxyUrl, setCustomProxy } from "../lib/http";
import {
  getSteamGridDbApiKey,
  getSteamGridDbCoversForGame,
  searchOfficialStoreCovers,
  searchSteamGridDbGames,
  setSteamGridDbApiKey,
  wrapSgdbImageUrl,
} from "../lib/steamGridDb";
import { cn, extractNumeralTokens } from "../lib/utils";

function CoverOptionCard({ cov, isCurrent, disabled, onPick }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onPick(cov.url)}
      data-testid="cover-option-card"
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-xl border bg-[#070a10] p-1.5 text-left transition-all hover:scale-[1.02]",
        isCurrent
          ? "border-emerald-400 ring-2 ring-emerald-400/40"
          : "border-cyan-500/20 hover:border-cyan-400",
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-lg bg-slate-900/90 flex items-center justify-center">
        <SafeCoverImage
          src={cov.rawThumb || cov.thumb || cov.rawUrl || cov.url}
          width={320}
          alt={cov.author || ""}
          loading="lazy"
          className="h-full w-full object-contain"
          onAllFailed={() => setHidden(true)}
        />
        {isCurrent && (
          <span className="absolute right-1.5 top-1.5 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-bold text-slate-950">
            Actual
          </span>
        )}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-1 px-1 text-[10px] font-mono2 text-slate-400">
        <span>
          {cov.width}×{cov.height}
        </span>
        <span className="truncate max-w-[105px]">{cov.author || cov.style}</span>
      </div>
    </button>
  );
}

export default function CoverPickerModal({ open, onClose, game, onSelectCover }) {
  const [savedKey, setSavedKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [editingKey, setEditingKey] = useState(false);

  const [workerUrlInput, setWorkerUrlInput] = useState("");
  const [activeWorkerUrl, setActiveWorkerUrl] = useState("");
  const [editingWorker, setEditingWorker] = useState(false);
  const [copiedWorker, setCopiedWorker] = useState(false);

  const [searchTerm, setSearchTerm] = useState("");
  const [gamesList, setGamesList] = useState([]);
  const [selectedGameId, setSelectedGameId] = useState(null);
  const [covers, setCovers] = useState([]);
  const [officialBackupCovers, setOfficialBackupCovers] = useState([]);

  const [searchingGames, setSearchingGames] = useState(false);
  const [loadingCovers, setLoadingCovers] = useState(false);
  const [applying, setApplying] = useState(false);
  const [directUrl, setDirectUrl] = useState("");
  const [errorMsg, setErrorMsg] = useState(null);

  useEffect(() => {
    if (!open) return;
    const currentKey = getSteamGridDbApiKey();
    const currentWorker = getCustomProxy();
    setSavedKey(currentKey);
    setKeyInput(currentKey);
    setEditingKey(!currentKey);
    setActiveWorkerUrl(currentWorker);
    setWorkerUrlInput(currentWorker);
    setEditingWorker(false);
    setCopiedWorker(false);

    const defaultTitle = game?.title || "";
    setSearchTerm(defaultTitle);
    setDirectUrl(game?.custom_cover_art || "");
    setErrorMsg(null);
    setGamesList([]);
    setCovers([]);
    setOfficialBackupCovers([]);
    setSelectedGameId(null);

    if (defaultTitle) {
      if (currentKey) {
        runGameSearch(defaultTitle, currentKey);
      } else {
        loadOfficialFallback(defaultTitle);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, game?.url]);

  const loadOfficialFallback = async (term) => {
    const list = await searchOfficialStoreCovers(term);
    setOfficialBackupCovers(list);
  };

  const loadCoversForGame = async (sgdbId, keyToUse = savedKey) => {
    if (!sgdbId) return;
    setSelectedGameId(sgdbId);
    setLoadingCovers(true);
    setErrorMsg(null);
    try {
      const list = await getSteamGridDbCoversForGame(sgdbId, keyToUse);
      setCovers(list);
      if (list.length === 0) {
        setErrorMsg("Este resultado no tiene portadas estáticas en SteamGridDB. Prueba otra edición arriba o pega una URL.");
      }
    } catch (err) {
      setErrorMsg(err?.message || "No se pudieron cargar las portadas.");
    } finally {
      setLoadingCovers(false);
    }
  };

  const runGameSearch = async (term, keyToUse = savedKey) => {
    const clean = (term || "").trim();
    if (!clean) return;
    if (!keyToUse) {
      await loadOfficialFallback(clean);
      return;
    }

    setSearchingGames(true);
    setErrorMsg(null);
    setCovers([]);
    try {
      const found = await searchSteamGridDbGames(clean, keyToUse);
      setGamesList(found);
      if (found.length > 0) {
        const qNums = extractNumeralTokens(clean);
        const best =
          found.find((g) => {
            const gNums = extractNumeralTokens(g.name);
            return gNums.length === qNums.length && qNums.every((n) => gNums.includes(n));
          }) || found[0];
        await loadCoversForGame(best.id, keyToUse);
      } else {
        setSelectedGameId(null);
        setErrorMsg(`No se encontraron resultados en SteamGridDB para «${clean}». Prueba con su nombre en inglés.`);
        await loadOfficialFallback(clean);
      }
    } catch (err) {
      setErrorMsg(err?.message || "Error al conectar con SteamGridDB.");
      await loadOfficialFallback(clean);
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
    if (searchTerm.trim()) loadOfficialFallback(searchTerm);
  };

  const handleSaveWorkerInline = async (e) => {
    e?.preventDefault();
    const normalized = normalizeWorkerProxyUrl(workerUrlInput);
    setCustomProxy(normalized);
    setActiveWorkerUrl(normalized);
    setWorkerUrlInput(normalized);
    setEditingWorker(false);
    setErrorMsg(null);
    if (savedKey && searchTerm.trim()) {
      await runGameSearch(searchTerm, savedKey);
    }
  };

  const handleCopyUpdatedWorker = async () => {
    try {
      await navigator.clipboard.writeText(WORKER_SNIPPET);
      setCopiedWorker(true);
      setTimeout(() => setCopiedWorker(false), 3000);
    } catch {
      // ignore
    }
  };

  const handlePickCover = async (url) => {
    if (applying) return;
    setApplying(true);
    try {
      const safeUrl = url ? wrapSgdbImageUrl(url) : "";
      await onSelectCover(safeUrl);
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
        <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
          <div className="flex items-center gap-2.5 text-cyan-400">
            <ImagePlus className="h-5 w-5" />
            <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
              Elegir portada · {game?.title}
            </DialogTitle>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEditingWorker((w) => !w)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                activeWorkerUrl
                  ? "border-emerald-400/50 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                  : "border-amber-400/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20",
              )}
            >
              <Zap className="h-3.5 w-3.5" />
              {activeWorkerUrl ? "Worker propio activo" : "Conectar Worker propio"}
            </button>

            {savedKey && !editingKey && (
              <button
                type="button"
                onClick={() => setEditingKey(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/35 px-3 py-1 text-xs text-cyan-300 hover:bg-cyan-500/15"
              >
                <KeyRound className="h-3.5 w-3.5" /> API Key activa
              </button>
            )}
          </div>
        </div>

        <DialogDescription className="mt-1 text-xs text-slate-400">
          Selecciona cualquier carátula de <strong>SteamGridDB</strong> (o de las portadas oficiales) con un clic. Tu
          API Key y tu Worker viven exclusivamente en tu navegador local.
        </DialogDescription>

        {/* Configuración rápida de Cloudflare Worker directo dentro del selector */}
        {(editingWorker || (errorMsg && !activeWorkerUrl)) && (
          <form
            onSubmit={handleSaveWorkerInline}
            className="mt-4 rounded-2xl border border-cyan-400/35 bg-[#070a10]/95 p-4 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-mono2 uppercase tracking-wider text-cyan-400">
                <Zap className="h-3.5 w-3.5" /> Cloudflare Worker propio (habilita SteamGridDB y acelera toda la app)
              </span>
              <button
                type="button"
                onClick={handleCopyUpdatedWorker}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/20"
              >
                {copiedWorker ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedWorker ? "¡Código Worker copiado!" : "1. Copiar código del Worker"}
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Los proxies públicos gratuitos bloquean por seguridad las cabeceras de clave API (<code className="text-cyan-300">Authorization</code>). Pega aquí la URL de tu Worker gratuito (<code className="text-cyan-300">https://...workers.dev</code>) y pulsa <strong>Conectar Worker</strong>:
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                data-testid="inline-worker-url-input"
                value={workerUrlInput}
                onChange={(e) => setWorkerUrlInput(e.target.value)}
                placeholder="https://guias-proxy.tu-usuario.workers.dev"
                className="min-w-0 flex-1 rounded-xl border border-cyan-500/30 bg-[#0b111c] px-3.5 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
              >
                <Check className="h-3.5 w-3.5" /> Conectar Worker
              </button>
              {editingWorker && (
                <button
                  type="button"
                  onClick={() => setEditingWorker(false)}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Ocultar
                </button>
              )}
            </div>
          </form>
        )}

        {/* Configuración local de la API Key de SteamGridDB */}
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

        {/* Buscador de portadas */}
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
                placeholder="Buscar juego (ej. Dragon Quest VII Reimagined)…"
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

          {errorMsg && activeWorkerUrl && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
              <span className="flex-1">{errorMsg}</span>
              <button
                type="button"
                onClick={handleCopyUpdatedWorker}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-cyan-400/40 bg-[#070a10] px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/15"
              >
                {copiedWorker ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedWorker ? "¡Worker copiado!" : "Copiar Worker actualizado"}
              </button>
            </div>
          )}

          {/* Galería de SteamGridDB */}
          {!searchingGames && !loadingCovers && covers.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-[430px] overflow-y-auto pr-1">
              {covers.map((cov) => {
                const isCurrent =
                  game?.cover_art === cov.url ||
                  game?.custom_cover_art === cov.url ||
                  game?.cover_art === cov.rawUrl ||
                  game?.custom_cover_art === cov.rawUrl;
                return (
                  <CoverOptionCard
                    key={cov.id}
                    cov={cov}
                    isCurrent={isCurrent}
                    disabled={applying}
                    onPick={handlePickCover}
                  />
                );
              })}
            </div>
          )}

          {/* Portadas oficiales 600×900 de respaldo mientras aún no se haya conectado el Worker */}
          {!searchingGames && !loadingCovers && covers.length === 0 && officialBackupCovers.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-mono2 uppercase tracking-wider text-cyan-400">
                Portadas oficiales disponibles (sin necesidad de Worker):
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-[380px] overflow-y-auto pr-1">
                {officialBackupCovers.map((cov) => {
                  const isCurrent = game?.cover_art === cov.url || game?.custom_cover_art === cov.url;
                  return (
                    <CoverOptionCard
                      key={cov.id}
                      cov={cov}
                      isCurrent={isCurrent}
                      disabled={applying}
                      onPick={handlePickCover}
                    />
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* URL directa o restablecer */}
        <div className="mt-5 border-t border-cyan-500/15 pt-4 space-y-2.5">
          <label className="flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-slate-400">
            <Link2 className="h-3.5 w-3.5 text-cyan-400" /> O pegar URL directa de imagen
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
