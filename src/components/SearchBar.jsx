import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CornerDownLeft, Gamepad2, Search } from "lucide-react";
import { searchGames } from "../lib/api";
import { cn } from "../lib/utils";

function useDebounced(value, delay = 250) {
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
  const boxRef = useRef(null);
  const term = useDebounced(query.trim());

  const { data: results = [] } = useQuery({
    queryKey: ["search", term],
    queryFn: () => searchGames(term),
    enabled: term.length >= 2,
    placeholderData: (prev) => prev,
  });

  const visible = open && term.length >= 2 && results.length > 0;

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

  const onKeyDown = (e) => {
    if (!visible) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      // Igual que en el original: Enter abre la sugerencia resaltada.
      if (active >= 0 && results[active]) {
        e.preventDefault();
        choose(results[active]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  return (
    <div ref={boxRef} className="relative w-full max-w-2xl mx-auto text-left">
      <div className="relative group">
        <div className="absolute left-5 top-1/2 -translate-y-1/2 text-cyan-400">
          <Search className="h-5 w-5" />
        </div>
        <input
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
          className="w-full bg-[#0b111c]/90 border border-cyan-500/30 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/30 outline-none rounded-2xl pl-14 pr-28 py-5 text-lg text-slate-100 placeholder:text-slate-500 transition-all shadow-[0_0_30px_rgba(0,240,255,0.08)] focus:shadow-[0_0_40px_rgba(0,240,255,0.22)]"
        />
        <div className="absolute right-4 top-1/2 -translate-y-1/2 hidden sm:flex items-center gap-1 text-[10px] font-mono2 uppercase tracking-widest text-cyan-500/60 border border-cyan-500/25 rounded-md px-2 py-1">
          <CornerDownLeft className="h-3 w-3" /> Enter
        </div>
      </div>

      {visible && (
        <ul
          data-testid="autocomplete-dropdown"
          role="listbox"
          className="absolute z-50 mt-3 w-full max-h-[380px] overflow-auto rounded-2xl bg-[#0d1320]/97 backdrop-blur-xl border border-cyan-500/30 shadow-[0_18px_50px_rgba(0,240,255,0.18)] py-2"
        >
          {results.map((r, i) => (
            <li key={r.url} role="option" aria-selected={i === active}>
              <button
                type="button"
                data-testid="autocomplete-item"
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(r)}
                className={cn(
                  "w-full flex items-center gap-3 px-4 py-3 text-left transition-colors",
                  i === active ? "bg-cyan-500/15 text-white font-semibold" : "text-slate-300 hover:bg-cyan-500/10",
                )}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cyan-500/10 text-cyan-400">
                  <Gamepad2 className="h-4 w-4" />
                </span>
                <span className="truncate">{r.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
