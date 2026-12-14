/**
 * Integración con SteamGridDB API v2.
 * IMPORTANTE: La API Key NUNCA se almacena en el código ni en variables de compilación;
 * vive exclusivamente en el almacenamiento local del navegador del usuario (localStorage).
 */
import { getCustomProxy } from "./http";
import { extractNumeralTokens, normalize, tokenizeGameTitle } from "./utils";

const SGDB_LOCAL_STORAGE_KEY = "guias_steamgriddb_api_key";
const SGDB_BASE = "https://www.steamgriddb.com/api/v2";

export function getSteamGridDbApiKey() {
  try {
    return (localStorage.getItem(SGDB_LOCAL_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setSteamGridDbApiKey(key) {
  try {
    const clean = (key || "").trim();
    if (clean) localStorage.setItem(SGDB_LOCAL_STORAGE_KEY, clean);
    else localStorage.removeItem(SGDB_LOCAL_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function hasSteamGridDbApiKey() {
  return getSteamGridDbApiKey().length > 8;
}

function buildSgdbTargets(apiUrl) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(apiUrl);
  const targets = [];

  if (custom) {
    targets.push(custom.includes("{url}") ? custom.replace("{url}", enc) : `${custom}${enc}`);
  }

  // Pasarelas CORS que reenvían la cabecera Authorization: Bearer en peticiones GET
  targets.push(
    `https://proxy.cors.dev/${apiUrl}`,
    `https://proxy.corsfix.com/?${apiUrl}`,
    apiUrl,
  );

  return targets;
}

async function fetchSgdbJson(path, explicitKey = null) {
  const apiKey = (explicitKey ?? getSteamGridDbApiKey()).trim();
  if (!apiKey) {
    throw new Error("Configura primero tu API Key de SteamGridDB (se guarda solo en local).");
  }

  const apiUrl = `${SGDB_BASE}${path.startsWith("/") ? path : `/${path}`}`;
  const targets = buildSgdbTargets(apiUrl);
  let lastError = null;

  for (const url of targets) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        signal: ctrl.signal,
        credentials: "omit",
      });
      clearTimeout(timer);

      if (res.status === 401 || res.status === 403) {
        // Si es un 401 devuelto por SteamGridDB (JSON con success: false), parar e informar de clave inválida
        const txt = await res.text().catch(() => "");
        if (txt.includes('"success":false') || txt.toLowerCase().includes("unauthorized") || txt.toLowerCase().includes("invalid")) {
          throw new Error("INVALID_SGDB_KEY");
        }
        throw new Error(`HTTP ${res.status}`);
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      if (data && typeof data === "object" && "success" in data) {
        if (!data.success) {
          const errMsg = Array.isArray(data.errors) ? data.errors.join(", ") : "respuesta sin éxito";
          throw new Error(errMsg);
        }
        return data.data;
      }
    } catch (err) {
      clearTimeout(timer);
      if (err?.message === "INVALID_SGDB_KEY") {
        throw new Error("La API Key de SteamGridDB no es válida o fue rechazada (401).");
      }
      lastError = err;
    }
  }

  throw new Error(
    `No se pudo conectar con SteamGridDB (${lastError?.message || "red"}). Si tienes un Worker propio en Memoria / DB, asegúrate de usar el código actualizado.`,
  );
}

/**
 * Busca juegos en SteamGridDB por nombre (autocompletado oficial).
 */
export async function searchSteamGridDbGames(query, explicitKey = null) {
  const clean = (query || "").replace(/\bHD\s+2D\b/gi, "HD-2D").trim();
  if (!clean) return [];

  const rawList = await fetchSgdbJson(`/search/autocomplete/${encodeURIComponent(clean)}`, explicitKey);
  if (!Array.isArray(rawList)) return [];

  return rawList.map((item) => {
    let releaseYear = null;
    if (typeof item.release_date === "number" && item.release_date > 0) {
      // SteamGridDB devuelve release_date en segundos Unix
      const ms = item.release_date > 1e11 ? item.release_date : item.release_date * 1000;
      const y = new Date(ms).getUTCFullYear();
      if (y >= 1970 && y <= 2035) releaseYear = y;
    }
    return {
      id: item.id,
      name: item.name || "Juego",
      releaseYear,
      verified: !!item.verified,
      types: item.types || [],
    };
  });
}

function formatGridItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((g) => g && g.url)
    .map((g) => ({
      id: g.id,
      url: g.url,
      thumb: g.thumb || g.url,
      width: g.width || 600,
      height: g.height || 900,
      style: g.style || "alternate",
      score: g.score || 0,
      author: g.author?.name || null,
    }));
}

/**
 * Obtiene todas las portadas verticales (grids 600x900 / boxart) de un juego en SteamGridDB.
 */
export async function getSteamGridDbCoversForGame(sgdbGameId, explicitKey = null) {
  if (!sgdbGameId) return [];

  // 1) Pedir primero portadas verticales estándar (600x900, 342x482, 660x930) estáticas
  const primary = await fetchSgdbJson(
    `/grids/game/${sgdbGameId}?dimensions=600x900,342x482,660x930&types=static&nsfw=false&humor=false`,
    explicitKey,
  ).catch(() => []);

  const formattedPrimary = formatGridItems(primary);
  if (formattedPrimary.length > 0) return formattedPrimary;

  // 2) Fallback: pedir cualquier grid estático del juego (por si solo tiene dimensiones libres) priorizando verticales
  const fallback = await fetchSgdbJson(
    `/grids/game/${sgdbGameId}?types=static&nsfw=false&humor=false`,
    explicitKey,
  ).catch(() => []);

  return formatGridItems(fallback).sort(
    (a, b) => Number(b.height >= b.width) - Number(a.height >= a.width) || b.score - a.score,
  );
}

export async function getSteamGridDbCoversBySteamId(steamAppId, explicitKey = null) {
  if (!steamAppId) return [];
  const list = await fetchSgdbJson(
    `/grids/steam/${steamAppId}?dimensions=600x900,342x482,660x930&types=static&nsfw=false&humor=false`,
    explicitKey,
  ).catch(() => []);
  return formatGridItems(list);
}

/**
 * Resolución automática de la mejor portada en SteamGridDB (solo si el usuario guardó su API Key en local),
 * respetando año de lanzamiento y edición (Remake / Reimagined / HD-2D) para no confundir con clásicos antiguos.
 */
export async function autoResolveCoverViaSteamGridDb(rawTitle, targetYear = null, steamAppId = null) {
  if (!hasSteamGridDbApiKey()) return null;

  try {
    if (steamAppId) {
      const bySteam = await getSteamGridDbCoversBySteamId(steamAppId);
      if (bySteam.length > 0) return bySteam[0].url;
    }

    const candidates = await searchSteamGridDbGames(rawTitle);
    if (!candidates.length) return null;

    const targetNums = extractNumeralTokens(rawTitle);
    const targetToks = tokenizeGameTitle(rawTitle, { dropConnectors: true });

    let bestGame = null;
    let bestScore = -Infinity;

    for (const c of candidates) {
      const candNums = extractNumeralTokens(c.name);
      if (targetNums.length !== candNums.length || !targetNums.every((n) => candNums.includes(n))) {
        continue;
      }
      if (targetYear && c.releaseYear && Math.abs(c.releaseYear - targetYear) >= 3) {
        continue;
      }

      const candToks = tokenizeGameTitle(c.name, { dropConnectors: true });
      const overlap = targetToks.filter((t) => candToks.includes(t)).length;
      let sc = (overlap / Math.max(1, targetToks.length)) * 60;
      if (normalize(c.name) === normalize(rawTitle)) sc += 50;
      if (targetYear && c.releaseYear && Math.abs(c.releaseYear - targetYear) <= 1) sc += 45;
      if (c.verified) sc += 10;

      if (sc > bestScore) {
        bestScore = sc;
        bestGame = c;
      }
    }

    if (!bestGame || bestScore < 35) return null;
    const covers = await getSteamGridDbCoversForGame(bestGame.id);
    return covers.length > 0 ? covers[0].url : null;
  } catch {
    return null;
  }
}
