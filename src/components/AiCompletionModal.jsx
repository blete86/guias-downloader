import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FileJson, Loader2, Unlock } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { GeminiStarGlyph } from "./Stats";
import JsonBypassConfirmDialog from "./JsonBypassConfirmDialog";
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
    const hasAnyGameJsonField = Object.keys(jp).length > 0;
    const isLegacyFullGameJson = Boolean(game?.manual_json_override && !hasAnyGameJsonField);
    const hasGameJsonOrigin = Boolean(game?.manual_json_override || hasAnyGameJsonField);

    const hasMetaVal = Boolean(
      game?.platform &&
        game?.developer &&
        game?.publisher &&
        game?.release &&
        game?.voices_languages &&
        game?.text_languages,
    );
    const metadataLockedByJson =
      Boolean(
        jp.platform &&
          jp.developer &&
          jp.publisher &&
          jp.release &&
          jp.voices_languages &&
          jp.text_languages,
      ) ||
      (isLegacyFullGameJson && hasMetaVal);

    const scoresLockedByJson =
      Boolean(jp.metacritic_score || jp.metacritic_link || jp.hltb) ||
      (isLegacyFullGameJson && (game?.metacritic_score != null || Boolean(game?.hltb)));

    const mediaLockedByJson =
      Boolean(jp.youtube_embed || jp.screenshots) ||
      (isLegacyFullGameJson && (Boolean(game?.youtube_embed) || Boolean(game?.screenshots?.length)));

    const trophiesList = trophiesData?.trophies || [];
    const anyTrophyFieldFromJson = trophiesList.some(
      (t) => t?.jsonProtectedFields && Object.keys(t.jsonProtectedFields).length > 0,
    );
    const isJsonTrophyList = Boolean(
      trophiesData?.manual_override || isLegacyFullGameJson || anyTrophyFieldFromJson || (hasGameJsonOrigin && trophiesList.length > 0),
    );

    const jsonSpecsProt = trophiesData?.json_protected_specs || {};
    const specsLockedByJson =
      Object.keys(jsonSpecsProt).length > 0 ||
      Boolean(isJsonTrophyList && trophiesData?.specs && !hasIncompletePlatinumSpecs(trophiesData?.specs));

    const trophyListLockedByJson = Boolean(isJsonTrophyList && trophiesList.length > 0);
    const trophyListAutoLocked = Boolean(trophiesData?.auto_locked && trophiesList.length > 0);

    const unlockedMissingIconsCount = trophiesList.filter(
      (t) => !t.iconUrl && !t.iconLocked && !t.jsonProtectedFields?.iconUrl,
    ).length;
    const anyIconFromJson =
      trophiesList.length > 0 &&
      (isJsonTrophyList || trophiesList.some((t) => Boolean(t.jsonProtectedFields?.iconUrl)));
    const allIconsLockedOrPresent = trophiesList.length > 0 && unlockedMissingIconsCount === 0;
    const allIconsFromJson = Boolean((allIconsLockedOrPresent && anyIconFromJson) || (isJsonTrophyList && allIconsLockedOrPresent));

    const anyHowToFromJson =
      trophiesList.length > 0 &&
      (isJsonTrophyList || trophiesList.some((t) => Boolean(t.jsonProtectedFields?.howTo)));
    const howToLockedByJson = Boolean(anyHowToFromJson);

    const anyNameFromJson =
      trophiesList.length > 0 &&
      (isJsonTrophyList || trophiesList.some((t) => Boolean(t.jsonProtectedFields?.name)));
    const verifiableNamesCount = trophiesList.filter(
      (t) => !t.nameLocked && !t.jsonProtectedFields?.name && !isJsonTrophyList,
    ).length;
    const namesLockedByJson = Boolean(anyNameFromJson);
    const namesHumanLockedOnly = Boolean(trophiesList.length > 0 && verifiableNamesCount === 0 && !anyNameFromJson);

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
      anyHowToFromJson,
      howToLockedByJson,
      anyNameFromJson,
      namesLockedByJson,
      namesHumanLockedOnly,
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

  // Mapa puntual (solo para esta apertura del modal) de apartados JSON cuyo salto ha autorizado el usuario
  const [bypassKeys, setBypassKeys] = useState({});
  const [bypassPrompt, setBypassPrompt] = useState(null); // { keys: string[], label: string } | null
  const wasOpenRef = useRef(false);
  const lastModeRef = useRef(mode);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setBypassKeys({});
      setBypassPrompt(null);
      return;
    }
    if (wasOpenRef.current && lastModeRef.current === mode) {
      return;
    }
    wasOpenRef.current = true;
    lastModeRef.current = mode;

    const isFull = mode === "full_refresh";
    const isMeta = mode === "metadata";

    setBypassKeys({});
    setBypassPrompt(null);
    setSelected({
      metadata: (isFull || isMeta) && !protection.metadataLockedByJson,
      scores: isFull && !protection.scoresLockedByJson,
      media: isFull && !protection.mediaLockedByJson,
      platinumSpecs: !isMeta && showTrophiesOptions && !protection.specsLockedByJson,
      missingTrophies:
        !isMeta &&
        showTrophiesOptions &&
        !protection.trophyListLockedByJson &&
        !protection.trophyListAutoLocked,
      icons:
        !isMeta &&
        showTrophiesOptions &&
        (!protection.hasTrophiesLoaded || protection.unlockedMissingIconsCount > 0),
      expandHowTo: !isMeta && showTrophiesOptions && !protection.howToLockedByJson,
      verifyNames:
        !isMeta &&
        showTrophiesOptions &&
        !protection.namesLockedByJson &&
        !protection.namesHumanLockedOnly,
    });
  }, [open, mode, showTrophiesOptions, protection]);

  const trophyOptions = showTrophiesOptions
    ? [
        {
          key: "platinumSpecs",
          title: "Datos del Platino",
          desc: "Horas estimadas, dificultad sobre 10, partidas mínimas, trofeos online/perdibles, trucos y PS Plus.",
          jsonLocked: protection.specsLockedByJson,
          hardDisabled: false,
          aiTag: true,
        },
        {
          key: "missingTrophies",
          title: protection.hasTrophiesLoaded ? "Completar lista de Trofeos faltantes" : "Buscar lista completa de Trofeos",
          desc: "Comprueba si faltan trofeos oficiales en la lista y los añade sin borrar tu progreso.",
          jsonLocked: protection.trophyListLockedByJson,
          autoLocked: !protection.trophyListLockedByJson && protection.trophyListAutoLocked,
          hardDisabled: !protection.trophyListLockedByJson && protection.trophyListAutoLocked,
          aiTag: true,
        },
        {
          key: "icons",
          title:
            protection.hasTrophiesLoaded && protection.unlockedMissingIconsCount > 0
              ? `Iconos oficiales de Trofeos (${protection.unlockedMissingIconsCount} pendientes)`
              : "Iconos oficiales de Trofeos",
          desc: "Busca iconos reales en LaPS4 / Exophase ES.",
          jsonLocked: protection.allIconsFromJson,
          hardDisabled: protection.hasTrophiesLoaded && protection.allIconsLockedOrPresent && !protection.allIconsFromJson,
          statusHint:
            protection.hasTrophiesLoaded && protection.allIconsLockedOrPresent && !protection.allIconsFromJson
              ? "Todos asignados"
              : "",
          aiTag: false,
        },
        {
          key: "expandHowTo",
          title: "Ampliar «Cómo lograrlo»",
          desc: "Añade consejos prácticos con IA conservando intacta la explicación de guía.",
          jsonLocked: protection.howToLockedByJson,
          hardDisabled: false,
          aiTag: true,
        },
        {
          key: "verifyNames",
          title: "Comprobar nombres oficiales de Trofeos",
          desc: "Revisa si algún nombre difiere del oficial en PSN España y te pregunta antes de cambiarlo.",
          jsonLocked: protection.namesLockedByJson,
          hardDisabled: protection.namesHumanLockedOnly,
          statusHint: protection.namesHumanLockedOnly ? "Nombres fijados manualmente" : "",
          aiTag: true,
        },
      ]
    : [];

  const fichaOptions = [
    {
      key: "metadata",
      title: "Ficha Técnica del juego",
      desc: "Plataformas, estudio desarrollador, editora, lanzamiento e idiomas de voces y texto.",
      jsonLocked: protection.metadataLockedByJson,
      hardDisabled: false,
      aiTag: true,
    },
    {
      key: "scores",
      title: "Puntuación Metacritic y Duración HowLongToBeat",
      desc: "Consulta la nota de prensa y las horas de historia principal, extras y 100%.",
      jsonLocked: protection.scoresLockedByJson,
      hardDisabled: false,
      aiTag: false,
    },
    {
      key: "media",
      title: "Imágenes Gameplay y Vídeo YouTube",
      desc: "Busca hasta 9 capturas horizontales in-game y gameplay en español.",
      jsonLocked: protection.mediaLockedByJson,
      hardDisabled: false,
      aiTag: false,
    },
  ];

  const allRenderableOptions = [...trophyOptions, ...fichaOptions];
  const jsonLockedOptionKeys = allRenderableOptions.filter((o) => o.jsonLocked && !bypassKeys[o.key]).map((o) => o.key);

  const handleOptionClick = (opt) => {
    if (busy || opt.hardDisabled) return;

    const needsBypassToSelect = opt.jsonLocked && !opt.partiallyAvailableWithoutBypass && !bypassKeys[opt.key];
    if (needsBypassToSelect) {
      setBypassPrompt({
        keys: [opt.key],
        label: opt.title,
      });
      return;
    }

    setSelected((prev) => ({ ...prev, [opt.key]: !prev[opt.key] }));
  };

  const isOptionEffectivelyDisabled = (opt) =>
    Boolean(opt.hardDisabled || (opt.jsonLocked && !opt.partiallyAvailableWithoutBypass && !bypassKeys[opt.key]));

  const anyEnabledSelected = allRenderableOptions.some(
    (o) => !isOptionEffectivelyDisabled(o) && selected[o.key],
  );

  const handleSelectAllAvailable = (val) => {
    if (busy) return;
    const next = { ...selected };
    for (const o of allRenderableOptions) {
      next[o.key] = !isOptionEffectivelyDisabled(o) ? val : false;
    }
    setSelected(next);
  };

  const handlePromptUnlockAllJson = () => {
    if (!jsonLockedOptionKeys.length || busy) return;
    setBypassPrompt({
      keys: jsonLockedOptionKeys,
      label: "Todos los apartados protegidos por JSON de esta ficha",
    });
  };

  const confirmBypassPrompt = () => {
    if (!bypassPrompt?.keys?.length) return;
    const nextBypass = { ...bypassKeys };
    const nextSel = { ...selected };
    for (const k of bypassPrompt.keys) {
      nextBypass[k] = true;
      nextSel[k] = true;
    }
    setBypassKeys(nextBypass);
    setSelected(nextSel);
    setBypassPrompt(null);
  };

  const renderOptionRow = (opt) => {
    const isBypassed = Boolean(bypassKeys[opt.key]);
    const requiresBypass = opt.jsonLocked && !opt.partiallyAvailableWithoutBypass && !isBypassed;
    const isChecked = !opt.hardDisabled && !requiresBypass && Boolean(selected[opt.key]);

    return (
      <div
        key={opt.key}
        role="button"
        tabIndex={0}
        data-testid={`ai-task-option-${opt.key}`}
        onClick={() => handleOptionClick(opt)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleOptionClick(opt);
          }
        }}
        className={cn(
          "flex items-start justify-between gap-3 rounded-xl border p-3 text-xs transition-all select-none",
          opt.hardDisabled
            ? "border-slate-800/90 bg-[#05080f]/60 opacity-60 cursor-not-allowed"
            : requiresBypass
              ? "border-amber-400/35 bg-amber-500/[0.05] hover:border-amber-400/65 hover:bg-amber-500/[0.1] cursor-pointer"
              : isChecked
                ? isBypassed
                  ? "border-amber-400/65 bg-amber-500/15 cursor-pointer shadow-[0_0_16px_rgba(251,191,36,0.12)]"
                  : "border-cyan-400/55 bg-cyan-500/10 cursor-pointer shadow-[0_0_16px_rgba(34,211,238,0.1)]"
                : "border-slate-800 bg-[#05080f]/90 hover:border-cyan-500/35 cursor-pointer",
        )}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <input
            type="checkbox"
            readOnly
            disabled={opt.hardDisabled || busy}
            checked={isChecked}
            className="mt-0.5 h-4 w-4 shrink-0 rounded accent-cyan-400 pointer-events-none disabled:opacity-40"
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn("font-bold", isChecked ? "text-white" : "text-slate-200")}>
                {opt.title}
              </span>
              {opt.jsonLocked && !(isBypassed && isChecked) && (
                <span className="inline-flex items-center gap-1 rounded border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-amber-200">
                  <FileJson className="h-2.5 w-2.5" />
                  Protegido por JSON (clic para saltar)
                </span>
              )}
              {opt.jsonLocked && isBypassed && isChecked && (
                <span className="inline-flex items-center gap-1 rounded border border-amber-300/65 bg-amber-400/25 px-1.5 py-0.5 text-[9.5px] font-mono2 font-bold uppercase text-amber-100">
                  <Unlock className="h-2.5 w-2.5" />
                  Salto puntual activo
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
              {requiresBypass
                ? "Protegido por JSON. Haz clic aquí si deseas saltarte la protección puntualmente en esta acción."
                : opt.partiallyAvailableWithoutBypass && !isBypassed
                  ? `${opt.desc} (Respeta los trofeos cargados por JSON; pulsa «Saltar protección JSON» arriba si quieres incluirlos también).`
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
      </div>
    );
  };

  return (
    <>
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
            Marca los apartados de <strong>{game?.title || "este juego"}</strong> que quieras completar o actualizar. Si algún apartado está protegido por JSON, puedes hacer clic sobre él para autorizar un salto puntual solo en esta acción.
          </p>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            {jsonLockedOptionKeys.length > 0 ? (
              <button
                type="button"
                data-testid="unlock-all-json-protected-btn"
                disabled={busy}
                onClick={handlePromptUnlockAllJson}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400/45 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Unlock className="h-3 w-3" />
                Saltar protección JSON puntualmente…
              </button>
            ) : (
              <span />
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleSelectAllAvailable(true)}
                className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                Marcar disponibles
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
              onClick={() => {
                const snapshotBypass = { ...bypassKeys };
                const snapshotSelected = { ...selected };
                setBypassKeys({});
                onConfirmRun?.(snapshotSelected, {
                  bypassMap: snapshotBypass,
                  hasAnyBypass: Object.values(snapshotBypass).some(Boolean),
                });
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-300 disabled:opacity-50 transition-colors"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {busy ? "Completando selección…" : "Completar seleccionados"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <JsonBypassConfirmDialog
        open={Boolean(bypassPrompt)}
        titleLabel={bypassPrompt?.label || "Apartado protegido por JSON"}
        onCancel={() => setBypassPrompt(null)}
        onConfirmBypass={confirmBypassPrompt}
      />
    </>
  );
}
