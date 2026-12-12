import { Building2, Calendar, Code2, Loader2, Monitor, Star } from "lucide-react";
import { cn } from "../lib/utils";

function InfoItem({ icon: Icon, label, value }) {
  return (
    <div className="flex gap-2.5">
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
      <div>
        <p className="text-[10px] font-mono2 uppercase tracking-widest text-slate-500">{label}</p>
        <p className="text-sm text-slate-200">{value || "—"}</p>
      </div>
    </div>
  );
}

export function InfoPanel({ game }) {
  return (
    <div className="panel p-4 grid gap-x-5 gap-y-4 sm:grid-cols-2" data-testid="game-info">
      <InfoItem icon={Monitor} label="Plataforma" value={game.platform} />
      <InfoItem icon={Code2} label="Desarrollador" value={game.developer} />
      <InfoItem icon={Building2} label="Distribuidor" value={game.publisher} />
      <InfoItem icon={Calendar} label="Lanzamiento" value={game.release} />
    </div>
  );
}

function scoreTone(score) {
  if (score >= 75) return "border-emerald-400 text-emerald-400 shadow-[0_0_18px_rgba(52,211,153,0.35)]";
  if (score >= 50) return "border-amber-400 text-amber-400 shadow-[0_0_18px_rgba(251,191,36,0.35)]";
  return "border-rose-500 text-rose-400 shadow-[0_0_18px_rgba(244,63,94,0.35)]";
}

export function MetacriticBadge({ score, link, loading = false }) {
  const has = typeof score === "number";
  return (
    <div className="panel p-5 flex items-center gap-4" data-testid="metacritic-badge">
      <div
        className={cn(
          "flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border-2 font-heading text-2xl font-black",
          has
            ? scoreTone(score)
            : loading
              ? "border-cyan-500/40 text-cyan-400"
              : "border-slate-600 text-slate-500",
        )}
      >
        {has ? score : loading ? <Loader2 className="h-6 w-6 animate-spin" /> : "—"}
      </div>
      <div>
        <p className="flex items-center gap-1.5 text-[11px] font-mono2 uppercase tracking-[0.25em] text-cyan-400">
          <Star className="h-3 w-3" /> Metacritic
        </p>
        <p className="mt-1 text-sm text-slate-300">
          {has
            ? "Puntuación de la crítica"
            : loading
              ? "Consultando puntuación…"
              : "Puntuación no disponible"}
        </p>
        {link && (
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            data-testid="metacritic-link"
            className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2 mt-1 inline-block"
          >
            Ver en Metacritic →
          </a>
        )}
      </div>
    </div>
  );
}

const HLTB_ROWS = [
  { key: "main", label: "Historia", color: "text-amber-400", bar: "bg-amber-400" },
  { key: "main_extra", label: "Historia + Extra", color: "text-pink-500", bar: "bg-pink-500" },
  { key: "completionist", label: "100%", color: "text-purple-500", bar: "bg-purple-600" },
];

export function HltbDeck({ hltb, loading = false }) {
  const values = HLTB_ROWS.map((r) => hltb?.[r.key]).filter((v) => typeof v === "number");
  const max = values.length ? Math.max(...values) : 0;
  return (
    <section>
      <h3 className="mb-3 text-[11px] font-mono2 uppercase tracking-[0.3em] text-cyan-400">
        Duración · HowLongToBeat
      </h3>
      {values.length === 0 ? (
        <div className="panel p-4 flex items-center gap-2.5 text-sm text-slate-400" data-testid="hltb-deck">
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
              <span>Consultando duraciones en HowLongToBeat…</span>
            </>
          ) : (
            <span className="text-slate-500">Duraciones no disponibles para este juego.</span>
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
    </section>
  );
}
