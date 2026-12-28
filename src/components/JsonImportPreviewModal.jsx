import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  FileJson,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import SafeCoverImage from "./SafeCoverImage";
import { commitManualGamesPreviewSelection } from "../lib/manualGameImporter";
import { bakeManualIconToPermanentDataUrl } from "../lib/api";
import { cn } from "../lib/utils";

const TROPHY_FIELD_COLUMNS = [
  { key: "name", label: "Nombre" },
  { key: "grade", label: "Grado" },
  { key: "iconUrl", label: "Icono" },
  { key: "requirement", label: "Requisito" },
  { key: "howTo", label: "Cómo lograrlo" },
  { key: "tags", label: "Tags" },
  { key: "dlcGroup", label: "DLC" },
];

const GRADE_LABEL_ES = {
  platinum: "Platino",
  gold: "Oro",
  silver: "Plata",
  bronze: "Bronce",
};

export default function JsonImportPreviewModal({
  open,
  initialDraftGames = [],
  onClose,
  onCommitted,
}) {
  const [drafts, setDrafts] = useState([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [trophyFilter, setTrophyFilter] = useState("all"); // "all" | "new" | "diff" | "app_only" | "deleted"
  const [expandedRowId, setExpandedRowId] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDrafts(structuredClone(initialDraftGames || []));
      setActiveIdx(0);
      setTrophyFilter("all");
      setExpandedRowId(null);
      setSaving(false);
    }
  }, [open, initialDraftGames]);

  const currentDraft = drafts[activeIdx] || null;

  const updateCurrentDraft = (updater) => {
    setDrafts((prev) =>
      prev.map((d, idx) => (idx === activeIdx ? updater(d) : d)),
    );
  };

  // Acciones rápidas globales sobre el juego activo
  const handleSelectAllInCurrentGame = (checked) => {
    updateCurrentDraft((d) => ({
      ...d,
      metadataFields: (d.metadataFields || []).map((mf) => ({
        ...mf,
        selected: mf.hasIncoming ? checked : false,
      })),
      specFields: (d.specFields || []).map((sf) => ({
        ...sf,
        selected: sf.hasIncoming ? checked : false,
      })),
      trophyRows: (d.trophyRows || []).map((tr) => {
        if (tr.status === "only_in_app") return tr;
        return {
          ...tr,
          included: checked ? true : tr.included,
          fields: {
            name: checked && Boolean(tr.incoming?.name),
            enName: checked && Boolean(tr.incoming?.enName),
            grade: checked && Boolean(tr.incoming?.grade),
            iconUrl: checked && Boolean(tr.incoming?.iconUrl),
            requirement: checked && Boolean(tr.incoming?.requirement),
            howTo: checked && Boolean(tr.incoming?.howTo),
            tags: checked && Boolean(tr.incoming?.tags?.length),
            dlcGroup: checked && tr.incoming?.dlcGroup !== undefined,
          },
        };
      }),
    }));
  };

  const toggleMetadataField = (fieldKey) => {
    updateCurrentDraft((d) => ({
      ...d,
      metadataFields: d.metadataFields.map((mf) =>
        mf.key === fieldKey && mf.hasIncoming ? { ...mf, selected: !mf.selected } : mf,
      ),
    }));
  };

  const toggleSpecField = (specKey) => {
    updateCurrentDraft((d) => ({
      ...d,
      specFields: d.specFields.map((sf) =>
        sf.key === specKey && sf.hasIncoming ? { ...sf, selected: !sf.selected } : sf,
      ),
    }));
  };

  const toggleBulkTrophyColumn = (colKey, value) => {
    updateCurrentDraft((d) => ({
      ...d,
      trophyRows: (d.trophyRows || []).map((tr) => {
        if (!tr.included || tr.status === "only_in_app" || !tr.incoming) return tr;
        const hasVal =
          colKey === "tags"
            ? Boolean(tr.incoming.tags?.length)
            : colKey === "dlcGroup"
              ? tr.incoming.dlcGroup !== undefined
              : Boolean(tr.incoming[colKey]);
        if (!hasVal) return tr;
        return {
          ...tr,
          fields: {
            ...tr.fields,
            [colKey]: value,
          },
        };
      }),
    }));
  };

  const toggleSingleTrophyField = (rowId, colKey) => {
    updateCurrentDraft((d) => ({
      ...d,
      trophyRows: d.trophyRows.map((tr) =>
        tr.rowId === rowId
          ? { ...tr, fields: { ...tr.fields, [colKey]: !tr.fields[colKey] } }
          : tr,
      ),
    }));
  };

  const toggleDeleteTrophyRow = (rowId) => {
    updateCurrentDraft((d) => {
      const target = (d.trophyRows || []).find((tr) => tr.rowId === rowId);
      const willRestoreAppOnly = Boolean(
        d.replaceAllAppTrophies && target && target.status === "only_in_app" && !target.included,
      );
      return {
        ...d,
        ...(willRestoreAppOnly ? { replaceAllAppTrophies: false } : {}),
        trophyRows: d.trophyRows.map((tr) =>
          tr.rowId === rowId ? { ...tr, included: !tr.included } : tr,
        ),
      };
    });
  };

  const removeAllNewUnmatchedTrophies = () => {
    updateCurrentDraft((d) => ({
      ...d,
      trophyRows: (d.trophyRows || []).map((tr) =>
        tr.status === "new_in_json" ? { ...tr, included: false } : tr,
      ),
    }));
  };

  // Opción directa: Eliminar todos los trofeos que ya tenía la App y quedarse ÚNICAMENTE con los del JSON
  const toggleReplaceAllAppTrophies = (nextReplaceVal) => {
    updateCurrentDraft((d) => {
      const enable = typeof nextReplaceVal === "boolean" ? nextReplaceVal : !d.replaceAllAppTrophies;
      if (enable) {
        const backupRows = d._mergeModeRowsBackup || structuredClone(d.trophyRows || []);
        const backupSpecs = d._mergeModeSpecsBackup || structuredClone(d.specFields || []);
        return {
          ...d,
          replaceAllAppTrophies: true,
          _mergeModeRowsBackup: backupRows,
          _mergeModeSpecsBackup: backupSpecs,
          specFields: (d.specFields || []).map((sf) => ({
            ...sf,
            selected: sf.hasIncoming ? true : false,
          })),
          trophyRows: (d.trophyRows || []).map((tr) => {
            if (tr.status === "only_in_app" || !tr.incoming) {
              return { ...tr, included: false };
            }
            const inc = tr.incoming;
            return {
              ...tr,
              included: true,
              fields: {
                name: Boolean(inc.name),
                enName: Boolean(inc.enName),
                grade: Boolean(inc.grade),
                iconUrl: Boolean(inc.iconUrl),
                requirement: Boolean(inc.requirement),
                howTo: Boolean(inc.howTo),
                tags: Boolean(inc.tags?.length),
                dlcGroup: inc.dlcGroup !== undefined,
              },
            };
          }),
        };
      }

      // Al desactivar, restaurar la comparación/fusión con los trofeos que tenía la App
      return {
        ...d,
        replaceAllAppTrophies: false,
        specFields: d._mergeModeSpecsBackup ? structuredClone(d._mergeModeSpecsBackup) : d.specFields,
        trophyRows: d._mergeModeRowsBackup ? structuredClone(d._mergeModeRowsBackup) : d.trophyRows,
      };
    });
    if (trophyFilter === "app_only") {
      setTrophyFilter("all");
    }
  };

  const trophySummary = useMemo(() => {
    const rows = currentDraft?.trophyRows || [];
    const active = rows.filter((r) => r.included);
    const deleted = rows.filter((r) => !r.included);
    const newInJson = rows.filter((r) => r.status === "new_in_json");
    const onlyInApp = rows.filter((r) => r.status === "only_in_app");
    const matched = rows.filter((r) => r.status === "matched");
    return {
      totalRows: rows.length,
      finalCount: active.length,
      deletedCount: deleted.length,
      newCount: newInJson.length,
      onlyAppCount: onlyInApp.length,
      matchedCount: matched.length,
    };
  }, [currentDraft]);

  const visibleTrophyRows = useMemo(() => {
    const rows = currentDraft?.trophyRows || [];
    if (trophyFilter === "new") return rows.filter((r) => r.status === "new_in_json" && r.included);
    if (trophyFilter === "app_only") return rows.filter((r) => r.status === "only_in_app" && r.included);
    if (trophyFilter === "deleted") return rows.filter((r) => !r.included);
    if (trophyFilter === "diff") {
      return rows.filter(
        (r) =>
          r.included &&
          (r.status !== "matched" || Object.values(r.fields || {}).some(Boolean)),
      );
    }
    return rows;
  }, [currentDraft, trophyFilter]);

  const handleConfirmCommit = async (loadEverythingNow = false) => {
    if (saving || !drafts.length) return;
    setSaving(true);
    try {
      let toCommit = drafts;
      if (loadEverythingNow) {
        toCommit = drafts.map((d) => ({
          ...d,
          included: true,
          metadataFields: (d.metadataFields || []).map((mf) => ({
            ...mf,
            selected: mf.hasIncoming ? true : false,
          })),
          specFields: (d.specFields || []).map((sf) => ({
            ...sf,
            selected: sf.hasIncoming ? true : false,
          })),
          trophyRows: (d.trophyRows || []).map((tr) =>
            tr.status === "only_in_app"
              ? (d.replaceAllAppTrophies ? { ...tr, included: false } : tr)
              : {
                  ...tr,
                  fields: {
                    name: Boolean(tr.incoming?.name),
                    enName: Boolean(tr.incoming?.enName),
                    grade: Boolean(tr.incoming?.grade),
                    iconUrl: Boolean(tr.incoming?.iconUrl),
                    requirement: Boolean(tr.incoming?.requirement),
                    howTo: Boolean(tr.incoming?.howTo),
                    tags: Boolean(tr.incoming?.tags?.length),
                    dlcGroup: tr.incoming?.dlcGroup !== undefined,
                  },
                },
          ),
        }));
      }

      const res = await commitManualGamesPreviewSelection(toCommit, {
        bakeIconFn: bakeManualIconToPermanentDataUrl,
      });
      onCommitted?.(res);
    } finally {
      setSaving(false);
    }
  };

  if (!currentDraft) return null;

  const availableMetaFields = (currentDraft.metadataFields || []).filter(
    (mf) => mf.hasIncoming || mf.currentVal,
  );
  const availableSpecFields = (currentDraft.specFields || []).filter(
    (sf) => sf.hasIncoming || sf.currentVal,
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !saving && onClose?.()}>
      <DialogContent
        data-testid="json-import-preview-modal"
        className="max-w-4xl max-h-[92vh] overflow-y-auto overflow-x-hidden border-cyan-400/40 bg-[#060a13] p-4 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 pr-7">
          <div>
            <DialogTitle className="flex items-center gap-2 font-heading text-lg sm:text-xl font-black uppercase tracking-tight text-white">
              <FileJson className="h-5 w-5 shrink-0 text-amber-300" />
              <span>Vista Previa y Selección de Datos del JSON</span>
            </DialogTitle>
            <p className="mt-1 text-xs text-slate-300">
              Revisa qué datos hay actualmente en la app y marca únicamente los campos o trofeos del JSON que quieras insertar o modificar (puedes eliminar trofeos falsos con la papelera).
            </p>
          </div>
        </div>

        {/* Selector de pestaña si el JSON traía varios juegos */}
        {drafts.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-cyan-500/20 bg-[#0a101d] p-2">
            {drafts.map((d, idx) => (
              <div key={d.draftId} className="inline-flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={d.included}
                  onChange={() =>
                    setDrafts((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, included: !x.included } : x)),
                    )
                  }
                  className="h-3.5 w-3.5 accent-cyan-400"
                  title="Incluir este juego en la importación"
                />
                <button
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  className={cn(
                    "rounded-lg px-2.5 py-1 text-xs font-bold transition-colors",
                    idx === activeIdx
                      ? "bg-cyan-500/25 text-cyan-200 border border-cyan-400/50"
                      : "text-slate-400 hover:text-white",
                  )}
                >
                  {d.displayTitle}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Cabecera de estado del juego + Botones rápidos de selección */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/25 bg-[#0a101d] px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-heading text-sm sm:text-base font-black text-white">
              {currentDraft.displayTitle}
            </span>
            <span
              className={cn(
                "rounded-md border px-2 py-0.5 text-[10px] font-mono2 font-bold uppercase",
                currentDraft.isExistingGame
                  ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
                  : "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
              )}
            >
              {currentDraft.isExistingGame ? "Ficha existente en la App" : "Ficha nueva"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleSelectAllInCurrentGame(true)}
              className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25"
            >
              Marcar todo el JSON
            </button>
            {currentDraft.isExistingGame && (
              <button
                type="button"
                onClick={() => {
                  updateCurrentDraft((d) => ({
                    ...d,
                    metadataFields: (d.metadataFields || []).map((mf) => ({
                      ...mf,
                      selected: mf.hasIncoming && !mf.currentVal,
                    })),
                    specFields: (d.specFields || []).map((sf) => ({
                      ...sf,
                      selected: sf.hasIncoming && !sf.currentVal,
                    })),
                    trophyRows: (d.trophyRows || []).map((tr) => {
                      if (tr.status !== "matched") return tr;
                      const cur = tr.current || {};
                      const inc = tr.incoming || {};
                      return {
                        ...tr,
                        fields: {
                          name: false,
                          enName: !cur.enName && Boolean(inc.enName),
                          grade: !cur.grade && Boolean(inc.grade),
                          iconUrl: !cur.iconUrl && Boolean(inc.iconUrl),
                          requirement: !cur.requirement && Boolean(inc.requirement),
                          howTo: !cur.howTo && Boolean(inc.howTo),
                          tags: !(cur.tags?.length) && Boolean(inc.tags?.length),
                          dlcGroup: !cur.dlcGroup && Boolean(inc.dlcGroup),
                        },
                      };
                    }),
                  }));
                }}
                className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25"
              >
                Solo huecos vacíos
              </button>
            )}
            <button
              type="button"
              onClick={() => handleSelectAllInCurrentGame(false)}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white"
            >
              Desmarcar campos
            </button>
          </div>
        </div>

        {/* SECCIÓN 1: DATOS DE LA FICHA GENERAL (Actual vs JSON) */}
        {availableMetaFields.some((f) => f.hasIncoming) && (
          <div className="rounded-2xl border border-cyan-500/20 bg-[#090e19] p-3.5 space-y-2.5">
            <h4 className="text-xs font-mono2 font-bold uppercase tracking-wider text-cyan-400">
              1. Datos de la Ficha del Juego (elige qué insertar o modificar)
            </h4>
            <div className="divide-y divide-slate-800/90 text-xs">
              {availableMetaFields.map((mf) => (
                <label
                  key={mf.key}
                  className={cn(
                    "grid grid-cols-1 sm:grid-cols-[190px_1fr_1fr] items-start sm:items-center gap-2 py-2 px-1.5 rounded-lg transition-colors",
                    mf.hasIncoming ? "cursor-pointer hover:bg-cyan-500/[0.05]" : "opacity-60",
                  )}
                >
                  <div className="flex items-center gap-2 font-semibold text-slate-200">
                    <input
                      type="checkbox"
                      disabled={!mf.hasIncoming}
                      checked={Boolean(mf.selected && mf.hasIncoming)}
                      onChange={() => toggleMetadataField(mf.key)}
                      className="h-4 w-4 rounded accent-cyan-400 disabled:opacity-40"
                    />
                    <span>{mf.label}</span>
                  </div>

                  <div className="min-w-0 rounded-lg border border-slate-800 bg-[#05080f] px-2.5 py-1.5">
                    <span className="block text-[9.5px] font-mono2 uppercase text-slate-500">
                      Actual en la App
                    </span>
                    <span className="block truncate text-slate-300" title={mf.currentVal || "Sin dato"}>
                      {mf.currentVal || <em className="text-slate-600">Vacío</em>}
                    </span>
                  </div>

                  <div
                    className={cn(
                      "min-w-0 rounded-lg border px-2.5 py-1.5",
                      mf.selected && mf.hasIncoming
                        ? "border-cyan-400/50 bg-cyan-500/10 text-cyan-100"
                        : "border-slate-800 bg-[#05080f] text-slate-400",
                    )}
                  >
                    <span className="block text-[9.5px] font-mono2 uppercase text-cyan-400/80">
                      Nuevo en JSON
                    </span>
                    <div className="flex items-center gap-2 min-w-0">
                      {mf.isImage && mf.incomingVal && (
                        <SafeCoverImage
                          src={mf.incomingVal}
                          width={64}
                          alt="Portada JSON"
                          className="h-8 w-6 shrink-0 rounded object-cover border border-cyan-400/30"
                        />
                      )}
                      <span className="block truncate" title={mf.incomingVal || "No incluido en JSON"}>
                        {mf.hasIncoming ? mf.incomingVal : <em className="text-slate-600">No incluido en JSON</em>}
                      </span>
                    </div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}

        {/* SECCIÓN 2: DATOS DEL PLATINO (Specs) */}
        {availableSpecFields.some((sf) => sf.hasIncoming) && (
          <div className="rounded-2xl border border-cyan-500/20 bg-[#090e19] p-3.5 space-y-2.5">
            <h4 className="text-xs font-mono2 font-bold uppercase tracking-wider text-cyan-400">
              2. Datos del Platino
            </h4>
            <div className="grid gap-2 sm:grid-cols-2 text-xs">
              {availableSpecFields.map((sf) => (
                <label
                  key={sf.key}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-xl border p-2.5 transition-colors",
                    sf.hasIncoming ? "cursor-pointer" : "opacity-55",
                    sf.selected && sf.hasIncoming
                      ? "border-cyan-400/45 bg-cyan-500/10"
                      : "border-slate-800 bg-[#05080f]",
                  )}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      disabled={!sf.hasIncoming}
                      checked={Boolean(sf.selected && sf.hasIncoming)}
                      onChange={() => toggleSpecField(sf.key)}
                      className="h-3.5 w-3.5 rounded accent-cyan-400"
                    />
                    <span className="truncate font-semibold text-slate-200">{sf.label}</span>
                  </div>
                  <div className="shrink-0 text-right font-mono2 text-[11px]">
                    <span className="text-slate-400">{sf.currentVal || "--"}</span>
                    <span className="mx-1.5 text-slate-600">→</span>
                    <span className={sf.hasIncoming ? "font-bold text-cyan-300" : "text-slate-600"}>
                      {sf.incomingVal || "--"}
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}

        {/* SECCIÓN 3: COMPARADOR GRANULAR Y LIMPIEZA DE TROFEOS */}
        {currentDraft.trophyRows?.length > 0 && (
          <div className="rounded-2xl border border-cyan-500/25 bg-[#090e19] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-mono2 font-bold uppercase tracking-wider text-cyan-400">
                3. Trofeos ({trophySummary.finalCount} quedarán en la ficha)
              </h4>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono2">
                <span className="rounded-md border border-slate-700 bg-[#05080f] px-2 py-0.5 text-slate-300">
                  En App: <strong>{currentDraft.appTrophyCount}</strong>
                </span>
                <span className="rounded-md border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-cyan-200">
                  En JSON: <strong>{currentDraft.jsonTrophyCount}</strong>
                </span>
                {trophySummary.deletedCount > 0 && (
                  <span className="rounded-md border border-rose-500/45 bg-rose-500/15 px-2 py-0.5 text-rose-200">
                    Eliminados: <strong>{trophySummary.deletedCount}</strong>
                  </span>
                )}
              </div>
            </div>

            {/* OPCIÓN PARA ELIMINAR LOS TROFEOS ACTUALES DE LA APP Y QUEDARSE ÚNICAMENTE CON LOS DEL JSON */}
            {currentDraft.appTrophyCount > 0 && currentDraft.jsonTrophyCount > 0 && (
              <div
                data-testid="replace-all-app-trophies-box"
                onClick={() => toggleReplaceAllAppTrophies(!currentDraft.replaceAllAppTrophies)}
                className={cn(
                  "cursor-pointer rounded-xl border p-3 transition-all flex flex-wrap items-center justify-between gap-3",
                  currentDraft.replaceAllAppTrophies
                    ? "border-rose-400/70 bg-rose-500/15 shadow-[0_0_18px_rgba(244,63,94,0.18)]"
                    : "border-cyan-500/30 bg-[#05080f]/95 hover:border-rose-400/45 hover:bg-rose-500/[0.06]",
                )}
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    data-testid="replace-all-app-trophies-checkbox"
                    checked={Boolean(currentDraft.replaceAllAppTrophies)}
                    onChange={(e) => {
                      e.stopPropagation();
                      toggleReplaceAllAppTrophies(e.target.checked);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded accent-rose-500 cursor-pointer"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <p
                      className={cn(
                        "text-xs font-bold",
                        currentDraft.replaceAllAppTrophies ? "text-rose-200" : "text-white",
                      )}
                    >
                      Eliminar los trofeos que tiene la App ({currentDraft.appTrophyCount}) y quedarme únicamente con los del JSON ({currentDraft.jsonTrophyCount})
                    </p>
                    <p className="text-[11px] text-slate-300 leading-snug">
                      {currentDraft.replaceAllAppTrophies
                        ? "Activado: se borrarán por completo todos los trofeos antiguos de la App (sin mezclar nombres, textos ni iconos previos) y se guardarán solo los del JSON."
                        : "Desactivado (modo fusión): combina los datos nuevos del JSON con los trofeos existentes en la App. Márcalo para sustituir la lista entera."}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="replace-all-app-trophies-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleReplaceAllAppTrophies(!currentDraft.replaceAllAppTrophies);
                  }}
                  className={cn(
                    "shrink-0 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors",
                    currentDraft.replaceAllAppTrophies
                      ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30"
                      : "border-rose-400/50 bg-rose-500/20 text-rose-100 hover:bg-rose-500/30",
                  )}
                >
                  {currentDraft.replaceAllAppTrophies ? (
                    <>
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Volver a fusionar con App</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Dejar solo los del JSON</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* ALERTA DE DIFERENCIA EN EL NÚMERO DE TROFEOS ENTRE LA APP Y EL JSON */}
            {(currentDraft.hasTrophyCountMismatch || trophySummary.newCount > 0 || trophySummary.onlyAppCount > 0) &&
              currentDraft.appTrophyCount > 0 && (
                <div
                  data-testid="trophy-count-mismatch-alert"
                  className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-3 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2.5"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <div className="space-y-0.5">
                      <p className="font-bold text-amber-200">
                        Diferencia detectada: la App tiene {currentDraft.appTrophyCount} trofeos y el JSON trae{" "}
                        {currentDraft.jsonTrophyCount}.
                      </p>
                      <p className="text-[11px] text-amber-100/85">
                        Coinciden <strong>{trophySummary.matchedCount}</strong> trofeos ·{" "}
                        <strong>{trophySummary.newCount}</strong> vienen solo en el JSON (revisa por si la IA inventó
                        alguno y pulsa la papelera para eliminarlo) ·{" "}
                        <strong>{trophySummary.onlyAppCount}</strong> estaban solo en la App.
                      </p>
                    </div>
                  </div>
                  {trophySummary.newCount > 0 && (
                    <button
                      type="button"
                      onClick={removeAllNewUnmatchedTrophies}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-rose-400/50 bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-bold text-rose-100 hover:bg-rose-500/30"
                    >
                      <Trash2 className="h-3 w-3" />
                      Descartar los {trophySummary.newCount} nuevos del JSON
                    </button>
                  )}
                </div>
              )}

            {/* Selectores masivos por columna de trofeo (Nombre, Grado, Icono, Requisito, Cómo lograrlo, Tags, DLC) */}
            <div className="rounded-xl border border-slate-800 bg-[#05080f] p-2.5 space-y-1.5">
              <p className="text-[11px] text-slate-400">
                Activar o desactivar campos del JSON para todos los trofeos a la vez:
              </p>
              <div className="flex flex-wrap gap-1.5">
                {TROPHY_FIELD_COLUMNS.map((col) => {
                  const anyChecked = currentDraft.trophyRows.some(
                    (r) => r.included && r.status !== "only_in_app" && r.fields?.[col.key],
                  );
                  return (
                    <button
                      key={col.key}
                      type="button"
                      onClick={() => toggleBulkTrophyColumn(col.key, !anyChecked)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                        anyChecked
                          ? "border-cyan-400/55 bg-cyan-500/20 text-cyan-100"
                          : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200",
                      )}
                    >
                      {anyChecked && <Check className="h-3 w-3 text-cyan-300" />}
                      {col.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Filtros rápidos de revisión de filas */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "all", label: `Todos (${currentDraft.trophyRows.length})` },
                ...(trophySummary.newCount > 0
                  ? [{ id: "new", label: `Nuevos en JSON (${trophySummary.newCount})` }]
                  : []),
                ...(trophySummary.onlyAppCount > 0
                  ? [{ id: "app_only", label: `Solo en App (${trophySummary.onlyAppCount})` }]
                  : []),
                { id: "diff", label: "Con cambios seleccionados" },
                ...(trophySummary.deletedCount > 0
                  ? [{ id: "deleted", label: `Eliminados (${trophySummary.deletedCount})` }]
                  : []),
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTrophyFilter(tab.id)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                    trophyFilter === tab.id
                      ? "border-cyan-400 bg-cyan-500/20 text-white"
                      : "border-slate-800 bg-[#05080f] text-slate-400 hover:text-slate-200",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Lista de trofeos con comparación Actual vs JSON y botón Papelera para eliminar falsos */}
            <div className="max-h-[340px] overflow-y-auto space-y-2 pr-1">
              {visibleTrophyRows.map((row, idx) => {
                const cur = row.current;
                const inc = row.incoming;
                const isExpanded = expandedRowId === row.rowId;
                const pureJsonMode = Boolean(currentDraft.replaceAllAppTrophies && inc);
                const previewIcon = pureJsonMode
                  ? (row.fields?.iconUrl && inc?.iconUrl) || ""
                  : (row.fields?.iconUrl && inc?.iconUrl) || cur?.iconUrl || inc?.iconUrl || "";
                const displayName = pureJsonMode
                  ? inc?.name || `Trofeo #${idx + 1}`
                  : (row.fields?.name && inc?.name) || cur?.name || inc?.name || `Trofeo #${idx + 1}`;
                const displayGrade = pureJsonMode
                  ? (row.fields?.grade && inc?.grade) || inc?.grade || "bronze"
                  : (row.fields?.grade && inc?.grade) || cur?.grade || inc?.grade || "bronze";

                return (
                  <div
                    key={row.rowId}
                    data-testid="preview-trophy-row"
                    className={cn(
                      "rounded-xl border p-2.5 text-xs transition-all",
                      !row.included
                        ? "border-rose-500/30 bg-rose-950/20 opacity-60"
                        : row.status === "new_in_json"
                          ? "border-amber-400/35 bg-amber-500/[0.06]"
                          : row.status === "only_in_app"
                            ? "border-indigo-400/30 bg-indigo-500/[0.06]"
                            : "border-slate-800 bg-[#05080f]/90",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        {previewIcon ? (
                          <SafeCoverImage
                            src={previewIcon}
                            width={80}
                            alt={displayName}
                            className="h-10 w-10 shrink-0 rounded-lg border border-cyan-500/25 object-cover bg-slate-950"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 font-mono2 text-[10px] text-slate-400">
                            {GRADE_LABEL_ES[displayGrade]?.slice(0, 3) || "TR"}
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "font-heading text-xs sm:text-sm font-bold text-white",
                                !row.included && "line-through text-rose-300",
                              )}
                            >
                              {displayName}
                            </span>
                            <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[9.5px] font-mono2 uppercase text-slate-300">
                              {GRADE_LABEL_ES[displayGrade] || displayGrade}
                            </span>
                            {row.status === "new_in_json" && (
                              <span className="rounded border border-amber-400/45 bg-amber-500/20 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-amber-200">
                                Nuevo en JSON
                              </span>
                            )}
                            {row.status === "only_in_app" && (
                              <span className="rounded border border-indigo-400/45 bg-indigo-500/20 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-indigo-200">
                                {currentDraft.replaceAllAppTrophies ? "Eliminado de la App" : "Solo en App"}
                              </span>
                            )}
                            {row.status === "matched" && currentDraft.replaceAllAppTrophies && row.included && (
                              <span className="rounded border border-rose-400/45 bg-rose-500/20 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-rose-200">
                                Solo datos del JSON
                              </span>
                            )}
                            {(inc?.dlcGroup || cur?.dlcGroup) && (
                              <span className="rounded border border-indigo-400/40 bg-indigo-500/15 px-1.5 py-0.5 text-[9.5px] font-mono2 text-indigo-200">
                                DLC: {inc?.dlcGroup || cur?.dlcGroup}
                              </span>
                            )}
                          </div>

                          {/* Chips individuales para marcar qué campos de este trofeo tomar del JSON */}
                          {row.included && row.status !== "only_in_app" && inc && (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              {TROPHY_FIELD_COLUMNS.map((col) => {
                                const hasInc =
                                  col.key === "tags"
                                    ? Boolean(inc.tags?.length)
                                    : col.key === "dlcGroup"
                                      ? Boolean(inc.dlcGroup || cur?.dlcGroup)
                                      : Boolean(inc[col.key]);
                                if (!hasInc) return null;
                                const active = Boolean(row.fields?.[col.key]);
                                return (
                                  <button
                                    key={col.key}
                                    type="button"
                                    onClick={() => toggleSingleTrophyField(row.rowId, col.key)}
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition-colors",
                                      active
                                        ? "border-cyan-400/55 bg-cyan-500/20 text-cyan-100"
                                        : "border-slate-800 bg-slate-900/90 text-slate-500 hover:text-slate-300",
                                    )}
                                  >
                                    {active && <Check className="h-2.5 w-2.5 text-cyan-300" />}
                                    {col.label}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setExpandedRowId(isExpanded ? null : row.rowId)}
                          title="Comparar valores actuales de la App frente al JSON"
                          className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:text-cyan-300"
                        >
                          {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          data-testid="preview-delete-trophy-btn"
                          onClick={() => toggleDeleteTrophyRow(row.rowId)}
                          title={
                            row.included
                              ? "Eliminar este trofeo (útil si es falso o duplicado)"
                              : "Restaurar este trofeo"
                          }
                          className={cn(
                            "inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition-colors",
                            row.included
                              ? "border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                              : "border-emerald-400/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25",
                          )}
                        >
                          {row.included ? (
                            <>
                              <Trash2 className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">Eliminar</span>
                            </>
                          ) : (
                            <>
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>Restaurar</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Detalle comparativo lado a lado: Actual en App vs Nuevo en JSON */}
                    {isExpanded && (
                      <div className="mt-2.5 grid gap-2 sm:grid-cols-2 border-t border-slate-800 pt-2.5 text-[11px]">
                        <div className="rounded-lg border border-slate-800 bg-[#080d17] p-2.5 space-y-1">
                          <p className="font-mono2 text-[10px] uppercase text-slate-400">
                            Actual en la App
                          </p>
                          {cur ? (
                            <>
                              <p><strong>Nombre:</strong> {cur.name}</p>
                              <p><strong>Grado:</strong> {GRADE_LABEL_ES[cur.grade] || cur.grade}</p>
                              <p><strong>Requisito:</strong> {cur.requirement || <em className="text-slate-500">Vacío</em>}</p>
                              <p className="whitespace-pre-line">
                                <strong>Cómo lograrlo:</strong>{" "}
                                {cur.howTo || cur.guideHowTo || <em className="text-slate-500">Vacío</em>}
                              </p>
                              <p><strong>Tags:</strong> {(cur.tags || []).join(", ") || "Ninguno"}</p>
                              <p><strong>DLC:</strong> {cur.dlcGroup || "Juego base"}</p>
                            </>
                          ) : (
                            <p className="italic text-slate-500">Este trofeo no existe actualmente en la App.</p>
                          )}
                        </div>

                        <div className="rounded-lg border border-cyan-500/25 bg-cyan-950/15 p-2.5 space-y-1">
                          <p className="font-mono2 text-[10px] uppercase text-cyan-300">
                            En el JSON subido
                          </p>
                          {inc ? (
                            <>
                              <p><strong>Nombre:</strong> {inc.name}</p>
                              <p><strong>Grado:</strong> {GRADE_LABEL_ES[inc.grade] || inc.grade}</p>
                              <p><strong>Requisito:</strong> {inc.requirement || <em className="text-slate-500">Vacío</em>}</p>
                              <p className="whitespace-pre-line">
                                <strong>Cómo lograrlo:</strong>{" "}
                                {inc.howTo || <em className="text-slate-500">Vacío</em>}
                              </p>
                              <p><strong>Tags:</strong> {(inc.tags || []).join(", ") || "Ninguno"}</p>
                              <p><strong>DLC:</strong> {inc.dlcGroup || "Juego base"}</p>
                            </>
                          ) : (
                            <p className="italic text-slate-500">Este trofeo no venía en el JSON subido.</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Barra inferior de confirmación */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-cyan-500/20 pt-3">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:text-white disabled:opacity-50"
          >
            Cancelar
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="json-preview-load-all-btn"
              disabled={saving}
              onClick={() => handleConfirmCommit(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/55 bg-amber-500/15 px-3.5 py-2 text-xs font-bold text-amber-100 hover:bg-amber-500/25 disabled:opacity-50 transition-colors"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-amber-300" />}
              Cargar todo del JSON (respetando eliminados)
            </button>

            <button
              type="button"
              data-testid="json-preview-apply-selected-btn"
              disabled={saving}
              onClick={() => handleConfirmCommit(false)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50 transition-colors"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Aplicar datos seleccionados
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
