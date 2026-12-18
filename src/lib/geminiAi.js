/**
 * Integración con Google AI Studio (Gemini API REST directa con CORS nativo, sin SDK pesado).
 * PRIVACIDAD ESTRICTA: La API Key vive únicamente en localStorage del navegador del usuario
 * (y opcionalmente dentro de su paquete cifrado AES-256-GCM Zero-Knowledge al sincronizar PC ↔ Móvil).
 * JAMÁS se incluye ninguna clave en el código fuente ni en variables de compilación de GitHub.
 *
 * Futuro-prueba (Auto-descubrimiento de modelos):
 *  - Prioriza los modelos actuales de Google AI Studio (gemini-3.8-flash, gemini-3.6-flash, gemini-3-flash)
 *  - Además consulta dinámicamente GET /v1beta/models con la clave del usuario si algún ID cambia o se retira,
 *    eligiendo automáticamente el modelo Flash/Pro activo con soporte de generateContent.
 */

const GEMINI_LOCAL_STORAGE_KEY = "guias_gemini_ai_studio_api_key";
const GEMINI_RESOLVED_MODEL_KEY = "guias_gemini_resolved_model";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const STATIC_MODEL_CANDIDATES = [
  "gemini-3.8-flash",
  "gemini-3.8-flash-lite",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3-flash",
  "gemini-3-flash-preview",
];

let cachedDynamicModels = null;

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
    return (localStorage.getItem(GEMINI_RESOLVED_MODEL_KEY) || "").trim();
  } catch {
    return "";
  }
}

function setRememberedWorkingModel(modelId) {
  try {
    if (modelId) localStorage.setItem(GEMINI_RESOLVED_MODEL_KEY, modelId);
  } catch {
    // ignore
  }
}

/**
 * Descubre en vivo qué modelos de texto con `generateContent` tiene habilitados esta API Key en Google AI Studio,
 * priorizando la familia Flash más reciente (ej. gemini-4.x-flash / gemini-3.8-flash) y descartando modelos TTS/imagen/audio/embedding.
 */
async function discoverAvailableGeminiTextModels(apiKey) {
  if (cachedDynamicModels?.length) return cachedDynamicModels;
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
        // Excluir modelos especializados solo en imagen, TTS, audio, vídeo, visión antigua o embeddings
        if (/(?:tts|image|audio|embedding|veo|imagen|aqa|vision|live|native-audio|computer-use|robotics)/i.test(name)) {
          return false;
        }
        // Excluir generaciones ya retiradas (1.0, 1.5, 2.0, 2.5)
        if (/^gemini-(?:1\.|2\.0|2\.5)/.test(name)) return false;
        return true;
      })
      .map((m) => String(m.name).replace(/^models\//, ""));

    // Ordenar priorizando modelos "flash" estables y versiones numéricas más altas (ej. 3.8 > 3.7 > 3.6 > 3)
    const scoreModel = (id) => {
      let score = 0;
      const verMatch = id.match(/^gemini-(\d+(?:\.\d+)?)/);
      if (verMatch) score += parseFloat(verMatch[1]) * 100;
      if (id.includes("-flash") && !id.includes("-lite")) score += 45;
      else if (id.includes("-flash-lite")) score += 30;
      else if (id.includes("-pro")) score += 15;
      if (!id.includes("preview") && !id.includes("exp")) score += 12;
      if (id.endsWith("-latest")) score -= 25; // evitar alias flotantes antiguos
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

async function buildOrderedModelCandidates(apiKey) {
  const remembered = getRememberedWorkingModel();
  const discovered = await discoverAvailableGeminiTextModels(apiKey);
  const merged = [];
  const add = (m) => {
    const clean = String(m || "").replace(/^models\//, "").trim();
    if (clean && !merged.includes(clean)) merged.push(clean);
  };

  if (remembered && (!discovered.length || discovered.includes(remembered))) {
    add(remembered);
  }
  for (const dm of discovered.slice(0, 6)) add(dm);
  for (const sm of STATIC_MODEL_CANDIDATES) add(sm);
  return merged;
}

function extractBalancedJson(rawText = "") {
  const txt = String(rawText || "").trim();
  if (!txt) return null;

  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;

  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf("{");
    const last = candidate.lastIndexOf("}");
    if (first !== -1 && last > first) {
      try {
        return JSON.parse(candidate.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callGeminiGenerateContent(
  promptText,
  { useSearchGrounding = true, explicitKey = null, timeoutMs = 30000 } = {},
) {
  const apiKey = (explicitKey ?? getGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error("Configura tu API Key de Google AI Studio en Configuración (se guarda solo en local).");
  }

  const candidates = await buildOrderedModelCandidates(apiKey);
  let lastErr = null;

  for (const model of candidates) {
    const modesToTry = useSearchGrounding ? [true, false] : [false];

    for (const withSearch of modesToTry) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const body = {
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          generationConfig: {
            temperature: 0.15,
            ...(withSearch ? {} : { responseMimeType: "application/json" }),
          },
          ...(withSearch ? { tools: [{ google_search: {} }] } : {}),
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

          // Si Google indica explícitamente el nuevo modelo recomendado en el mensaje ("Please update your code to use models/gemini-..."), añadirlo en caliente a la cola!
          const suggestedMatch = errMsg.match(/models\/(gemini-[a-z0-9.-]+)/i);
          if (suggestedMatch && suggestedMatch[1]) {
            const suggestedId = suggestedMatch[1].trim();
            if (!candidates.includes(suggestedId)) {
              candidates.push(suggestedId);
            }
          }

          lastErr = new Error(errMsg);
          // Si el modelo entero devolvió 404 (no existe / retirado), pasar directamente al siguiente modelo sin repetir sin search
          if (status === 404 || lowErr.includes("no longer available") || lowErr.includes("not found")) {
            break;
          }
          continue;
        }

        // Ignorar bloques internos de razonamiento (`thought: true`) en modelos Gemini 3.x
        const parts = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p?.thought);
        const combinedText = parts.map((p) => p?.text || "").join("\n").trim();
        const parsed = extractBalancedJson(combinedText);
        if (parsed && typeof parsed === "object") {
          setRememberedWorkingModel(model);
          return { parsed, model, grounded: withSearch };
        }
        lastErr = new Error("La respuesta de IA no devolvió un JSON válido.");
      } catch (err) {
        clearTimeout(timer);
        if (err?.isInvalidKey) throw err;
        lastErr = err;
      }
    }
  }

  throw lastErr || new Error("No se pudo obtener respuesta de Google AI Studio.");
}

export async function verifyGeminiApiKey(explicitKey) {
  cachedDynamicModels = null;
  const { parsed, model } = await callGeminiGenerateContent(
    'Devuelve únicamente este JSON exacto: {"ok": true, "engine": "gemini"}',
    { useSearchGrounding: false, explicitKey, timeoutMs: 14000 },
  );
  if (!parsed?.ok) throw new Error("Respuesta inesperada al verificar la clave.");
  return model;
}

export async function fetchTrophiesViaGeminiAi(gameTitle, platformHint = "PS5", existingPartialNames = []) {
  if (!hasGeminiApiKey()) return null;

  const cleanTitle = (gameTitle || "").trim();
  if (!cleanTitle) return null;

  const hintNote =
    existingPartialNames.length > 0
      ? `\nNombres de trofeos ya detectados en la guía para alinear títulos en español: ${existingPartialNames.slice(0, 60).join(", ")}.`
      : "";

  const prompt = `Actúa como una base de datos experta de trofeos de PlayStation (${platformHint || "PS5/PS4"}) en ESPAÑOL.
Busca y devuelve la lista COMPLETA de trofeos del juego base de "${cleanTitle}" (${platformHint || "PS5 o PS4"}), incluyendo el trofeo de Platino (si el juego tiene Platino) y todos los trofeos de Oro, Plata y Bronce del juego principal.${hintNote}

Reglas obligatorias:
1. Todos los nombres de trofeos, requisitos oficiales y explicaciones de cómo conseguirlos DEBEN estar en ESPAÑOL.
2. En "specs" rellena TODOS los datos del Platino (horas estimadas ej. "45-60h", dificultad ej. "4/10", mínimo de partidas ej. "1", cantidad numérica de trofeos online ej. "0", cantidad numérica de trofeos perdibles ej. "2", si influye la dificultad "SI" o "NO", si los trucos afectan "SI" o "NO", si requiere PS Plus "SI" o "NO").
3. En cada trofeo, "grade" debe ser exactamente uno de: "platinum", "gold", "silver", "bronze".
4. En "tags" incluye "Perdible" si el trofeo se puede perder en la partida, "Online" si requiere multijugador/conexión, o "Historia" si es automático de la historia.
5. En "requirement" pon la descripción oficial corta del trofeo en español, y en "howTo" pon una explicación práctica y clara en español (1 a 3 frases) de cómo lograrlo o qué tener en cuenta.
6. Si el juego realmente NO existe en consolas PlayStation (ej. exclusivo puro de Nintendo Switch o solo PC sin versión PS4/PS5), devuelve {"notOnPlayStation": true}.

Devuelve ÚNICAMENTE un objeto JSON válido con esta estructura exacta, sin texto adicional fuera del JSON:
{
  "consoleBadge": "PS5",
  "specs": {
    "hours": "40h",
    "difficulty": "4/10",
    "minPlaythroughs": "1",
    "onlineTrophies": "0",
    "missableTrophies": "0",
    "difficultyAffects": "NO",
    "cheatsAffect": "NO",
    "requiresPsPlus": "NO"
  },
  "trophies": [
    {
      "name": "Nombre oficial en español",
      "grade": "platinum",
      "requirement": "Consigue todos los demás trofeos.",
      "howTo": "Se desbloquea automáticamente al obtener el resto de trofeos del juego base.",
      "tags": []
    }
  ]
}`;

  const { parsed, grounded } = await callGeminiGenerateContent(prompt, {
    useSearchGrounding: true,
    timeoutMs: 35000,
  });

  if (!parsed || parsed.notOnPlayStation) return null;
  if (!Array.isArray(parsed.trophies) || parsed.trophies.length < 3) return null;

  return {
    consoleBadge: parsed.consoleBadge === "PS4" ? "PS4" : platformHint || "PS5",
    specs: parsed.specs || {},
    trophies: parsed.trophies,
    grounded,
  };
}

export async function fetchMissingMetadataViaGeminiAi(gameTitle) {
  if (!hasGeminiApiKey() || !gameTitle) return null;

  const prompt = `Busca la ficha técnica real y verificada del videojuego "${gameTitle}".
Devuelve ÚNICAMENTE un JSON válido con estos campos en español (si el juego aún no ha salido y no tiene fecha oficial confirmada, deja "release" en null):
{
  "englishTitle": "Título oficial internacional",
  "platform": "PS5, Xbox Series X/S, PC",
  "developer": "Estudio desarrollador",
  "publisher": "Editora / Distribuidora",
  "release": "Fecha de lanzamiento en español (ej. 27 Agosto 2019) o null si no tiene fecha",
  "youtubeGameplayQuery": "término óptimo para buscar un vídeo gameplay puro sin tráiler de este juego"
}`;

  try {
    const { parsed } = await callGeminiGenerateContent(prompt, {
      useSearchGrounding: true,
      timeoutMs: 18000,
    });
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
