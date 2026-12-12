const CUSTOM_PROXY_KEY = "guias_custom_cors_proxy";

export function getCustomProxy() {
  try {
    return localStorage.getItem(CUSTOM_PROXY_KEY) || import.meta.env.VITE_CORS_PROXY || "";
  } catch {
    return import.meta.env.VITE_CORS_PROXY || "";
  }
}

export function setCustomProxy(url) {
  try {
    const clean = (url || "").trim();
    if (clean) localStorage.setItem(CUSTOM_PROXY_KEY, clean);
    else localStorage.removeItem(CUSTOM_PROXY_KEY);
  } catch {
    // ignore
  }
}

function buildTextProxyTargets(targetUrl) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(targetUrl);
  const list = [];

  if (custom) {
    list.push({
      id: "custom",
      url: custom.includes("{url}") ? custom.replace("{url}", enc) : `${custom}${enc}`,
      mode: "raw",
    });
  }

  list.push(
    { id: "corsdev", url: `https://proxy.cors.dev/${targetUrl}`, mode: "raw" },
    { id: "corsfix", url: `https://proxy.corsfix.com/?${targetUrl}`, mode: "raw" },
    { id: "corslol", url: `https://api.cors.lol/?url=${enc}`, mode: "raw" },
    {
      id: "jina-html",
      url: `https://r.jina.ai/${targetUrl}`,
      mode: "raw",
      headers: { "X-Return-Format": "html" },
    },
    { id: "allorigins-json", url: `https://api.allorigins.win/get?url=${enc}`, mode: "allorigins-json" },
    { id: "thingproxy", url: `https://thingproxy.freeboard.io/fetch/${targetUrl}`, mode: "raw" },
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}`, mode: "raw" },
  );

  return list;
}

function buildImageProxyTargets(imageUrl) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(imageUrl);
  const stripped = imageUrl.replace(/^https?:\/\//i, "");
  const list = [];

  if (custom) {
    list.push({
      id: "custom",
      url: custom.includes("{url}") ? custom.replace("{url}", enc) : `${custom}${enc}`,
    });
  }

  list.push(
    { id: "wsrv", url: `https://wsrv.nl/?url=${enc}` },
    { id: "wp-photon", url: `https://i0.wp.com/${stripped}` },
    { id: "corsdev-img", url: `https://proxy.cors.dev/${imageUrl}` },
    { id: "corsfix-img", url: `https://proxy.corsfix.com/?${imageUrl}` },
  );

  return list;
}

let preferredTextProxyId = null;
const proxyCooldownUntil = new Map();

export function resetProxyCooldowns() {
  proxyCooldownUntil.clear();
}

function isCoolingDown(id) {
  return (proxyCooldownUntil.get(id) || 0) > Date.now();
}

function markProxyFailure(id, status = 0) {
  if (id === "custom") return;
  // Solo enfriar fuerte ante bloqueos explícitos (401/403); ante 429/5xx enfriar 12s
  const ms = status === 401 || status === 403 ? 5 * 60 * 1000 : 12 * 1000;
  proxyCooldownUntil.set(id, Date.now() + ms);
  if (preferredTextProxyId === id) preferredTextProxyId = null;
}

function markProxySuccess(id) {
  proxyCooldownUntil.delete(id);
  preferredTextProxyId = id;
}

function fetchWithTimeout(url, options = {}, timeoutMs = 15000, parentSignal = null) {
  const ctrl = new AbortController();
  const onParentAbort = () => {
    ctrl.abort(new DOMException("Cancelado por respuesta previa", "AbortError"));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    ctrl.abort(new DOMException(`Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s)`, "TimeoutError"));
  }, timeoutMs);

  return fetch(url, { ...options, signal: ctrl.signal, credentials: "omit" }).finally(() => {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
  });
}

const CP1252_REVERSE = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
  [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);

// Detecta patrones clásicos de UTF-8 leído erróneamente como Windows-1252 / ISO-8859-1 (ej. estÃ¡, ContinÃºa, â€œSalesâ€)
const MOJIBAKE_RE = /(?:Ã[\x80-\xbf¡-ÿ]|Â[\x80-\xbf¡-ÿ]|â€[\x80-\xbfœ™˜”—–¦¢]|â‚¬)/;

export function repairMojibake(str) {
  if (!str || !MOJIBAKE_RE.test(str)) return str;

  // Intentar reconstruir el buffer de bytes Windows-1252 original y decodificarlo como UTF-8 real
  const bytes = new Uint8Array(str.length);
  let canReverseFull = true;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0xff) {
      bytes[i] = code;
    } else if (CP1252_REVERSE.has(code)) {
      bytes[i] = CP1252_REVERSE.get(code);
    } else {
      canReverseFull = false;
      break;
    }
  }

  if (canReverseFull) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // si hay algún byte aislado no-UTF8, reparar por fragmentos debajo
    }
  }

  // Reparación por secuencias contiguas de bytes CP1252 (>= 2 bytes) para textos mixtos
  return str.replace(/[\x80-\xff\u20ac\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u017d\u2018-\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u017e\u0178]{2,}/g, (chunk) => {
    const b = new Uint8Array(chunk.length);
    for (let i = 0; i < chunk.length; i += 1) {
      const c = chunk.charCodeAt(i);
      b[i] = c <= 0xff ? c : (CP1252_REVERSE.get(c) ?? 0x20);
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(b);
    } catch {
      return chunk;
    }
  });
}

export function decodeHtmlBuffer(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  // 1) Probar SIEMPRE UTF-8 estricto primero: muchos proxies convierten la web a UTF-8 pero dejan <meta charset="iso-8859-1"> en el HTML.
  try {
    const utf8Strict = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return repairMojibake(utf8Strict);
  } catch {
    // 2) Si tiene bytes no válidos en UTF-8, entonces sí es Windows-1252 / ISO-8859-1 nativo
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function isValidTargetHtml(text, targetUrl) {
  if (!text || text.length < 120) return false;
  const lower = text.slice(0, 5000).toLowerCase();

  if (
    lower.includes("free usage is limited to localhost") ||
    lower.includes("api key is required") ||
    lower.includes("domain is not whitelisted") ||
    lower.includes("origin is not allowed") ||
    lower.includes("target_not_allowed") ||
    lower.includes("owner_opted_out") ||
    lower.includes("attention required! | cloudflare") ||
    (lower.includes("<title>just a moment...</title>") && lower.includes("cloudflare")) ||
    lower.includes("rate limit exceeded") ||
    lower.includes("too many requests")
  ) {
    return false;
  }

  if (targetUrl.includes("eliteguias.com")) {
    return (
      lower.includes("eliteguias") ||
      lower.includes('id="guias"') ||
      lower.includes("id='guias'") ||
      lower.includes("gtext") ||
      lower.includes("gmenu") ||
      lower.includes("gtit")
    );
  }

  return true;
}

async function trySingleTextTarget(t, targetUrl, timeoutMs, raceSignal = null) {
  let res;
  try {
    const opts = t.headers ? { headers: t.headers } : {};
    res = await fetchWithTimeout(t.url, opts, timeoutMs, raceSignal);
  } catch (err) {
    // No penalizar al proxy si fue cancelado porque otro ganó la carrera
    if (!raceSignal?.aborted && err?.name !== "AbortError") {
      markProxyFailure(t.id, 0);
    }
    const msg = err?.name === "TimeoutError" ? "tiempo agotado" : err?.message || "red";
    throw new Error(`${t.id}: ${msg}`);
  }

  if (!res.ok) {
    markProxyFailure(t.id, res.status);
    throw new Error(`${t.id}: HTTP ${res.status}`);
  }

  let text = "";
  try {
    if (t.mode === "allorigins-json") {
      const data = await res.json();
      const httpCode = data?.status?.http_code;
      if (httpCode && httpCode >= 400) {
        markProxyFailure(t.id, httpCode);
        throw new Error(`${t.id}: upstream HTTP ${httpCode}`);
      }
      text = typeof data?.contents === "string" ? repairMojibake(data.contents) : "";
    } else {
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) {
        markProxyFailure(t.id, 502);
        throw new Error(`${t.id}: respuesta vacía`);
      }
      text = decodeHtmlBuffer(buf, res.headers.get("content-type") || "");
    }
  } catch (err) {
    if (!raceSignal?.aborted) markProxyFailure(t.id, 502);
    throw new Error(`${t.id}: lectura interrumpida`);
  }

  if (!isValidTargetHtml(text, targetUrl)) {
    markProxyFailure(t.id, 502);
    throw new Error(`${t.id}: contenido bloqueado`);
  }

  markProxySuccess(t.id);
  return { id: t.id, text };
}

// Cola global con límite de concurrencia (máx. 2 descargas HTML simultáneas) para no saturar nunca proxies ni conexiones TCP en lotes de 25+ secciones
const MAX_CONCURRENT_TEXT = 2;
let activeTextCount = 0;
const textQueue = [];

function acquireTextSlot() {
  if (activeTextCount < MAX_CONCURRENT_TEXT) {
    activeTextCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => textQueue.push(resolve));
}

function releaseTextSlot() {
  if (textQueue.length > 0) {
    const next = textQueue.shift();
    // Pausa suave de 80 ms entre descargas masivas consecutivas para evitar ráfagas HTTP 429
    setTimeout(next, 80);
  } else {
    activeTextCount = Math.max(0, activeTextCount - 1);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inFlightTextRequests = new Map();

export async function fetchText(targetUrl, { timeoutMs = 16000 } = {}) {
  if (inFlightTextRequests.has(targetUrl)) {
    return inFlightTextRequests.get(targetUrl);
  }

  const job = (async () => {
    await acquireTextSlot();
    try {
      const rawTargets = buildTextProxyTargets(targetUrl);
      const healthy = rawTargets.filter((t) => !isCoolingDown(t.id));
      const cooled = rawTargets.filter((t) => isCoolingDown(t.id));
      const ordered = [...healthy, ...cooled];

      if (preferredTextProxyId) {
        const idx = ordered.findIndex((t) => t.id === preferredTextProxyId);
        if (idx > 0) {
          const [fav] = ordered.splice(idx, 1);
          ordered.unshift(fav);
        }
      }

      const errors = [];

      // 0) Si hay Worker personalizado, petición directa limpia con holgura completa
      if (ordered[0]?.id === "custom") {
        const customTarget = ordered.shift();
        try {
          const r = await trySingleTextTarget(customTarget, targetUrl, timeoutMs);
          return r.text;
        } catch (err) {
          errors.push(err?.message || "custom falló");
        }
      }

      // 1) Si ya tenemos una pasarela ganadora comprobada, usarla en solitario con timeout amplio (12s, NUNCA 2.2s para que no aborte bajo carga)
      if (preferredTextProxyId && ordered[0]?.id === preferredTextProxyId) {
        const fastTarget = ordered.shift();
        try {
          const r = await trySingleTextTarget(fastTarget, targetUrl, Math.min(timeoutMs, 12000));
          return r.text;
        } catch (err) {
          errors.push(err?.message || `${fastTarget.id} falló`);
        }
      }

      // 2) Ronda escalonada (Happy Eyeballs: lanza el 1º, a los 400ms el 2º, a los 800ms el 3º; el primero que llegue cancela al resto sin ruido)
      const wave1 = ordered.slice(0, 3);
      if (wave1.length > 0) {
        const raceCtrl = new AbortController();
        try {
          const winner = await Promise.any(
            wave1.map(async (t, idx) => {
              if (idx > 0) {
                await sleep(idx * 400);
                if (raceCtrl.signal.aborted) throw new Error("Cancelado");
              }
              return trySingleTextTarget(t, targetUrl, Math.min(timeoutMs, 13000), raceCtrl.signal);
            }),
          );
          raceCtrl.abort(new DOMException("Ganador encontrado", "AbortError"));
          return winner.text;
        } catch (aggErr) {
          raceCtrl.abort(new DOMException("Ronda finalizada", "AbortError"));
          if (aggErr?.errors) errors.push(...aggErr.errors.map((e) => e?.message || String(e)));
        }
      }

      // 3) Ronda de respaldo secuencial con pausa breve entre pasarelas alternativas
      const wave2 = ordered.slice(3);
      for (const backup of wave2) {
        try {
          const r = await trySingleTextTarget(backup, targetUrl, Math.min(timeoutMs, 14000));
          return r.text;
        } catch (err) {
          errors.push(err?.message || String(err));
          await sleep(200);
        }
      }

      // 4) Última oportunidad tras enfriamiento de 900 ms limpiando penalizaciones temporales
      await sleep(900);
      resetProxyCooldowns();
      for (const retryTarget of rawTargets.slice(0, 2)) {
        try {
          const r = await trySingleTextTarget(retryTarget, targetUrl, timeoutMs);
          return r.text;
        } catch (err) {
          errors.push(err?.message || String(err));
        }
      }

      const cleanErrors = errors.filter((e) => !e.includes("Cancelado")).slice(0, 2).join(" · ") || "red saturada";
      throw new Error(`No se pudo descargar tras varios reintentos (${cleanErrors}).`);
    } finally {
      releaseTextSlot();
    }
  })().finally(() => {
    inFlightTextRequests.delete(targetUrl);
  });

  inFlightTextRequests.set(targetUrl, job);
  return job;
}

// Concurrencia controlada también para imágenes en lotes grandes (máx. 6 imágenes simultáneas en todo el navegador)
const MAX_CONCURRENT_IMAGES = 6;
let activeImgCount = 0;
const imgQueue = [];

function acquireImgSlot() {
  if (activeImgCount < MAX_CONCURRENT_IMAGES) {
    activeImgCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => imgQueue.push(resolve));
}

function releaseImgSlot() {
  if (imgQueue.length > 0) {
    const next = imgQueue.shift();
    next();
  } else {
    activeImgCount = Math.max(0, activeImgCount - 1);
  }
}

const imageSessionCache = new Map();

export async function fetchImageForPdf(imageUrl) {
  if (imageSessionCache.has(imageUrl)) {
    return imageSessionCache.get(imageUrl);
  }

  await acquireImgSlot();
  try {
    if (imageSessionCache.has(imageUrl)) {
      return imageSessionCache.get(imageUrl);
    }

    const targets = buildImageProxyTargets(imageUrl);
    let bytes = null;
    let lastErr = null;

    // Intentar primero wsrv.nl (CDN de imágenes dedicada, no compite con los proxies HTML)
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i];
      try {
        const r = await fetchWithTimeout(t.url, {}, i < 2 ? 8000 : 11000);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const b = await r.arrayBuffer();
        if (!b || b.byteLength < 64) throw new Error("Imagen vacía");
        bytes = new Uint8Array(b);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!bytes) {
      throw lastErr || new Error(`No se pudo descargar imagen: ${imageUrl}`);
    }

    const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;

    const bmp = await createImageBitmap(new Blob([bytes]));
    const width = bmp.width;
    const height = bmp.height;

    let result;
    if (isJpg || isPng) {
      bmp.close();
      result = { bytes, format: isJpg ? "jpg" : "png", width, height };
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(bmp, 0, 0);
      bmp.close();

      const pngBlob = await new Promise((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Fallo al convertir imagen"))), "image/png"),
      );
      result = {
        bytes: new Uint8Array(await pngBlob.arrayBuffer()),
        format: "png",
        width,
        height,
      };
    }

    if (imageSessionCache.size > 200) {
      const oldest = imageSessionCache.keys().next().value;
      imageSessionCache.delete(oldest);
    }
    imageSessionCache.set(imageUrl, result);
    return result;
  } finally {
    releaseImgSlot();
  }
}


/**
 * Descarga ligera e independiente para APIs externas (Steam JSON, Metacritic, HowLongToBeat)
 * sin ocupar la cola de secciones PDF de Eliteguías y permitiendo respuestas JSON cortas (< 120 bytes).
 */
export async function fetchExternalResource(targetUrl, { timeoutMs = 11000, allowShort = true, preferJinaReader = false } = {}) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(targetUrl);
  const candidates = [];

  if (custom) {
    candidates.push({
      id: "custom",
      url: custom.includes("{url}") ? custom.replace("{url}", enc) : `${custom}${enc}`,
      mode: "raw",
    });
  }

  if (preferJinaReader) {
    candidates.push(
      {
        id: "jina-text",
        url: `https://r.jina.ai/${targetUrl}`,
        mode: "raw",
        headers: { Accept: "text/plain" },
      },
      {
        id: "jina-html",
        url: `https://r.jina.ai/${targetUrl}`,
        mode: "raw",
        headers: { "X-Return-Format": "html" },
      },
    );
  }

  candidates.push(
    { id: "corsdev", url: `https://proxy.cors.dev/${targetUrl}`, mode: "raw" },
    { id: "corsfix", url: `https://proxy.corsfix.com/?${targetUrl}`, mode: "raw" },
    { id: "allorigins-json", url: `https://api.allorigins.win/get?url=${enc}`, mode: "allorigins-json" },
    { id: "corslol", url: `https://api.cors.lol/?url=${enc}`, mode: "raw" },
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}`, mode: "raw" },
  );

  if (!preferJinaReader) {
    candidates.push({
      id: "jina-text",
      url: `https://r.jina.ai/${targetUrl}`,
      mode: "raw",
      headers: { Accept: "text/plain" },
    });
  }

  const isBadPayload = (txt) => {
    if (!txt || (!allowShort && txt.length < 80)) return true;
    const low = txt.slice(0, 3000).toLowerCase();
    return (
      low.includes("free usage is limited to localhost") ||
      low.includes("api key is required") ||
      low.includes("domain is not whitelisted") ||
      low.includes("origin is not allowed") ||
      low.includes("target_not_allowed") ||
      low.includes("attention required! | cloudflare") ||
      (low.includes("<title>just a moment...</title>") && low.includes("cloudflare")) ||
      low.includes("rate limit exceeded")
    );
  };

  const tryOne = async (c, signal) => {
    const opts = c.headers ? { headers: c.headers } : {};
    const res = await fetchWithTimeout(c.url, opts, timeoutMs, signal);
    if (!res.ok) throw new Error(`${c.id}: HTTP ${res.status}`);
    let txt = "";
    if (c.mode === "allorigins-json") {
      const data = await res.json();
      if (data?.status?.http_code >= 400) throw new Error(`HTTP ${data.status.http_code}`);
      txt = typeof data?.contents === "string" ? repairMojibake(data.contents) : "";
    } else {
      const buf = await res.arrayBuffer();
      txt = decodeHtmlBuffer(buf, res.headers.get("content-type") || "");
    }
    if (isBadPayload(txt)) throw new Error(`${c.id}: bloqueado`);
    return txt;
  };

  // Carrera escalonada de los 3 primeros candidatos
  const wave1 = candidates.slice(0, 3);
  const raceCtrl = new AbortController();
  try {
    const winner = await Promise.any(
      wave1.map(async (c, idx) => {
        if (idx > 0) {
          await sleep(idx * 350);
          if (raceCtrl.signal.aborted) throw new Error("Cancelado");
        }
        return tryOne(c, raceCtrl.signal);
      }),
    );
    raceCtrl.abort(new DOMException("OK", "AbortError"));
    return winner;
  } catch {
    raceCtrl.abort(new DOMException("Fallback", "AbortError"));
  }

  for (const backup of candidates.slice(3)) {
    try {
      return await tryOne(backup, null);
    } catch {
      // probar siguiente
    }
  }

  throw new Error(`No disponible: ${targetUrl}`);
}
