import { useState } from "react";
import {
  Bookmark,
  BookOpen,
  CheckCircle2,
  Circle,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Loader2,
  Play,
  Search,
  Video,
  X,
} from "lucide-react";
import { Checkbox } from "./ui/checkbox";
import { apiErrorMessage, fetchPdfBlob, triggerDownload } from "../lib/api";
import { notifyAppEvent } from "../lib/appLogger";
import { cn, normalize } from "../lib/utils";

function isVisibleSectionBookmark(bookmark) {
  if (!bookmark || bookmark.cleared) return false;
  if (bookmark.manual) return true;
  return (Number(bookmark.page) || 1) > 1 || (Number(bookmark.ratio) || 0) >= 0.08;
}

function SectionRow({
  item,
  gameTitle,
  gameUrl,
  checked,
  completed,
  bookmark = null,
  onClearBookmark = null,
  onToggle,
  onToggleCompleted,
  onView,
  onPlayVideo,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const isVideo = item.kind === "video";
  const isExternalWeb = item.kind === "external_web";

  const download = async () => {
    setLoading(true);
    setError(null);
    try {
      const blob = await fetchPdfBlob(item.url, item.filename, false, gameTitle, gameUrl);
      const url = URL.createObjectURL(blob);
      triggerDownload(url, `${item.filename}.pdf`);
      notifyAppEvent(`PDF descargado: ${item.filename}`, "ok");
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      const errMsg = apiErrorMessage(err);
      setError(errMsg);
      notifyAppEvent(`Error al generar PDF (${item.filename}): ${errMsg}`, "err");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      data-testid="section-row"
      className={cn(
        "flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3 rounded-xl border px-3 sm:px-4 py-2.5 sm:py-3 transition-colors min-w-0 overflow-hidden",
        completed
          ? "border-sky-400/35 bg-sky-500/[0.07]"
          : checked && !isVideo
            ? "border-cyan-400/50 bg-cyan-500/5"
            : isVideo
              ? "border-fuchsia-500/25 bg-[#0b111c]/70"
              : isExternalWeb
                ? "border-amber-500/25 bg-[#0b111c]/70"
                : "border-cyan-500/10 bg-[#0b111c]/60",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start sm:items-center gap-2 sm:gap-3 overflow-hidden">
        <div className="mt-0.5 sm:mt-0 flex shrink-0 items-center gap-2">
          {isVideo ? (
            <span
              className="h-4 w-4 shrink-0 rounded-full border border-slate-700 bg-slate-800/60 opacity-40"
              title="Los enlaces de vídeo no se convierten a PDF"
            />
          ) : (
            <Checkbox
              checked={checked}
              onCheckedChange={() => onToggle(item.index)}
              data-testid="section-checkbox"
              aria-label={`Marcar ${item.filename} para descarga`}
            />
          )}

          <button
            type="button"
            data-testid="section-complete-toggle"
            onClick={() => onToggleCompleted(item.index)}
            title={completed ? "Capítulo completado (clic para desmarcar)" : "Marcar capítulo como leído / completado"}
            className="shrink-0 text-slate-500 hover:text-cyan-400 transition-colors"
          >
            {completed ? (
              <CheckCircle2 className="h-5 w-5 text-cyan-400" />
            ) : (
              <Circle className="h-5 w-5" />
            )}
          </button>

          <span
            className={cn(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-md",
              isVideo
                ? "bg-fuchsia-500/15 text-fuchsia-400"
                : isExternalWeb
                  ? "bg-amber-500/15 text-amber-400"
                  : "bg-cyan-500/10 text-cyan-400",
            )}
          >
            {isVideo ? (
              <Video className="h-3.5 w-3.5" />
            ) : isExternalWeb ? (
              <Globe className="h-3.5 w-3.5" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
          </span>
        </div>

        <div className="min-w-0 flex-1 overflow-hidden">
          <p className={cn("truncate text-sm font-medium", completed ? "line-through text-slate-400" : "text-slate-200")}>
            {item.filename}
          </p>
          {(completed || isVideo || isExternalWeb || (!completed && isVisibleSectionBookmark(bookmark))) && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5 min-w-0">
              {completed && (
                <span className="shrink-0 rounded-md border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-mono2 uppercase tracking-wider text-cyan-300">
                  Completado
                </span>
              )}
              {!completed && isVisibleSectionBookmark(bookmark) && (
                <span
                  data-testid="section-reading-bookmark-badge"
                  title={bookmark.linePreview ? `«${bookmark.linePreview}»` : undefined}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-mono2",
                    bookmark.manual
                      ? "border-amber-400/45 bg-amber-500/12 text-amber-200"
                      : "border-emerald-400/35 bg-emerald-500/12 text-emerald-300",
                  )}
                >
                  {bookmark.manual ? (
                    <Bookmark className="h-2.5 w-2.5 shrink-0 text-amber-300" />
                  ) : (
                    <BookOpen className="h-2.5 w-2.5 shrink-0" />
                  )}
                  <span>
                    {bookmark.manual
                      ? `Continuar en pág. ${bookmark.page}${bookmark.totalPages ? `/${bookmark.totalPages}` : ""}${
                          bookmark.lineNumber ? ` · línea ${bookmark.lineNumber}` : " · punto exacto"
                        }`
                      : bookmark.page > 1
                        ? `Continuar en pág. ${bookmark.page}${bookmark.totalPages ? `/${bookmark.totalPages}` : ""}`
                        : `Lectura al ${Math.max(1, Math.round((bookmark.ratio || 0) * 100))}%`}
                  </span>
                  {onClearBookmark && (
                    <button
                      type="button"
                      data-testid="clear-section-bookmark-outside-btn"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onClearBookmark(item.url);
                      }}
                      title={
                        bookmark.manual
                          ? "Quitar punto manual y continuación sin abrir el PDF"
                          : "Borrar continuación de lectura sin abrir el PDF"
                      }
                      aria-label="Quitar continuación de lectura"
                      className="ml-0.5 inline-flex items-center justify-center rounded px-0.5 text-slate-400 hover:bg-rose-500/25 hover:text-rose-200 transition-colors"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  )}
                </span>
              )}
              {isVideo && (
                <span className="max-w-full truncate rounded-md border border-fuchsia-500/35 bg-fuchsia-500/10 px-1.5 py-0.5 text-[10px] font-mono2 uppercase tracking-wider text-fuchsia-300">
                  Vídeo · {item.host || "Externo"}
                </span>
              )}
              {isExternalWeb && (
                <span className="max-w-full truncate rounded-md border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-mono2 uppercase tracking-wider text-amber-300">
                  Web · {item.host || "Externa"}
                </span>
              )}
            </div>
          )}
          {error && <p className="mt-1 truncate text-xs text-rose-400">{error}</p>}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 self-end sm:self-center">
        {isVideo ? (
          <>
            {item.embedUrl && onPlayVideo && (
              <button
                type="button"
                onClick={() => onPlayVideo(item)}
                className="flex items-center gap-1.5 rounded-full border border-fuchsia-500/50 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm text-fuchsia-300 hover:bg-fuchsia-500/20 transition-colors"
              >
                <Play className="h-3.5 w-3.5" /> Ver vídeo
              </button>
            )}
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-full bg-fuchsia-500 px-3 py-1.5 text-xs sm:text-sm font-bold text-slate-950 hover:bg-fuchsia-400 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Abrir
            </a>
          </>
        ) : isExternalWeb ? (
          <>
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-full bg-amber-400 px-3 py-1.5 text-xs sm:text-sm font-bold text-slate-950 hover:bg-amber-300 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Abrir web
            </a>
            <button
              type="button"
              data-testid="download-pdf-button"
              onClick={download}
              disabled={loading}
              title="Intentar extraer texto de la web externa a PDF"
              className="flex items-center gap-1.5 rounded-full border border-cyan-500/40 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm text-cyan-300 hover:bg-cyan-500/15 transition-colors disabled:opacity-60"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} PDF
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              data-testid="view-pdf-button"
              onClick={() => onView(item)}
              className="flex items-center gap-1 rounded-full border border-cyan-500/50 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm text-cyan-300 hover:bg-cyan-500/20 transition-colors"
            >
              <Eye className="h-3.5 w-3.5" /> Ver
            </button>
            <button
              type="button"
              data-testid="download-pdf-button"
              onClick={download}
              disabled={loading}
              className="flex items-center gap-1 rounded-full bg-cyan-500 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-bold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-60"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} PDF
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function PdfSections({
  sections,
  gameTitle,
  gameUrl,
  selected,
  setSelected,
  completedSections = [],
  readingPositions = {},
  onClearBookmark = null,
  onClearAllBookmarks = null,
  onToggleCompleted,
  onView,
  onPlayVideo,
}) {
  const [hideCompleted, setHideCompleted] = useState(false);
  const [sectionQuery, setSectionQuery] = useState("");
  const normSecQuery = normalize(sectionQuery.trim());

  const all = sections.flatMap((g) => g.items);
  const completedSet = new Set(completedSections);
  const completedCount = all.filter((i) => completedSet.has(i.index)).length;
  const progressPct = all.length > 0 ? Math.round((completedCount / all.length) * 100) : 0;

  const selectableTextItems = all.filter((i) => i.kind !== "video" && i.kind !== "external_web");
  const togglePool = selectableTextItems.length > 0 ? selectableTextItems : all.filter((i) => i.kind !== "video");
  const allSelected = togglePool.length > 0 && togglePool.every((i) => selected.has(i.index));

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
      items
        .filter((i) => i.kind !== "video")
        .forEach((i) => (on ? next.add(i.index) : next.delete(i.index)));
      return next;
    });

  return (
    <section className="space-y-5">
      {/* Barra de progreso de lectura por capítulos (Idea 3) */}
      {all.length > 0 && (
        <div className="panel p-4" data-testid="reading-progress-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-mono2 uppercase tracking-widest text-cyan-400">
                Progreso de lectura · Checklist de capítulos
              </p>
              <p className="mt-0.5 text-sm text-slate-200">
                Has completado <strong className="text-cyan-400">{completedCount}</strong> de{" "}
                <strong>{all.length}</strong> capítulos ({progressPct}%)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onClearAllBookmarks &&
                all.some((i) => !completedSet.has(i.index) && isVisibleSectionBookmark(readingPositions?.[i.url])) && (
                  <button
                    type="button"
                    data-testid="clear-all-reading-bookmarks-btn"
                    onClick={onClearAllBookmarks}
                    title="Quitar todos los puntos manuales y continuaciones de lectura de esta guía"
                    className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/10 px-3 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 transition-colors"
                  >
                    <X className="h-3 w-3" />
                    <span>Quitar continuaciones</span>
                  </button>
                )}
              {completedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setHideCompleted((h) => !h)}
                  className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors"
                >
                  {hideCompleted ? "Mostrar completados" : "Ocultar completados"}
                </button>
              )}
            </div>
          </div>
          <div className="mt-2.5 h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-400 to-indigo-400 shadow-[0_0_12px_rgba(34,211,238,0.45)] transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0 flex-1">
          <h2 className="font-heading text-2xl sm:text-3xl font-black uppercase tracking-tight text-white">
            Secciones de la guía
          </h2>

          {/* Mini buscador instantáneo exclusivo de nombres/grupos de secciones */}
          {all.length > 3 && (
            <div className="relative min-w-[210px] max-w-xs flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-cyan-400" />
              <input
                type="text"
                value={sectionQuery}
                onChange={(e) => setSectionQuery(e.target.value)}
                data-testid="sections-only-mini-search"
                placeholder="Filtrar secciones por título…"
                className="w-full rounded-full border border-cyan-500/30 bg-[#070a10]/90 pl-8 pr-8 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400 transition-colors"
              />
              {sectionQuery && (
                <button
                  type="button"
                  onClick={() => setSectionQuery("")}
                  aria-label="Limpiar filtro de secciones"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {togglePool.length > 0 && (
          <div className="flex items-center gap-3 text-sm">
            <span className="font-mono2 text-cyan-400" data-testid="selection-count">
              {all.filter((i) => selected.has(i.index) && i.kind !== "video").length}/{togglePool.length} seleccionadas
            </span>
            <button
              type="button"
              data-testid="select-all-toggle"
              onClick={() => setMany(togglePool, !allSelected)}
              className="rounded-full border border-cyan-500/40 px-3 py-1.5 text-cyan-300 hover:bg-cyan-500/15 transition-colors"
            >
              {allSelected ? "Quitar todo" : "Seleccionar todo"}
            </button>
          </div>
        )}
      </div>

      <div className="space-y-7" data-testid="pdf-sections">
        {normSecQuery &&
          sections.every((group) => {
            const groupMatches = normalize(group.group || "").includes(normSecQuery);
            return group.items.every((i) => {
              if (hideCompleted && completedSet.has(i.index)) return true;
              return !groupMatches && !normalize(`${i.filename || ""} ${i.name || ""}`).includes(normSecQuery);
            });
          }) && (
            <div className="panel p-4 text-center text-xs text-slate-400" data-testid="sections-mini-search-empty">
              No hay ninguna sección cuyo título coincida con «<strong className="text-cyan-300">{sectionQuery.trim()}</strong>».
            </div>
          )}

        {sections.map((group) => {
          const groupMatches = normSecQuery ? normalize(group.group || "").includes(normSecQuery) : true;
          const visibleItems = group.items.filter((i) => {
            if (hideCompleted && completedSet.has(i.index)) return false;
            if (!normSecQuery) return true;
            return groupMatches || normalize(`${i.filename || ""} ${i.name || ""}`).includes(normSecQuery);
          });
          if (visibleItems.length === 0) return null;

          const groupToggleable = group.items.filter((i) => i.kind !== "video" && i.kind !== "external_web");
          const effectiveGroupItems =
            groupToggleable.length > 0 ? groupToggleable : group.items.filter((i) => i.kind !== "video");
          const groupAll =
            effectiveGroupItems.length > 0 && effectiveGroupItems.every((i) => selected.has(i.index));

          return (
            <div key={group.group}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="border-l-4 border-cyan-400 pl-3 font-heading text-lg font-black uppercase tracking-tight text-white">
                  {group.group}
                </h3>
                {effectiveGroupItems.length > 0 && (
                  <button
                    type="button"
                    data-testid="group-select-toggle"
                    onClick={() => setMany(effectiveGroupItems, !groupAll)}
                    className="text-xs font-mono2 uppercase tracking-wider text-cyan-400 hover:text-cyan-300"
                  >
                    {groupAll ? "Quitar grupo" : "Marcar grupo"}
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {visibleItems.map((item) => (
                  <SectionRow
                    key={item.index}
                    item={item}
                    gameTitle={gameTitle}
                    gameUrl={gameUrl}
                    checked={selected.has(item.index)}
                    completed={completedSet.has(item.index)}
                    bookmark={readingPositions?.[item.url] || null}
                    onClearBookmark={onClearBookmark}
                    onToggle={toggle}
                    onToggleCompleted={onToggleCompleted}
                    onView={onView}
                    onPlayVideo={onPlayVideo}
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
