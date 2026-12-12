import { useEffect, useState } from "react";
import { Database, Loader2, RefreshCw, Save, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { clearCacheStores, getStorageStats } from "../lib/db";
import { getCustomProxy, setCustomProxy } from "../lib/http";
import { buildLiveGuidesIndex } from "../lib/api";

export default function StorageModal({ open, onClose }) {
  const [stats, setStats] = useState(null);
  const [proxyUrl, setProxyUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = async () => {
    const s = await getStorageStats();
    setStats(s);
    setProxyUrl(getCustomProxy());
  };

  useEffect(() => {
    if (open) {
      setMsg(null);
      load();
    }
  }, [open]);

  const handleSaveProxy = () => {
    setCustomProxy(proxyUrl);
    setMsg("Configuración de proxy guardada localmente.");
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
            Almacenamiento local (IndexedDB)
          </DialogTitle>
        </div>
        <DialogDescription className="mt-1 text-xs text-slate-400">
          Guías Downloader funciona sin servidor en tu navegador, guardando el índice, las fichas y los PDFs
          generados en IndexedDB para acceso instantáneo y offline.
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
          <label className="block text-[10px] font-mono2 uppercase tracking-widest text-slate-400">
            Proxy CORS personalizado (opcional)
          </label>
          <p className="mt-0.5 text-xs text-slate-500">
            Déjalo vacío para usar los proxies públicos automáticos, o indica tu propio Worker (ej.{" "}
            <code className="text-cyan-400">https://mi-worker.workers.dev/?url=</code>).
          </p>
          <div className="mt-2 flex gap-2">
            <input
              type="url"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="https://..."
              className="min-w-0 flex-1 rounded-xl border border-cyan-500/25 bg-[#070a10] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
            />
            <button
              type="button"
              onClick={handleSaveProxy}
              className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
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
