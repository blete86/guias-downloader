import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CornerDownLeft, Gamepad2, Loader2, RefreshCw, Search, X } from "lucide-react";
import { apiErrorMessage, getIndexStatus, onIndexUpdate, searchGames, warmUpGuidesIndex } from "../lib/api";
import { cn } from "../lib/utils";

function useDebounced(value, delay = 120) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}

export default function SearchBar({ onSelect }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [indexRev, setIndexRev] = useState(0);
  const [idxStatus, setIdxStatus] = useState(() => getIndexStatus());
  const boxRef = useRef(null);
  const inputRef = useRef(null);
  const term = useDebounced(query.trim(), 120);

  // Precalentar el índice nada más abrir la pantalla de inicio y actualizar en vivo si llegan nuevas letras
  useEffect(() => {
    warmUpGuidesIndex();
    return onIndexUpdate((st) => {
      setIdxStatus(st);
      setIndexRev((r) => r + 1);
    });
  }, []);

  const hasTerm = term.length >= 1;

  const {
    data: results = [],
    isFetching,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["search", term, indexRev],
    queryFn: () => searchGames(term),
    enabled: hasTerm,
    placeholderData: (prev) => (hasTerm ? prev : []),
    retry: 1,
  });

  const showDropdown = open && hasTerm;
  const busy = isFetching || (hasTerm && query.trim() !== term);

  useEffect(() => setActive(-1), [term]);

  useEffect(() => {
    const onDoc = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const choose = (item) => {
    setOpen(false);
    onSelect(item);
  };

  const clearInput = () => {
    setQuery("");
    setActive(-1);
    inputRef.current?.focus();
  };

  const onKeyDown = (e) => {
    if (!showDropdown) return;
    if (e.key === "ArrowDown" && results.length > 0) {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === "ArrowUp" && results.length > 0) {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && results.length > 0) {
      e.preventDefault();
      const target = results[active >= 0 ? active : 0];
      if (target) choose(target);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  return (
    <div ref={boxRef} className="relative w-full max-w-2xl mx-auto text-left">
      <div className="relative group">
        <div className="absolute left-3.5 sm:left-5 top-1/2 -translate-y-1/2 text-cyan-400">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Search className="h-5 w-5" />}
        </div>
        <input
          ref={inputRef}
          data-testid="search-input"
          type="text"
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="Busca un videojuego..."
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="w-full bg-[#0b111c]/90 border border-cyan-500/30 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/30 outline-none rounded-2xl pl-11 pr-10 sm:pl-14 sm:pr-28 py-4 sm:py-5 text-base sm:text-lg text-slate-100 placeholder:text-slate-500 transition-all shadow-[0_0_30px_rgba(0,240,255,0.08)] focus:shadow-[0_0_40px_rgba(0,240,255,0.22)]"
        />
        <div className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 flex items-center gap-2">
          {query && (
            <button
              type="button"
              onClick={clearInput}
              aria-label="Limpiar búsqueda"
              className="rounded-full p-1 text-slate-400 hover:bg-cyan-500/15 hover:text-cyan-300 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <div className="hidden sm:flex items-center gap-1 text-[10px] font-mono2 uppercase tracking-widest text-cyan-500/60 border border-cyan-500/25 rounded-md px-2 py-1">
            <CornerDownLeft className="h-3 w-3" /> Enter
          </div>
        </div>
      </div>

      {showDropdown && (
        <div
          data-testid="autocomplete-dropdown"
          className="absolute z-50 mt-3 w-full overflow-hidden rounded-2xl bg-[#0d1320]/97 backdrop-blur-xl border border-cyan-500/30 shadow-[0_18px_50px_rgba(0,240,255,0.18)]"
        >
          {results.length > 0 ? (
            <>
              <ul role="listbox" className="max-h-[380px] overflow-auto py-2">
                {results.map((r, i) => (
                  <li key={r.url} role="option" aria-selected={i === active}>
                    <button
                      type="button"
                      data-testid="autocomplete-item"
                      onMouseEnter={() => setActive(i)}
                      onClick={() => choose(r)}
                      className={cn(
                        "w-full flex items-center gap-3 px-4 py-3 text-left transition-colors",
                        i === active
                          ? "bg-cyan-500/15 text-white font-semibold"
                          : "text-slate-300 hover:bg-cyan-500/10",
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                          r.hasGuide === false
                            ? "bg-amber-500/15 text-amber-400"
                            : "bg-cyan-500/10 text-cyan-400",
                        )}
                      >
                        <Gamepad2 className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {r.name}
                        {r.year ? <span className="ml-1.5 text-xs text-slate-500">({r.year})</span> : null}
                      </span>
                      {r.hasGuide === false && (
                        <span className="shrink-0 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-mono2 uppercase tracking-wider text-amber-300">
                          Sin guía · Ficha
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {!idxStatus.complete && idxStatus.syncing && (
                <div className="flex items-center justify-between border-t border-cyan-500/15 bg-[#070a10]/60 px-4 py-2 text-[11px] text-cyan-400/80">
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Ampliando catálogo en segundo plano…
                  </span>
                  <span className="font-mono2">{idxStatus.count} guías</span>
                </div>
              )}
            </>
          ) : busy || (!idxStatus.complete && idxStatus.syncing) ? (
            <div className="flex items-center gap-3 px-5 py-6 text-sm text-cyan-300">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-cyan-400" />
              <span>Buscando guías para «{query.trim()}»…</span>
            </div>
          ) : isError ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-5 text-xs text-rose-300">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{apiErrorMessage(error)}</span>
              </div>
              <button
                type="button"
                onClick={() => refetch()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-cyan-500/40 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reintentar
              </button>
            </div>
          ) : (
            <div className="px-5 py-5 text-sm text-slate-400">
              No se encontraron guías para <span className="font-semibold text-slate-200">«{query.trim()}»</span>.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
