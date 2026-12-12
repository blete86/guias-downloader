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

  // Proxies públicos activos sin API key compatible con GitHub Pages (*.github.io)
  list.push(
    { id: "codetabs", url: `https://api.codetabs.com/v1/proxy?quest=${enc}`, mode: "raw" },
    { id: "killcors", url: `https://proxy.killcors.com/?url=${enc}`, mode: "raw" },
    { id: "allorigins-json", url: `https://api.allorigins.win/get?url=${enc}`, mode: "allorigins-json" },
    { id: "corslol", url: `https://api.cors.lol/?url=${enc}`, mode: "raw" },
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}`, mode: "raw" },
    { id: "thingproxy", url: `https://thingproxy.freeboard.io/fetch/${targetUrl}`, mode: "raw" },
    { id: "corseu", url: `https://cors.eu.org/${targetUrl}`, mode: "raw" },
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

  // CDNs de imágenes globales con CORS nativo (ultrarrápidas y sin consumir cuota de los proxies HTML)
  list.push(
    { id: "wsrv", url: `https://wsrv.nl/?url=${enc}` },
    { id: "wp-photon", url: `https://i0.wp.com/${stripped}` },
    { id: "killcors", url: `https://proxy.killcors.com/?url=${enc}` },
    { id: "codetabs", url: `https://api.codetabs.com/v1/proxy?quest=${enc}` },
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}` },
  );

  return list;
}

let preferredTextProxyId = null;
const proxyCooldownUntil = new Map();

function isCoolingDown(id) {
  const until = proxyCooldownUntil.get(id) || 0;
  return until > Date.now();
}

function markProxyFailure(id, status = 0) {
  if (id === "custom") return;
  // Si devuelve 401/403 (requiere pago/clave) enfriar 10 min; si 429/5xx o timeout, enfriar 20s
  const ms = status === 401 || status === 403 ? 10 * 60 * 1000 : 20 * 1000;
  proxyCooldownUntil.set(id, Date.now() + ms);
  if (preferredTextProxyId === id) preferredTextProxyId = null;
}

function markProxySuccess(id) {
  proxyCooldownUntil.delete(id);
  preferredTextProxyId = id;
}

export function decodeHtmlBuffer(buffer, contentType = "") {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const ctLower = (contentType || "").toLowerCase();
  if (ctLower.includes("iso-8859-1") || ctLower.includes("windows-1252") || ctLower.includes("latin1")) {
    return new TextDecoder("windows-1252").decode(bytes);
  }
  const headAscii = new TextDecoder("ascii", { fatal: false }).decode(bytes.subarray(0, 1200)).toLowerCase();
  if (headAscii.includes("iso-8859-1") || headAscii.includes("windows-1252")) {
    return new TextDecoder("windows-1252").decode(bytes);
  }
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return utf8.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
}

function isValidTargetHtml(text, targetUrl) {
  if (!text || text.length < 120) return false;
  const lower = text.slice(0, 4500).toLowerCase();

  if (
    lower.includes("free usage is limited to localhost") ||
    lower.includes("api key is required") ||
    lower.includes("we had to disable html content") ||
    lower.includes("country blocked! your country is blocked") ||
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
      lower.includes("gmenu")
    );
  }

  return true;
}

async function trySingleTextTarget(t, targetUrl, signal) {
  let res;
  try {
    res = await fetch(t.url, { signal, credentials: "omit" });
  } catch (err) {
    if (!signal?.aborted) markProxyFailure(t.id, 0);
    throw err;
  }

  if (!res.ok) {
    markProxyFailure(t.id, res.status);
    throw new Error(`${t.id}: HTTP ${res.status}`);
  }

  let text = "";
  if (t.mode === "allorigins-json") {
    const data = await res.json();
    const httpCode = data?.status?.http_code;
    if (httpCode && httpCode >= 400) {
      markProxyFailure(t.id, httpCode);
      throw new Error(`${t.id}: upstream HTTP ${httpCode}`);
    }
    text = typeof data?.contents === "string" ? data.contents : "";
  } else {
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) {
      markProxyFailure(t.id, 502);
      throw new Error(`${t.id}: respuesta vacía`);
    }
    text = decodeHtmlBuffer(buf, res.headers.get("content-type") || "");
  }

  if (!isValidTargetHtml(text, targetUrl)) {
    markProxyFailure(t.id, 502);
    throw new Error(`${t.id}: HTML bloqueado o no válido`);
  }

  markProxySuccess(t.id);
  return { id: t.id, text };
}

const inFlightTextRequests = new Map();

export async function fetchText(targetUrl, { timeoutMs = 14000 } = {}) {
  // Deduplicar peticiones idénticas simultáneas (p. ej. screenshots + vista previa de la sección 1)
  if (inFlightTextRequests.has(targetUrl)) {
    return inFlightTextRequests.get(targetUrl);
  }

  const job = (async () => {
    const rawTargets = buildTextProxyTargets(targetUrl);

    // Separar proxies activos de los que están en enfriamiento temporal, poniendo el preferido primero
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

    // Si hay un proxy personalizado (Cloudflare Worker propio), probarlo primero en solitario (0 ruido)
    if (ordered[0]?.id === "custom") {
      const customTarget = ordered.shift();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const r = await trySingleTextTarget(customTarget, targetUrl, ctrl.signal);
        clearTimeout(timer);
        return r.text;
      } catch (err) {
        clearTimeout(timer);
        errors.push(err?.message || "custom falló");
      }
    }

    // Ronda 1: carrera paralela entre los 3 mejores proxies activos
    const wave1 = ordered.slice(0, 3);
    if (wave1.length > 0) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.min(timeoutMs, 10000));
      try {
        const winner = await Promise.any(
          wave1.map((t) => trySingleTextTarget(t, targetUrl, ctrl.signal)),
        );
        clearTimeout(timer);
        ctrl.abort();
        return winner.text;
      } catch (aggErr) {
        clearTimeout(timer);
        ctrl.abort();
        if (aggErr?.errors) {
          errors.push(...aggErr.errors.map((e) => e?.message || String(e)));
        }
      }
    }

    // Ronda 2: carrera paralela con los proxies restantes de respaldo
    const wave2 = ordered.slice(3);
    if (wave2.length > 0) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const winner = await Promise.any(
          wave2.map((t) => trySingleTextTarget(t, targetUrl, ctrl.signal)),
        );
        clearTimeout(timer);
        ctrl.abort();
        return winner.text;
      } catch (aggErr) {
        clearTimeout(timer);
        ctrl.abort();
        if (aggErr?.errors) {
          errors.push(...aggErr.errors.map((e) => e?.message || String(e)));
        }
      }
    }

    // Ronda 3: pausa breve de 600 ms y último intento secuencial con allorigins-json y codetabs por si hubo pico puntual
    await new Promise((r) => setTimeout(r, 600));
    for (const fallback of rawTargets.slice(0, 3)) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await trySingleTextTarget(fallback, targetUrl, ctrl.signal);
        clearTimeout(timer);
        return res.text;
      } catch (err) {
        clearTimeout(timer);
        errors.push(err?.message || String(err));
      }
    }

    const detail = errors.length ? errors[0] : "tiempo agotado";
    throw new Error(
      `No se pudo conectar con ${new URL(targetUrl).hostname} (${detail}). Pulsa "Local DB" arriba a la derecha para activar un Worker propio gratuito si tu red bloquea proxies públicos.`,
    );
  })().finally(() => {
    inFlightTextRequests.delete(targetUrl);
  });

  inFlightTextRequests.set(targetUrl, job);
  return job;
}

const imageSessionCache = new Map();

export async function fetchImageForPdf(imageUrl) {
  if (imageSessionCache.has(imageUrl)) {
    return imageSessionCache.get(imageUrl);
  }

  const targets = buildImageProxyTargets(imageUrl);
  let bytes = null;
  let lastErr = null;

  // Carrera rápida entre las 2 CDNs de imágenes (wsrv.nl e i0.wp.com)
  const cdnWave = targets.slice(0, 2);
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      bytes = await Promise.any(
        cdnWave.map(async (t) => {
          const r = await fetch(t.url, { signal: ctrl.signal, credentials: "omit" });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const b = await r.arrayBuffer();
          if (!b || b.byteLength < 64) throw new Error("Imagen vacía");
          return new Uint8Array(b);
        }),
      );
      clearTimeout(timer);
      ctrl.abort();
    } catch (err) {
      clearTimeout(timer);
      ctrl.abort();
      lastErr = err;
    }
  }

  // Respaldo con el resto de proxies si la imagen no estaba accesible vía CDN
  if (!bytes && targets.length > 2) {
    const rest = targets.slice(2);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      bytes = await Promise.any(
        rest.map(async (t) => {
          const r = await fetch(t.url, { signal: ctrl.signal, credentials: "omit" });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const b = await r.arrayBuffer();
          if (!b || b.byteLength < 64) throw new Error("Imagen vacía");
          return new Uint8Array(b);
        }),
      );
      clearTimeout(timer);
      ctrl.abort();
    } catch (err) {
      clearTimeout(timer);
      ctrl.abort();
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

  if (imageSessionCache.size > 150) {
    const oldest = imageSessionCache.keys().next().value;
    imageSessionCache.delete(oldest);
  }
  imageSessionCache.set(imageUrl, result);
  return result;
}
