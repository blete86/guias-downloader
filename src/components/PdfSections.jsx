import { useState } from "react";
import { Download, Eye, FileText, Loader2 } from "lucide-react";
import { Checkbox } from "./ui/checkbox";
import { apiErrorMessage, fetchPdfBlob, triggerDownload } from "../lib/api";
import { cn } from "../lib/utils";

function SectionRow({ item, gameTitle, checked, onToggle, onView }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const download = async () => {
    setLoading(true);
    setError(null);
    try {
      const blob = await fetchPdfBlob(item.url, item.filename, false, gameTitle);
      const url = URL.createObjectURL(blob);
      triggerDownload(url, `${item.filename}.pdf`);
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      data-testid="section-row"
      className={cn(
        "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-colors",
        checked ? "border-cyan-400/50 bg-cyan-500/5" : "border-cyan-500/10 bg-[#0b111c]/60",
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <Checkbox
          checked={checked}
          onCheckedChange={() => onToggle(item.index)}
          data-testid="section-checkbox"
          aria-label={`Marcar ${item.filename}`}
        />
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-cyan-500/10 text-cyan-400">
          <FileText className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm text-slate-200">{item.filename}</p>
          {error && <p className="truncate text-xs text-rose-400">{error}</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-testid="view-pdf-button"
          onClick={() => onView(item)}
          className="flex items-center gap-1.5 rounded-full border border-cyan-500/50 px-3 py-1.5 text-sm text-cyan-300 hover:bg-cyan-500/20 transition-colors"
        >
          <Eye className="h-3.5 w-3.5" /> Ver
        </button>
        <button
          type="button"
          data-testid="download-pdf-button"
          onClick={download}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-full bg-cyan-500 px-3 py-1.5 text-sm font-bold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-60"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} PDF
        </button>
      </div>
    </div>
  );
}

export default function PdfSections({ sections, gameTitle, selected, setSelected, onView }) {
  const all = sections.flatMap((g) => g.items);
  const allSelected = all.length > 0 && all.every((i) => selected.has(i.index));

  const toggle = (index) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const setMany = (items, on) =>
    setSelected((prev) => {
      const next = new Set(prev);
      items.forEach((i) => (on ? next.add(i.index) : next.delete(i.index)));
      return next;
    });

  return (
    <section>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-heading text-2xl sm:text-3xl font-black uppercase tracking-tight text-white">
          Secciones de la guía
        </h2>
        <div className="flex items-center gap-3 text-sm">
          <span className="font-mono2 text-cyan-400" data-testid="selection-count">
            {all.filter((i) => selected.has(i.index)).length}/{all.length} seleccionadas
          </span>
          <button
            type="button"
            data-testid="select-all-toggle"
            onClick={() => setMany(all, !allSelected)}
            className="rounded-full border border-cyan-500/40 px-3 py-1.5 text-cyan-300 hover:bg-cyan-500/15 transition-colors"
          >
            {allSelected ? "Quitar todo" : "Seleccionar todo"}
          </button>
        </div>
      </div>

      <div className="space-y-7" data-testid="pdf-sections">
        {sections.map((group) => {
          const groupAll = group.items.every((i) => selected.has(i.index));
          return (
            <div key={group.group}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="border-l-4 border-cyan-400 pl-3 font-heading text-lg font-black uppercase tracking-tight text-white">
                  {group.group}
                </h3>
                <button
                  type="button"
                  data-testid="group-select-toggle"
                  onClick={() => setMany(group.items, !groupAll)}
                  className="text-xs font-mono2 uppercase tracking-wider text-cyan-400 hover:text-cyan-300"
                >
                  {groupAll ? "Quitar grupo" : "Marcar grupo"}
                </button>
              </div>
              <div className="space-y-2">
                {group.items.map((item) => (
                  <SectionRow
                    key={item.index}
                    item={item}
                    gameTitle={gameTitle}
                    checked={selected.has(item.index)}
                    onToggle={toggle}
                    onView={onView}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
