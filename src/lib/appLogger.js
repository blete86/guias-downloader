export const APP_VERSION = "v53";

const LOG_HISTORY_KEY = "guias_app_event_log_last2_v1";
const LEARNED_ICON_BRAIN_KEY = "guias_learned_icon_associations_v1";
const API_KEY_TIMESTAMPS_KEY = "guias_api_key_timestamps_v1";

const toastListeners = new Set();
const logListeners = new Set();

export function loadLastTwoEventLogs() {
  try {
    const raw = localStorage.getItem(LOG_HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 2) : [];
  } catch {
    return [];
  }
}

export function clearEventLogsHistory() {
  try {
    localStorage.removeItem(LOG_HISTORY_KEY);
  } catch {
    // ignore
  }
  for (const fn of logListeners) {
    try {
      fn([]);
    } catch {
      // ignore
    }
  }
}

export function notifyAppEvent(text, tone = "ok") {
  const cleanText = String(text || "").trim();
  if (!cleanText) return;

  const now = new Date();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text: cleanText,
    tone,
    time: now.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    date: now.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit" }),
    ts: now.getTime(),
  };

  let nextLogs = [entry];
  try {
    const prev = loadLastTwoEventLogs();
    const filteredPrev = prev.filter((p) => !(p.text === entry.text && entry.ts - (p.ts || 0) < 1500));
    nextLogs = [entry, ...filteredPrev].slice(0, 2);
    localStorage.setItem(LOG_HISTORY_KEY, JSON.stringify(nextLogs));
  } catch {
    // ignore
  }

  for (const fn of toastListeners) {
    try {
      fn(entry);
    } catch {
      // ignore
    }
  }
  for (const fn of logListeners) {
    try {
      fn(nextLogs);
    } catch {
      // ignore
    }
  }
}

export function onAppToastEvent(listener) {
  toastListeners.add(listener);
  return () => toastListeners.delete(listener);
}

export function onAppLogHistoryChange(listener) {
  logListeners.add(listener);
  return () => logListeners.delete(listener);
}

export function loadApiKeyTimestamps() {
  try {
    const raw = localStorage.getItem(API_KEY_TIMESTAMPS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveApiKeyTimestamps(map) {
  try {
    localStorage.setItem(API_KEY_TIMESTAMPS_KEY, JSON.stringify(map || {}));
  } catch {
    // ignore
  }
}

export function recordApiKeyMutationTimestamp(keyId, ts = Date.now()) {
  if (!keyId) return;
  const map = loadApiKeyTimestamps();
  map[keyId] = ts;
  saveApiKeyTimestamps(map);
}

const STOPWORDS_ES_EN = new Set([
  "de", "la", "el", "los", "las", "un", "una", "unos", "unas", "en", "por", "para", "con", "sin", "del", "al", "y", "o", "a", "tu", "tus", "su", "sus", "se", "que", "es", "mas",
  "the", "of", "in", "on", "at", "to", "for", "with", "without", "and", "or", "a", "an", "your", "all", "from", "by", "as", "is", "be",
]);

function extractMeaningfulWords(str = "") {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOPWORDS_ES_EN.has(w));
}

export function loadLearnedIconBrain() {
  try {
    const raw = localStorage.getItem(LEARNED_ICON_BRAIN_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      exactPairs: parsed?.exactPairs && typeof parsed.exactPairs === "object" ? parsed.exactPairs : {},
      wordLinks: parsed?.wordLinks && typeof parsed.wordLinks === "object" ? parsed.wordLinks : {},
      sourceHosts: parsed?.sourceHosts && typeof parsed.sourceHosts === "object" ? parsed.sourceHosts : {},
      updatedTs: Number(parsed?.updatedTs) || 0,
    };
  } catch {
    return { exactPairs: {}, wordLinks: {}, sourceHosts: {}, updatedTs: 0 };
  }
}

export function saveLearnedIconBrain(brain) {
  if (!brain || typeof brain !== "object") return;
  try {
    localStorage.setItem(
      LEARNED_ICON_BRAIN_KEY,
      JSON.stringify({
        exactPairs: brain.exactPairs || {},
        wordLinks: brain.wordLinks || {},
        sourceHosts: brain.sourceHosts || {},
        updatedTs: brain.updatedTs || Date.now(),
      }),
    );
  } catch {
    // ignore
  }
}

export function learnFromUserIconSelection(trophy, chosenCandidate = null, chosenUrl = "") {
  if (!trophy?.name) return;
  const brain = loadLearnedIconBrain();

  const normLocal = extractMeaningfulWords(trophy.name).join(" ");
  const candName = String(chosenCandidate?.name || "").trim();
  const normCand = extractMeaningfulWords(candName).join(" ");

  if (normLocal && normCand && normLocal !== normCand) {
    brain.exactPairs[normLocal] = normCand;
    const pairKeys = Object.keys(brain.exactPairs);
    if (pairKeys.length > 400) {
      delete brain.exactPairs[pairKeys[0]];
    }
  }

  const localWords = extractMeaningfulWords(`${trophy.name || ""} ${trophy.requirement || ""}`).slice(0, 8);
  const candWords = extractMeaningfulWords(`${candName} ${chosenCandidate?.requirement || ""}`).slice(0, 8);

  if (localWords.length > 0 && candWords.length > 0) {
    for (const lw of localWords) {
      if (!brain.wordLinks[lw]) brain.wordLinks[lw] = {};
      for (const cw of candWords) {
        if (lw === cw) continue;
        brain.wordLinks[lw][cw] = Math.min(20, (brain.wordLinks[lw][cw] || 0) + 1);
      }
      const entries = Object.entries(brain.wordLinks[lw]).sort((a, b) => b[1] - a[1]).slice(0, 6);
      brain.wordLinks[lw] = Object.fromEntries(entries);
    }

    const wlKeys = Object.keys(brain.wordLinks);
    if (wlKeys.length > 500) {
      for (const oldK of wlKeys.slice(0, wlKeys.length - 500)) {
        delete brain.wordLinks[oldK];
      }
    }
  }

  if (chosenUrl && /^https?:\/\//i.test(chosenUrl)) {
    try {
      const host = new URL(chosenUrl).hostname.replace(/^www\./, "");
      brain.sourceHosts[host] = (brain.sourceHosts[host] || 0) + 1;
    } catch {
      // ignore
    }
  }

  brain.updatedTs = Date.now();
  saveLearnedIconBrain(brain);
}

export function computeLearnedIconAffinityBonus(trophy, cand, brain = null) {
  const activeBrain = brain || loadLearnedIconBrain();
  if (!trophy || !cand) return { bonus: 0, learnedReason: "" };

  const normLocal = extractMeaningfulWords(trophy.name || "").join(" ");
  const normCand = extractMeaningfulWords(cand.name || "").join(" ");

  if (normLocal && normCand && activeBrain.exactPairs?.[normLocal] === normCand) {
    return { bonus: 0.38, learnedReason: "Aprendido de tus elecciones previas" };
  }

  const localWords = extractMeaningfulWords(`${trophy.name || ""} ${trophy.requirement || ""}`);
  const candWordsSet = new Set(extractMeaningfulWords(`${cand.name || ""} ${cand.requirement || ""}`));

  if (!localWords.length || !candWordsSet.size) return { bonus: 0, learnedReason: "" };

  let learnedHits = 0;
  for (const lw of localWords) {
    const links = activeBrain.wordLinks?.[lw];
    if (!links) continue;
    for (const [cw, weight] of Object.entries(links)) {
      if (candWordsSet.has(cw) && weight >= 1) {
        learnedHits += Math.min(2.5, 0.7 + weight * 0.35);
        break;
      }
    }
  }

  if (learnedHits <= 0) return { bonus: 0, learnedReason: "" };
  const bonus = Math.min(0.28, Number((learnedHits * 0.08).toFixed(3)));
  return {
    bonus,
    learnedReason: bonus >= 0.08 ? "Afinidad aprendida de tu historial" : "",
  };
}

export function mergeLearnedIconBrains(brainA, brainB) {
  const a = brainA || { exactPairs: {}, wordLinks: {}, sourceHosts: {}, updatedTs: 0 };
  const b = brainB || { exactPairs: {}, wordLinks: {}, sourceHosts: {}, updatedTs: 0 };
  const newer = (b.updatedTs || 0) > (a.updatedTs || 0) ? b : a;
  const older = newer === b ? a : b;

  const exactPairs = { ...(older.exactPairs || {}), ...(newer.exactPairs || {}) };
  const wordLinks = { ...(older.wordLinks || {}) };
  for (const [lw, map] of Object.entries(newer.wordLinks || {})) {
    wordLinks[lw] = { ...(wordLinks[lw] || {}) };
    for (const [cw, count] of Object.entries(map || {})) {
      wordLinks[lw][cw] = Math.max(wordLinks[lw][cw] || 0, count || 0);
    }
  }
  const sourceHosts = { ...(older.sourceHosts || {}) };
  for (const [h, c] of Object.entries(newer.sourceHosts || {})) {
    sourceHosts[h] = Math.max(sourceHosts[h] || 0, c || 0);
  }

  return {
    exactPairs,
    wordLinks,
    sourceHosts,
    updatedTs: Math.max(a.updatedTs || 0, b.updatedTs || 0),
  };
}
