import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Package } from "lucide-react";
import { apiErrorMessage, startZip, triggerDownload, zipDownloadUrl, zipStatus } from "../lib/api";

/** Panel "Descargar en ZIP": genera en el servidor un PDF por sección marcada. */
export default function DownloadAll({ items, title }) {
  const count = items.length;
  const [state, setState] = useState({ phase: "idle" });
  const timer = useRef(null);

  // Si cambia la selección se vuelve al estado inicial.
  const key = items.map((i) => i.index).join(",");
  useEffect(() => {
    setState((s) => (s.phase === "running" ? s : { phase: "idle" }));
  }, [key]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const poll = async (jobId) => {
    try {
      const st = await zipStatus(jobId);
      if (st.status === "ready") {
        setState({ phase: "ready", total: st.total, done: st.done - (st.failed?.length || 0) });
        triggerDownload(zipDownloadUrl(jobId), "");
        return;
      }
      if (st.status === "error") {
        setState({ phase: "error", message: st.error || "No se pudo generar el ZIP" });
        return;
      }
      setState({ phase: "running", total: st.total, done: st.done, current: st.current_name });
      timer.current = setTimeout(() => poll(jobId), 1000);
    } catch (err) {
      setState({ phase: "error", message: apiErrorMessage(err) });
    }
  };

  const start = async () => {
    if (!count || state.phase === "running") return;
    setState({ phase: "running", total: null, done: 0, current: null });
    try {
      const jobId = await startZip(
        items.map((i) => ({ url: i.url, name: i.filename })),
        title,
      );
      poll(jobId);
    } catch (err) {
      setState({ phase: "error", message: apiErrorMessage(err) });
    }
  };

  const running = state.phase === "running";
  const pct = running && state.total ? Math.round((state.done / state.total) * 100) : 0;

  return (
    <div className="panel p-5" data-testid="download-all-panel">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="font-heading text-lg font-black uppercase tracking-tight text-white">Descargar en ZIP</h3>
          <p className="mt-0.5 text-sm text-slate-400">
            {count > 0 ? (
              <>
                Se generará un PDF por cada sección marcada (
                <span className="font-bold text-cyan-400" data-testid="zip-selected-count">
                  {count}
                </span>
                ) y se empaquetarán en un ZIP.
              </>
            ) : (
              "Marca al menos una sección para generar el ZIP."
            )}
          </p>
          {running && (
            <div className="mt-3">
              <div className="flex justify-between text-[11px] font-mono2 text-cyan-400">
                <span className="truncate pr-3">{state.current || "Preparando…"}</span>
                <span>
                  {state.done}/{state.total ?? "?"}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-fuchsia-500 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}
          {state.phase === "ready" && (
            <p className="mt-3 text-xs text-emerald-400">
              ZIP generado con {state.done} secciones. La descarga debería iniciarse automáticamente.
            </p>
          )}
          {state.phase === "error" && <p className="mt-3 text-xs text-rose-400">{state.message}</p>}
        </div>
        <button
          type="button"
          data-testid="download-all-zip-button"
          disabled={!count || running}
          onClick={start}
          className="shrink-0 rounded-xl bg-gradient-to-r from-cyan-500 via-fuchsia-600 to-pink-500 px-7 py-4 text-base font-black uppercase tracking-wider text-white shadow-[0_0_25px_rgba(0,240,255,0.45)] hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {running ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" /> Generando…
            </>
          ) : state.phase === "ready" ? (
            <>
              <CheckCircle2 className="h-5 w-5" /> ¡Listo!
            </>
          ) : (
            <>
              <Package className="h-5 w-5" /> Descargar ZIP ({count})
            </>
          )}
        </button>
      </div>
    </div>
  );
}
