import { recordApiKeyMutationTimestamp } from "./appLogger";
/**
 * Integración con SteamGridDB API v2 + optimizador CORS/CORP para miniaturas e imágenes de cdn2.steamgriddb.com.
 * IMPORTANTE: La API Key NUNCA se guarda en el código fuente; vive únicamente en localStorage del navegador.
 */
import { fetchExternalResource, getCustomProxy } from "./http";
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
  recordApiKeyMutationTimestamp("sgdb");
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

/**
 * Envuelve URLs de cdn2.steamgriddb.com a través de wsrv.nl (CDN de imágenes global con cabeceras CORS/CORP abiertas)
 * para evitar que el navegador bloquee las miniaturas o portadas por Cross-Origin-Resource-Policy / hotlink.
 */
export function wrapSgdbImageUrl(rawUrl, { width = 0 } = {}) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  if (rawUrl.includes("wsrv.nl/?url=")) return rawUrl;
  if (!rawUrl.includes("steamgriddb.com")) return rawUrl;

  const enc = encodeURIComponent(rawUrl);
  return width > 0
    ? `https://wsrv.nl/?url=${enc}&w=${width}&output=webp&q=88`
    : `https://wsrv.nl/?url=${enc}&q=95`;
}

/**
 * Devuelve la cadena de URLs alternativas para una imagen de portada/miniatura (wsrv.nl -> directa -> Photon CDN)
 * para que un componente <img> cambie automáticamente en onError si alguna CDN falla.
 */
export function getCoverImageFallbacks(rawUrl, { width = 0 } = {}) {
  if (!rawUrl || typeof rawUrl !== "string") return [];
  if (rawUrl.startsWith("data:image/") || rawUrl.startsWith("blob:")) return [rawUrl];
  // Si ya venía envuelta en wsrv.nl, extraer también la URL original subyacente para tener todos los respaldos
  let original = rawUrl;
  try {
    if (rawUrl.includes("wsrv.nl/")) {
      const u = new URL(rawUrl);
      const inner = u.searchParams.get("url");
      if (inner) original = inner;
    }
  } catch {
    original = rawUrl;
  }

  const stripped = original.replace(/^https?:\/\//i, "");
  const wsrv = width > 0
    ? `https://wsrv.nl/?url=${encodeURIComponent(original)}&w=${width}&output=webp&q=88`
    : `https://wsrv.nl/?url=${encodeURIComponent(original)}&q=95`;
  const photon = width > 0
    ? `https://i0.wp.com/${stripped}?w=${width}`
    : `https://i0.wp.com/${stripped}`;

  if (original.includes("steamgriddb.com")) {
    return Array.from(new Set([wsrv, photon, original]));
  }
  return Array.from(new Set([original, wsrv, photon]));
}

function buildCustomWorkerUrl(customBase, apiUrl, bearerKey = null) {
  const enc = encodeURIComponent(apiUrl);
  let url;
  if (customBase.includes("{url}")) {
    url = customBase.replace("{url}", enc);
  } else if (customBase.includes("?url=") || customBase.endsWith("url=")) {
    url = `${customBase}${enc}`;
  } else {
    const sep = customBase.includes("?") ? "&" : "?";
    url = `${customBase.replace(/\/$/, "")}${sep}url=${enc}`;
  }

  if (bearerKey) {
    const sep = url.includes("?") ? "&" : "?";
    url = `${url}${sep}_bearer=${encodeURIComponent(bearerKey)}`;
  }
  return url;
}

function buildSgdbRelayCandidates(apiUrl, apiKey) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(apiUrl);
  const candidates = [];

  if (custom) {
    // 1) Modo sin preflight OPTIONS (_bearer en query string del Worker propio: 0 bloqueos CORS en cualquier navegador)
    candidates.push({
      id: "custom-nopreflight",
      url: buildCustomWorkerUrl(custom, apiUrl, apiKey),
      headers: {},
    });
    // 2) Modo con cabecera Authorization estándar (para Workers actualizados con Access-Control-Allow-Headers explícito)
    candidates.push({
      id: "custom-header",
      url: buildCustomWorkerUrl(custom, apiUrl, null),
      headers: { Authorization: `Bearer ${apiKey}` },
    });
  }

  // 3) Corsfix usando x-corsfix-headers (a diferencia de 'Authorization', una cabecera 'x-*' SÍ es aceptada por Access-Control-Allow-Headers: *)
  candidates.push({
    id: "corsfix-xheader",
    url: `https://proxy.corsfix.com/?${apiUrl}`,
    headers: {
      "x-corsfix-headers": JSON.stringify({
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      }),
    },
  });

  // 4) Relays públicos que reflejan Access-Control-Request-Headers en el preflight OPTIONS
  candidates.push(
    {
      id: "corslol",
      url: `https://api.cors.lol/?url=${enc}`,
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    {
      id: "corsproxy-org",
      url: `https://corsproxy.org/?${enc}`,
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    {
      id: "corseu",
      url: `https://cors.eu.org/${apiUrl}`,
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    {
      id: "thingproxy",
      url: `https://thingproxy.freeboard.io/fetch/${apiUrl}`,
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    {
      id: "corsdev",
      url: `https://proxy.cors.dev/${apiUrl}`,
      headers: { Authorization: `Bearer ${apiKey}` },
    },
  );

  return candidates;
}

let preferredSgdbRelayId = null;

async function trySingleSgdbCandidate(cand, timeoutMs = 8500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const fetchOpts = {
      method: "GET",
      signal: ctrl.signal,
      credentials: "omit",
    };
    if (cand.headers && Object.keys(cand.headers).length > 0) {
      fetchOpts.headers = cand.headers;
    }

    const res = await fetch(cand.url, fetchOpts);
    clearTimeout(timer);

    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    // Distinguir clave rechazada por SteamGridDB vs cabecera eliminada por un proxy intermedio
    if (parsed && typeof parsed === "object" && "success" in parsed) {
      if (parsed.success) {
        return parsed.data;
      }
      const errStr = Array.isArray(parsed.errors) ? parsed.errors.join(" ") : "";
      const lowErr = errStr.toLowerCase();
      // Si el proxy eliminó la cabecera Authorization (o es un Worker antiguo que ignoró _bearer), probar el siguiente candidato!
      if (
        lowErr.includes("no authorization") ||
        lowErr.includes("missing") ||
        lowErr.includes("token not provided") ||
        lowErr.includes("bearer")
      ) {
        throw new Error(`${cand.id}: proxy no reenvió credenciales`);
      }
      if (res.status === 401 || res.status === 403 || lowErr.includes("invalid") || lowErr.includes("unauthorized")) {
        const invalidErr = new Error("La API Key de SteamGridDB no es válida. Revísala en SteamGridDB Preferences → API.");
        invalidErr.isInvalidKey = true;
        throw invalidErr;
      }
      throw new Error(errStr || `${cand.id}: error en respuesta de SteamGridDB`);
    }

    if (!res.ok) {
      throw new Error(`${cand.id}: HTTP ${res.status}`);
    }

    throw new Error(`${cand.id}: respuesta no JSON`);
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function fetchSgdbJson(path, explicitKey = null) {
  const apiKey = (explicitKey ?? getSteamGridDbApiKey()).trim();
  if (!apiKey) {
    throw new Error("Introduce primero tu API Key de SteamGridDB (se guarda solo en local).");
  }

  const apiUrl = `${SGDB_BASE}${path.startsWith("/") ? path : `/${path}`}`;
  const candidates = buildSgdbRelayCandidates(apiUrl, apiKey);

  // Si ya encontramos qué pasarela funciona mejor en la red del usuario, probarla primero
  if (preferredSgdbRelayId) {
    const idx = candidates.findIndex((c) => c.id === preferredSgdbRelayId);
    if (idx > 0) {
      const [fav] = candidates.splice(idx, 1);
      candidates.unshift(fav);
    }
  }

  const errors = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    try {
      const data = await trySingleSgdbCandidate(cand, i < 2 ? 7500 : 8500);
      preferredSgdbRelayId = cand.id;
      return data;
    } catch (err) {
      if (err?.isInvalidKey) throw err;
      if (preferredSgdbRelayId === cand.id) preferredSgdbRelayId = null;
      errors.push(err?.message || `${cand.id} falló`);
    }
  }

  const hasCustom = !!getCustomProxy();
  const hint = hasCustom
    ? "Actualiza el código de tu Worker pulsando «Copiar Worker actualizado» aquí abajo para habilitar SteamGridDB sin restricciones."
    : "Tu navegador o red está bloqueando cabeceras de autenticación en proxies públicos; puedes activar un Worker gratuito con «Copiar Worker» o elegir entre las portadas oficiales de abajo.";

  throw new Error(`No se pudo conectar con la API de SteamGridDB. ${hint}`);
}

export async function searchSteamGridDbGames(query, explicitKey = null) {
  const clean = (query || "").replace(/\bHD\s+2D\b/gi, "HD-2D").trim();
  if (!clean) return [];

  const rawList = await fetchSgdbJson(`/search/autocomplete/${encodeURIComponent(clean)}`, explicitKey);
  if (!Array.isArray(rawList)) return [];

  return rawList.map((item) => {
    let releaseYear = null;
    if (typeof item.release_date === "number" && item.release_date > 0) {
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
    .map((g) => {
      const rawFull = g.url;
      const rawThumb = g.thumb || g.url;
      return {
        id: g.id,
        rawUrl: rawFull,
        rawThumb,
        // Guardamos la URL servida por wsrv.nl para máxima compatibilidad CORP/CORS y nitidez, conservando rawUrl para fallbacks
        url: wrapSgdbImageUrl(rawFull),
        thumb: wrapSgdbImageUrl(rawThumb, { width: 320 }),
        width: g.width || 600,
        height: g.height || 900,
        style: g.style || "alternate",
        score: g.score || 0,
        author: g.author?.name || null,
      };
    });
}

export async function getSteamGridDbCoversForGame(sgdbGameId, explicitKey = null) {
  if (!sgdbGameId) return [];

  const primary = await fetchSgdbJson(
    `/grids/game/${sgdbGameId}?dimensions=600x900,342x482,660x930&types=static&nsfw=false&humor=false`,
    explicitKey,
  ).catch(() => []);

  const formattedPrimary = formatGridItems(primary);
  if (formattedPrimary.length > 0) return formattedPrimary;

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
 * Búsqueda de portadas oficiales 600×900 sin necesidad de API Key (Steam Store CDN + Wikipedia)
 * para mostrar alternativas seleccionables instantáneas incluso sin clave o si falla la red.
 */
export async function searchOfficialStoreCovers(query) {
  const clean = (query || "").replace(/\bHD\s+2D\b/gi, "HD-2D").trim();
  if (!clean) return [];

  const results = [];
  const seenUrls = new Set();

  const steamTask = (async () => {
    try {
      const searchUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
        clean,
      )}&l=spanish&cc=ES`;
      const raw = await fetchExternalResource(searchUrl, { timeoutMs: 7000, allowShort: true });
      const data = JSON.parse(raw);
      for (const it of (data?.items || []).slice(0, 8)) {
        if (!it?.id) continue;
        const appId = String(it.id);
        const full2x = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900_2x.jpg`;
        const thumb1x = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_600x900.jpg`;
        if (seenUrls.has(full2x)) continue;
        seenUrls.add(full2x);
        results.push({
          id: `steam-${appId}`,
          url: full2x,
          rawUrl: full2x,
          thumb: thumb1x,
          rawThumb: thumb1x,
          width: 600,
          height: 900,
          style: "Steam Oficial",
          author: it.name,
        });
      }
    } catch {
      // opcional
    }
  })();

  const wikiTask = (async () => {
    try {
      const searchApi = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        `${clean} video game`,
      )}&srlimit=3&format=json&origin=*`;
      const res = await fetch(searchApi, { signal: AbortSignal.timeout(4500) });
      if (!res.ok) return;
      const data = await res.json();
      for (const h of data?.query?.search || []) {
        if (!h?.title) continue;
        const sumRes = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(h.title.replace(/ /g, "_"))}`,
          { signal: AbortSignal.timeout(4500) },
        );
        if (!sumRes.ok) continue;
        const sumData = await sumRes.json();
        const orig = sumData?.originalimage?.source;
        const thumb = sumData?.thumbnail?.source;
        const best = thumb ? thumb.replace(/\/\d+px-/, "/600px-") : orig;
        if (!best || /\.svg$/i.test(best) || seenUrls.has(best)) continue;
        seenUrls.add(best);
        results.push({
          id: `wiki-${h.pageid || h.title}`,
          url: best,
          rawUrl: best,
          thumb: best,
          rawThumb: best,
          width: sumData?.originalimage?.width || 600,
          height: sumData?.originalimage?.height || 800,
          style: "Box Art",
          author: sumData?.title || h.title,
        });
      }
    } catch {
      // opcional
    }
  })();

  await Promise.allSettled([steamTask, wikiTask]);
  return results;
}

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
