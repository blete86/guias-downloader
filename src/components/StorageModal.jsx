import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  Heart,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { cleanNonFavoriteCache, clearCacheStores, getStorageStats } from "../lib/db";
import { fetchText, getCustomProxy, normalizeWorkerProxyUrl, setCustomProxy } from "../lib/http";
import { buildLiveGuidesIndex } from "../lib/api";
import {
  getSteamGridDbApiKey,
  searchSteamGridDbGames,
  setSteamGridDbApiKey,
} from "../lib/steamGridDb";

const WORKER_SNIPPET = `export default {
  async fetch(request) {
    const reqHeadersList =
      request.headers.get("Access-Control-Request-Headers") ||
      "Authorization, Content-Type, Accept, X-Requested-With, x-corsfix-headers";

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": reqHeadersList,
      "Access-Control-Max-Age": "86400",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const reqUrl = new URL(request.url);
    let target = reqUrl.searchParams.get("url");

    // Soportar también formato /https://... por si se invoca como ruta
    if (!target && /^\\/https?:\\/\\//i.test(reqUrl.pathname)) {
      target = reqUrl.pathname.slice(1) + reqUrl.search;
    }

    if (!target || !/^https?:\\/\\//i.test(target)) {
      return new Response(
        JSON.stringify({ ok: true, service: "guias-downloader-worker", usage: "?url=https://..." }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
        },
      );
    }

    const upstreamHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    };

    const bearerParam = reqUrl.searchParams.get("_bearer");
    const authHeader = request.headers.get("Authorization");
    if (bearerParam) {
      upstreamHeaders["Authorization"] = "Bearer " + bearerParam;
    } else if (authHeader) {
      upstreamHeaders["Authorization"] = authHeader;
    }

    const accept = request.headers.get("Accept");
    if (accept) upstreamHeaders["Accept"] = accept;

    try {
      const upstream = await fetch(target, {
        method: request.method === "HEAD" ? "HEAD" : "GET",
        headers: upstreamHeaders,
        redirect: "follow",
      });

      const headers = new Headers(upstream.headers);
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Access-Control-Allow-Headers", reqHeadersList);
      headers.set("Access-Control-Expose-Headers", "*");
      headers.delete("Content-Security-Policy");
      headers.delete("Content-Security-Policy-Report-Only");
      headers.delete("X-Frame-Options");
      headers.delete("Cross-Origin-Resource-Policy");
      headers.delete("Set-Cookie");

      return new Response(upstream.body, {
        status: upstream.status,
        headers,
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }),
        {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
        },
      );
    }
  },
};`;

export default function StorageModal({ open, onClose, onMemoryChanged }) {
  const [stats, setStats] = useState(null);
  const [proxyUrl, setProxyUrl] = useState("");
  const [sgdbKey, setSgdbKey] = useState("");
  const [showSgdbKey, setShowSgdbKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = async () => {
    const s = await getStorageStats();
    setStats(s);
    setProxyUrl(getCustomProxy());
    setSgdbKey(getSteamGridDbApiKey());
  };

  useEffect(() => {
    if (open) {
      setMsg(null);
      setCopied(false);
      setConfirmResetAll(false);
      load();
    }
  }, [open]);

  const handleSaveSgdbKey = async () => {
    const clean = (sgdbKey || "").trim();
    setSteamGridDbApiKey(clean);
    if (!clean) {
      setMsg("API Key de SteamGridDB eliminada del almacenamiento local.");
      return;
    }
    setBusy(true);
    setMsg("Guardando en local y verificando API Key de SteamGridDB…");
    try {
      const test = await searchSteamGridDbGames("Elden Ring", clean);
      setMsg(
        `API Key de SteamGridDB guardada solo en este navegador y verificada (${test.length} coincidencias de prueba).`,
      );
    } catch (err) {
      setMsg(`Clave guardada en local, pero la prueba devolvió aviso: ${err?.message || "error"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleClearSgdbKey = () => {
    setSteamGridDbApiKey("");
    setSgdbKey("");
    setMsg("API Key de SteamGridDB borrada de este navegador.");
  };

  const handleSaveAndTestProxy = async () => {
    const clean = normalizeWorkerProxyUrl(proxyUrl);
    setProxyUrl(clean);
    setCustomProxy(clean);
    setBusy(true);
    setMsg(clean ? "Probando tu proxy personalizado…" : "Probando pasarelas automáticas…");
    try {
      const t0 = performance.now();
      await fetchText("https://www.eliteguias.com/guias/guias.php", { timeoutMs: 10000 });
      const ms = Math.round(performance.now() - t0);
      setMsg(`Conexión verificada con éxito en ${ms} ms.`);
    } catch (err) {
      setMsg(`Aviso en prueba: ${err?.message || "No se pudo conectar"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyWorker = async () => {
    try {
      await navigator.clipboard.writeText(WORKER_SNIPPET);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      setMsg("Copia el archivo scripts/cloudflare-worker-proxy.js del proyecto.");
    }
  };

  const handleRebuildIndex = async () => {
    setBusy(true);
    setMsg("Actualizando índice de guías en IndexedDB…");
    try {
      const list = await buildLiveGuidesIndex((done, total) => {
        setMsg(`Descargando índice alfabético (${done}/${total})…`);
      });
      await load();
      onMemoryChanged?.();
      setMsg(`Índice actualizado: ${list.length} guías guardadas en local.`);
    } catch (err) {
      setMsg(`Error: ${err?.message || "No se pudo actualizar"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSmartCleanMemory = async () => {
    setBusy(true);
    setConfirmResetAll(false);
    try {
      const freedMb = stats?.nonFavPdfMb || 0;
      await cleanNonFavoriteCache();
      await load();
      onMemoryChanged?.();
      setMsg(
        `Memoria temporal liberada (${freedMb} MB liberados). Tus Favoritos y sus PDFs siguen disponibles sin regenerar.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleClearEverything = async () => {
    if (!confirmResetAll) {
      setConfirmResetAll(true);
      setMsg("Pulsa de nuevo 'Confirmar borrado total' si también quieres eliminar tus Favoritos guardados.");
      return;
    }
    setBusy(true);
    try {
      await clearCacheStores({ includeFavorites: true, clearIndex: false });
      setConfirmResetAll(false);
      await load();
      onMemoryChanged?.();
      setMsg("Toda la memoria caché y los Favoritos se han vaciado por completo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg p-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center gap-2.5 text-cyan-400">
          <Database className="h-5 w-5" />
          <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
            Memoria Local y Claves API
          </DialogTitle>
        </div>
        <DialogDescription className="mt-1 text-xs text-slate-400">
          Gestiona el espacio de IndexedDB y tus claves locales. Ninguna clave se guarda en el código del repositorio.
        </DialogDescription>

        <div className="mt-4 grid grid-cols-4 gap-2.5 text-center">
          <div className="rounded-xl border border-cyan-500/20 bg-[#070a10]/70 p-2.5">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Índice</p>
            <p className="mt-1 font-heading text-xl font-black text-cyan-400">{stats?.guidesCount ?? "—"}</p>
          </div>
          <div className="rounded-xl border border-pink-500/25 bg-pink-500/5 p-2.5">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-pink-300">Favoritos</p>
            <p className="mt-1 font-heading text-xl font-black text-pink-400">{stats?.favoritesCount ?? 0}</p>
          </div>
          <div className="rounded-xl border border-cyan-500/20 bg-[#070a10]/70 p-2.5">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Fichas</p>
            <p className="mt-1 font-heading text-xl font-black text-fuchsia-400">{stats?.gamesCount ?? "—"}</p>
          </div>
          <div className="rounded-xl border border-cyan-500/20 bg-[#070a10]/70 p-2.5">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">PDFs</p>
            <p className="mt-1 font-heading text-xl font-black text-emerald-400">{stats?.pdfsCount ?? "—"}</p>
          </div>
        </div>

        <div className="mt-3 rounded-xl border border-cyan-500/20 bg-[#070a10]/85 p-3.5 text-xs space-y-1.5">
          <div className="flex items-center justify-between text-slate-300">
            <span className="flex items-center gap-1.5">
              <Heart className="h-3.5 w-3.5 text-pink-400" /> Protegido en Favoritos ({stats?.favPdfsCount ?? 0} PDF):
            </span>
            <span className="font-mono2 font-bold text-pink-300">{stats?.favPdfMb ?? 0} MB</span>
          </div>
          <div className="flex items-center justify-between text-slate-300">
            <span className="flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-amber-400" /> Caché temporal ({stats?.nonFavGamesCount ?? 0} fichas · {stats?.nonFavPdfsCount ?? 0} PDF):
            </span>
            <span className="font-mono2 font-bold text-amber-300">{stats?.nonFavPdfMb ?? 0} MB</span>
          </div>
          {stats?.quotaUsageMb != null && (
            <div className="flex items-center justify-between border-t border-cyan-500/10 pt-1.5 text-[11px] text-slate-400">
              <span>Uso total en navegador:</span>
              <span className="font-mono2">
                {stats.quotaUsageMb} MB{stats.quotaTotalMb ? ` / ${stats.quotaTotalMb} MB` : ""}
              </span>
            </div>
          )}
        </div>

        <div className="mt-4 space-y-2">
          <button
            type="button"
            data-testid="smart-clean-memory-button"
            disabled={busy}
            onClick={handleSmartCleanMemory}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Limpiar memoria temporal (Conserva Favoritos)
          </button>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleRebuildIndex}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-cyan-500/40 px-3 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Actualizar índice
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleClearEverything}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {confirmResetAll ? "Confirmar borrado total" : "Borrar todo (incl. Favoritos)"}
            </button>
          </div>
        </div>

        {/* SteamGridDB API Key — 100% en localStorage del navegador, nunca en el código */}
        <div className="mt-5 border-t border-cyan-500/15 pt-4">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
              <KeyRound className="h-3.5 w-3.5" /> API Key de SteamGridDB (Solo en local)
            </label>
            <a
              href="https://www.steamgriddb.com/profile/preferences/api"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
            >
              Mi clave en SteamGridDB <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Se usa para cargar y elegir portadas al pulsar sobre la carátula de cualquier juego. Se guarda únicamente en
            tu navegador (<code className="text-cyan-300">localStorage</code>).
          </p>
          <div className="mt-2 flex gap-2">
            <div className="relative min-w-0 flex-1">
              <input
                type={showSgdbKey ? "text" : "password"}
                data-testid="storage-sgdb-key-input"
                value={sgdbKey}
                onChange={(e) => setSgdbKey(e.target.value)}
                placeholder="Pega tu API Key de SteamGridDB…"
                autoComplete="off"
                className="w-full rounded-xl border border-cyan-500/25 bg-[#070a10] pl-3 pr-9 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
              />
              <button
                type="button"
                onClick={() => setShowSgdbKey((s) => !s)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                aria-label={showSgdbKey ? "Ocultar clave" : "Mostrar clave"}
              >
                {showSgdbKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveSgdbKey}
              className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" /> Guardar
            </button>
            {sgdbKey && (
              <button
                type="button"
                disabled={busy}
                onClick={handleClearSgdbKey}
                title="Borrar API Key local"
                className="rounded-xl border border-rose-500/40 px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Proxy CORS opcional */}
        <div className="mt-4 border-t border-cyan-500/15 pt-4">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
              <Zap className="h-3.5 w-3.5" /> Modo Turbo opcional (Cloudflare Worker gratis)
            </label>
            <button
              type="button"
              onClick={handleCopyWorker}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 px-2 py-1 text-[10px] font-semibold text-cyan-300 hover:bg-cyan-500/15"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              {copied ? "¡Código copiado!" : "Copiar código Worker"}
            </button>
          </div>
          <div className="mt-2 flex gap-2">
            <input
              type="url"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="https://mi-worker.tu-usuario.workers.dev/?url="
              className="min-w-0 flex-1 rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveAndTestProxy}
              className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" /> Guardar
            </button>
          </div>
        </div>

        {msg && <p className="mt-3 text-xs text-cyan-300">{msg}</p>}
      </DialogContent>
    </Dialog>
  );
}

export { WORKER_SNIPPET };
