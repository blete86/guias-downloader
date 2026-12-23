import { useEffect, useMemo, useState } from "react";
import { Check, FileJson, Image as ImageIcon, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { GeminiStarGlyph } from "./Stats";
import { hasIncompletePlatinumSpecs } from "../lib/trofeosPsn";
import { cn } from "../lib/utils";

export default function AiCompletionModal({
  open,
  onClose,
  game,
  trophiesData,
  mode = "trophies", // "trophies" | "full_refresh" | "metadata"
  showTrophiesOptions = true,
  busy = false,
  onConfirmRun,
}) {
  const protection = useMemo(() => {
    const jp = game?.json_protected_fields || {};
    const isLegacyFullGameJson = Boolean(game?.manual_json_override && Object.keys(jp).length === 0);
    const hasMetaVal = Boolean(game?.platform && game?.developer && game?.publisher && game?.release);
    const metadataLockedByJson =
      (jp.platform && jp.developer && jp.publisher && jp.release) ||
      (isLegacyFullGameJson && hasMetaVal);

    const scoresLockedByJson =
      (jp.metacritic_score && jp.hltb) ||
      (isLegacyFullGameJson && game?.metacritic_score != null && Boolean(game?.hltb));

    const mediaLockedByJson =
      (jp.youtube_embed && jp.screenshots) ||
      (isLegacyFullGameJson && Boolean(game?.youtube_embed) && Boolean(game?.screenshots?.length));

    const trophiesList = trophiesData?.trophies || [];
    const isJsonTrophyList = Boolean(trophiesData?.manual_override || isLegacyFullGameJson);

    const jsonSpecsProt = trophiesData?.json_protected_specs || {};
    const specsLockedByJson =
      isJsonTrophyList &&
      !hasIncompletePlatinumSpecs(trophiesData?.specs) &&
      (Object.keys(jsonSpecsProt).length >= 6 || isLegacyFullGameJson);

    const trophyListLockedByJson = Boolean(isJsonTrophyList && trophiesList.length > 0);
    const trophyListAutoLocked = Boolean(trophiesData?.auto_locked && trophiesList.length > 0);

    const unlockedMissingIconsCount = trophiesList.filter(
      (t) => !t.iconUrl && !t.iconLocked && !t.jsonProtectedFields?.iconUrl,
    ).length;
    const allIconsLockedOrPresent = trophiesList.length > 0 && unlockedMissingIconsCount === 0;
    const allIconsFromJson =
      trophiesList.length > 0 &&
      trophiesList.every((t) => Boolean(t.iconUrl && (t.jsonProtectedFields?.iconUrl || isJsonTrophyList)));

    const expandableHowToCount = trophiesList.filter((t, idx) => {
      if (t.grade === "platinum" && idx === 0) return false;
      if (t.jsonProtectedFields?.howTo) return false;
      if (isJsonTrophyList && (t.guideHowTo || t.howTo)) return false;
      return true;
    }).length;
    const howToLockedByJson = trophiesList.length > 0 && expandableHowToCount === 0 && isJsonTrophyList;

    const verifiableNamesCount = trophiesList.filter(
      (t) => !t.nameLocked && !t.jsonProtectedFields?.name && !isJsonTrophyList,
    ).length;
    const namesLockedByJson = trophiesList.length > 0 && (isJsonTrophyList || verifiableNamesCount === 0);

    return {
      metadataLockedByJson,
      scoresLockedByJson,
      mediaLockedByJson,
      specsLockedByJson,
      trophyListLockedByJson,
      trophyListAutoLocked,
      unlockedMissingIconsCount,
      allIconsLockedOrPresent,
      allIconsFromJson,
      expandableHowToCount,
      howToLockedByJson,
      namesLockedByJson,
      hasTrophiesLoaded: trophiesList.length > 0,
    };
  }, [game, trophiesData]);

  const [selected, setSelected] = useState({
    metadata: false,
    scores: false,
    media: false,
    platinumSpecs: true,
    missingTrophies: true,
    icons: true,
    expandHowTo: true,
    verifyNames: true,
  });

  useEffect(() => {
    if (!open) return;
    const isFull = mode === "full_refresh";
    const isMeta = mode === "metadata";

    setSelected({
      metadata: (isFull || isMeta) && !protection.metadataLockedByJson,
      scores: isFull && !protection.scoresLockedByJson,
      media: isFull && !protection.mediaLockedByJson,
      platinumSpecs:
        !isMeta &&
        showTrophiesOptions &&
        !protection.specsLockedByJson,
      missingTrophies:
        !isMeta &&
        showTrophiesOptions &&
        !protection.trophyListLockedByJson &&
        !protection.trophyListAutoLocked,
      icons:
        !isMeta &&
        showTrophiesOptions &&
        (!protection.hasTrophiesLoaded || protection.unlockedMissingIconsCount > 0),
      expandHowTo:
        !isMeta &&
        showTrophiesOptions &&
        !protection.howToLockedByJson,
      verifyNames:
        !isMeta &&
        showTrophiesOptions &&
        !protection.namesLockedByJson,
    });
  }, [open, mode, showTrophiesOptions, protection]);

  const toggleOpt = (key, disabled) => {
    if (disabled || busy) return;
    setSelected((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const trophyOptions = showTrophiesOptions
    ? [
        {
          key: "platinumSpecs",
          title: "Datos del Platino",
          desc: "Horas estimadas, dificultad sobre 10, partidas mínimas, trofeos online/perdibles, trucos y PS Plus.",
          jsonLocked: protection.specsLockedByJson,
          disabled: protection.specsLockedByJson,
          aiTag: true,
        },
        {
          key: "missingTrophies",
          title: protection.hasTrophiesLoaded ? "Completar lista de Trofeos faltantes" : "Buscar lista completa de Trofeos",
          desc: "Comprueba si faltan trofeos oficiales en la lista y los añade sin borrar tu progreso.",
          jsonLocked: protection.trophyListLockedByJson,
          autoLocked: !protection.trophyListLockedByJson && protection.trophyListAutoLocked,
          disabled: protection.trophyListLockedByJson || protection.trophyListAutoLocked,
          aiTag: true,
        },
        {
          key: "icons",
          title:
            protection.hasTrophiesLoaded && protection.unlockedMissingIconsCount > 0
              ? `Iconos oficiales de Trofeos (${protection.unlockedMissingIconsCount} pendientes)`
              : "Iconos oficiales de Trofeos",
          desc: "Busca iconos reales pendientes en LaPS4 / Exophase ES respetando los iconos manuales o de JSON.",
          jsonLocked: protection.allIconsFromJson,
          disabled: protection.hasTrophiesLoaded && protection.allIconsLockedOrPresent,
          statusHint:
            protection.hasTrophiesLoaded && protection.allIconsLockedOrPresent && !protection.allIconsFromJson
              ? "Todos asignados"
              : "",
          aiTag: false,
        },
        {
          key: "expandHowTo",
          title: "Ampliar «Cómo lograrlo»",
          desc: "Añade consejos prácticos con IA conservando intacta la explicación de guía (no toca textos de JSON).",
          jsonLocked: protection.howToLockedByJson,
          disabled: protection.howToLockedByJson,
          aiTag: true,
        },
        {
          key: "verifyNames",
          title: "Comprobar nombres oficiales de Trofeos",
          desc: "Revisa si algún nombre difiere del oficial en PSN España y te pregunta antes de cambiarlo.",
          jsonLocked: protection.namesLockedByJson && Boolean(trophiesData?.manual_override),
          disabled: protection.namesLockedByJson,
          statusHint:
            protection.namesLockedByJson && !trophiesData?.manual_override
              ? "Nombres fijados manualmente"
              : "",
          aiTag: true,
        },
      ]
    : [];

  const fichaOptions = [
    {
      key: "metadata",
      title: "Ficha Técnica del juego",
      desc: "Plataformas, estudio desarrollador, editora y fecha de lanzamiento.",
      jsonLocked: protection.metadataLockedByJson,
      disabled: protection.metadataLockedByJson,
      aiTag: true,
    },
    {
      key: "scores",
      title: "Puntuación Metacritic y Duración HowLongToBeat",
      desc: "Consulta la nota de prensa y las horas de historia principal, extras y 100%.",
      jsonLocked: protection.scoresLockedByJson,
      disabled: protection.scoresLockedByJson,
      aiTag: false,
    },
    {
      key: "media",
      title: "Imágenes Gameplay y Vídeo YouTube",
      desc: "Busca hasta 9 capturas horizontales in-game y gameplay en español.",
      jsonLocked: protection.mediaLockedByJson,
      disabled: protection.mediaLockedByJson,
      aiTag: false,
    },
  ];

  const allRenderableOptions = [...trophyOptions, ...fichaOptions];
  const anyEnabledSelected = allRenderableOptions.some((o) => !o.disabled && selected[o.key]);

  const handleSelectAllAvailable = (val) => {
    if (busy) return;
    const next = { ...selected };
    for (const o of allRenderableOptions) {
      next[o.key] = !o.disabled ? val : false;
    }
    setSelected(next);
  };

  const renderOptionRow = (opt) => {
    const isChecked = !opt.disabled && Boolean(selected[opt.key]);
    return (
      <label
        key={opt.key}
        data-testid={`ai-task-option-${opt.key}`}
        onClick={(e) => {
          e.preventDefault();
          toggleOpt(opt.key, opt.disabled);
        }}
        className={cn(
          "flex items-start justify-between gap-3 rounded-xl border p-3 text-xs transition-all select-none",
          opt.disabled
            ? "border-slate-800/90 bg-[#05080f]/60 opacity-65 cursor-not-allowed"
            : isChecked
              ? "border-cyan-400/55 bg-cyan-500/10 cursor-pointer shadow-[0_0_16px_rgba(34,211,238,0.1)]"
              : "border-slate-800 bg-[#05080f]/90 hover:border-cyan-500/35 cursor-pointer",
        )}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <input
            type="checkbox"
            disabled={opt.disabled || busy}
            checked={isChecked}
            onChange={() => {}}
            className="mt-0.5 h-4 w-4 shrink-0 rounded accent-cyan-400 disabled:opacity-40"
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn("font-bold", isChecked ? "text-white" : "text-slate-200")}>
                {opt.title}
              </span>
              {opt.jsonLocked && (
                <span className="inline-flex items-center gap-1 rounded border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-amber-200">
                  <FileJson className="h-2.5 w-2.5" />
                  Protegido por JSON
                </span>
              )}
              {opt.autoLocked && (
                <span className="rounded border border-indigo-400/40 bg-indigo-500/15 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-indigo-200">
                  Bloqueado
                </span>
              )}
              {opt.statusHint && (
                <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[9.5px] font-mono2 text-slate-300">
                  {opt.statusHint}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              {opt.jsonLocked
                ? "Dato cargado por JSON: protegido frente a IA (solo modificable con otro JSON o manualmente)."
                : opt.desc}
            </p>
          </div>
        </div>

        <span
          className={cn(
            "shrink-0 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase",
            opt.aiTag
              ? "border-fuchsia-400/35 bg-fuchsia-500/10 text-fuchsia-200"
              : "border-emerald-400/35 bg-emerald-500/10 text-emerald-300",
          )}
        >
          {opt.aiTag ? (
            <>
              <GeminiStarGlyph className="h-2.5 w-2.5" /> IA
            </>
          ) : (
            "0 IA"
          )}
        </span>
      </label>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose?.()}>
      <DialogContent
        data-testid="ai-completion-selector-modal"
        className="max-w-xl max-h-[90vh] overflow-y-auto border-cyan-400/40 bg-[#070b14] p-4 sm:p-6 space-y-4"
      >
        <DialogTitle className="flex items-center gap-2 font-heading text-lg sm:text-xl font-black uppercase tracking-tight text-white pr-6">
          <GeminiStarGlyph className="h-5 w-5 shrink-0" />
          <span>Seleccionar qué Completar / Actualizar</span>
        </DialogTitle>

        <p className="text-xs text-slate-300 leading-relaxed">
          Marca únicamente los apartados de <strong>{game?.title || "este juego"}</strong> que quieras completar o ampliar ahora.{" "}
          <span className="text-amber-200/90">
            Los datos actualizados mediante un archivo JSON están protegidos y nunca se modifican con IA.
          </span>
        </p>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleSelectAllAvailable(true)}
            className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
          >
            Marcar todo disponible
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleSelectAllAvailable(false)}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white disabled:opacity-50"
          >
            Desmarcar todo
          </button>
        </div>

        <div className="space-y-4">
          {showTrophiesOptions && trophyOptions.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[11px] font-mono2 font-bold uppercase tracking-wider text-cyan-400">
                Trofeos PlayStation
              </h4>
              <div className="space-y-2">{trophyOptions.map(renderOptionRow)}</div>
            </div>
          )}

          <div className="space-y-2">
            <h4 className="text-[11px] font-mono2 font-bold uppercase tracking-wider text-cyan-400">
              Datos de la Ficha del Juego
            </h4>
            <div className="space-y-2">{fichaOptions.map(renderOptionRow)}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cyan-500/20 pt-3">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:text-white disabled:opacity-50"
          >
            Cancelar
          </button>

          <button
            type="button"
            data-testid="confirm-ai-completion-tasks-btn"
            disabled={busy || !anyEnabledSelected}
            onClick={() => onConfirmRun?.(selected)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50 transition-colors"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {busy ? "Completando selección…" : "Completar seleccionados"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
