import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, FileStack, FolderArchive, Loader2, Package, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import {
  apiErrorMessage,
  buildIndividualZipBlob,
  generateSelectedSectionPdfs,
  getOrCreateSectionPdf,
  triggerBlobDownload,
} from "../lib/api";
import { executeGuideMerge, validateSectionPdfs } from "../lib/pdfMerger";
import { safeFilename } from "../lib/utils";

export default function DownloadAll({ items, title }) {
  const count = items.length;
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [validationAlert, setValidationAlert] = useState(null);
  const [mergeReport, setMergeReport] = useState(null);
  const [state, setState] = useState({ phase: "idle" });

  const key = items.map((i) => i.index).join(",");
  useEffect(() => {
    setState((s) => (s.phase === "running" ? s : { phase: "idle" }));
  }, [key]);

  /**
   * Regenera desde cero (borrando caché IndexedDB y HTML) únicamente los apartados que hayan dado error o incidencia en validación.
   */
  const healProblematicPdfs = async (currentPdfs, failedList, contentProblems) => {
    const problemUrls = new Set();
    for (const f of failedList) {
      if (f.url) problemUrls.add(f.url);
    }
    for (const p of contentProblems) {
      const match = currentPdfs.find((x) => x.filename === p.filename);
      if (match?.url) problemUrls.add(match.url);
    }

    const targetsToRecreate = items.filter((it) => problemUrls.has(it.url));
    if (!targetsToRecreate.length) {
      return { pdfs: currentPdfs, stillFailed: failedList };
    }

    const byUrl = new Map(currentPdfs.map((p) => [p.url, p]));
    const stillFailed = [];

    for (let i = 0; i < targetsToRecreate.length; i += 1) {
      const it = targetsToRecreate[i];
      const name = safeFilename(it.filename || it.name || `${it.index} - Seccion`);
      setState({
        phase: "running",
        current: `Volviendo a crear PDF (${i + 1}/${targetsToRecreate.length}): ${name}…`,
        done: i,
        total: targetsToRecreate.length,
      });
      try {
        const fresh = await getOrCreateSectionPdf(it.url, name, {
          gameTitle: title,
          forceRefresh: true,
        });
        byUrl.set(it.url, {
          index: it.index,
          url: it.url,
          filename: `${name}.pdf`,
          bytes: fresh.bytes,
          item: it,
        });
      } catch (err) {
        byUrl.delete(it.url);
        stillFailed.push({
          filename: `${name}.pdf`,
          url: it.url,
          index: it.index,
          reason: err?.message || "No se pudo recrear el PDF",
        });
      }
    }

    const mergedList = items.map((it) => byUrl.get(it.url)).filter(Boolean);
    return { pdfs: mergedList, stillFailed };
  };

  const runIndividualZip = async () => {
    setChoiceOpen(false);
    setMergeReport(null);
    setState({ phase: "running", current: "Generando apartados en PDF…", done: 0, total: count });
    try {
      let { pdfs, failed } = await generateSelectedSectionPdfs(items, title, (p) =>
        setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
      );

      // Si algún PDF individual tuvo problema al crearse, volver a crearlo automáticamente antes de empaquetar
      if (failed.length > 0) {
        const healed = await healProblematicPdfs(pdfs, failed, []);
        pdfs = healed.pdfs;
      }

      if (!pdfs.length) throw new Error("No se pudo generar ningún PDF.");
      const zipBlob = await buildIndividualZipBlob(pdfs, (p) =>
        setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
      );
      triggerBlobDownload(zipBlob, `${safeFilename(title || "Guia")}.zip`);
      setState({
        phase: "ready",
        summary: `ZIP generado con ${pdfs.length} secciones individuales. La descarga debería iniciarse automáticamente.`,
      });
    } catch (err) {
      setState({ phase: "error", message: apiErrorMessage(err) });
    }
  };

  const finishMerge = async (validatedFiles, skipProblems = false, problemSet = new Set()) => {
    setValidationAlert(null);
    setState({
      phase: "running",
      current: "Analizando bandas y maquetando PDF continuo…",
      done: 0,
      total: validatedFiles.length,
    });
    try {
      const res = await executeGuideMerge(validatedFiles, title, {
        skipProblems,
        problemSet,
        onProgress: (p) => setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
      });

      // Entrega siempre en UNA ÚNICA descarga:
      // - Si es 1 único PDF de tamaño normal (<= 80 MB): descarga directa del archivo .pdf único.
      // - Si supera 80 MB o tuvo que dividirse en partes (> 180 MB para no agotar memoria): se mete dentro de un único .zip para que el navegador no bloquee múltiples descargas ni dé error.
      const totalMb = res.parts.reduce((acc, p) => acc + p.sizeMb, 0);
      let deliveryNote = ` (${totalMb.toFixed(1)} MB)`;

      if (res.parts.length === 1 && totalMb <= 80) {
        const only = res.parts[0];
        triggerBlobDownload(new Blob([only.bytes], { type: "application/pdf" }), only.filename);
      } else {
        setState({
          phase: "running",
          current:
            res.parts.length > 1
              ? `Empaquetando las ${res.parts.length} partes en un único ZIP…`
              : "Comprimiendo PDF de gran tamaño en un ZIP…",
          done: validatedFiles.length,
          total: validatedFiles.length,
        });
        const zipBlob = await buildIndividualZipBlob(
          res.parts.map((p) => ({ filename: p.filename, bytes: p.bytes })),
          (p) => setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
        );
        const zipName = `${safeFilename(title || "Guia")} - Guia Unida.zip`;
        triggerBlobDownload(zipBlob, zipName);
        deliveryNote =
          res.parts.length > 1
            ? ` · Entregado en un único ZIP dividido en ${res.parts.length} partes (${res.parts
                .map((p) => `${p.filename}: págs. ${p.pageStart}-${p.pageEnd}, ${p.sizeMb} MB`)
                .join(" | ")})`
            : ` · Entregado en ZIP por gran tamaño (${totalMb.toFixed(1)} MB)`;
      }

      const summary = `PDF unido optimizado: ${res.originalPages} págs originales → ${res.finalPages} págs finales · Palabras perdidas: ${res.missingWords} · Relleno medio: ${Math.round(res.avgFill * 100)}%${deliveryNote}.`;

      setMergeReport(res);
      setState({ phase: "ready", summary });
    } catch (err) {
      setState({ phase: "error", message: apiErrorMessage(err) });
    }
  };

  const runMergedPdf = async () => {
    setChoiceOpen(false);
    setMergeReport(null);
    setState({ phase: "running", current: "Generando apartados seleccionados…", done: 0, total: count });
    try {
      let { pdfs, failed } = await generateSelectedSectionPdfs(items, title, (p) =>
        setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
      );

      let check = await validateSectionPdfs(pdfs, (p) =>
        setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
      );

      // AUTO-RECREACIÓN: si la revisión detecta cualquier PDF fallido, vacío, corrupto o con poco texto, vuelve a crearlo automáticamente y revalida
      if (failed.length > 0 || check.problems.length > 0) {
        const healed = await healProblematicPdfs(check.files, failed, check.problems);
        pdfs = healed.pdfs;
        failed = healed.stillFailed;
        check = await validateSectionPdfs(pdfs, (p) =>
          setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
        );
      }

      if (!check.files.length && !failed.length) {
        throw new Error("No se pudo generar ningún apartado.");
      }

      const allProblems = [...failed, ...check.problems];
      if (allProblems.length > 0 || check.gaps.length > 0 || check.dups.length > 0) {
        setState({ phase: "idle" });
        setValidationAlert({
          files: check.files,
          failed,
          contentProblems: check.problems,
          problems: allProblems,
          gaps: check.gaps,
          dups: check.dups,
        });
        return;
      }

      await finishMerge(check.files, false, new Set());
    } catch (err) {
      setState({ phase: "error", message: apiErrorMessage(err) });
    }
  };

  const retryOnlyProblemSectionsFromModal = async () => {
    if (!validationAlert) return;
    const snap = validationAlert;
    setValidationAlert(null);
    try {
      const healed = await healProblematicPdfs(snap.files, snap.failed || [], snap.contentProblems || []);
      const check = await validateSectionPdfs(healed.pdfs, (p) =>
        setState({ phase: "running", current: p.current, done: p.done, total: p.total }),
      );
      const allProblems = [...healed.stillFailed, ...check.problems];
      if (allProblems.length > 0 || check.gaps.length > 0 || check.dups.length > 0) {
        setState({ phase: "idle" });
        setValidationAlert({
          files: check.files,
          failed: healed.stillFailed,
          contentProblems: check.problems,
          problems: allProblems,
          gaps: check.gaps,
          dups: check.dups,
        });
        return;
      }
      await finishMerge(check.files, false, new Set());
    } catch (err) {
      setState({ phase: "error", message: apiErrorMessage(err) });
    }
  };

  const handlePrimaryClick = () => {
    if (!count || state.phase === "running") return;
    if (count > 1) setChoiceOpen(true);
    else runIndividualZip();
  };

  const running = state.phase === "running";
  const pct = running && state.total ? Math.round((state.done / state.total) * 100) : 0;

  return (
    <>
      <div className="panel p-5" data-testid="download-all-panel">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="font-heading text-lg font-black uppercase tracking-tight text-white">Descargar en ZIP</h3>
            <p className="mt-0.5 text-sm text-slate-400">
              {count > 0 ? (
                <>
                  Se procesarán las secciones marcadas (
                  <span className="font-bold text-cyan-400" data-testid="zip-selected-count">
                    {count}
                  </span>
                  ){count > 1 ? ": podrás descargarlas individuales en ZIP o unirlas en un único PDF." : " en un ZIP."}
                </>
              ) : (
                "Marca al menos una sección para descargar."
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
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <p className="text-xs text-emerald-400">{state.summary}</p>
                {mergeReport?.previewImages?.length > 0 && (
                  <button
                    type="button"
                    data-testid="open-merge-verification-button"
                    onClick={() => setMergeReport({ ...mergeReport, modalOpen: true })}
                    className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/15"
                  >
                    <Eye className="h-3 w-3" /> Verificación visual
                  </button>
                )}
              </div>
            )}

            {state.phase === "error" && <p className="mt-3 text-xs text-rose-400">{state.message}</p>}
          </div>

          <button
            type="button"
            data-testid="download-all-zip-button"
            disabled={!count || running}
            onClick={handlePrimaryClick}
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

      {/* Ventana emergente al descargar múltiples PDF seleccionados */}
      <Dialog open={choiceOpen} onOpenChange={setChoiceOpen}>
        <DialogContent className="max-w-lg p-6" data-testid="merge-choice-modal">
          <DialogTitle className="font-heading text-2xl font-black uppercase tracking-tight text-white">
            ¿Cómo quieres descargar los {count} PDF?
          </DialogTitle>
          <DialogDescription className="mt-1 text-sm text-slate-400">
            Elige si prefieres unirlos en un único PDF continuo optimizado para imprimir o descargarlos de forma
            individual dentro de un ZIP.
          </DialogDescription>

          <div className="mt-5 grid gap-3">
            <button
              type="button"
              data-testid="choice-merge-pdf"
              onClick={runMergedPdf}
              className="group flex items-start gap-4 rounded-2xl border border-cyan-400/40 bg-cyan-500/10 p-4 text-left hover:bg-cyan-500/20 transition-colors"
            >
              <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-400 text-slate-950">
                <FileStack className="h-5 w-5" />
              </span>
              <div>
                <p className="font-heading text-base font-black uppercase text-cyan-300">
                  Unir en un único PDF
                </p>
                <p className="mt-1 text-xs text-slate-300">
                  Flujo continuo A4 sin espacios en blanco ni saltos entre apartados, texto 100% vectorial, sin
                  cabeceras repetidas, con número de página en el pie, índice de marcadores y empaquetado automático en ZIP si es de gran tamaño.
                </p>
              </div>
            </button>

            <button
              type="button"
              data-testid="choice-individual-zip"
              onClick={runIndividualZip}
              className="group flex items-start gap-4 rounded-2xl border border-cyan-500/20 bg-[#070a10]/80 p-4 text-left hover:border-cyan-400/50 transition-colors"
            >
              <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-fuchsia-500/20 text-fuchsia-400">
                <FolderArchive className="h-5 w-5" />
              </span>
              <div>
                <p className="font-heading text-base font-black uppercase text-white">
                  De forma individual (ZIP)
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Un archivo PDF independiente por cada apartado seleccionado (`1 - …pdf`, `2 - …pdf`) empaquetados en
                  un archivo `.zip`.
                </p>
              </div>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Parada de seguridad tras intentar regenerar automáticamente los PDFs con problemas */}
      <Dialog open={!!validationAlert} onOpenChange={(o) => !o && setValidationAlert(null)}>
        <DialogContent className="max-w-lg p-6" data-testid="merge-validation-modal">
          <div className="flex items-center gap-2.5 text-amber-400">
            <AlertTriangle className="h-6 w-6 shrink-0" />
            <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
              Revisión previa: apartados con incidencias
            </DialogTitle>
          </div>
          <DialogDescription className="mt-2 text-xs text-slate-300">
            Tras intentar recrear automáticamente los apartados problemáticos, persisten las siguientes incidencias:
          </DialogDescription>

          <div className="mt-3 max-h-56 overflow-auto rounded-xl border border-amber-500/30 bg-[#070a10] p-3 text-xs space-y-1.5">
            {validationAlert?.problems.map((p) => (
              <p key={p.filename} className="text-rose-300">
                • <strong>{p.filename}</strong>: {p.reason}
              </p>
            ))}
            {validationAlert?.gaps.length > 0 && (
              <p className="text-amber-300">
                • <strong>Huecos en la numeración (1..N):</strong> faltan los apartados {validationAlert.gaps.join(", ")}
              </p>
            )}
            {validationAlert?.dups.length > 0 && (
              <p className="text-amber-300">
                • <strong>Números repetidos:</strong> {validationAlert.dups.join(", ")}
              </p>
            )}
          </div>

          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setValidationAlert(null)}
              className="rounded-xl border border-cyan-500/40 px-3.5 py-2 text-xs font-bold text-cyan-300 hover:bg-cyan-500/15"
            >
              Detener y revisar
            </button>
            {validationAlert?.problems?.length > 0 && (
              <button
                type="button"
                data-testid="recreate-failed-pdfs-button"
                onClick={retryOnlyProblemSectionsFromModal}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Volver a crear fallidos ({validationAlert.problems.length})
              </button>
            )}
            {validationAlert?.files?.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  finishMerge(
                    validationAlert.files,
                    true,
                    new Set(validationAlert.problems.map((p) => p.filename)),
                  )
                }
                className="rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400"
              >
                Unir omitiendo incidencias
              </button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal de verificación visual post-unión */}
      <Dialog
        open={!!mergeReport?.modalOpen}
        onOpenChange={(o) => !o && setMergeReport((r) => (r ? { ...r, modalOpen: false } : null))}
      >
        <DialogContent className="max-w-4xl p-6">
          <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
            Verificación del PDF unido
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs text-slate-400">
            Páginas antes: {mergeReport?.originalPages} → Páginas después: {mergeReport?.finalPages} · Palabras que
            faltan: {mergeReport?.missingWords} · Relleno medio: {Math.round((mergeReport?.avgFill || 0) * 100)}%
          </DialogDescription>

          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 max-h-[70vh] overflow-auto">
            {mergeReport?.previewImages?.map((img) => (
              <div key={img.page} className="rounded-xl border border-cyan-500/20 bg-[#070a10] p-2 text-center">
                <p className="mb-1.5 text-[10px] font-mono2 uppercase text-cyan-400">{img.label}</p>
                <img src={img.dataUrl} alt={img.label} className="mx-auto rounded bg-white shadow" />
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
