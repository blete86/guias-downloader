/**
 * Enrutador Inteligente Multi-IA 100 % Local con Auto-Descubrimiento en Vivo (v29):
 *   Soporta 4 proveedores configurables desde Configuración (guardados SOLO en localStorage + Bóveda KV cifrada):
 *     1. Google AI Studio (GET /v1beta/models -> gemini-3.8-flash, gemini-4-hydrogen, gemini-3.5-flash-lite...)
 *     2. Groq (GET /openai/v1/models -> openai/gpt-oss-120b, moonshotai/kimi-k2-instruct-0905, meta-llama/llama-4-maverick-17b-128e-instruct, meta-llama/llama-4-scout-17b-16e-instruct...)
 *     3. Mistral AI (GET /v1/models -> descubre modelos accesibles; avisa con claridad si la cuenta de Mistral requiere activar facturación/plan desde nov-2026)
 *     4. NVIDIA NIM (GET /v1/models vía Worker -> descubre entre los +100 modelos activos vigentes, ej. nvidia/nemotron-*, meta/llama-*, qwen/*, deepseek-v4-*, descartando modelos retirados EOL como llama-3.1-70b)
 *
 *   Características clave:
 *     - Cero listas rígidas obsoletas: consulta primero el catálogo vivo (`/models`) de cada proveedor con tu propia clave
 *       y memoriza durante 7 días el mejor modelo activo de texto/chat para esa cuenta (regenerando al instante si da 404/EOL).
 *     - Carga progresiva de trofeos por lotes de 18 (sin timeouts) + completado incremental ("Actualizar" inferior solo pide lo que falte).
 *     - Rotación anti-bucle por juego: si una IA falla en un juego, no vuelve a probarse en ese juego hasta haber rotado por las demás configuradas.
 */
import { getCustomProxy } from "./http";
import { recordApiKeyMutationTimestamp } from "./appLogger";

const STORAGE_KEYS = {
  GEMINI: "guias_gemini_ai_studio_api_key",
  GROQ: "guias_groq_api_key",
  MISTRAL: "guias_mistral_api_key",
  NVIDIA: "guias_nvidia_api_key",
  PREFERRED_PROVIDER: "guias_preferred_ai_provider", // "auto" | "gemini" | "groq" | "mistral" | "nvidia"
  MANUAL_AI_ONLY: "guias_manual_ai_only_mode",
  PINNED_MODELS_MAP: "guias_pinned_models_by_provider_v35",
  DISCOVERED_CATALOG_MAP: "guias_discovered_catalog_v35",
  RESOLVED_MODEL_MAP: "guias_resolved_ai_models_v35",
};

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const MISTRAL_BASE_URL = "https://api.mistral.ai/v1";
const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";

// Respaldos estáticos vigentes en Dic 2026 (solo se usan si /models no responde)
const FALLBACK_GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
];

const FALLBACK_GROQ_MODELS = [
  "meta-llama/llama-4-maverick-17b-128e-instruct",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "openai/gpt-oss-120b",
  "moonshotai/kimi-k2-instruct-0905",
  "openai/gpt-oss-20b",
];

const FALLBACK_MISTRAL_MODELS = [
  "open-mistral-nemo",
  "mistral-small-latest",
  "ministral-8b-latest",
  "open-mistral-7b",
];

const FALLBACK_NVIDIA_MODELS = [
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "nvidia/llama-3.3-nemotron-super-49b-v1",
  "qwen/qwen3-235b-a22b",
  "deepseek-ai/deepseek-v4-flash-0731",
];

// Modelos retirados o restringidos a Enterprise que jamás deben elegirse
const RETIRED_MODELS_RE =
  /(?:^gemini-1\.|^gemini-2\.0|^gemini-2\.5-flash$|^gemini-2\.5-pro|^gemini-3-pro|^gemini-3\.7-flash|^gemini-3\.8-flash-lite$|^gemini-4-argon|^llama-3\.1-8b-instant$|^llama-3\.3-70b-versatile$|^groq\/compound|^meta\/llama-3\.1-70b-instruct$|^deepseek-ai\/deepseek-r1$)/i;

// Filtros para excluir modelos que NO son de chat/texto (audio, whisper, guard, embeddings, visión pura, rerank, moderación)
const NON_CHAT_MODEL_RE =
  /(?:whisper|tts|playai|orpheus|embed|rerank|moderation|guard|shield|safety|vision-only|pixtral|voxtral|ocr|codestral-embed|bge-|e5-|nv-embed|clip|sdxl|stable-diffusion|flux|cosmos|vila|neva|deplot|paligemma|fuyu|streampetr|vista3d|alphafold|molmim|genmol|evo2)/i;

export const AI_PROVIDER_OPTIONS = [
  { id: "auto", label: "Automático Inteligente (según año y n.º de trofeos)" },
  { id: "gemini", label: "Priorizar Google AI Studio (Gemini)" },
  { id: "groq", label: "Priorizar Groq (Ultrarrápido)" },
  { id: "nvidia", label: "Priorizar NVIDIA NIM (requiere Worker)" },
  { id: "mistral", label: "Priorizar Mistral AI" },
];

const liveCatalogCache = new Map();
const inflightMap = new Map();
const failedProvidersByGame = new Map();
const providerCooldownUntil = new Map();

function getCleanWorkerBase() {
  const raw = (getCustomProxy() || "").trim();
  if (!raw) return "";
  let clean = raw
    .replace(/\{url\}/gi, "")
    .replace(/[?&]url=$/i, "")
    .replace(/\?$/, "")
    .replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) clean = `https://${clean}`;
  try {
    const u = new URL(clean);
    u.searchParams.delete("url");
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return clean;
  }
}

// ------------------------------------------------ Memoria de Modelos Verificados por Proveedor
function loadRememberedModel(providerId) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.RESOLVED_MODEL_MAP);
    const map = raw ? JSON.parse(raw) : {};
    const entry = map?.[providerId];
    if (!entry?.model || RETIRED_MODELS_RE.test(entry.model)) return "";
    if (Date.now() - Number(entry.ts || 0) > 7 * 24 * 60 * 60 * 1000) return "";
    return entry.model;
  } catch {
    return "";
  }
}

function saveRememberedModel(providerId, modelId) {
  if (!providerId || !modelId || RETIRED_MODELS_RE.test(modelId)) return;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.RESOLVED_MODEL_MAP);
    const map = raw ? JSON.parse(raw) : {};
    map[providerId] = { model: modelId, ts: Date.now() };
    localStorage.setItem(STORAGE_KEYS.RESOLVED_MODEL_MAP, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function clearRememberedModel(providerId) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.RESOLVED_MODEL_MAP);
    if (!raw) return;
    const map = JSON.parse(raw);
    if (map?.[providerId]) {
      delete map[providerId];
      localStorage.setItem(STORAGE_KEYS.RESOLVED_MODEL_MAP, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
  liveCatalogCache.delete(providerId);
}

// ------------------------------------------------ Getters & Setters de Claves API Locales
export function getGeminiApiKey() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.GEMINI) || "").trim();
  } catch {
    return "";
  }
}

export function setGeminiApiKey(key) {
  recordApiKeyMutationTimestamp("gemini");
  try {
    const clean = (key || "").trim();
    clearRememberedModel("gemini");
    if (clean) localStorage.setItem(STORAGE_KEYS.GEMINI, clean);
    else localStorage.removeItem(STORAGE_KEYS.GEMINI);
  } catch {
    // ignore
  }
}

export function getGroqApiKey() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.GROQ) || "").trim();
  } catch {
    return "";
  }
}

export function setGroqApiKey(key) {
  recordApiKeyMutationTimestamp("groq");
  try {
    const clean = (key || "").trim();
    clearRememberedModel("groq");
    if (clean) localStorage.setItem(STORAGE_KEYS.GROQ, clean);
    else localStorage.removeItem(STORAGE_KEYS.GROQ);
  } catch {
    // ignore
  }
}

export function getMistralApiKey() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.MISTRAL) || "").trim();
  } catch {
    return "";
  }
}

export function setMistralApiKey(key) {
  recordApiKeyMutationTimestamp("mistral");
  try {
    const clean = (key || "").trim();
    clearRememberedModel("mistral");
    if (clean) localStorage.setItem(STORAGE_KEYS.MISTRAL, clean);
    else localStorage.removeItem(STORAGE_KEYS.MISTRAL);
  } catch {
    // ignore
  }
}

export function getNvidiaApiKey() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.NVIDIA) || "").trim();
  } catch {
    return "";
  }
}

export function setNvidiaApiKey(key) {
  recordApiKeyMutationTimestamp("nvidia");
  try {
    const clean = (key || "").trim();
    clearRememberedModel("nvidia");
    if (clean) localStorage.setItem(STORAGE_KEYS.NVIDIA, clean);
    else localStorage.removeItem(STORAGE_KEYS.NVIDIA);
  } catch {
    // ignore
  }
}

export function getPreferredAiProvider() {
  try {
    return localStorage.getItem(STORAGE_KEYS.PREFERRED_PROVIDER) || "auto";
  } catch {
    return "auto";
  }
}

export function setPreferredAiProvider(providerId) {
  recordApiKeyMutationTimestamp("preferredAi");
  try {
    localStorage.setItem(STORAGE_KEYS.PREFERRED_PROVIDER, providerId || "auto");
  } catch {
    // ignore
  }
}

export function getManualAiOnlyMode() {
  try {
    return localStorage.getItem(STORAGE_KEYS.MANUAL_AI_ONLY) === "true";
  } catch {
    return false;
  }
}

export function setManualAiOnlyMode(enabled) {
  try {
    localStorage.setItem(STORAGE_KEYS.MANUAL_AI_ONLY, enabled ? "true" : "false");
  } catch {
    // ignore
  }
}

export function getPinnedModelForProvider(providerId) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PINNED_MODELS_MAP);
    const map = raw ? JSON.parse(raw) : {};
    const m = String(map?.[providerId] || "").trim();
    return m && !RETIRED_MODELS_RE.test(m) ? m : "";
  } catch {
    return "";
  }
}

export function setPinnedModelForProvider(providerId, modelId) {
  if (!providerId) return;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PINNED_MODELS_MAP);
    const map = raw ? JSON.parse(raw) : {};
    const clean = String(modelId || "").trim();
    if (!clean || clean === "auto") delete map[providerId];
    else map[providerId] = clean;
    localStorage.setItem(STORAGE_KEYS.PINNED_MODELS_MAP, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function saveDiscoveredCatalogSnapshot(providerId, modelsList = []) {
  if (!providerId || !Array.isArray(modelsList) || !modelsList.length) return;
  liveCatalogCache.set(providerId, modelsList);
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DISCOVERED_CATALOG_MAP);
    const map = raw ? JSON.parse(raw) : {};
    map[providerId] = { models: modelsList.slice(0, 25), ts: Date.now() };
    localStorage.setItem(STORAGE_KEYS.DISCOVERED_CATALOG_MAP, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getDiscoveredModelsForProvider(providerId) {
  const mem = liveCatalogCache.get(providerId);
  if (Array.isArray(mem) && mem.length) return mem;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DISCOVERED_CATALOG_MAP);
    const map = raw ? JSON.parse(raw) : {};
    const list = map?.[providerId]?.models;
    if (Array.isArray(list) && list.length) {
      const clean = list.filter((m) => m && !RETIRED_MODELS_RE.test(m));
      if (clean.length) {
        liveCatalogCache.set(providerId, clean);
        return clean;
      }
    }
  } catch {
    // ignore
  }
  return [];
}

export async function refreshProviderLiveModels(providerId, explicitKey = null) {
  if (providerId === "gemini") {
    const k = (explicitKey ?? getGeminiApiKey()).trim();
    if (!k) return [];
    return discoverLiveGeminiModels(k, true);
  }
  const keyGetter =
    providerId === "groq" ? getGroqApiKey : providerId === "nvidia" ? getNvidiaApiKey : getMistralApiKey;
  const k = (explicitKey ?? keyGetter()).trim();
  if (!k) return [];
  return discoverOpenAiCompatibleModels(providerId, k, { force: true });
}

export function getAllLocalAiKeys() {
  return {
    gemini: getGeminiApiKey(),
    groq: getGroqApiKey(),
    mistral: getMistralApiKey(),
    nvidia: getNvidiaApiKey(),
    preferredProvider: getPreferredAiProvider(),
    manualAiOnly: getManualAiOnlyMode(),
  };
}

export function getConfiguredAiProviders() {
  const list = [];
  if (getGeminiApiKey().length >= 16) list.push("gemini");
  if (getGroqApiKey().length >= 16) list.push("groq");
  if (getNvidiaApiKey().length >= 16 && Boolean(getCleanWorkerBase())) list.push("nvidia");
  if (getMistralApiKey().length >= 16) list.push("mistral");
  return list;
}

export function hasAnyAiApiKey() {
  return (
    getGeminiApiKey().length >= 16 ||
    getGroqApiKey().length >= 16 ||
    getMistralApiKey().length >= 16 ||
    getNvidiaApiKey().length >= 16
  );
}

export function hasGeminiApiKey() {
  return getConfiguredAiProviders().length > 0;
}

// ------------------------------------------------ Selección Inteligente y Rotación Anti-Bucle por Juego
function recordProviderFailureForGame(gameKey, providerId) {
  if (!gameKey || !providerId) return;
  if (!failedProvidersByGame.has(gameKey)) {
    failedProvidersByGame.set(gameKey, new Set());
  }
  failedProvidersByGame.get(gameKey).add(providerId);
}

function selectProviderOrderForTask(gameKey, { releaseYear = null, expectedTotalTrophies = 0, needsWebSearch = false } = {}) {
  const configured = getConfiguredAiProviders();
  if (configured.length <= 1) return configured;

  const pref = getPreferredAiProvider();
  const isNewRelease = needsWebSearch || !releaseYear || Number(releaseYear) >= 2024;
  const isLargeList = expectedTotalTrophies >= 35;

  let idealOrder;
  if (pref !== "auto" && configured.includes(pref)) {
    idealOrder = [pref, ...["groq", "gemini", "nvidia", "mistral"].filter((p) => p !== pref)];
  } else if (isNewRelease) {
    idealOrder = ["gemini", "groq", "nvidia", "mistral"];
  } else if (isLargeList) {
    idealOrder = ["groq", "nvidia", "gemini", "mistral"];
  } else {
    idealOrder = ["groq", "gemini", "nvidia", "mistral"];
  }

  const allConfiguredOrdered = idealOrder.filter((p) => configured.includes(p));
  const nowTs = Date.now();
  const nonCooled = allConfiguredOrdered.filter((p) => (providerCooldownUntil.get(p) || 0) <= nowTs);
  const available = nonCooled.length > 0 ? nonCooled : allConfiguredOrdered;

  const failedSet = failedProvidersByGame.get(gameKey);
  if (!failedSet || failedSet.size === 0) return available;

  const untried = available.filter((p) => !failedSet.has(p));
  if (untried.length === 0) {
    failedProvidersByGame.delete(gameKey);
    return available;
  }

  const previouslyFailed = available.filter((p) => failedSet.has(p));
  return [...untried, ...previouslyFailed];
}

// ------------------------------------------------ Extractor y Reparador de JSON (soporta bloques <think>...</think> de Qwen/DeepSeek/Nemotron)
function extractOrRepairJson(rawText = "") {
  let txt = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();
  if (!txt) return null;

  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;

  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf("{");
    if (first === -1) return null;
    const last = candidate.lastIndexOf("}");
    if (last > first) {
      try {
        return JSON.parse(candidate.slice(first, last + 1));
      } catch {
        // intentar reparación de array trophies truncado
      }
    }

    const sub = candidate.slice(first);
    const arrIdx = Math.max(sub.indexOf('"trophies"'), sub.indexOf('"expansions"'));
    if (arrIdx !== -1) {
      const lastCompleteObj = sub.lastIndexOf("}");
      if (lastCompleteObj > arrIdx) {
        try {
          return JSON.parse(`${sub.slice(0, lastCompleteObj + 1)}]}`);
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

function createFriendlyTimeoutController(timeoutMs, providerLabel) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    ctrl.abort(new Error(`Tiempo de espera agotado en ${providerLabel} (${Math.round(timeoutMs / 1000)}s).`));
  }, timeoutMs);
  return { ctrl, clear: () => clearTimeout(timer) };
}

function normalizeAbortError(err, providerLabel) {
  const msg = String(err?.message || err || "");
  if (err?.name === "AbortError" || /aborted without reason|signal is aborted/i.test(msg)) {
    return new Error(`${providerLabel} tardó demasiado en responder y se pasó a la siguiente opción.`);
  }
  return err instanceof Error ? err : new Error(msg || `Error en ${providerLabel}`);
}

// ------------------------------------------------ Auto-Descubrimiento en Vivo de Catálogos (/models) para Groq, Mistral, NVIDIA y Gemini
function extractDynamicGenerationAndSizeScore(modelId = "", createdEpochSec = 0) {
  const low = String(modelId || "").toLowerCase();
  let score = 400;

  const famMatch = low.match(
    /(?:gemini|llama|qwen|deepseek-v|deepseek|nemotron|ministral|mistral|kimi-k|gemma)[-_\/]?v?(\d+(?:\.\d+)?)/i,
  );
  if (famMatch) {
    const genNum = parseFloat(famMatch[1]);
    if (!Number.isNaN(genNum) && genNum > 0 && genNum < 25) {
      score += Math.round(genNum * 95);
    }
  }

  const paramMatch = low.match(/\b(\d{1,3})b\b/i);
  if (paramMatch) {
    const b = parseInt(paramMatch[1], 10);
    if (b >= 100) score += 115;
    else if (b >= 45) score += 105;
    else if (b >= 24) score += 90;
    else if (b >= 14) score += 75;
    else if (b >= 7) score += 45;
  }

  if (/(?:flash|maverick|versatile|super|ultra|lightning|hydrogen)/.test(low)) score += 95;
  if (/(?:instruct|chat|latest)/.test(low)) score += 45;
  if (/lite|mini|nano|tiny/.test(low)) score -= 25;
  if (/preview|exp|experimental|beta/.test(low)) score -= 20;

  if (createdEpochSec > 1700000000) {
    const monthsSince2024 = Math.max(0, (createdEpochSec - 1704067200) / (30 * 86400));
    score += Math.min(80, Math.round(monthsSince2024 * 1.6));
  }

  return score;
}

function rankOpenAiModelForProvider(providerId, id, createdEpochSec = 0) {
  const low = id.toLowerCase();
  let base = extractDynamicGenerationAndSizeScore(id, createdEpochSec);

  if (providerId === "groq") {
    if (low.includes("gpt-oss-120b")) base += 120;
    if (low.includes("kimi-k")) base += 90;
    if (low.includes("maverick")) base += 85;
    if (low.includes("scout")) base += 55;
  } else if (providerId === "nvidia") {
    if (low.includes("nemotron")) base += 90;
    if (low.includes("qwen") || low.includes("llama") || low.includes("deepseek")) base += 65;
  } else if (providerId === "mistral") {
    if (low.includes("nemo") || low.includes("small")) base += 120;
  }

  return base;
}

async function discoverOpenAiCompatibleModels(providerId, apiKey, { force = false } = {}) {
  if (!force) {
    const cached = getDiscoveredModelsForProvider(providerId);
    if (cached.length) return cached;
  }

  let modelsUrl = "";
  const headers = { Accept: "application/json" };

  if (providerId === "groq") {
    modelsUrl = `${GROQ_BASE_URL}/models`;
    headers.Authorization = `Bearer ${apiKey}`;
  } else if (providerId === "mistral") {
    modelsUrl = `${MISTRAL_BASE_URL}/models`;
    headers.Authorization = `Bearer ${apiKey}`;
  } else if (providerId === "nvidia") {
    const workerBase = getCleanWorkerBase();
    const rawNvidiaModelsUrl = `${NVIDIA_BASE_URL}/models`;
    modelsUrl = workerBase ? `${workerBase}?url=${encodeURIComponent(rawNvidiaModelsUrl)}` : rawNvidiaModelsUrl;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  }

  if (!modelsUrl) return [];

  try {
    const res = await fetch(modelsUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8500),
      credentials: "omit",
    });
    if (!res.ok) return [];
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];

    const validEntries = [];
    const seen = new Set();

    for (const item of list) {
      if (item?.active === false || item?.deprecated === true) continue;
      const id = String(item?.id || item?.name || "").trim();
      if (!id || seen.has(id)) continue;
      if (RETIRED_MODELS_RE.test(id) || NON_CHAT_MODEL_RE.test(id)) continue;
      if (item?.capabilities && item.capabilities.completion_chat === false) continue;
      seen.add(id);
      validEntries.push({ id, created: Number(item?.created || 0) });
    }

    validEntries.sort(
      (a, b) =>
        rankOpenAiModelForProvider(providerId, b.id, b.created) -
        rankOpenAiModelForProvider(providerId, a.id, a.created),
    );

    const validIds = validEntries.map((e) => e.id);
    if (validIds.length > 0) {
      saveDiscoveredCatalogSnapshot(providerId, validIds);
    }
    return validIds;
  } catch {
    return [];
  }
}

async function discoverLiveGeminiModels(apiKey, force = false) {
  if (!force) {
    const cached = getDiscoveredModelsForProvider("gemini");
    if (cached.length) return cached;
  }
  try {
    const res = await fetch(`${GEMINI_API_BASE}?key=${encodeURIComponent(apiKey)}&pageSize=100`, {
      method: "GET",
      signal: AbortSignal.timeout(7500),
      credentials: "omit",
    });
    if (!res.ok) return [];
    const data = await res.json();
    const valid = (data?.models || [])
      .filter((m) => {
        const name = String(m?.name || "").replace(/^models\//, "");
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!name.startsWith("gemini-") || !methods.includes("generateContent")) return false;
        if (RETIRED_MODELS_RE.test(name) || NON_CHAT_MODEL_RE.test(name)) return false;
        if (/(?:veo|imagen|aqa|live|native-audio|computer-use|robotics|omni|cyber|deep-research|transcribe)/i.test(name)) {
          return false;
        }
        return true;
      })
      .map((m) => String(m.name).replace(/^models\//, ""));

    const rankGemini = (id) => {
      let s = extractDynamicGenerationAndSizeScore(id, 0);
      if (id.includes("flash") && !id.includes("lite")) s += 90;
      if (id.includes("hydrogen")) s += 80;
      if (id.includes("flash-lite")) s += 45;
      if (/-pro/.test(id)) s -= 60;
      return s;
    };
    valid.sort((a, b) => rankGemini(b) - rankGemini(a));
    if (valid.length) saveDiscoveredCatalogSnapshot("gemini", valid);
    return valid;
  } catch {
    return [];
  }
}

// ------------------------------------------------ Adaptador 1: Google AI Studio (Gemini)
async function callGeminiProvider(promptText, { useSearchGrounding = false, explicitKey = null, timeoutMs = 34000, forceDiscovery = false } = {}) {
  const apiKey = (explicitKey ?? getGeminiApiKey()).trim();
  if (!apiKey) throw new Error("Falta API Key de Google AI Studio.");

  const pinned = getPinnedModelForProvider("gemini");
  const remembered = forceDiscovery ? "" : (pinned || loadRememberedModel("gemini"));
  const discovered = remembered && !forceDiscovery ? [] : await discoverLiveGeminiModels(apiKey, forceDiscovery);
  const candidates = [];
  const pushM = (m) => {
    if (m && !RETIRED_MODELS_RE.test(m) && !candidates.includes(m)) candidates.push(m);
  };
  if (remembered) pushM(remembered);
  for (const m of (discovered.length ? discovered : FALLBACK_GEMINI_MODELS).slice(0, 4)) pushM(m);

  let lastErr = null;

  for (const model of candidates.slice(0, 4)) {
    const genConfig = {
      maxOutputTokens: 16384,
      ...(useSearchGrounding ? {} : { responseMimeType: "application/json" }),
      ...(/^gemini-(?:[3-9]|\d{2})/.test(model) ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
    };

    const { ctrl, clear } = createFriendlyTimeoutController(timeoutMs, `Google AI (${model})`);
    try {
      const res = await fetch(`${GEMINI_API_BASE}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          generationConfig: genConfig,
          ...(useSearchGrounding ? { tools: [{ google_search: {} }] } : {}),
        }),
        signal: ctrl.signal,
        credentials: "omit",
      });
      clear();

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const errMsg = data?.error?.message || `HTTP ${res.status}`;
        if (res.status === 401 || /api key not valid|api_key_invalid/i.test(errMsg)) {
          throw new Error("API Key de Google AI Studio inválida.");
        }
        if (res.status === 404 || /not found|no longer available/i.test(errMsg)) {
          clearRememberedModel("gemini");
          lastErr = new Error(errMsg);
          continue;
        }
        if (res.status === 429 || /exceeded your current quota|resource_exhausted|rate limit/i.test(errMsg)) {
          // Si este modelo concreto agotó cuota por minuto/día, probar el siguiente modelo de Gemini (ej. 4-hydrogen o 3.5-flash-lite tienen cuota independiente!)
          lastErr = new Error(
            "Cuota temporal alcanzada en Google AI Studio (límite gratuito por minuto/día). Espera unos segundos o añade tu clave gratuita de Groq / NVIDIA en Configuración para salto automático.",
          );
          continue;
        }
        lastErr = new Error(errMsg);
        continue;
      }

      const parts = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p?.thought);
      const parsed = extractOrRepairJson(parts.map((p) => p?.text || "").join("\n"));
      if (parsed && typeof parsed === "object") {
        saveRememberedModel("gemini", model);
        return { parsed, provider: "gemini", model };
      }
      lastErr = new Error("Google AI devolvió un JSON incompleto.");
    } catch (err) {
      clear();
      lastErr = normalizeAbortError(err, "Google AI Studio");
    }
  }
  if (/Cuota temporal alcanzada|quota|429/i.test(lastErr?.message || "")) {
    providerCooldownUntil.set("gemini", Date.now() + 60 * 1000);
  }
  throw lastErr || new Error("No se pudo obtener respuesta de Google AI Studio.");
}

// ------------------------------------------------ Adaptadores 2, 3 y 4: Groq, Mistral AI y NVIDIA NIM (con descubrimiento vivo /models)
async function callOpenAiCompatibleProvider(
  providerId,
  promptText,
  { explicitKey = null, timeoutMs = 26000, forceDiscovery = false } = {},
) {
  let apiKey = "";
  let chatEndpoint = "";
  let fallbackModels = [];
  let label = "";
  let useWorkerProxy = false;

  if (providerId === "groq") {
    apiKey = (explicitKey ?? getGroqApiKey()).trim();
    chatEndpoint = `${GROQ_BASE_URL}/chat/completions`;
    fallbackModels = FALLBACK_GROQ_MODELS;
    label = "Groq";
  } else if (providerId === "mistral") {
    apiKey = (explicitKey ?? getMistralApiKey()).trim();
    chatEndpoint = `${MISTRAL_BASE_URL}/chat/completions`;
    fallbackModels = FALLBACK_MISTRAL_MODELS;
    label = "Mistral AI";
  } else if (providerId === "nvidia") {
    apiKey = (explicitKey ?? getNvidiaApiKey()).trim();
    chatEndpoint = `${NVIDIA_BASE_URL}/chat/completions`;
    fallbackModels = FALLBACK_NVIDIA_MODELS;
    label = "NVIDIA NIM";
    useWorkerProxy = true;
  } else {
    throw new Error(`Proveedor desconocido: ${providerId}`);
  }

  if (!apiKey) throw new Error(`Falta configurar la API Key de ${label}.`);

  let fetchUrl = chatEndpoint;
  if (useWorkerProxy) {
    const workerBase = getCleanWorkerBase();
    if (!workerBase) {
      throw new Error("Para usar NVIDIA NIM desde el navegador necesitas tener guardada la URL de tu Cloudflare Worker arriba.");
    }
    fetchUrl = `${workerBase}?url=${encodeURIComponent(chatEndpoint)}`;
  }

  // 1) Obtener lista real de modelos activos en esta cuenta consultando GET /models
  const pinned = getPinnedModelForProvider(providerId);
  const remembered = forceDiscovery ? "" : (pinned || loadRememberedModel(providerId));
  const discovered =
    remembered && !forceDiscovery
      ? []
      : await discoverOpenAiCompatibleModels(providerId, apiKey, { force: forceDiscovery });

  const candidates = [];
  const addCand = (m) => {
    if (m && !RETIRED_MODELS_RE.test(m) && !candidates.includes(m)) candidates.push(m);
  };
  if (remembered) addCand(remembered);
  for (const dm of discovered.slice(0, 6)) addCand(dm);
  if (candidates.length === 0) {
    for (const fm of fallbackModels) addCand(fm);
  }

  let lastErr = null;
  let subscriptionBlockedCount = 0;
  const modelsToTry = candidates.slice(0, 5);

  for (const model of modelsToTry) {
    const { ctrl, clear } = createFriendlyTimeoutController(timeoutMs, `${label} (${model})`);
    try {
      const baseMessages = [
        {
          role: "system",
          content:
            "Eres una base de datos experta de trofeos oficiales de PlayStation en español. Responde SIEMPRE únicamente con un objeto JSON válido sin texto adicional.",
        },
        { role: "user", content: promptText },
      ];

      // En NVIDIA algunos modelos razonadores no admiten response_format json_object; en Groq algunos exigen max_completion_tokens
      const payload = {
        model,
        messages: baseMessages,
        temperature: 0.1,
        max_tokens: 4096,
        ...(providerId === "nvidia" ? {} : { response_format: { type: "json_object" } }),
      };

      let res = await fetch(fetchUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
        credentials: "omit",
      });
      clear();

      let data = await res.json().catch(() => null);

      // Si un modelo concreto rechazó response_format o max_tokens (400/422), reintentar limpio sin response_format
      if (!res.ok && (res.status === 400 || res.status === 422)) {
        const errHint = JSON.stringify(data || "");
        if (/response_format|json_object|max_tokens|temperature/i.test(errHint)) {
          const { ctrl: c2, clear: cl2 } = createFriendlyTimeoutController(timeoutMs, label);
          try {
            res = await fetch(fetchUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
              body: JSON.stringify({ model, messages: baseMessages, max_tokens: 4096 }),
              signal: c2.signal,
              credentials: "omit",
            });
            cl2();
            data = await res.json().catch(() => null);
          } catch {
            cl2();
          }
        }
      }

      if (!res.ok) {
        const rawErr = data?.error?.message || data?.detail || data?.message || `HTTP ${res.status}`;
        const errStr = typeof rawErr === "string" ? rawErr : JSON.stringify(rawErr);

        if (res.status === 401 || /invalid api key|unauthorized/i.test(errStr)) {
          throw new Error(`La API Key de ${label} no es válida.`);
        }

        // Si el modelo estaba recordado y ahora dio EOL / does not exist / not found, limpiar caché de modelo y probar el siguiente del catálogo vivo
        if (
          res.status === 404 ||
          /does not exist|end of life|no longer available|decommissioned|not found/i.test(errStr)
        ) {
          clearRememberedModel(providerId);
          // Si no habíamos consultado el catálogo vivo todavía porque usábamos remembered, consultarlo ahora mismo
          if (discovered.length === 0) {
            const freshList = await discoverOpenAiCompatibleModels(providerId, apiKey, { force: true });
            for (const fm of freshList.slice(0, 4)) {
              if (!modelsToTry.includes(fm)) modelsToTry.push(fm);
            }
          }
          lastErr = new Error(`${label}: ${errStr}`);
          continue;
        }

        // Caso especial Mistral ("You need a subscription to access this API" / "not available in your subscription tier")
        if (/need a subscription|subscription to access|not available in your subscription tier|subscription tier|billing/i.test(errStr)) {
          subscriptionBlockedCount += 1;
          providerCooldownUntil.set("mistral", Date.now() + 30 * 60 * 1000);
          lastErr = new Error(errStr);
          break;
        }
        if (res.status === 429 || /rate limit|quota/i.test(errStr)) {
          providerCooldownUntil.set(providerId, Date.now() + 45 * 1000);
        }

        lastErr = new Error(`${label}: ${errStr}`);
        continue;
      }

      const content = data?.choices?.[0]?.message?.content || "";
      const parsed = extractOrRepairJson(content);
      if (parsed && typeof parsed === "object") {
        saveRememberedModel(providerId, model);
        return { parsed, provider: providerId, model };
      }
      lastErr = new Error(`${label} (${model}) no devolvió un JSON válido.`);
    } catch (err) {
      clear();
      if (/no es válida|Cloudflare Worker/i.test(err?.message || "")) throw err;
      lastErr = normalizeAbortError(err, label);
    }
  }

  if (providerId === "mistral" && subscriptionBlockedCount > 0) {
    throw new Error(
      "Mistral AI ya no ofrece API gratuita sin suscripción/facturación activa («You need a subscription to access this API»). Puedes borrarla con la papelera: con Google AI Studio + Groq + NVIDIA NIM tienes 3 APIs gratuitas activas con salto automático.",
    );
  }

  throw lastErr || new Error(`No se pudo conectar con ${label}.`);
}

async function runPromptWithSmartFailover(
  gameKey,
  promptText,
  {
    releaseYear = null,
    expectedTotalTrophies = 0,
    needsWebSearch = false,
    requireGroundedWebOnly = false,
    timeoutMs = 30000,
  } = {},
) {
  const rawOrder = selectProviderOrderForTask(gameKey, {
    releaseYear,
    expectedTotalTrophies,
    needsWebSearch: needsWebSearch || requireGroundedWebOnly,
  });
  const order = requireGroundedWebOnly ? rawOrder.filter((p) => p === "gemini") : rawOrder;
  if (requireGroundedWebOnly && order.length === 0) {
    throw new Error(
      "Este juego es reciente (2024+) y requiere búsqueda web en vivo (Google AI Studio) para no inventar cómo se consiguen los trofeos.",
    );
  }

  if (order.length === 0) {
    throw new Error("Configura al menos una API Key (Google AI Studio, Groq, NVIDIA o Mistral) en Configuración.");
  }

  let lastErr = null;
  for (const providerId of order) {
    try {
      if (providerId === "gemini") {
        try {
          const res = await callGeminiProvider(promptText, {
            useSearchGrounding: needsWebSearch,
            timeoutMs: needsWebSearch ? Math.max(timeoutMs, 36000) : timeoutMs,
          });
          if (!needsWebSearch && res?.parsed?.needsWebSearch) {
            return await callGeminiProvider(promptText, {
              useSearchGrounding: true,
              timeoutMs: 38000,
            });
          }
          return res;
        } catch (gemErr) {
          // Si falló únicamente la herramienta google_search (cuota de búsqueda o modelo sin grounding) y no es obligatorio grounding estricto, reintentar en modo JSON directo
          if (needsWebSearch && !requireGroundedWebOnly && !/inválida/i.test(gemErr?.message || "")) {
            return await callGeminiProvider(promptText, {
              useSearchGrounding: false,
              timeoutMs,
            });
          }
          throw gemErr;
        }
      }

      const res = await callOpenAiCompatibleProvider(providerId, promptText, {
        timeoutMs: providerId === "groq" ? 22000 : timeoutMs,
      });
      if (res?.parsed?.needsWebSearch && order.includes("gemini")) {
        recordProviderFailureForGame(gameKey, providerId);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      recordProviderFailureForGame(gameKey, providerId);
    }
  }

  throw lastErr || new Error("Ninguna de las APIs configuradas pudo completar la consulta en este momento.");
}

// ------------------------------------------------ Verificadores individuales para Configuración
export async function verifyGeminiApiKey(explicitKey) {
  clearRememberedModel("gemini");
  const { model } = await callGeminiProvider('Devuelve exactamente este JSON: {"ok":true}', {
    useSearchGrounding: false,
    explicitKey,
    timeoutMs: 15000,
    forceDiscovery: true,
  });
  return model;
}

export async function verifyProviderApiKey(providerId, explicitKey) {
  if (providerId === "gemini") return verifyGeminiApiKey(explicitKey);
  clearRememberedModel(providerId);
  const { model } = await callOpenAiCompatibleProvider(
    providerId,
    'Devuelve exactamente este objeto JSON sin texto adicional: {"ok":true}',
    { explicitKey, timeoutMs: 18000, forceDiscovery: true },
  );
  return model;
}

export function buildFlexibleTitleAliases(rawTitle = "") {
  const base = String(rawTitle || "")
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!base) return [];

  const noParens = base.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
  const colonToDash = noParens.replace(/\s*:\s*/g, " - ");
  const noPunct = noParens.replace(/[:\-–—]/g, " ").replace(/\s+/g, " ").trim();
  const mainBeforeColon = noParens.includes(":") ? noParens.split(":")[0].trim() : "";

  return Array.from(
    new Set([noParens, base, colonToDash, noPunct, mainBeforeColon].filter((s) => s && s.length >= 2)),
  ).slice(0, 4);
}

// ============================================================================
// CARGA PROGRESIVA POR LOTES (CHUNKED STREAMING) + COMPLETADO INCREMENTAL
// ============================================================================

const TROPHY_BATCH_SIZE = 18;

export async function fetchTrophiesProgressiveMultiAi(
  gameTitle,
  {
    gameKey = "",
    platformHint = "PS5",
    releaseYearHint = null,
    existingPartialNames = [],
    verifiedGuideSnippets = "",
    existingData = null,
    onBatchProgress = null,
  } = {},
) {
  if (!hasGeminiApiKey()) return null;
  const cleanTitle = (gameTitle || "").trim();
  if (!cleanTitle) return null;

  const effectiveGameKey = gameKey || cleanTitle.toLowerCase();
  const dedupeKey = `prog-trophies:${effectiveGameKey}:${platformHint}:${existingData?.trophies?.length || 0}`;
  if (inflightMap.has(dedupeKey)) {
    return inflightMap.get(dedupeKey);
  }

  const task = (async () => {
    const aliases = buildFlexibleTitleAliases(cleanTitle);
    const aliasLine = aliases.length > 1 ? ` (también escrito: ${aliases.slice(1).join(" / ")})` : "";
    const isNewYear = !releaseYearHint || Number(releaseYearHint) >= 2024;

    let accumulatedTrophies = Array.isArray(existingData?.trophies) ? [...existingData.trophies] : [];
    let currentSpecs = existingData?.specs ? { ...existingData.specs } : null;
    let psnEnglishTitle = existingData?.psnEnglishTitle || "";
    let consoleBadge = existingData?.consoleBadge || platformHint || "PS5";
    let expectedTotal = Number(existingData?.expectedTotalTrophies) || 0;

    const specsHaveMissing =
      !currentSpecs || Object.values(currentSpecs).some((v) => !v || v === "--");

    if (accumulatedTrophies.length === 0 || specsHaveMissing || expectedTotal === 0) {
      const alreadyNames = accumulatedTrophies.map((t) => t.name);
      const excludeClause =
        alreadyNames.length > 0
          ? `\nNO repitas estos ${alreadyNames.length} trofeos que ya tengo guardados: ${alreadyNames.join(", ")}. Devuelve los siguientes ${TROPHY_BATCH_SIZE} trofeos que faltan.`
          : `\nDevuelve en "trophies" el Trofeo de Platino primero y los primeros ${TROPHY_BATCH_SIZE - 1} trofeos del juego base (máximo ${TROPHY_BATCH_SIZE} en este primer lote).`;

      const hintClause =
        existingPartialNames.length > 0 && alreadyNames.length === 0
          ? `\nGuíate por estos nombres en español si corresponden: ${existingPartialNames.slice(0, 45).join(", ")}.`
          : "";

      const step1Prompt = `Trofeos oficiales de PlayStation (${platformHint || "PS5/PS4"}) en ESPAÑOL del juego base "${aliases[0] || cleanTitle}"${aliasLine} (sin DLCs).
Indica en "totalBaseTrophies" el número total de trofeos (prioriza todos los del juego base con dlcGroup: null; si el juego tiene expansiones/DLCs oficiales conocidos en PlayStation, puedes añadirlos al final indicando en "dlcGroup" el nombre oficial exacto de cada DLC). Marca SIEMPRE con "Perdible" en "tags" cualquier trofeo perdible.${excludeClause}${hintClause}
PROHIBIDO INVENTAR TROFEOS: los nombres ("name") y requisitos ("requirement") DEBEN ser los oficiales exactos de Sony PlayStation Network España (ej. en Astro Bot: "¡Astro-nómico!", "¡Inolvidable!", "Alto rendimiento", "Lo hago por ti", "Mente fría", "¡A cubierto!"). Si NO conoces con certeza absoluta los nombres oficiales reales de PSN España sin buscar en internet, devuelve OBLIGATORIAMENTE {"needsWebSearch":true} y JAMÁS inventes nombres genéricos. Si NO existe en PlayStation devuelve {"notOnPlayStation":true}.

JSON compacto obligatorio:
{
  "consoleBadge": "${platformHint || "PS5"}",
  "psnEnglishTitle": "Official English Title",
  "totalBaseTrophies": 45,
  "hasMore": true,
  "specs": {
    "hours": "50h",
    "difficulty": "5/10",
    "minPlaythroughs": "1",
    "onlineTrophies": "0",
    "missableTrophies": "2",
    "difficultyAffects": "SI",
    "cheatsAffect": "NO",
    "requiresPsPlus": "NO"
  },
  "trophies": [
    {
      "name": "Nombre en español",
      "enName": "English name",
      "grade": "platinum",
      "requirement": "Descripción oficial corta.",
      "howTo": "Consejo breve de 1-2 frases para lograrlo.",
      "tags": ["Perdible"],
      "dlcGroup": null
    }
  ]
}`;

      const groundedPrompt1 = verifiedGuideSnippets
        ? `${step1Prompt}\n\nTEXTO REAL DE GUÍA VERIFICADA PARA TRADUCIR/RESUMIR EL CAMPO howTo (NO INVENTES NADA FUERA DE ESTO):\n${verifiedGuideSnippets.slice(0, 12000)}`
        : step1Prompt;

      const res1 = await runPromptWithSmartFailover(effectiveGameKey, groundedPrompt1, {
        releaseYear: releaseYearHint,
        expectedTotalTrophies: expectedTotal || 45,
        needsWebSearch: isNewYear && !verifiedGuideSnippets,
        requireGroundedWebOnly: isNewYear && !verifiedGuideSnippets,
        timeoutMs: 32000,
      });

      const p1 = res1?.parsed;
      if (!p1 || p1.notOnPlayStation) return existingData || null;

      if (p1.consoleBadge === "PS4" || p1.consoleBadge === "PS5") {
        consoleBadge = p1.consoleBadge;
      }
      if (p1.psnEnglishTitle) psnEnglishTitle = p1.psnEnglishTitle;
      if (Number(p1.totalBaseTrophies) > 0) {
        expectedTotal = Math.min(130, Number(p1.totalBaseTrophies));
      }

      if (p1.specs && typeof p1.specs === "object") {
        currentSpecs = { ...(currentSpecs || {}) };
        for (const [k, v] of Object.entries(p1.specs)) {
          if ((!currentSpecs[k] || currentSpecs[k] === "--") && v && v !== "--") {
            currentSpecs[k] = v;
          }
        }
      }

      if (Array.isArray(p1.trophies) && p1.trophies.length > 0) {
        const tagged1 = p1.trophies.map((t) => ({
          ...t,
          howToSource: t?.howTo ? (verifiedGuideSnippets ? "guide" : "ai") : null,
        }));
        accumulatedTrophies = [...accumulatedTrophies, ...tagged1];
      }

      if (accumulatedTrophies.length > 0) {
        onBatchProgress?.({
          consoleBadge,
          psnEnglishTitle,
          expectedTotalTrophies: Math.max(expectedTotal, accumulatedTrophies.length),
          specs: currentSpecs || {},
          trophies: accumulatedTrophies,
          partialLoading: p1.hasMore !== false && expectedTotal > accumulatedTrophies.length,
        });
      }

      if (p1.hasMore === false && (!expectedTotal || accumulatedTrophies.length >= expectedTotal - 2)) {
        return {
          consoleBadge,
          psnEnglishTitle,
          expectedTotalTrophies: accumulatedTrophies.length,
          specs: currentSpecs || {},
          trophies: accumulatedTrophies,
        };
      }
    }

    const targetTotal = expectedTotal > accumulatedTrophies.length ? expectedTotal : 0;
    let safetyBatches = 0;

    while (targetTotal > 0 && accumulatedTrophies.length < targetTotal && safetyBatches < 5) {
      safetyBatches += 1;
      const remaining = targetTotal - accumulatedTrophies.length;
      const batchLimit = Math.min(TROPHY_BATCH_SIZE, remaining + 2);
      const haveNames = accumulatedTrophies.map((t) => t.name).filter(Boolean);

      const nextBatchPrompt = `Continuación de trofeos oficiales de PlayStation (${consoleBadge}) en ESPAÑOL del juego base "${aliases[0] || cleanTitle}" (sin DLCs).
Total del juego base: ${targetTotal} trofeos. Ya tengo estos ${haveNames.length} trofeos (NO los repitas):
${haveNames.join(" | ")}

Devuelve ÚNICAMENTE los siguientes ${batchLimit} trofeos que FALTAN en este JSON compacto (si ya no faltan más trofeos reales del juego base, pon "trophies": [] y "hasMore": false):
{
  "hasMore": ${remaining > TROPHY_BATCH_SIZE ? "true" : "false"},
  "trophies": [
    {
      "name": "Nombre oficial en español",
      "enName": "English trophy name",
      "grade": "bronze",
      "requirement": "Descripción oficial corta.",
      "howTo": "Consejo breve de 1-2 frases para lograrlo.",
      "tags": ["Perdible"],
      "dlcGroup": null
    }
  ]
}`;

      try {
        const groundedBatchPrompt = verifiedGuideSnippets
          ? `${nextBatchPrompt}\n\nTEXTO REAL DE GUÍA VERIFICADA PARA TRADUCIR/RESUMIR EL CAMPO howTo:\n${verifiedGuideSnippets.slice(0, 10000)}`
          : nextBatchPrompt;

        const resBatch = await runPromptWithSmartFailover(effectiveGameKey, groundedBatchPrompt, {
          releaseYear: releaseYearHint,
          expectedTotalTrophies: targetTotal,
          needsWebSearch: isNewYear && !verifiedGuideSnippets,
          requireGroundedWebOnly: isNewYear && !verifiedGuideSnippets,
          timeoutMs: 30000,
        });

        const pb = resBatch?.parsed;
        const incoming = Array.isArray(pb?.trophies) ? pb.trophies : [];

        const existingNormSet = new Set(
          accumulatedTrophies.map((t) =>
            String(t?.name || "")
              .toLowerCase()
              .normalize("NFKD")
              .replace(/[\u0300-\u036f]/g, "")
              .replace(/[^a-z0-9]/g, ""),
          ),
        );

        const genuinelyNew = incoming.filter((it) => {
          const nk = String(it?.name || "")
            .toLowerCase()
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]/g, "");
          if (!nk || existingNormSet.has(nk)) return false;
          existingNormSet.add(nk);
          return true;
        });

        if (genuinelyNew.length === 0) {
          if (accumulatedTrophies.length < targetTotal - 2 && resBatch?.provider && safetyBatches < 5) {
            recordProviderFailureForGame(effectiveGameKey, resBatch.provider);
            continue;
          }
          break;
        }

        const taggedNew = genuinelyNew.map((t) => ({
          ...t,
          howToSource: t?.howTo ? (verifiedGuideSnippets ? "guide" : "ai") : null,
        }));
        accumulatedTrophies = [...accumulatedTrophies, ...taggedNew];

        const stillMore = accumulatedTrophies.length < targetTotal && pb?.hasMore !== false;
        onBatchProgress?.({
          consoleBadge,
          psnEnglishTitle,
          expectedTotalTrophies: Math.max(targetTotal, accumulatedTrophies.length),
          specs: currentSpecs || {},
          trophies: accumulatedTrophies,
          partialLoading: stillMore,
        });

        if (!stillMore) break;
      } catch {
        break;
      }
    }

    if (accumulatedTrophies.length < 3) return null;

    const finalPayload = {
      consoleBadge,
      psnEnglishTitle,
      expectedTotalTrophies: Math.max(expectedTotal, accumulatedTrophies.length),
      specs: currentSpecs || {},
      trophies: accumulatedTrophies,
      partialLoading: false,
    };
    onBatchProgress?.(finalPayload);
    return finalPayload;
  })();

  inflightMap.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    inflightMap.delete(dedupeKey);
  }
}

export async function fetchTrophiesViaGeminiAi(
  gameTitle,
  platformHint = "PS5",
  existingPartialNames = [],
  releaseYearHint = null,
) {
  return fetchTrophiesProgressiveMultiAi(gameTitle, {
    platformHint,
    releaseYearHint,
    existingPartialNames,
  });
}

export async function fetchMissingMetadataViaGeminiAi(gameTitle) {
  if (!hasGeminiApiKey() || !gameTitle) return null;
  const clean = gameTitle.trim();
  const dedupeKey = `meta:${clean.toLowerCase()}`;
  if (inflightMap.has(dedupeKey)) return inflightMap.get(dedupeKey);

  const task = (async () => {
    const prompt = `Ficha técnica real del videojuego "${clean}" (ignora diferencias de ":" o "-" en el título).
REGLAS DE FORMATO OBLIGATORIAS:
- En "platform" usa SIEMPRE los nombres oficiales completos separados por comas: "PlayStation 5", "PlayStation 4", "Nintendo Switch", "Nintendo Switch 2", "Xbox Series X/S", "Xbox One", "PC" (NUNCA uses abreviaturas como "PS5", "PS4" o "Switch").
- En "release" usa SIEMPRE el formato "Día Mes Año" con el mes escrito en español con mayúscula inicial y sin la palabra "de" (ejemplo exacto: "19 Diciembre 1986"). Si aún no tiene fecha confirmada, pon "release": null.
- En "voices_languages" (idiomas de voces/doblaje) y "text_languages" (idiomas de textos/interfaz/subtítulos) escribe los nombres de los idiomas en español separados por comas ("Español (España)", "Español (Latinoamérica)", "Inglés", "Japonés", "Francés", "Italiano", "Alemán", etc.). SIEMPRE que incluya español de España, "Español (España)" DEBE ir escrito el PRIMERO de la lista. Si el juego no tiene voces habladas en ningún idioma, pon "voices_languages": "Sin voces".
JSON exacto:
{
  "englishTitle": "Título oficial internacional",
  "platform": "PlayStation 5, Xbox Series X/S, Nintendo Switch, PC",
  "developer": "Desarrollador",
  "publisher": "Distribuidor",
  "release": "19 Diciembre 1986",
  "voices_languages": "Español (España), Inglés, Japonés",
  "text_languages": "Español (España), Inglés, Francés, Italiano, Alemán, Japonés"
}`;
    try {
      const { parsed } = await runPromptWithSmartFailover(`meta:${clean.toLowerCase()}`, prompt, {
        expectedTotalTrophies: 0,
        needsWebSearch: false,
        timeoutMs: 16000,
      });
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  })();

  inflightMap.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    inflightMap.delete(dedupeKey);
  }
}


export async function fetchSingleTrophyHowToViaAi(
  gameTitle,
  trophyName,
  trophyRequirement = "",
  { releaseYear = null, englishGuideExcerpt = "", existingGuideText = "", existingAiText = "" } = {},
) {
  if (!hasGeminiApiKey() || !gameTitle || !trophyName) return null;
  const isNewYear = !releaseYear || Number(releaseYear) >= 2024;
  const cleanExistingGuide = String(existingGuideText || "").trim();
  const cleanExistingAi = String(existingAiText || "").trim();
  const contextBlock = englishGuideExcerpt
    ? `\n\nContexto adicional de guía externa verificada:\n${englishGuideExcerpt.slice(0, 3500)}`
    : "";

  let prompt;
  if (cleanExistingGuide || cleanExistingAi) {
    const currentCombined = [
      cleanExistingGuide ? `[Texto actual de Guía]: ${cleanExistingGuide.slice(0, 1400)}` : "",
      cleanExistingAi ? `[Nota previa]: ${cleanExistingAi.slice(0, 800)}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    prompt = `El usuario ha pulsado "Ampliar con IA" en el trofeo oficial "${trophyName}" (requisito PSN: "${trophyRequirement}") del videojuego "${gameTitle}".
Actualmente la ficha muestra esto:
---
${currentCombined}
---${contextBlock}

Escribe SIEMPRE una AMPLIACIÓN PRÁCTICA EN ESPAÑOL (de 2 a 4 frases claras y útiles) que complemente la información anterior sin copiar las mismas frases: añade consejos tácticos, mejor zona/capítulo o momento para hacerlo rápido, equipamiento/habilidades recomendadas, puntos a vigilar si es perdible o pasos detallados para desbloquearlo sin complicaciones. No inventes nombres de misiones falsos si no estás seguro; céntrate en consejos reales y verificables sobre la mecánica del trofeo.
Devuelve OBLIGATORIAMENTE este JSON exacto (nunca devuelvas "howTo" vacío):
{"howTo": "Ampliación práctica detallada en español de 2 a 4 frases."}`;
  } else if (englishGuideExcerpt) {
    prompt = `Traduce y explica en ESPAÑOL de forma clara, completa y práctica (2 a 4 frases) cómo conseguir el trofeo "${trophyName}" (${trophyRequirement}) del juego "${gameTitle}", apoyándote en este fragmento de guía verificada:
---
${englishGuideExcerpt.slice(0, 4500)}
---
Devuelve exactamente este JSON:
{"howTo": "Explicación práctica en español"}`;
  } else {
    prompt = `Explica en ESPAÑOL de forma práctica y detallada (2 a 4 frases) cómo conseguir el trofeo oficial "${trophyName}" (requisito: "${trophyRequirement}") del videojuego "${gameTitle}" en PlayStation (mejor método, consejos útiles y si conviene vigilar algún detalle perdible).
Devuelve exactamente este JSON:
{"howTo": "Explicación práctica en español de 2 a 4 frases"}`;
  }

  const { parsed } = await runPromptWithSmartFailover(
    `single-trophy:${gameTitle.toLowerCase()}:${trophyName.toLowerCase()}:${Date.now()}`,
    prompt,
    {
      releaseYear,
      expectedTotalTrophies: 1,
      needsWebSearch: isNewYear && !englishGuideExcerpt,
      requireGroundedWebOnly: false,
      timeoutMs: 28000,
    },
  );

  const text = String(parsed?.howTo || parsed?.aiHowTo || "").trim();
  if (!text) return null;
  return {
    howTo: text,
    howToSource: cleanExistingGuide ? "ai" : englishGuideExcerpt ? "guide" : "ai",
  };
}

/**
 * Revisa en lotes los trofeos existentes de un juego para rellenar los que no tienen "Cómo lograrlo"
 * y AMPLIAR con consejos adicionales de IA los que ya tienen texto de guía (sin borrar ni pisar jamás el texto de guía).
 */
export async function expandTrophiesHowToBatchViaAi(
  gameTitle,
  trophiesBatch = [],
  { gameKey = "", releaseYear = null, verifiedGuideSnippets = "" } = {},
) {
  if (!hasGeminiApiKey() || !gameTitle || !Array.isArray(trophiesBatch) || trophiesBatch.length === 0) {
    return [];
  }
  const isNewYear = !releaseYear || Number(releaseYear) >= 2024;
  const compactItems = trophiesBatch.map((t, idx) => ({
    num: idx + 1,
    id: String(t.id),
    name: t.name,
    requirement: t.requirement || "",
    currentGuide: (t.guideHowTo || t.howTo || "").slice(0, 380),
  }));

  const extContext = verifiedGuideSnippets
    ? `\n\nNotas de referencia verificadas del juego (úsalas como apoyo si mencionan alguno de estos trofeos):\n${verifiedGuideSnippets.slice(0, 6000)}`
    : "";

  const prompt = `El usuario ha pulsado "Completar y Ampliar con IA" para estos ${compactItems.length} trofeos oficiales del videojuego "${gameTitle}" en PlayStation.
Para CADA trofeo de la lista debes generar SIEMPRE en ESPAÑOL el campo "aiHowTo" (de 2 a 3 frases prácticas):
1) Si "currentGuide" está vacío: explica paso a paso cómo conseguir el trofeo de forma clara.
2) Si "currentGuide" YA tiene texto de guía: NO copies las mismas frases de "currentGuide"; redacta una AMPLIACIÓN COMPLEMENTARIA útil (consejo táctico para lograrlo más rápido o sin fallar, mejor zona/capítulo o equipamiento recomendado, sinergias o advertencia si es perdible/acumulable).
3) Devuelve TODOS los ${compactItems.length} elementos manteniendo su "num" (1..${compactItems.length}) y su "id" exacto, con "aiHowTo" relleno en español (nunca dejes "aiHowTo" vacío). Si el trofeo es perdible, añade "Perdible" en "tags".${extContext}

Trofeos a ampliar:
${JSON.stringify(compactItems)}

Devuelve OBLIGATORIAMENTE este JSON exacto:
{
  "expansions": [
    {
      "num": 1,
      "id": "id_exacto_del_trofeo",
      "name": "Nombre del trofeo",
      "aiHowTo": "Ampliación práctica complementaria en español de 2 a 3 frases.",
      "tags": []
    }
  ]
}`;

  const { parsed } = await runPromptWithSmartFailover(
    `${gameKey || gameTitle.toLowerCase()}:expand-howto:${Date.now()}`,
    prompt,
    {
      releaseYear,
      expectedTotalTrophies: 0,
      needsWebSearch: isNewYear && !verifiedGuideSnippets,
      requireGroundedWebOnly: false,
      timeoutMs: 34000,
    },
  );

  if (!parsed) return [];
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed.expansions)) return parsed.expansions;
  if (Array.isArray(parsed.trophies)) return parsed.trophies;

  for (const val of Object.values(parsed)) {
    if (Array.isArray(val) && val.length > 0 && typeof val[0] === "object") {
      return val;
    }
  }

  if (typeof parsed === "object") {
    if (parsed.aiHowTo || parsed.howTo) return [parsed];
    const mapEntries = Object.entries(parsed)
      .filter(([, v]) => typeof v === "string" && v.trim().length > 10)
      .map(([k, v]) => ({ id: k, aiHowTo: v }));
    if (mapEntries.length > 0) return mapEntries;
  }

  return [];
}


/**
 * Completa con IA (y contexto de guía si está disponible) los 8 campos de "Datos del Platino" (specs)
 * cuando faltan ("--"), incluso en fichas importadas por JSON, LaPS4 o bloqueadas, sin tocar la lista de trofeos.
 */
export async function fetchPlatinumSpecsViaAi(
  gameTitle,
  { gameKey = "", releaseYear = null, verifiedGuideSnippets = "", onlineCountHint = null, missableCountHint = null } = {},
) {
  if (!hasGeminiApiKey() || !gameTitle) return null;
  const cleanTitle = String(gameTitle || "").trim();
  if (!cleanTitle) return null;
  const isNewYear = !releaseYear || Number(releaseYear) >= 2024;

  const snippetBlock = verifiedGuideSnippets
    ? `\n\nFragmento de guía verificada de referencia:\n${verifiedGuideSnippets.slice(0, 5000)}`
    : "";

  const hintsLine = [
    onlineCountHint !== null ? `Trofeos online detectados en la lista: ${onlineCountHint}.` : "",
    missableCountHint !== null ? `Trofeos perdibles etiquetados hasta ahora: ${missableCountHint}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const prompt = `Completa los "Datos del Platino" reales y verificados en ESPAÑOL para el videojuego "${cleanTitle}" en PlayStation (PS5/PS4).
${hintsLine}${snippetBlock}

Reglas obligatorias de formato para cada campo (USA SIEMPRE TEXTO CORTO, NUNCA "--", NUNCA null, NUNCA booleanos):
- "hours": duración estimada para sacar el Platino con "h" al final (ej. "45h" o "60-70h").
- "difficulty": nota numérica sobre 10 (ej. "3/10", "5/10", "7/10").
- "minPlaythroughs": número mínimo de partidas necesarias (ej. "1" o "2").
- "onlineTrophies": número entero en texto (ej. "0", "2", "5").
- "missableTrophies": número entero en texto de trofeos perdibles del juego base (ej. "0", "1", "4").
- "difficultyAffects": "SI" si hay que jugar en cierta dificultad para algún trofeo, o "NO" si se puede en cualquiera.
- "cheatsAffect": "SI" si los trucos bloquean trofeos, o "NO" si no hay trucos / no afectan.
- "requiresPsPlus": "SI" si algún trofeo del Platino exige multijugador online con PS Plus, o "NO" en caso contrario.

Devuelve OBLIGATORIAMENTE este JSON exacto:
{
  "specs": {
    "hours": "50h",
    "difficulty": "4/10",
    "minPlaythroughs": "1",
    "onlineTrophies": "0",
    "missableTrophies": "0",
    "difficultyAffects": "NO",
    "cheatsAffect": "NO",
    "requiresPsPlus": "NO"
  }
}`;

  const { parsed } = await runPromptWithSmartFailover(
    `${gameKey || cleanTitle.toLowerCase()}:platinum-specs`,
    prompt,
    {
      releaseYear,
      expectedTotalTrophies: 0,
      needsWebSearch: isNewYear && !verifiedGuideSnippets,
      requireGroundedWebOnly: false,
      timeoutMs: 26000,
    },
  );

  const sp = parsed?.specs && typeof parsed.specs === "object" ? parsed.specs : parsed;
  if (!sp || typeof sp !== "object") return null;
  return sp;
}


/**
 * Revisa la lista actual de nombres de trofeos de un juego frente a los nombres oficiales exactos
 * de Sony PlayStation Network España (apoyándose en una lista oficial web si se le proporciona, o en el conocimiento/búsqueda web de la IA).
 * Devuelve únicamente aquellos trofeos cuyo nombre actual parezca incorrecto, mal traducido, errata o distinto del oficial en PSN España.
 */
export async function verifyTrophyNamesBatchViaAi(
  gameTitle,
  trophiesList = [],
  { gameKey = "", releaseYear = null, officialReferenceList = [] } = {},
) {
  if (!hasGeminiApiKey() || !gameTitle || !Array.isArray(trophiesList) || trophiesList.length === 0) {
    return [];
  }

  const isNewYear = !releaseYear || Number(releaseYear) >= 2024;
  const compactCurrent = trophiesList.map((t, idx) => ({
    id: String(t.id),
    pos: idx + 1,
    name: String(t.name || "").trim(),
    grade: t.grade || "bronze",
    requirement: String(t.requirement || "").slice(0, 140),
  }));

  const refBlock =
    Array.isArray(officialReferenceList) && officialReferenceList.length >= 5
      ? `\n\nLISTA OFICIAL DE REFERENCIA DETECTADA EN PSN ESPAÑA (úsala como fuente principal para detectar nombres distintos o mal escritos):\n${JSON.stringify(
          officialReferenceList.map((r, i) => ({
            pos: i + 1,
            officialName: r.name,
            grade: r.grade || undefined,
            requirement: (r.requirement || "").slice(0, 110) || undefined,
          })),
        )}`
      : "";

  const prompt = `Comprueba los nombres en español de estos ${compactCurrent.length} trofeos del videojuego "${gameTitle}" en PlayStation frente a los nombres OFICIALES reales de Sony PlayStation Network España (es-ES).${refBlock}

Lista actual en la app:
${JSON.stringify(compactCurrent)}

Reglas estrictas:
1) Devuelve en "corrections" ÚNICAMENTE los trofeos cuyo "name" actual NO sea el nombre oficial exacto en PSN España (por ejemplo: traducciones literales erróneas del inglés, faltas de ortografía, palabras cambiadas, nombres en inglés cuando en PSN España están traducidos o viceversa, o signos/títulos incompletos).
2) NO propongas cambios triviales si el nombre ya es correcto (ignora si es exactamente el mismo nombre).
3) PROHIBIDO INVENTAR NOMBRES: incluye una corrección SOLO cuando tengas certeza del nombre oficial real en PSN España (o coincida claramente por requisito/posición con la lista oficial de referencia). Si todos están bien o no tienes certeza de ninguna corrección, devuelve {"corrections": []}.

Devuelve OBLIGATORIAMENTE este JSON exacto:
{
  "corrections": [
    {
      "id": "id_exacto_del_trofeo_en_la_app",
      "officialName": "Nombre oficial correcto en PSN España",
      "reason": "Motivo breve (ej. Nombre oficial en PSN España según requisito / corrección de traducción literal)"
    }
  ]
}`;

  const { parsed } = await runPromptWithSmartFailover(
    `${gameKey || gameTitle.toLowerCase()}:verify-trophy-names`,
    prompt,
    {
      releaseYear,
      expectedTotalTrophies: 0,
      needsWebSearch: isNewYear && (!officialReferenceList || officialReferenceList.length < 5),
      requireGroundedWebOnly: false,
      timeoutMs: 30000,
    },
  );

  return Array.isArray(parsed?.corrections) ? parsed.corrections : [];
}
