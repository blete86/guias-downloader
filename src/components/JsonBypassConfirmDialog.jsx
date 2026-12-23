import { AlertTriangle, FileJson, ShieldAlert, Unlock } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

export default function JsonBypassConfirmDialog({
  open,
  titleLabel = "Dato protegido por JSON",
  detailText = "",
  onCancel,
  onConfirmBypass,
}) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onCancel?.()}>
      <DialogContent
        data-testid="json-bypass-confirm-modal"
        className="max-w-md border-amber-400/50 bg-[#080d18] p-5 sm:p-6 space-y-4 shadow-[0_0_35px_rgba(251,191,36,0.18)]"
      >
        <DialogTitle className="flex items-center gap-2.5 font-heading text-base sm:text-lg font-black uppercase tracking-tight text-amber-200 pr-6">
          <ShieldAlert className="h-5 w-5 shrink-0 text-amber-400" />
          <span>Protección de Datos JSON</span>
        </DialogTitle>

        <div className="rounded-xl border border-amber-400/30 bg-amber-500/[0.08] p-3.5 space-y-2 text-xs text-slate-200 leading-relaxed">
          <p className="flex items-center gap-1.5 font-bold text-amber-200">
            <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>{titleLabel}</span>
          </p>
          <p className="text-slate-300">
            {detailText ||
              "Este apartado contiene datos cargados o actualizados mediante un archivo JSON, por lo que está protegido frente a modificaciones automáticas o de IA."}
          </p>
          <p className="flex items-start gap-1.5 text-[11px] text-amber-100/90 pt-0.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>
              ¿Deseas <strong>saltarte la protección JSON de manera puntual</strong> únicamente para ejecutar esta acción manual ahora? (La protección seguirá activa después frente a cambios automáticos).
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid="cancel-json-bypass-btn"
            onClick={onCancel}
            className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:text-white transition-colors"
          >
            Cancelar y mantener JSON
          </button>

          <button
            type="button"
            data-testid="confirm-json-bypass-btn"
            onClick={onConfirmBypass}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-amber-300 transition-colors"
          >
            <Unlock className="h-3.5 w-3.5" />
            Saltar protección ahora
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
