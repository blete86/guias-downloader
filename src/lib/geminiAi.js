/**
 * Integración con Google AI Studio (Gemini API REST v1beta, 100 % localStorage).
 *
 * Alineado con los modelos oficiales activos de Google AI Studio (Diciembre 2026):
 *  - Modelos recomendados en nivel gratuito: gemini-4-hydrogen, gemini-3.8-flash, gemini-3.5-flash-lite, gemini-3.6-flash.
 *  - Sin parámetros heredados obsoletos (`temperature`, `thinkingBudget`, `MINIMAL`) que provocan errores 400 en Gemini 3.8 / Gemini 4.
 *  - `thinkingConfig: { thinkingLevel: "LOW" }` + `maxOutputTokens: 32768` para respuestas mucho más rápidas,
 *    con menos gasto de tokens de razonamiento y sin cortar jamás listas largas (ej. The Witcher 3 con 53 trofeos).
 *  - Descubrimiento real obligatorio contra `GET /v1beta/models` antes de elegir respaldos, filtrando modelos retirados.
 */

const GEMINI_LOCAL_STORAGE_KEY = "guias_gemini_ai_studio_api_key";
const GEMINI_RESOLVED_MODEL_KEY = "guias_gemini_resolved_model_v27";
const GEMINI_MODEL_DISCOVERY_TS_KEY = "guias_gemini_model_discovery_ts_v27";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

// Modelos oficiales reales con capa gratuita en Google AI Studio (Dic 2026)
const VERIFIED_STATIC_MODELS = [
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3-flash",
];

// Modelos retirados o inexistentes que nunca deben seleccionarse
const DEPRECATED_OR_INVALID_RE =
  /^(?:gemini-1\.|gemini-2\.0|gemini-2\.5-flash$|gemini-2\.5-pro|gemini-3-pro|gemini-3\.7-flash|gemini-3\.8-flash-lite$|gemini-4-argon)/i;

let cachedDiscoveredModels = null;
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
    cachedDiscoveredModels = null;
    if (clean) {
      localStorage.setItem(GEMINI_LOCAL_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(GEMINI_LOCAL_STORAGE_KEY);
      localStorage.removeItem(GEMINI_RESOLVED_MODEL_KEY);
      localStorage.removeItem(GEMINI_MODEL_DISCOVERY_TS_KEY);
    }
    // Limpiar claves antiguas de caché de modelo si existían de versiones previas
    localStorage.removeItem("guias_gemini_resolved_model");
    localStorage.removeItem("guias_gemini_model_discovery_ts");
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
    if (!m || DEPRECATED_OR_INVALID_RE.test(m)) return "";
    const ts = Number(localStorage.getItem(GEMINI_MODEL_DISCOVERY_TS_KEY) || 0);
    if (ts > 0 && Date.now() - ts < 7 * 24 * 60 * 60 * 1000) {
      return m;
    }
    return "";
  } catch {
    return "";
  }
}

function setRememberedWorkingModel(modelId) {
  try {
    if (modelId && !DEPRECATED_OR_INVALID_RE.test(modelId)) {
      localStorage.setItem(GEMINI_RESOLVED_MODEL_KEY, modelId);
      localStorage.setItem(GEMINI_MODEL_DISCOVERY_TS_KEY, String(Date.now()));
    }
  } catch {
    // ignore
  }
}

/**
 * Consulta en vivo `GET /v1beta/models` para conocer exactamente los IDs válidos en la cuenta del usuario.
 */
async function discoverLiveGeminiModels(apiKey, force = false) {
  if (!force && cachedDiscoveredModels?.length) return cachedDiscoveredModels;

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
        if (DEPRECATED_OR_INVALID_RE.test(name)) return false;
        if (
          /(?:tts|image|audio|embedding|veo|imagen|aqa|vision|live|native-audio|computer-use|robotics|omni|cyber|deep-research|transcribe)/i.test(
            name,
          )
        ) {
          return false;
        }
        return true;
      })
      .map((m) => String(m.name).replace(/^models\//, ""));

    // Priorizar modelos rápidos y gratuitos en AI Studio: 3.8-flash, 4-hydrogen, 3.5-flash-lite, 3.6-flash
    const priorityRank = (id) => {
      if (id === "gemini-3.8-flash") return 1000;
      if (id === "gemini-4-hydrogen") return 980;
      if (id === "gemini-3.5-flash-lite") return 960;
      if (id === "gemini-3.6-flash") return 940;
      if (id === "gemini-3-flash") return 910;
      let score = 500;
      if (id.includes("hydrogen") || id.includes("flash")) score += 120;
      if (id.includes("flash-lite")) score += 90;
      if (id.includes("carbon") || id.includes("neon") || id.includes("-pro")) score -= 80; // evitar modelos lentos/sin free tier salvo último recurso
      if (id.includes("preview") || id.includes("exp") || id.endsWith("-latest")) score -= 40;
      return score;
    };

    valid.sort((a, b) => priorityRank(b) - priorityRank(a));
    if (valid.length > 0) {
      cachedDiscoveredModels = valid;
    }
    return valid;
  } catch {
    return [];
  }
}

async function buildOrderedModelCandidates(apiKey, forceDiscovery = false) {
  const remembered = forceDiscovery ? "" : getRememberedWorkingModel();
  // Si no hay modelo recordado o se forzó descubrimiento, consultar siempre la lista real de Google AI Studio
  const discovered = remembered && !forceDiscovery ? [] : await discoverLiveGeminiModels(apiKey, forceDiscovery);

  const ordered = [];
  const add = (m) => {
    const clean = String(m || "").replace(/^models\//, "").trim();
    if (clean && !DEPRECATED_OR_INVALID_RE.test(clean) && !ordered.includes(clean)) {
      ordered.push(clean);
    }
  };

  if (remembered) add(remembered);

  if (discovered.length > 0) {
    // Usar EXCLUSIVAMENTE modelos que ListModels confirmó que existen en v1beta
    for (const dm of discovered.slice(0, 4)) add(dm);
  } else {
    for (const sm of VERIFIED_STATIC_MODELS) add(sm);
  }

  return ordered.slice(0, 4);
}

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
        // intentar reparación si se cortó el array trophies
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

function buildGenerationConfigForModel(modelId, useSearchGrounding, maxOutputTokens = 32768) {
  const cfg = {
    maxOutputTokens,
    ...(useSearchGrounding ? {} : { responseMimeType: "application/json" }),
  };

  // Gemini 3.x y Gemini 4 (Hydrogen/Neon/Carbon) soportan thinkingLevel ("LOW" ahorra tokens y acelera JSON; "MINIMAL" da error en 3.8 y 4)
  if (/^gemini-(?:3|4)/.test(modelId)) {
    cfg.thinkingConfig = { thinkingLevel: "LOW" };
  }
  return cfg;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGeminiSinglePass(
  promptText,
  { useSearchGrounding = false, explicitKey = null, timeoutMs = 45000, forceDiscovery = false } = {},
) {
  const apiKey = (explicitKey ?? getGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error("Configura tu API Key de Google AI Studio en Configuración (se guarda solo en local).");
  }

  let candidates = await buildOrderedModelCandidates(apiKey, forceDiscovery);
  let didRefreshDiscoveryOn404 = forceDiscovery;
  let lastErr = null;

  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i];

    // Soportar reintento limpio sin thinkingConfig si algún modelo futuro cambia ese parámetro
    const configVariants = [
      buildGenerationConfigForModel(model, useSearchGrounding, 32768),
      {
        maxOutputTokens: 32768,
        ...(useSearchGrounding ? {} : { responseMimeType: "application/json" }),
      },
    ];

    let moveNextModel = false;

    for (let v = 0; v < configVariants.length; v += 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);

      try {
        const body = {
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          generationConfig: configVariants[v],
          ...(useSearchGrounding ? { tools: [{ google_search: {} }] } : {}),
        };

        const url = `${GEMINI_API_BASE}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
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

          // Si dio 400 por thinkingConfig en un modelo concreto, reintentar sin thinkingConfig (variante v=1)
          if (status === 400 && v === 0 && lowErr.includes("thinking")) {
            lastErr = new Error(errMsg);
            continue;
          }

          // Si dio 404 (modelo no encontrado), consultar en vivo ListModels si aún no se había hecho y pasar al modelo real
          if (status === 404 || lowErr.includes("not found") || lowErr.includes("no longer available")) {
            localStorage.removeItem(GEMINI_RESOLVED_MODEL_KEY);
            if (!didRefreshDiscoveryOn404) {
              didRefreshDiscoveryOn404 = true;
              const live = await discoverLiveGeminiModels(apiKey, true);
              for (const lm of live.slice(0, 3)) {
                if (!candidates.includes(lm)) candidates.push(lm);
              }
            }
            lastErr = new Error(errMsg);
            moveNextModel = true;
            break;
          }

          // Si dio 429 (cuota por minuto de ese modelo concreto, ej. 3.8-flash agotó RPM), probar el siguiente modelo disponible (ej. 4-hydrogen o 3.5-flash-lite tienen cubos separados!) tras breve pausa
          if (status === 429 || status === 503) {
            lastErr = new Error(
              status === 429
                ? "Límite por minuto alcanzado en Google AI Studio. Espera 15-20 segundos y pulsa Reintentar."
                : "Servidor de Google AI Studio saturado temporalmente (503). Pulsa Reintentar en unos segundos.",
            );
            await sleep(1600);
            moveNextModel = true;
            break;
          }

          lastErr = new Error(errMsg);
          moveNextModel = true;
          break;
        }

        const parts = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p?.thought);
        const combinedText = parts.map((p) => p?.text || "").join("\n").trim();
        const parsed = extractOrRepairJson(combinedText);
        if (parsed && typeof parsed === "object") {
          setRememberedWorkingModel(model);
          return { parsed, model, grounded: useSearchGrounding };
        }
        lastErr = new Error("La respuesta de la API no contenía un JSON completo.");
        moveNextModel = true;
        break;
      } catch (err) {
        clearTimeout(timer);
        if (err?.isInvalidKey) throw err;
        lastErr = err;
        moveNextModel = true;
        break;
      }
    }

    if (moveNextModel) continue;
  }

  throw lastErr || new Error("No se pudo obtener respuesta de Google AI Studio.");
}

export async function verifyGeminiApiKey(explicitKey) {
  cachedDiscoveredModels = null;
  const { parsed, model } = await callGeminiSinglePass(
    'Devuelve únicamente este objeto JSON exacto: {"ok": true}',
    { useSearchGrounding: false, explicitKey, timeoutMs: 15000, forceDiscovery: true },
  );
  if (!parsed) throw new Error("Respuesta inesperada al verificar la clave.");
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
    const aliasLine = aliases.length > 1 ? ` (también conocido como: ${aliases.slice(1).join(" / ")})` : "";
    const hintNote =
      existingPartialNames.length > 0
        ? `\nUsa estos nombres oficiales en español ya confirmados: ${existingPartialNames.slice(0, 55).join(", ")}.`
        : "";

    const prompt = `Devuelve el listado COMPLETO de trofeos oficiales de PlayStation (${platformHint || "PS5/PS4"}) en ESPAÑOL del juego base "${aliases[0] || cleanTitle}"${aliasLine}.
Nota: ignora diferencias de puntuación como ":", "-", paréntesis o mayúsculas en el título; identifica el videojuego correspondiente en PlayStation (solo juego base principal con su Platino, sin DLCs).${hintNote}

Reglas estrictas:
1. Nombres ("name"), descripción oficial corta ("requirement") y consejo breve de 1-2 frases para lograrlo ("howTo") en ESPAÑOL.
2. "grade" solo puede ser: "platinum", "gold", "silver", "bronze".
3. "tags": incluye "Perdible" si se puede perder, "Online" si requiere multijugador, "Historia" si es automático de la historia.
4. Si el juego NO existe en consolas PlayStation, devuelve {"notOnPlayStation": true}. Si es un lanzamiento reciente cuyos trofeos desconoces sin buscar en la web, devuelve {"needsWebSearch": true}.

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

    const preferDirectFirst = !releaseYearHint || Number(releaseYearHint) <= 2024;

    let res = await callGeminiSinglePass(prompt, {
      useSearchGrounding: !preferDirectFirst,
      timeoutMs: 45000,
    });

    if (
      preferDirectFirst &&
      (res?.parsed?.needsWebSearch ||
        (!res?.parsed?.notOnPlayStation && (!res?.parsed?.trophies || res.parsed.trophies.length < 3)))
    ) {
      res = await callGeminiSinglePass(prompt, {
        useSearchGrounding: true,
        timeoutMs: 48000,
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
        timeoutMs: 18000,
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
