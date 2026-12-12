import { useEffect, useState } from "react";
import { Check, Copy, Database, Loader2, RefreshCw, Save, Trash2, Zap } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { clearCacheStores, getStorageStats } from "../lib/db";
import { fetchText, getCustomProxy, setCustomProxy } from "../lib/http";
import { buildLiveGuidesIndex } from "../lib/api";

const WORKER_SNIPPET = `export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "*",
        },
      });
    }
    const target = new URL(request.url).searchParams.get("url");
    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response("OK - Uso: ?url=https://...", { status: 200 });
    }
    const upstream = await fetch(target, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "es-ES,es;q=0.9",
      },
      redirect: "follow",
    });
    const headers = new Headers(upstream.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.delete("Content-Security-Policy");
    headers.delete("X-Frame-Options");
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};`;

export default function StorageModal({ open, onClose }) {
  const [stats, setStats] = useState(null);
  const [proxyUrl, setProxyUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = async () => {
    const s = await getStorageStats();
    setStats(s);
    setProxyUrl(getCustomProxy());
  };

  useEffect(() => {
    if (open) {
      setMsg(null);
      setCopied(false);
      load();
    }
  }, [open]);

  const handleSaveAndTestProxy = async () => {
    let clean = (proxyUrl || "").trim();
    if (clean && !clean.includes("?url=") && !clean.includes("{url}") && !clean.endsWith("?")) {
      clean = `${clean.replace(/\/$/, "")}/?url=`;
      setProxyUrl(clean);
    }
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
      setMsg(`Índice actualizado: ${list.length} guías guardadas en local.`);
    } catch (err) {
      setMsg(`Error: ${err?.message || "No se pudo actualizar"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleClearCache = async () => {
    setBusy(true);
    try {
      await clearCacheStores({ clearIndex: false });
      await load();
      setMsg("Caché de fichas y PDFs vaciada correctamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg p-6">
        <div className="flex items-center gap-2.5 text-cyan-400">
          <Database className="h-5 w-5" />
          <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
            Almacenamiento local y Conexión
          </DialogTitle>
        </div>
        <DialogDescription className="mt-1 text-xs text-slate-400">
          Guías Downloader guarda el índice, las fichas y los PDFs en IndexedDB dentro de tu navegador.
        </DialogDescription>

        <div className="mt-4 grid grid-cols-3 gap-3 text-center">
          <div className="rounded-xl border border-cyan-500/20 bg-[#070a10]/70 p-3">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Índice</p>
            <p className="mt-1 font-heading text-2xl font-black text-cyan-400">{stats?.guidesCount ?? "—"}</p>
          </div>
          <div className="rounded-xl border border-cyan-500/20 bg-[#070a10]/70 p-3">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Fichas</p>
            <p className="mt-1 font-heading text-2xl font-black text-fuchsia-400">{stats?.gamesCount ?? "—"}</p>
          </div>
          <div className="rounded-xl border border-cyan-500/20 bg-[#070a10]/70 p-3">
            <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">PDFs</p>
            <p className="mt-1 font-heading text-2xl font-black text-emerald-400">{stats?.pdfsCount ?? "—"}</p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleRebuildIndex}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-cyan-500/40 px-3 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Actualizar índice
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleClearCache}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Vaciar fichas y PDFs
          </button>
        </div>

        <div className="mt-5 border-t border-cyan-500/15 pt-4">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
              <Zap className="h-3.5 w-3.5" /> Modo Turbo opcional (Cloudflare Worker propio gratis)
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
          <p className="mt-1 text-xs text-slate-400">
            Por defecto usa <code className="text-cyan-300">proxy.cors.dev</code> automático. Si usas Brave/uBlock o quieres velocidad dedicada tipo servidor (100.000 req/día gratis), pega el código en Cloudflare Workers y pon aquí su URL:
          </p>
          <div className="mt-2.5 flex gap-2">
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
              <Save className="h-3.5 w-3.5" /> Guardar y probar
            </button>
          </div>
        </div>

        {msg && <p className="mt-3 text-xs text-cyan-300">{msg}</p>}
      </DialogContent>
    </Dialog>
  );
}
