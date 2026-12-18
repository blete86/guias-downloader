/**
 * Integración con Google AI Studio (Gemini API REST directa con CORS nativo, sin SDK pesado).
 * PRIVACIDAD ESTRICTA: La API Key vive únicamente en localStorage del navegador del usuario
 * (y opcionalmente dentro de su paquete cifrado AES-256-GCM Zero-Knowledge al sincronizar PC ↔ Móvil).
 * JAMÁS se incluye ninguna clave en el código fuente ni en variables de compilación de GitHub.
 */

const GEMINI_LOCAL_STORAGE_KEY = "guias_gemini_ai_studio_api_key";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const MODEL_CANDIDATES = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
];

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
    if (clean) localStorage.setItem(GEMINI_LOCAL_STORAGE_KEY, clean);
    else localStorage.removeItem(GEMINI_LOCAL_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function hasGeminiApiKey() {
  return getGeminiApiKey().length >= 20;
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

async function callGeminiGenerateContent(promptText, { useSearchGrounding = true, explicitKey = null, timeoutMs = 28000 } = {}) {
  const apiKey = (explicitKey ?? getGeminiApiKey()).trim();
  if (!apiKey) {
    throw new Error("Configura tu API Key de Google AI Studio en Configuración (se guarda solo en local).");
  }

  let lastErr = null;

  for (const model of MODEL_CANDIDATES) {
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
          const status = res.status;
          if (
            status === 401 ||
            errMsg.toLowerCase().includes("api key not valid") ||
            errMsg.toLowerCase().includes("api_key_invalid")
          ) {
            const invalid = new Error("La API Key de Google AI Studio no es válida. Revísala en Configuración.");
            invalid.isInvalidKey = true;
            throw invalid;
          }
          lastErr = new Error(errMsg);
          continue;
        }

        const parts = data?.candidates?.[0]?.content?.parts || [];
        const combinedText = parts.map((p) => p?.text || "").join("\n").trim();
        const parsed = extractBalancedJson(combinedText);
        if (parsed && typeof parsed === "object") {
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
  const { parsed, model } = await callGeminiGenerateContent(
    'Devuelve únicamente este JSON exacto: {"ok": true, "engine": "gemini"}',
    { useSearchGrounding: false, explicitKey, timeoutMs: 12000 },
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
    timeoutMs: 32000,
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
