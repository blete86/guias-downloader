import { useState } from "react";
import {
  Building2,
  Calendar,
  Code2,
  Edit3,
  ExternalLink,
  Hash,
  Languages,
  Loader2,
  Monitor,
  RotateCcw,
  Search,
  Star,
  Type,
  Volume2,
  X,
} from "lucide-react";
import { cn, unifyLanguagesDisplay, unifyPlatformDisplay, unifyReleaseDateDisplay } from "../lib/utils";

const HLTB_URL_PREFIX = "https://howlongtobeat.com/game/";

function InfoItem({ icon: Icon, label, value, loading = false }) {
  return (
    <div className="flex gap-2.5 min-w-0">
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
      <div className="min-w-0">
        <p className="text-[10px] font-mono2 uppercase tracking-widest text-slate-500">{label}</p>
        <p className="text-sm text-slate-200 break-words">
          {value || (loading ? <span className="text-xs text-cyan-400/70">Buscando…</span> : "—")}
        </p>
      </div>
    </div>
  );
}

export function GeminiStarGlyph({ className = "h-3.5 w-3.5" }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="gemini-star-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="52%" stopColor="#a855f7" />
          <stop offset="100%" stopColor="#ec4899" />
        </linearGradient>
      </defs>
      <path
        d="M12 1.8C12.55 7.45 16.55 11.45 22.2 12C16.55 12.55 12.55 16.55 12 22.2C11.45 16.55 7.45 12.55 1.8 12C7.45 11.45 11.45 7.45 12 1.8Z"
        fill="url(#gemini-star-grad)"
      />
    </svg>
  );
}

export function InfoPanel({
  game,
  loading = false,
  refreshingMetadata = false,
  onManualCompleteAi = null,
  onOpenManualEdit = null,
}) {
  const hasMissingField =
    !game.platform ||
    !game.developer ||
    !game.publisher ||
    !game.release ||
    !game.voices_languages ||
    !game.text_languages;
  const busy = loading || refreshingMetadata;

  return (
    <div className="panel relative p-4 space-y-3 min-w-0" data-testid="game-info">
      {onOpenManualEdit && (
        <button
          type="button"
          onClick={onOpenManualEdit}
          data-testid="edit-info-panel-pencil-btn"
          aria-label="Editar manualmente datos técnicos del juego"
          title="Editar manualmente nombre, plataforma, desarrollador, distribuidor, lanzamiento e idiomas"
          className="absolute right-3 top-3 inline-flex items-center justify-center rounded-lg border border-cyan-500/25 bg-cyan-500/10 p-1.5 text-cyan-300 hover:border-cyan-400/60 hover:bg-cyan-500/20 transition-colors"
        >
          <Edit3 className="h-3.5 w-3.5" />
        </button>
      )}

      <div className={cn("grid gap-x-5 gap-y-4 sm:grid-cols-2 min-w-0", onOpenManualEdit && "pr-7")}>
        <InfoItem icon={Monitor} label="Plataforma" value={unifyPlatformDisplay(game.platform)} loading={busy} />
        <InfoItem icon={Code2} label="Desarrollador" value={game.developer} loading={busy} />
        <InfoItem icon={Building2} label="Distribuidor" value={game.publisher} loading={busy} />
        <InfoItem icon={Calendar} label="Lanzamiento" value={unifyReleaseDateDisplay(game.release)} loading={refreshingMetadata} />
        <InfoItem
          icon={Volume2}
          label="Voces"
          value={unifyLanguagesDisplay(game.voices_languages, { isVoices: true })}
          loading={busy}
        />
        <InfoItem
          icon={Languages}
          label="Texto"
          value={unifyLanguagesDisplay(game.text_languages, { isVoices: false })}
          loading={busy}
        />
      </div>

      {hasMissingField && onManualCompleteAi && !loading && (
        <div className="flex justify-end border-t border-cyan-500/15 pt-2">
          <button
            type="button"
            disabled={refreshingMetadata}
            onClick={onManualCompleteAi}
            data-testid="manual-complete-metadata-ai-button"
            title="Buscar manualmente los campos técnicos vacíos usando IA"
            className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/35 bg-fuchsia-500/10 px-2.5 py-1 text-[11px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-50 transition-colors"
          >
            {refreshingMetadata ? (
              <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
            ) : (
              <GeminiStarGlyph className="h-3.5 w-3.5" />
            )}
            <span>Completar ficha con IA</span>
          </button>
        </div>
      )}
    </div>
  );
}

function scoreTone(score) {
  if (score >= 75) return "border-emerald-400 text-emerald-400 shadow-[0_0_18px_rgba(52,211,153,0.35)]";
  if (score >= 50) return "border-amber-400 text-amber-400 shadow-[0_0_18px_rgba(251,191,36,0.35)]";
  return "border-rose-500 text-rose-400 shadow-[0_0_18px_rgba(244,63,94,0.35)]";
}

export function MetacriticBadge({ score, link, loading = false, customQuery = null, onApplyCustom }) {
  const has = typeof score === "number";
  const [editing, setEditing] = useState(false);
  const [inputVal, setInputVal] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const openEditor = () => {
    setInputVal(customQuery || "");
    setFeedback(null);
    setEditing(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!inputVal.trim() || saving || !onApplyCustom) return;
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await onApplyCustom(inputVal.trim());
      if (typeof updated?.metacritic_score === "number") {
        setEditing(false);
      } else {
        setFeedback("No se encontró nota con ese nombre o URL. Prueba pegando la URL exacta de Metacritic.");
      }
    } catch (err) {
      setFeedback(err?.message || "No se pudo consultar Metacritic.");
    } finally {
      setSaving(false);
    }
  };

  const handleResetAuto = async () => {
    if (saving || !onApplyCustom) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onApplyCustom("");
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const busy = loading || saving;

  return (
    <div className="panel p-4 sm:p-5 space-y-3 min-w-0" data-testid="metacritic-badge">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 sm:gap-4 min-w-0">
          <div
            className={cn(
              "flex h-14 w-14 sm:h-16 sm:w-16 shrink-0 items-center justify-center rounded-xl border-2 font-heading text-2xl font-black",
              has
                ? scoreTone(score)
                : busy
                  ? "border-cyan-500/40 text-cyan-400"
                  : "border-slate-600 text-slate-500",
            )}
          >
            {has ? score : busy ? <Loader2 className="h-6 w-6 animate-spin" /> : "—"}
          </div>
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono2 uppercase tracking-[0.25em] text-cyan-400">
              <Star className="h-3 w-3 shrink-0" /> Metacritic
              {customQuery && (
                <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] tracking-normal text-cyan-300">
                  Manual
                </span>
              )}
            </p>
            <p className="mt-1 text-sm text-slate-300">
              {has
                ? "Puntuación de la crítica"
                : busy
                  ? "Consultando puntuación…"
                  : "Puntuación no disponible"}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              {link && (
                <a
                  href={link}
                  target="_blank"
                  rel="noreferrer"
                  data-testid="metacritic-link"
                  className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                >
                  Ver en Metacritic →
                </a>
              )}
              {onApplyCustom && !editing && !busy && (
                <button
                  type="button"
                  data-testid="metacritic-custom-trigger"
                  onClick={openEditor}
                  className={cn(
                    "inline-flex items-center gap-1 text-xs transition-colors",
                    has
                      ? "text-slate-400 hover:text-cyan-300"
                      : "rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-0.5 font-semibold text-cyan-300 hover:bg-cyan-500/20",
                  )}
                >
                  <Edit3 className="h-3 w-3" />
                  {has ? "Cambiar nombre / URL" : "Indicar nombre o URL"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {editing && (
        <form onSubmit={handleSubmit} className="border-t border-cyan-500/15 pt-3 space-y-2">
          <label className="block text-[11px] text-slate-400">
            Nombre en Metacritic (ej. <span className="text-slate-200">Dragon Quest I &amp; II HD-2D Remake</span>) o URL directa:
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              data-testid="metacritic-custom-input"
              value={inputVal}
              onChange={(e) => setInputVal(e.target.value)}
              placeholder="Nombre del juego o https://www.metacritic.com/game/..."
              className="min-w-0 flex-1 rounded-xl border border-cyan-500/30 bg-[#070a10] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={!inputVal.trim() || saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              Buscar
            </button>
            {customQuery && (
              <button
                type="button"
                disabled={saving}
                onClick={handleResetAuto}
                title="Volver a detección automática"
                className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 px-2.5 py-2 text-xs text-amber-300 hover:bg-amber-500/15"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Auto
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-xl border border-slate-700 px-2.5 py-2 text-xs text-slate-400 hover:text-white"
              aria-label="Cerrar"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {feedback && <p className="text-xs text-amber-300">{feedback}</p>}
        </form>
      )}
    </div>
  );
}

const HLTB_ROWS = [
  { key: "main", label: "Historia", color: "text-amber-400", bar: "bg-amber-400" },
  { key: "main_extra", label: "Historia + Extra", color: "text-pink-500", bar: "bg-pink-500" },
  { key: "completionist", label: "100%", color: "text-purple-500", bar: "bg-purple-600" },
];

function extractNumericIdIfPresent(str = "") {
  const m = String(str).match(/howlongtobeat\.com\/game\/(\d+)/i);
  if (m) return m[1];
  if (/^\d+$/.test(String(str).trim())) return String(str).trim();
  return "";
}

export function HltbDeck({ hltb, hltbId = null, gameTitle = "", loading = false, customQuery = null, onApplyCustom }) {
  const storedHltbCode = hltbId || hltb?.hltbId || extractNumericIdIfPresent(customQuery || "") || "";
  const values = HLTB_ROWS.map((r) => hltb?.[r.key]).filter((v) => typeof v === "number");
  const max = values.length ? Math.max(...values) : 0;

  const [editing, setEditing] = useState(false);
  // Modo 'code': https://howlongtobeat.com/game/ ya preintroducido, solo falta poner el código numérico
  // Modo 'text': buscar por nombre o URL libre
  const [inputMode, setInputMode] = useState("code");
  const [codeVal, setCodeVal] = useState("");
  const [textVal, setTextVal] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const openEditor = () => {
    const existingId = extractNumericIdIfPresent(customQuery || "") || storedHltbCode;
    if (customQuery && !existingId) {
      setInputMode("text");
      setTextVal(customQuery);
      setCodeVal("");
    } else {
      setInputMode("code");
      setCodeVal(existingId);
      setTextVal(customQuery || "");
    }
    setFeedback(null);
    setEditing(true);
  };

  const handleCodeChange = (raw) => {
    // Si el usuario pega la URL entera en la casilla de código, extraer automáticamente solo los números
    const fromFull = extractNumericIdIfPresent(raw);
    if (fromFull) {
      setCodeVal(fromFull);
      return;
    }
    setCodeVal(raw.replace(/\D+/g, ""));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving || !onApplyCustom) return;

    const finalPayload =
      inputMode === "code"
        ? codeVal.trim()
          ? `${HLTB_URL_PREFIX}${codeVal.trim()}`
          : ""
        : textVal.trim();

    if (!finalPayload) return;

    setSaving(true);
    setFeedback(null);
    try {
      const updated = await onApplyCustom(finalPayload);
      const resolvedId = updated?.hltb_id || updated?.hltb?.hltbId || "";
      if (resolvedId) setCodeVal(String(resolvedId));
      const hasAny = HLTB_ROWS.some((r) => typeof updated?.hltb?.[r.key] === "number");
      if (hasAny) {
        setEditing(false);
      } else if (resolvedId) {
        setFeedback(
          `Ficha HLTB #${resolvedId} localizada y guardada, pero aún no tiene tiempos registrados en HowLongToBeat.`,
        );
      } else {
        setFeedback("No se encontraron tiempos con ese código o nombre. Verifica el número en HowLongToBeat.");
      }
    } catch (err) {
      setFeedback(err?.message || "No se pudo consultar HowLongToBeat.");
    } finally {
      setSaving(false);
    }
  };

  const handleAutoDetectFromTitle = async () => {
    if (saving || !onApplyCustom) return;
    const query = (inputMode === "text" && textVal.trim()) || gameTitle || "";
    if (!query.trim()) return;
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await onApplyCustom(query.trim());
      const resolvedId = updated?.hltb_id || updated?.hltb?.hltbId || "";
      if (resolvedId) {
        setCodeVal(String(resolvedId));
        setInputMode("code");
      }
      const hasAny = HLTB_ROWS.some((r) => typeof updated?.hltb?.[r.key] === "number");
      if (hasAny) {
        setEditing(false);
      } else if (resolvedId) {
        setFeedback(
          `ID #${resolvedId} detectado automáticamente en HLTB (la ficha aún no tiene horas enviadas por jugadores).`,
        );
      } else {
        setFeedback("No se pudo autodetectar el ID. Pulsa 'Abrir buscador HLTB' y pega el número de /game/XXXXXX.");
      }
    } catch (err) {
      setFeedback(err?.message || "No se pudo autodetectar el código en HowLongToBeat.");
    } finally {
      setSaving(false);
    }
  };

  const handleResetAuto = async () => {
    if (saving || !onApplyCustom) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onApplyCustom("");
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const busy = loading || saving;

  return (
    <section className="min-w-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">
          <span>Duración · HowLongToBeat</span>
          {storedHltbCode && (
            <a
              href={`https://howlongtobeat.com/game/${storedHltbCode}`}
              target="_blank"
              rel="noreferrer"
              title={`Abrir ficha #${storedHltbCode} en HowLongToBeat`}
              className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] tracking-normal text-cyan-300 hover:bg-cyan-500/20 transition-colors"
            >
              ID #{storedHltbCode}
            </a>
          )}
          {customQuery && !storedHltbCode && (
            <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] tracking-normal text-cyan-300">
              Manual
            </span>
          )}
        </h3>
        {onApplyCustom && values.length > 0 && !editing && !busy && (
          <button
            type="button"
            data-testid="hltb-custom-trigger"
            onClick={openEditor}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-cyan-300 transition-colors"
          >
            <Edit3 className="h-3 w-3" /> Cambiar código / URL
          </button>
        )}
      </div>

      {values.length === 0 ? (
        <div className="panel p-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-400" data-testid="hltb-deck">
          <div className="flex items-center gap-2.5">
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                <span>Consultando duraciones en HowLongToBeat…</span>
              </>
            ) : (
              <span className="text-slate-500">Duraciones no disponibles para este juego.</span>
            )}
          </div>
          {onApplyCustom && !editing && !busy && (
            <button
              type="button"
              data-testid="hltb-custom-trigger"
              onClick={openEditor}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors"
            >
              <Edit3 className="h-3 w-3" /> Indicar código o nombre
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3" data-testid="hltb-deck">
          {HLTB_ROWS.map((r) => {
            const v = hltb?.[r.key];
            const pct = typeof v === "number" && max ? Math.round((v / max) * 100) : 0;
            return (
              <div key={r.key} className="panel p-4" data-testid={`hltb-${r.label}`}>
                <p className="text-[10px] font-mono2 uppercase tracking-widest text-slate-400">{r.label}</p>
                <p className={cn("mt-1 font-heading text-2xl font-black", r.color)}>
                  {typeof v === "number" ? `${v}h` : "—"}
                </p>
                <div className="mt-2 h-1.5 rounded-full bg-slate-800/80 overflow-hidden">
                  <div className={cn("h-full rounded-full", r.bar)} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <form onSubmit={handleSubmit} className="panel mt-3 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-cyan-500/25 bg-[#070a10] p-1">
              <button
                type="button"
                onClick={() => setInputMode("code")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors",
                  inputMode === "code" ? "bg-cyan-500 text-slate-950 font-bold" : "text-slate-400 hover:text-slate-200",
                )}
              >
                <Hash className="h-3.5 w-3.5" /> Código numérico HLTB
              </button>
              <button
                type="button"
                onClick={() => setInputMode("text")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors",
                  inputMode === "text" ? "bg-cyan-500 text-slate-950 font-bold" : "text-slate-400 hover:text-slate-200",
                )}
              >
                <Type className="h-3.5 w-3.5" /> Nombre o URL completa
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {(gameTitle || textVal.trim()) && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleAutoDetectFromTitle}
                  data-testid="hltb-autodetect-btn"
                  className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-50 transition-colors"
                >
                  {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Search className="h-3 w-3" />}
                  Autodetectar ID y tiempos
                </button>
              )}
              {(codeVal.trim() || storedHltbCode || gameTitle) && (
                <a
                  href={
                    codeVal.trim() || storedHltbCode
                      ? `https://howlongtobeat.com/game/${codeVal.trim() || storedHltbCode}`
                      : `https://howlongtobeat.com/?q=${encodeURIComponent(gameTitle.trim()).replace(/%20/g, "+")}`
                  }
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                >
                  {codeVal.trim() || storedHltbCode
                    ? `Abrir ficha #${codeVal.trim() || storedHltbCode} en HLTB`
                    : "Abrir buscador HLTB"}{" "}
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          {inputMode === "code" ? (
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-400">
                La ruta base ya está puesta; escribe únicamente el <strong>código numérico</strong> del juego en HLTB:
              </label>
              <div className="flex flex-wrap items-stretch gap-2">
                <div className="flex min-w-0 flex-1 items-center overflow-hidden rounded-xl border border-cyan-500/35 bg-[#070a10] focus-within:border-cyan-400">
                  <span className="select-all truncate border-r border-cyan-500/20 bg-cyan-500/10 px-2.5 sm:px-3 py-2 font-mono2 text-[11px] sm:text-xs text-cyan-300">
                    {HLTB_URL_PREFIX}
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    data-testid="hltb-code-input"
                    value={codeVal}
                    onChange={(e) => handleCodeChange(e.target.value)}
                    placeholder="152384"
                    autoFocus
                    className="min-w-[85px] flex-1 bg-transparent px-3 py-2 font-mono2 text-sm sm:text-xs font-bold text-white outline-none placeholder:font-normal placeholder:text-slate-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={!codeVal.trim() || saving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  Cargar
                </button>
                {customQuery && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleResetAuto}
                    className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 px-3 py-2 text-xs text-amber-300 hover:bg-amber-500/15"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Auto
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-400 hover:text-white"
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-400">
                Nombre del juego en inglés/oficial o URL completa de HowLongToBeat:
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  data-testid="hltb-custom-input"
                  value={textVal}
                  onChange={(e) => setTextVal(e.target.value)}
                  placeholder="Ej. Dragon Quest I & II HD-2D Remake o https://howlongtobeat.com/game/..."
                  className="min-w-0 flex-1 rounded-xl border border-cyan-500/30 bg-[#070a10] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                <button
                  type="submit"
                  disabled={!textVal.trim() || saving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  Buscar
                </button>
                {customQuery && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleResetAuto}
                    className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 px-3 py-2 text-xs text-amber-300 hover:bg-amber-500/15"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Auto
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-400 hover:text-white"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {feedback && <p className="text-xs text-amber-300">{feedback}</p>}
        </form>
      )}
    </section>
  );
}
