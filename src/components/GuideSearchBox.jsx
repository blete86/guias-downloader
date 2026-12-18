import { useState } from "react";
import { Download, Eye, FileSearch, Loader2, Search, X } from "lucide-react";
import { apiErrorMessage, fetchPdfBlob, searchInsideGameGuide, triggerDownload } from "../lib/api";

export default function GuideSearchBox({ game, onViewSection }) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);
  const [downloadingUrl, setDownloadingUrl] = useState(null);

  const handleSearch = async (e) => {
    e?.preventDefault();
    const q = query.trim();
    if (q.length < 2 || searching) return;
    setSearching(true);
    setProgress({ done: 0, total: (game.sections || []).flatMap((g) => g.items).length, current: "" });
    try {
      const hits = await searchInsideGameGuide(game, q, (p) => setProgress(p));
      setResults({ term: q, hits });
    } catch (err) {
      setResults({ term: q, hits: [], error: apiErrorMessage(err) });
    } finally {
      setSearching(false);
      setProgress(null);
    }
  };

  const clear = () => {
    setQuery("");
    setResults(null);
  };

  const downloadHitPdf = async (item) => {
    setDownloadingUrl(item.url);
    try {
      const blob = await fetchPdfBlob(item.url, item.filename, false, game.title, game.url);
      const blobUrl = URL.createObjectURL(blob);
      triggerDownload(blobUrl, `${item.filename}.pdf`);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    } finally {
      setDownloadingUrl(null);
    }
  };

  return (
    <div className="panel p-5 space-y-3" data-testid="internal-guide-search">
      <div className="flex items-center gap-2 text-[11px] font-mono2 uppercase tracking-[0.25em] text-cyan-400">
        <FileSearch className="h-3.5 w-3.5" /> Buscador interno en la guía
      </div>
      <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-cyan-400" />
          <input
            type="text"
            data-testid="guide-internal-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar jefe, arma, misión, llave o NPC dentro de todos los capítulos…"
            className="w-full rounded-xl border border-cyan-500/30 bg-[#070a10] pl-10 pr-9 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400"
          />
          {query && (
            <button
              type="button"
              onClick={clear}
              aria-label="Limpiar búsqueda interna"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          type="submit"
          disabled={query.trim().length < 2 || searching}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
        >
          {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          {searching ? "Buscando…" : "Buscar en guía"}
        </button>
      </form>

      {searching && progress && (
        <p className="text-xs font-mono2 text-cyan-300">
          Analizando capítulos ({progress.done}/{progress.total}): {progress.current}
        </p>
      )}

      {results && !searching && (
        <div className="pt-2 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>
              {results.hits.length > 0
                ? `${results.hits.length} ${results.hits.length === 1 ? "capítulo menciona" : "capítulos mencionan"} «${results.term}»:`
                : `No se encontraron menciones a «${results.term}» en los capítulos de esta guía.`}
            </span>
            <button type="button" onClick={clear} className="text-cyan-400 hover:text-cyan-300">
              Cerrar resultados
            </button>
          </div>

          {results.hits.length > 0 && (
            <div className="max-h-80 overflow-auto space-y-2 pr-1">
              {results.hits.map(({ item, groupName, occurrences, snippet }) => (
                <div
                  key={item.url}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-cyan-500/25 bg-[#070a10]/85 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-cyan-300">{item.filename}</span>
                      <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-mono2 text-slate-400">
                        {groupName} · {occurrences} {occurrences === 1 ? "coincidencia" : "coincidencias"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400 line-clamp-2">{snippet}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onViewSection(item)}
                      className="inline-flex items-center gap-1 rounded-full border border-cyan-500/50 px-3 py-1 text-xs text-cyan-300 hover:bg-cyan-500/20"
                    >
                      <Eye className="h-3.5 w-3.5" /> Ver
                    </button>
                    <button
                      type="button"
                      disabled={downloadingUrl === item.url}
                      onClick={() => downloadHitPdf(item)}
                      className="inline-flex items-center gap-1 rounded-full bg-cyan-500 px-3 py-1 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                    >
                      {downloadingUrl === item.url ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      PDF
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
