/**
 * Enrutador Inteligente Multi-IA 100 % Local (v28):
 *   Soporta 4 proveedores configurables desde Configuración (guardados SOLO en localStorage + Bóveda KV cifrada):
 *     1. Google AI Studio (Gemini 3.8 Flash / Gemini 4 Hydrogen / 3.5 Flash Lite) — con Google Search Grounding para juegos nuevos.
 *     2. Groq (Llama 3.3 70B / Qwen / Llama 4) — velocidad extrema (+400 tok/s, ideal para listas largas de 50+ trofeos sin timeout).
 *     3. Mistral (mistral-small-latest / mistral-large-latest) — excelente redacción en español y CORS directo.
 *     4. NVIDIA NIM (meta/llama-3.3-70b-instruct / qwen) — reenviado vía Cloudflare Worker del usuario para salvar CORS.
 *
 *   Características clave:
 *     - Selector de modo: "auto" (elige la mejor IA según año del juego y tamaño de lista de trofeos) o prioridad preferida.
 *     - Memoria de fallos por juego (failedProvidersByGame): si una IA falla o da timeout/429 en un juego, NO vuelve a
 *       intentarse en ese juego hasta haber probado TODAS las demás IAs configuradas.
 *     - Carga progresiva por lotes (Progressive Chunking):
 *         Paso 1: Carga en ~2-4s los Datos del Platino + total estimado de trofeos + primeros 18 trofeos (y los pinta ya en pantalla).
 *         Paso 2..N: Si el juego tiene más trofeos (ej. 53 en The Witcher 3), descarga los siguientes bloques de 18 en 18
 *                    actualizando la interfaz en vivo y guardando cada avance en IndexedDB (0 riesgo de timeout).
 *     - Completado incremental ("Actualizar lo que falte"): recibe los trofeos que ya tienes bien y pide ÚNICAMENTE los ausentes
 *       o las filas "--" de Datos del Platino sin re-descargar ni sobrescribir lo que ya tenías.
 */
import { getCustomProxy } from "./http";

const STORAGE_KEYS = {
  GEMINI: "guias_gemini_ai_studio_api_key",
  GROQ: "guias_groq_api_key",
  MISTRAL: "guias_mistral_api_key",
  NVIDIA: "guias_nvidia_api_key",
  PREFERRED_PROVIDER: "guias_preferred_ai_provider", // "auto" | "gemini" | "groq" | "mistral" | "nvidia"
  GEMINI_RESOLVED_MODEL: "guias_gemini_resolved_model_v28",
  GEMINI_DISCOVERY_TS: "guias_gemini_model_discovery_ts_v28",
};

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const MISTRAL_API_URL = "https://api.mistral.ai/v1/chat/completions";
const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

const VERIFIED_GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3-flash",
];

const DEPRECATED_GEMINI_RE =
  /^(?:gemini-1\.|gemini-2\.0|gemini-2\.5-flash$|gemini-2\.5-pro|gemini-3-pro|gemini-3\.7-flash|gemini-3\.8-flash-lite$|gemini-4-argon)/i;

const GROQ_MODELS = [
  "llama-3.3-70b-versatile",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "llama-3.1-8b-instant",
];

const MISTRAL_MODELS = [
  "mistral-small-latest",
  "mistral-large-latest",
];

const NVIDIA_MODELS = [
  "meta/llama-3.3-70b-instruct",
  "meta/llama-3.1-70b-instruct",
];

export const AI_PROVIDER_OPTIONS = [
  { id: "auto", label: "Automático Inteligente (según año y n.º de trofeos)" },
  { id: "gemini", label: "Priorizar Google AI Studio (Gemini)" },
  { id: "groq", label: "Priorizar Groq (Ultrarrápido)" },
  { id: "mistral", label: "Priorizar Mistral AI" },
  { id: "nvidia", label: "Priorizar NVIDIA NIM (requiere Worker)" },
];

let cachedDiscoveredGeminiModels = null;
const inflightMap = new Map();

// Registro por juego de IAs que han fallado -> Map<gameId, Set<providerId>>
// Garantiza que si una IA falla en un juego, NO se reintenta en ese juego hasta haber agotado todas las demás configuradas.
const failedProvidersByGame = new Map();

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

// ------------------------------------------------ Getters & Setters de Claves API Locales
export function getGeminiApiKey() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.GEMINI) || "").trim();
  } catch {
    return "";
  }
}

export function setGeminiApiKey(key) {
  try {
    const clean = (key || "").trim();
    cachedDiscoveredGeminiModels = null;
    if (clean) localStorage.setItem(STORAGE_KEYS.GEMINI, clean);
    else {
      localStorage.removeItem(STORAGE_KEYS.GEMINI);
      localStorage.removeItem(STORAGE_KEYS.GEMINI_RESOLVED_MODEL);
      localStorage.removeItem(STORAGE_KEYS.GEMINI_DISCOVERY_TS);
    }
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
  try {
    const clean = (key || "").trim();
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
  try {
    const clean = (key || "").trim();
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
    // ignore
    return "";
  }
}

export function setNvidiaApiKey(key) {
  try {
    const clean = (key || "").trim();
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
  try {
    localStorage.setItem(STORAGE_KEYS.PREFERRED_PROVIDER, providerId || "auto");
  } catch {
    // ignore
  }
}

export function getAllLocalAiKeys() {
  return {
    gemini: getGeminiApiKey(),
    groq: getGroqApiKey(),
    mistral: getMistralApiKey(),
    nvidia: getNvidiaApiKey(),
    preferredProvider: getPreferredAiProvider(),
  };
}

export function getConfiguredAiProviders() {
  const list = [];
  if (getGeminiApiKey().length >= 16) list.push("gemini");
  if (getGroqApiKey().length >= 16) list.push("groq");
  if (getMistralApiKey().length >= 16) list.push("mistral");
  // NVIDIA requiere Worker configurado para evitar bloqueo CORS del navegador
  if (getNvidiaApiKey().length >= 16 && Boolean(getCleanWorkerBase())) list.push("nvidia");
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

// Mantener alias retrocompatible para componentes que importan hasGeminiApiKey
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

/**
 * Ordena los proveedores configurados eligiendo el óptimo según:
 *  - Año de lanzamiento (juegos nuevos >= 2025 priorizan Gemini por tener Google Search Grounding).
 *  - Cantidad de trofeos / lotes largos (juegos con >= 35 trofeos o <= 2024 priorizan Groq por velocidad +400 tok/s, luego Mistral/Gemini/NVIDIA).
 *  - Preferencia explícita del usuario si no está en "auto".
 *  - Memoria de fallos en este juego: cualquier proveedor que ya haya fallado en este juego pasa al final;
 *    solo cuando TODOS los configurados han sido probados se reinicia el ciclo para ese juego.
 */
function selectProviderOrderForTask(gameKey, { releaseYear = null, expectedTotalTrophies = 0, needsWebSearch = false } = {}) {
  const configured = getConfiguredAiProviders();
  if (configured.length <= 1) return configured;

  const pref = getPreferredAiProvider();
  const isNewRelease = needsWebSearch || (releaseYear && Number(releaseYear) >= 2025);
  const isLargeList = expectedTotalTrophies >= 35;

  let idealOrder;
  if (pref !== "auto" && configured.includes(pref)) {
    idealOrder = [pref, ...["groq", "gemini", "mistral", "nvidia"].filter((p) => p !== pref)];
  } else if (isNewRelease) {
    // Lanzamientos recientes (2025-2026+): Gemini primero por su conexión a búsqueda web en vivo
    idealOrder = ["gemini", "groq", "mistral", "nvidia"];
  } else if (isLargeList) {
    // Juegos largos (ej. The Witcher 3 con 53 trofeos): Groq primero (2s sin timeout), luego Mistral, NVIDIA y Gemini
    idealOrder = ["groq", "mistral", "nvidia", "gemini"];
  } else {
    // Equilibrio general rápido y ahorro de cuota de Google
    idealOrder = ["groq", "gemini", "mistral", "nvidia"];
  }

  const available = idealOrder.filter((p) => configured.includes(p));

  const failedSet = failedProvidersByGame.get(gameKey);
  if (!failedSet || failedSet.size === 0) return available;

  const untried = available.filter((p) => !failedSet.has(p));
  if (untried.length === 0) {
    // Ya se probaron todas las configuradas en este juego: reiniciar memoria del juego y rotar
    failedProvidersByGame.delete(gameKey);
    return available;
  }

  const previouslyFailed = available.filter((p) => failedSet.has(p));
  return [...untried, ...previouslyFailed];
}

// ------------------------------------------------ Extractor y Reparador de JSON
function extractOrRepairJson(rawText = "") {
  const txt = String(rawText || "").trim();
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
    const trophiesIdx = sub.indexOf('"trophies"');
    if (trophiesIdx !== -1) {
      const lastCompleteObj = sub.lastIndexOf("}");
      if (lastCompleteObj > trophiesIdx) {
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
    return new Error(`${providerLabel} tardó demasiado en responder y se canceló para pasar a otra vía.`);
  }
  return err instanceof Error ? err : new Error(msg || `Error en ${providerLabel}`);
}

// ------------------------------------------------ Adaptador 1: Google AI Studio (Gemini)
function getRememberedGeminiModel() {
  try {
    const m = (localStorage.getItem(STORAGE_KEYS.GEMINI_RESOLVED_MODEL) || "").trim();
    if (!m || DEPRECATED_GEMINI_RE.test(m)) return "";
    const ts = Number(localStorage.getItem(STORAGE_KEYS.GEMINI_DISCOVERY_TS) || 0);
    return ts > 0 && Date.now() - ts < 7 * 24 * 60 * 60 * 1000 ? m : "";
  } catch {
    return "";
  }
}

function setRememberedGeminiModel(modelId) {
  try {
    if (modelId && !DEPRECATED_GEMINI_RE.test(modelId)) {
      localStorage.setItem(STORAGE_KEYS.GEMINI_RESOLVED_MODEL, modelId);
      localStorage.setItem(STORAGE_KEYS.GEMINI_DISCOVERY_TS, String(Date.now()));
    }
  } catch {
    // ignore
  }
}

async function discoverLiveGeminiModels(apiKey, force = false) {
  if (!force && cachedDiscoveredGeminiModels?.length) return cachedDiscoveredGeminiModels;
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
        if (DEPRECATED_GEMINI_RE.test(name)) return false;
        if (/(?:tts|image|audio|embedding|veo|imagen|aqa|vision|live|native-audio|computer-use|robotics|omni|cyber|deep-research|transcribe)/i.test(name)) {
          return false;
        }
        return true;
      })
      .map((m) => String(m.name).replace(/^models\//, ""));

    const rank = (id) => {
      if (id === "gemini-3.8-flash") return 1000;
      if (id === "gemini-4-hydrogen") return 980;
      if (id === "gemini-3.5-flash-lite") return 960;
      if (id === "gemini-3.6-flash") return 940;
      if (id === "gemini-3-flash") return 910;
      return id.includes("flash") || id.includes("hydrogen") ? 600 : 400;
    };
    valid.sort((a, b) => rank(b) - rank(a));
    if (valid.length) cachedDiscoveredGeminiModels = valid;
    return valid;
  } catch {
    return [];
  }
}

async function callGeminiProvider(promptText, { useSearchGrounding = false, explicitKey = null, timeoutMs = 34000, forceDiscovery = false } = {}) {
  const apiKey = (explicitKey ?? getGeminiApiKey()).trim();
  if (!apiKey) throw new Error("Falta API Key de Google AI Studio.");

  const remembered = forceDiscovery ? "" : getRememberedGeminiModel();
  const discovered = remembered && !forceDiscovery ? [] : await discoverLiveGeminiModels(apiKey, forceDiscovery);
  const candidates = [];
  const pushM = (m) => {
    if (m && !DEPRECATED_GEMINI_RE.test(m) && !candidates.includes(m)) candidates.push(m);
  };
  if (remembered) pushM(remembered);
  for (const m of (discovered.length ? discovered : VERIFIED_GEMINI_MODELS).slice(0, 3)) pushM(m);

  let lastErr = null;

  for (const model of candidates.slice(0, 3)) {
    const genConfig = {
      maxOutputTokens: 16384,
      ...(useSearchGrounding ? {} : { responseMimeType: "application/json" }),
      ...(/^gemini-(?:3|4)/.test(model) ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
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
        if (res.status === 404) {
          localStorage.removeItem(STORAGE_KEYS.GEMINI_RESOLVED_MODEL);
        }
        lastErr = new Error(errMsg);
        continue;
      }

      const parts = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p?.thought);
      const parsed = extractOrRepairJson(parts.map((p) => p?.text || "").join("\n"));
      if (parsed && typeof parsed === "object") {
        setRememberedGeminiModel(model);
        return { parsed, provider: "gemini", model };
      }
      lastErr = new Error("Google AI devolvió un JSON incompleto.");
    } catch (err) {
      clear();
      lastErr = normalizeAbortError(err, "Google AI Studio");
    }
  }
  throw lastErr || new Error("No se pudo obtener respuesta de Google AI Studio.");
}

// ------------------------------------------------ Adaptador 2, 3 y 4: OpenAI-Compatible (Groq, Mistral y NVIDIA vía Worker)
async function callOpenAiCompatibleProvider(
  providerId,
  promptText,
  { explicitKey = null, timeoutMs = 26000 } = {},
) {
  let apiKey = "";
  let endpoint = "";
  let models = [];
  let label = "";
  let useWorkerProxy = false;

  if (providerId === "groq") {
    apiKey = (explicitKey ?? getGroqApiKey()).trim();
    endpoint = GROQ_API_URL;
    models = GROQ_MODELS;
    label = "Groq";
  } else if (providerId === "mistral") {
    apiKey = (explicitKey ?? getMistralApiKey()).trim();
    endpoint = MISTRAL_API_URL;
    models = MISTRAL_MODELS;
    label = "Mistral AI";
  } else if (providerId === "nvidia") {
    apiKey = (explicitKey ?? getNvidiaApiKey()).trim();
    endpoint = NVIDIA_API_URL;
    models = NVIDIA_MODELS;
    label = "NVIDIA NIM";
    useWorkerProxy = true;
  } else {
    throw new Error(`Proveedor desconocido: ${providerId}`);
  }

  if (!apiKey) throw new Error(`Falta configurar la API Key de ${label}.`);

  let fetchUrl = endpoint;
  if (useWorkerProxy) {
    const workerBase = getCleanWorkerBase();
    if (!workerBase) {
      throw new Error("Para usar NVIDIA NIM desde el navegador necesitas tener guardada la URL de tu Cloudflare Worker arriba.");
    }
    fetchUrl = `${workerBase}?url=${encodeURIComponent(endpoint)}`;
  }

  let lastErr = null;

  for (const model of models) {
    const { ctrl, clear } = createFriendlyTimeoutController(timeoutMs, `${label} (${model})`);
    try {
      const payload = {
        model,
        messages: [
          {
            role: "system",
            content:
              "Eres una base de datos experta de trofeos oficiales de PlayStation en español. Responde SIEMPRE únicamente con un objeto JSON válido sin texto adicional.",
          },
          { role: "user", content: promptText },
        ],
        temperature: 0.1,
        max_tokens: 8192,
        response_format: { type: "json_object" },
      };

      const res = await fetch(fetchUrl, {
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

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const errMsg = data?.error?.message || data?.detail || data?.message || `HTTP ${res.status}`;
        // Si algún modelo concreto no soporta response_format json_object (400), reintentar sin response_format
        if (res.status === 400 && /response_format|json_object/i.test(String(errMsg))) {
          const { ctrl: c2, clear: cl2 } = createFriendlyTimeoutController(timeoutMs, label);
          try {
            const { response_format, ...fallbackPayload } = payload;
            const r2 = await fetch(fetchUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
              body: JSON.stringify(fallbackPayload),
              signal: c2.signal,
              credentials: "omit",
            });
            cl2();
            const d2 = await r2.json().catch(() => null);
            if (r2.ok) {
              const content2 = d2?.choices?.[0]?.message?.content || "";
              const p2 = extractOrRepairJson(content2);
              if (p2) return { parsed: p2, provider: providerId, model };
            }
          } catch {
            cl2();
          }
        }
        if (res.status === 401) {
          throw new Error(`La API Key de ${label} no es válida.`);
        }
        lastErr = new Error(`${label}: ${errMsg}`);
        continue;
      }

      const content = data?.choices?.[0]?.message?.content || "";
      const parsed = extractOrRepairJson(content);
      if (parsed && typeof parsed === "object") {
        return { parsed, provider: providerId, model };
      }
      lastErr = new Error(`${label} no devolvió un JSON válido.`);
    } catch (err) {
      clear();
      lastErr = normalizeAbortError(err, label);
    }
  }

  throw lastErr || new Error(`No se pudo conectar con ${label}.`);
}

async function runPromptWithSmartFailover(
  gameKey,
  promptText,
  { releaseYear = null, expectedTotalTrophies = 0, needsWebSearch = false, timeoutMs = 30000 } = {},
) {
  const order = selectProviderOrderForTask(gameKey, {
    releaseYear,
    expectedTotalTrophies,
    needsWebSearch,
  });

  if (order.length === 0) {
    throw new Error("Configura al menos una API Key (Google AI Studio, Groq, Mistral o NVIDIA) en Configuración.");
  }

  let lastErr = null;
  for (const providerId of order) {
    try {
      if (providerId === "gemini") {
        const res = await callGeminiProvider(promptText, {
          useSearchGrounding: needsWebSearch,
          timeoutMs: needsWebSearch ? Math.max(timeoutMs, 38000) : timeoutMs,
        });
        // Si pedimos sin búsqueda web y Gemini dijo que necesita buscar en internet para un juego nuevo, hacer 1 llamada con búsqueda
        if (!needsWebSearch && res?.parsed?.needsWebSearch) {
          return await callGeminiProvider(promptText, {
            useSearchGrounding: true,
            timeoutMs: 40000,
          });
        }
        return res;
      }

      const res = await callOpenAiCompatibleProvider(providerId, promptText, {
        timeoutMs: providerId === "groq" ? 20000 : timeoutMs,
      });
      // Si un modelo sin internet desconoce un juego muy reciente (needsWebSearch), marcar fallo para este juego y dejar que salte a Gemini!
      if (res?.parsed?.needsWebSearch && order.includes("gemini")) {
        recordProviderFailureForGame(gameKey, providerId);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      // Registrar que esta IA falló en ESTE juego para no volver a intentarla primera hasta haber rotado por las demás!
      recordProviderFailureForGame(gameKey, providerId);
    }
  }

  throw lastErr || new Error("Ninguna de las APIs configuradas pudo completar la consulta en este momento.");
}

// ------------------------------------------------ Verificadores individuales para Configuración
export async function verifyGeminiApiKey(explicitKey) {
  cachedDiscoveredGeminiModels = null;
  const { model } = await callGeminiProvider('Devuelve exactamente este JSON: {"ok":true}', {
    useSearchGrounding: false,
    explicitKey,
    timeoutMs: 14000,
    forceDiscovery: true,
  });
  return model;
}

export async function verifyProviderApiKey(providerId, explicitKey) {
  if (providerId === "gemini") return verifyGeminiApiKey(explicitKey);
  const { model } = await callOpenAiCompatibleProvider(
    providerId,
    'Devuelve exactamente este JSON: {"ok":true}',
    { explicitKey, timeoutMs: 14000 },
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

const TROPHY_BATCH_SIZE = 18; // Lotes pequeños de 18 trofeos -> respuesta en 2-6s y CERO timeouts incluso en juegos de 60 trofeos

/**
 * Carga los trofeos poco a poco por lotes de 18 y soporta rellenar ÚNICAMENTE los que falten:
 *  - `existingData`: si ya tenemos p. ej. 15 de 53 trofeos (o faltan Datos del Platino), conserva intactos esos 15
 *    y pide exclusivamente los trofeos restantes en lotes de 18, emitiendo `onBatchProgress(partialResult)` tras cada lote!
 */
export async function fetchTrophiesProgressiveMultiAi(
  gameTitle,
  {
    gameKey = "",
    platformHint = "PS5",
    releaseYearHint = null,
    existingPartialNames = [],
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
    const isNewYear = Boolean(releaseYearHint && Number(releaseYearHint) >= 2025);

    let accumulatedTrophies = Array.isArray(existingData?.trophies) ? [...existingData.trophies] : [];
    let currentSpecs = existingData?.specs ? { ...existingData.specs } : null;
    let psnEnglishTitle = existingData?.psnEnglishTitle || "";
    let consoleBadge = existingData?.consoleBadge || platformHint || "PS5";
    let expectedTotal = Number(existingData?.expectedTotalTrophies) || 0;

    const specsHaveMissing =
      !currentSpecs || Object.values(currentSpecs).some((v) => !v || v === "--");

    // PASO 1: Si aún no tenemos trofeos o nos faltan Datos del Platino / conocer el total real del juego base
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
Indica en "totalBaseTrophies" el número total exacto de trofeos del juego base (ej. 53 en The Witcher 3).${excludeClause}${hintClause}
Si NO existe en consolas PlayStation devuelve {"notOnPlayStation":true}. Si es un juego reciente cuyos trofeos desconoces sin buscar en internet devuelve {"needsWebSearch":true}.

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
      "tags": ["Perdible"]
    }
  ]
}`;

      const res1 = await runPromptWithSmartFailover(effectiveGameKey, step1Prompt, {
        releaseYear: releaseYearHint,
        expectedTotalTrophies: expectedTotal || 45,
        needsWebSearch: isNewYear,
        timeoutMs: 28000,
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
        accumulatedTrophies = [...accumulatedTrophies, ...p1.trophies];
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

    // PASOS 2..N: Traer en lotes rápidos de 18 trofeos ÚNICAMENTE los que falten hasta completar `expectedTotal` (máx 4 lotes extra)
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
      "tags": []
    }
  ]
}`;

      try {
        const resBatch = await runPromptWithSmartFailover(effectiveGameKey, nextBatchPrompt, {
          releaseYear: releaseYearHint,
          expectedTotalTrophies: targetTotal,
          needsWebSearch: isNewYear,
          timeoutMs: 26000,
        });

        const pb = resBatch?.parsed;
        const incoming = Array.isArray(pb?.trophies) ? pb.trophies : [];
        if (incoming.length === 0) break;

        // Filtrar cualquier repetido por nombre normalizado antes de añadir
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

        if (genuinelyNew.length === 0) break;

        accumulatedTrophies = [...accumulatedTrophies, ...genuinelyNew];

        onBatchProgress?.({
          consoleBadge,
          psnEnglishTitle,
          expectedTotalTrophies: Math.max(targetTotal, accumulatedTrophies.length),
          specs: currentSpecs || {},
          trophies: accumulatedTrophies,
          partialLoading: pb?.hasMore !== false && accumulatedTrophies.length < targetTotal,
        });

        if (pb?.hasMore === false) break;
      } catch {
        // Si un lote intermedio falla tras agotar proveedores, conservamos todos los trofeos ya descargados!
        break;
      }
    }

    if (accumulatedTrophies.length < 3) return null;

    return {
      consoleBadge,
      psnEnglishTitle,
      expectedTotalTrophies: Math.max(expectedTotal, accumulatedTrophies.length),
      specs: currentSpecs || {},
      trophies: accumulatedTrophies,
    };
  })();

  inflightMap.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    inflightMap.delete(dedupeKey);
  }
}

// Alias retrocompatible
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
    const prompt = `Ficha técnica real del videojuego "${clean}" (ignora diferencias de ":" o "-" en el título). Si aún no tiene fecha confirmada, pon "release": null.
JSON exacto:
{
  "englishTitle": "Título oficial internacional",
  "platform": "PS5, Xbox Series X/S, PC",
  "developer": "Desarrollador",
  "publisher": "Distribuidor",
  "release": "Fecha en español o null"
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
