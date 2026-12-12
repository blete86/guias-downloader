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

  // Pasarelas activas de alta velocidad en Cloudflare Edge (sin API key, verificadas en 2026)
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

  // CDNs globales de imágenes + proxy.cors.dev (600 req/min, binario directo hasta 6 MB)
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

function isCoolingDown(id) {
  return (proxyCooldownUntil.get(id) || 0) > Date.now();
}

function markProxyFailure(id, status = 0) {
  if (id === "custom") return;
  const ms = status === 401 || status === 403 ? 10 * 60 * 1000 : 25 * 1000;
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

async function trySingleTextTarget(t, targetUrl, signal) {
  let res;
  try {
    const opts = { signal, credentials: "omit" };
    if (t.headers) opts.headers = t.headers;
    res = await fetch(t.url, opts);
  } catch (err) {
    if (!signal?.aborted) markProxyFailure(t.id, 0);
    throw new Error(`${t.id}: ${err?.message || "red"}`);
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
    throw new Error(`${t.id}: contenido bloqueado`);
  }

  markProxySuccess(t.id);
  return { id: t.id, text };
}

const inFlightTextRequests = new Map();

export async function fetchText(targetUrl, { timeoutMs = 14000 } = {}) {
  if (inFlightTextRequests.has(targetUrl)) {
    return inFlightTextRequests.get(targetUrl);
  }

  const job = (async () => {
    const rawTargets = buildTextProxyTargets(targetUrl);
    const healthy = rawTargets.filter((t) => !isCoolingDown(t.id));
    const cooled = rawTargets.filter((t) => isCoolingDown(t.id));
    const ordered = [...healthy, ...cooled];

    // Si ya descubrimos el proxy más rápido que funciona en la red del usuario, ponerlo primero
    if (preferredTextProxyId) {
      const idx = ordered.findIndex((t) => t.id === preferredTextProxyId);
      if (idx > 0) {
        const [fav] = ordered.splice(idx, 1);
        ordered.unshift(fav);
      }
    }

    const errors = [];

    // 0) Si el usuario configuró un Worker propio, va directo (~30 ms, 100.000 req/día sin límites)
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

    // 1) Si ya hay un proxy ganador verificado en esta sesión, probarlo rápido en solitario (1800 ms) para no abrir conexiones extra
    if (preferredTextProxyId && ordered[0]?.id === preferredTextProxyId) {
      const fastTarget = ordered[0];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2200);
      try {
        const r = await trySingleTextTarget(fastTarget, targetUrl, ctrl.signal);
        clearTimeout(timer);
        return r.text;
      } catch {
        clearTimeout(timer);
        // Si tarda >2.2s o falla, pasamos inmediatamente a carrera paralela
      }
    }

    // 2) Ronda 1: Carrera en paralelo entre las 3 pasarelas principales (cors.dev, corsfix, cors.lol)
    const wave1 = ordered.slice(0, 3);
    if (wave1.length > 0) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.min(timeoutMs, 9500));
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
        if (aggErr?.errors) errors.push(...aggErr.errors.map((e) => e?.message || String(e)));
      }
    }

    // 3) Ronda 2: Carrera en paralelo con todos los respaldos restantes (jina-html, allorigins-json, thingproxy, allorigins-raw)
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
        if (aggErr?.errors) errors.push(...aggErr.errors.map((e) => e?.message || String(e)));
      }
    }

    const summary = errors.slice(0, 3).join(" · ") || "bloqueo de red";
    throw new Error(
      `No se pudo conectar con ${new URL(targetUrl).hostname} (${summary}). Si tu navegador o bloqueador de anuncios filtra proxies públicos, activa un Worker propio en "Local DB".`,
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

  // Carrera rápida entre CDNs de imágenes + proxy.cors.dev
  const primaryWave = targets.slice(0, 3);
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7500);
    try {
      bytes = await Promise.any(
        primaryWave.map(async (t) => {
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

  if (!bytes && targets.length > 3) {
    const rest = targets.slice(3);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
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
