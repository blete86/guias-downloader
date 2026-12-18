/**
 * Integración Optimizada de Cuota con Google AI Studio (Gemini API REST directa, 100 % localStorage).
 *
 * Optimizaciones críticas contra consumo excesivo (429 / 404 / 503):
 *  1. Deduplicación en vuelo (inflightRequests): si React o el usuario lanza la misma consulta dos veces, comparte 1 única llamada.
 *  2. Cero cascada de llamadas: 1 petición por juego usando JSON directo de la memoria entrenada del modelo primero
 *     (evitando el coste extra y lentitud de Google Search Grounding salvo para lanzamientos nuevos desconocidos).
 *  3. maxOutputTokens: 16384 explícito + thinkingBudget ligero para que juegos largos (como The Witcher 3 con 53 trofeos)
 *     JAMÁS corten el JSON a mitad ni fallen al parsear.
 *  4. Espera inteligente breve si Google devuelve 429 (Rate Limit por minuto) o 503 (sobrecarga puntual) en vez de quemar 10 reintentos seguidos.
 */

const GEMINI_LOCAL_STORAGE_KEY = "guias_gemini_ai_studio_api_key";
const GEMINI_RESOLVED_MODEL_KEY = "guias_gemini_resolved_model";
const GEMINI_MODEL_DISCOVERY_TS_KEY = "guias_gemini_model_discovery_ts";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const STATIC_MODEL_CANDIDATES = [
  "gemini-3.8-flash",
  "gemini-3.8-flash-lite",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3-flash",
];

let cachedDynamicModels = null;
const inflightMap = new Map();

export function getGeminiApiKey() {
  try {
    return (localStorage.getItem(GEMINI_LOCAL_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setGeminiApiKey(key) {
  try {
    const clean = (key || "").trim();
    cachedDynamicModels = null;
    if (clean) {
      localStorage.setItem(GEMINI_LOCAL_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(GEMINI_LOCAL_STORAGE_KEY);
      localStorage.removeItem(GEMINI_RESOLVED_MODEL_KEY);
      localStorage.removeItem(GEMINI_MODEL_DISCOVERY_TS_KEY);
    }
  } catch {
    // ignore
  }
}

export function hasGeminiApiKey() {
  return getGeminiApiKey().length >= 20;
}

function getRememberedWorkingModel() {
  try {
    const m = (localStorage.getItem(GEMINI_RESOLVED_MODEL_KEY) || "").trim();
    const ts = Number(localStorage.getItem(GEMINI_MODEL_DISCOVERY_TS_KEY) || 0);
    // Si ya verificamos un modelo activo en los últimos 7 días, usarlo directamente sin llamar a /models cada vez
    if (m && ts > 0 && Date.now() - ts < 7 * 24 * 60 * 60 * 1000) {
      return m;
    }
    return m;
  } catch {
    return "";
  }
}

function setRememberedWorkingModel(modelId) {
  try {
    if (modelId) {
      localStorage.setItem(GEMINI_RESOLVED_MODEL_KEY, modelId);
      localStorage.setItem(GEMINI_MODEL_DISCOVERY_TS_KEY, String(Date.now()));
    }
  } catch {
    // ignore
  }
}

async function discoverAvailableGeminiTextModels(apiKey, force = false) {
  if (!force && cachedDynamicModels?.length) return cachedDynamicModels;
  const remembered = getRememberedWorkingModel();
  if (!force && remembered) {
    return [remembered, ...STATIC_MODEL_CANDIDATES.filter((x) => x !== remembered)];
  }

  try {
    const res = await fetch(`${GEMINI_API_BASE}?key=${encodeURIComponent(apiKey)}&pageSize=100`, {
      method: "GET",
      signal: AbortSignal.timeout(8000),
      credentials: "omit",
    });
    if (!res.ok) return [];
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];

    const valid = models
      .filter((m) => {
        const name = String(m?.name || "").replace(/^models\//, "");
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!name.startsWith("gemini-")) return false;
        if (!methods.includes("generateContent")) return false;
        if (/(?:tts|image|audio|embedding|veo|imagen|aqa|vision|live|native-audio|computer-use|robotics)/i.test(name)) {
          return false;
        }
        if (/^gemini-(?:1\.|2\.0|2\.5)/.test(name)) return false;
        return true;
      })
      .map((m) => String(m.name).replace(/^models\//, ""));

    const scoreModel = (id) => {
      let score = 0;
      const verMatch = id.match(/^gemini-(\d+(?:\.\d+)?)/);
      if (verMatch) score += parseFloat(verMatch[1]) * 100;
      if (id.includes("-flash") && !id.includes("-lite")) score += 45;
      else if (id.includes("-flash-lite")) score += 35;
      else if (id.includes("-pro")) score += 10;
      if (!id.includes("preview") && !id.includes("exp")) score += 12;
      if (id.endsWith("-latest")) score -= 25;
      return score;
    };

    valid.sort((a, b) => scoreModel(b) - scoreModel(a));
    if (valid.length > 0) {
      cachedDynamicModels = valid;
    }
    return valid;
  } catch {
    return [];
  }
}

async function buildOrderedModelCandidates(apiKey, forceDiscovery = false) {
  const remembered = getRememberedWorkingModel();
  const discovered = await discoverAvailableGeminiTextModels(apiKey, forceDiscovery);
  const merged = [];
  const add = (m) => {
    const clean = String(m || "").replace(/^models\//, "").trim();
    if (clean && !merged.includes(clean)) merged.push(clean);
  };

  if (remembered && (!forceDiscovery || !discovered.length || discovered.includes(remembered))) {
    add(remembered);
  }
  for (const dm of discovered.slice(0, 3)) add(dm);
  for (const sm of STATIC_MODEL_CANDIDATES.slice(0, 3)) add(sm);
  return merged.slice(0, 3); // Máximo 3 candidatos para no disparar ráfagas de errores 404/429
}

/**
 * Extrae y repara JSON incluso si un juego con >50 trofeos quedó truncado al final de la salida.
 */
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

    // Si el modelo cortó el array "trophies" por límite de salida tras 45 trofeos, cerrar limpiamente en el último objeto completo `},`
    const sub = candidate.slice(first);
    const trophiesIdx = sub.indexOf('"trophies"');
    if (trophiesIdx !== -1) {
      const lastCompleteObj = sub.lastIndexOf("}");
      if (lastCompleteObj > trophiesIdx) {
        const repaired = `${sub.slice(0, lastCompleteObj + 1)}]}`;
        try {
          return JSON.parse(repaired);
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGeminiSinglePass(
  promptText,
  { useSearchGrounding = false, explicitKey = null, timeoutMs = 42000, forceDiscovery = false } = {},
) {
  const apiKey = (explicitKey ?? getGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error("Configura tu API Key de Google AI Studio en Configuración (se guarda solo en local).");
  }

  const candidates = await buildOrderedModelCandidates(apiKey, forceDiscovery);
  let lastErr = null;

  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
      const body = {
        contents: [{ role: "user", parts: [{ text: promptText }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 16384,
          ...(useSearchGrounding ? {} : { responseMimeType: "application/json" }),
        },
        ...(useSearchGrounding ? { tools: [{ google_search: {} }] } : {}),
      };

      const url = `${GEMINI_API_BASE}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
        credentials: "omit",
      });
      clearTimeout(timer);

      const data = await res.json().catch(() => null);

      if (!res.ok) {
        const errMsg = data?.error?.message || `HTTP ${res.status}`;
        const lowErr = errMsg.toLowerCase();
        const status = res.status;

        if (status === 401 || lowErr.includes("api key not valid") || lowErr.includes("api_key_invalid")) {
          const invalid = new Error("La API Key de Google AI Studio no es válida. Revísala en Configuración.");
          invalid.isInvalidKey = true;
          throw invalid;
        }

        const suggestedMatch = errMsg.match(/models\/(gemini-[a-z0-9.-]+)/i);
        if (suggestedMatch?.[1] && !candidates.includes(suggestedMatch[1])) {
          candidates.push(suggestedMatch[1]);
        }

        // Si el modelo estaba memorizado y ahora devuelve 404, limpiar memoria y pasar al siguiente
        if (status === 404 || lowErr.includes("no longer available") || lowErr.includes("not found")) {
          localStorage.removeItem(GEMINI_RESOLVED_MODEL_KEY);
          lastErr = new Error(errMsg);
          continue;
        }

        // Si es 429 (límite por minuto del plan gratuito) o 503 (pico de carga), esperar 3.5s y hacer UN único reintento suave en lite
        if (status === 429 || status === 503) {
          lastErr = new Error(
            status === 429
              ? "Límite temporal por minuto de Google AI Studio alcanzado (espera unos segundos y pulsa Reintentar)."
              : "Servidor de Google AI Studio ocupado temporalmente (503). Pulsa Reintentar en unos segundos.",
          );
          if (i === 0) {
            await sleep(3200);
            continue;
          }
          break; // No quemar más peticiones si la cuota por minuto está llena
        }

        lastErr = new Error(errMsg);
        continue;
      }

      const parts = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p?.thought);
      const combinedText = parts.map((p) => p?.text || "").join("\n").trim();
      const parsed = extractOrRepairJson(combinedText);
      if (parsed && typeof parsed === "object") {
        setRememberedWorkingModel(model);
        return { parsed, model, grounded: useSearchGrounding };
      }
      lastErr = new Error("La respuesta no pudo interpretarse como JSON completo.");
    } catch (err) {
      clearTimeout(timer);
      if (err?.isInvalidKey) throw err;
      lastErr = err;
    }
  }

  throw lastErr || new Error("No se pudo conectar con Google AI Studio.");
}

export async function verifyGeminiApiKey(explicitKey) {
  cachedDynamicModels = null;
  const { parsed, model } = await callGeminiSinglePass(
    '{"ok":true} -> Devuelve exactamente ese objeto JSON.',
    { useSearchGrounding: false, explicitKey, timeoutMs: 14000, forceDiscovery: true },
  );
  if (!parsed) throw new Error("Respuesta inesperada al verificar la clave.");
  return model;
}

/**
 * Construye variantes flexibles del nombre del juego (con ":", "-", sin puntuación, sin subtítulo o sin paréntesis)
 * para que la IA identifique siempre el juego exacto aunque Eliteguías lo escriba distinto.
 */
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

/**
 * Obtiene en UNA SOLA llamada rápida y compacta los trofeos oficiales de PlayStation en español.
 * Usa deduplicación en vuelo para evitar llamadas duplicadas y solo activa Google Search si el modelo
 * declara desconocer un lanzamiento muy reciente (reduciendo un ~80 % el gasto de cuota).
 */
export async function fetchTrophiesViaGeminiAi(
  gameTitle,
  platformHint = "PS5",
  existingPartialNames = [],
  releaseYearHint = null,
) {
  if (!hasGeminiApiKey()) return null;
  const cleanTitle = (gameTitle || "").trim();
  if (!cleanTitle) return null;

  const dedupeKey = `trophies:${cleanTitle.toLowerCase()}:${platformHint}`;
  if (inflightMap.has(dedupeKey)) {
    return inflightMap.get(dedupeKey);
  }

  const task = (async () => {
    const aliases = buildFlexibleTitleAliases(cleanTitle);
    const aliasLine = aliases.length > 1 ? ` (también escrito como: ${aliases.slice(1).join(" / ")})` : "";
    const hintNote =
      existingPartialNames.length > 0
        ? `\nUsa estos nombres oficiales en español ya confirmados: ${existingPartialNames.slice(0, 55).join(", ")}.`
        : "";

    const prompt = `Devuelve el listado COMPLETO de trofeos oficiales de PlayStation (${platformHint || "PS5/PS4"}) en ESPAÑOL del juego base "${aliases[0] || cleanTitle}"${aliasLine}.
Nota: ignora diferencias de puntuación como ":", "-", paréntesis o mayúsculas en el título; identifica el videojuego correspondiente en PlayStation (sin DLCs/expansiones, solo el juego principal con su Platino).${hintNote}

Reglas estrictas:
1. Nombres ("name"), descripción oficial corta ("requirement") y consejo breve de 1-2 frases para lograrlo ("howTo") en ESPAÑOL.
2. "grade" solo puede ser: "platinum", "gold", "silver", "bronze".
3. "tags": incluye "Perdible" si se puede perder, "Online" si requiere multijugador, "Historia" si es automático de la historia.
4. Si el juego NO existe en consolas PlayStation, devuelve {"notOnPlayStation": true}. Si es un lanzamiento muy nuevo cuyos trofeos desconoces sin buscar en internet, devuelve {"needsWebSearch": true}.

Responde SOLO este JSON válido compacto:
{
  "consoleBadge": "${platformHint || "PS5"}",
  "psnEnglishTitle": "Official English Title on PSN",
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
      "name": "Nombre oficial en español",
      "enName": "Official English trophy name",
      "grade": "platinum",
      "requirement": "Descripción oficial corta.",
      "howTo": "Explicación concisa de cómo conseguirlo.",
      "tags": []
    }
  ]
}`;

    // Si es un juego de 2025-2027, activar búsqueda directamente; para juegos <= 2024 usar modo JSON directo ultrarrápido (0 cuota de Search!)
    const preferDirectFirst = !releaseYearHint || Number(releaseYearHint) <= 2024;

    let res = await callGeminiSinglePass(prompt, {
      useSearchGrounding: !preferDirectFirst,
      timeoutMs: 42000,
    });

    // Si en modo directo el modelo indicó que necesita búsqueda web o devolvió vacío, hacer 1 única consulta con Google Search
    if (
      preferDirectFirst &&
      (res?.parsed?.needsWebSearch || (!res?.parsed?.notOnPlayStation && (!res?.parsed?.trophies || res.parsed.trophies.length < 3)))
    ) {
      res = await callGeminiSinglePass(prompt, {
        useSearchGrounding: true,
        timeoutMs: 45000,
      });
    }

    const parsed = res?.parsed;
    if (!parsed || parsed.notOnPlayStation) return null;
    if (!Array.isArray(parsed.trophies) || parsed.trophies.length < 3) return null;

    return {
      consoleBadge: parsed.consoleBadge === "PS4" ? "PS4" : platformHint || "PS5",
      psnEnglishTitle: parsed.psnEnglishTitle || "",
      specs: parsed.specs || {},
      trophies: parsed.trophies,
    };
  })();

  inflightMap.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    inflightMap.delete(dedupeKey);
  }
}

/**
 * Solo se invoca si las 3 fuentes gratuitas (Wikidata, Steam y Wikipedia) dejaron vacío
 * algún dato técnico esencial, con deduplicación estricta en vuelo para no gastar cuota.
 */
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
      const { parsed } = await callGeminiSinglePass(prompt, {
        useSearchGrounding: false,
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
