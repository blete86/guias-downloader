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

function isLocalhostEnv() {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h.endsWith(".local");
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

  if (isLocalhostEnv()) {
    list.push({ id: "corsproxy", url: `https://corsproxy.io/?url=${enc}`, mode: "raw" });
  }

  list.push(
    { id: "codetabs", url: `https://api.codetabs.com/v1/proxy/?quest=${enc}`, mode: "raw" },
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}`, mode: "raw" },
    { id: "allorigins-json", url: `https://api.allorigins.win/get?url=${enc}`, mode: "allorigins-json" },
    { id: "x2u", url: `https://cors.x2u.in/${targetUrl}`, mode: "raw" },
  );

  if (!isLocalhostEnv()) {
    list.push({ id: "corsproxy", url: `https://corsproxy.io/?url=${enc}`, mode: "raw" });
  }

  return list;
}

function buildImageProxyTargets(imageUrl) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(imageUrl);
  const list = [];

  if (custom) {
    list.push({
      id: "custom",
      url: custom.includes("{url}") ? custom.replace("{url}", enc) : `${custom}${enc}`,
    });
  }

  // wsrv.nl es una CDN global de imágenes (Cloudflare) con CORS nativo: responde en ~80-200ms sin límites de proxy HTML
  list.push(
    { id: "wsrv", url: `https://wsrv.nl/?url=${enc}` },
    { id: "codetabs", url: `https://api.codetabs.com/v1/proxy/?quest=${enc}` },
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}` },
  );

  return list;
}

let preferredTextProxyId = null;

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
  const lower = text.slice(0, 4000).toLowerCase();

  if (
    lower.includes("free usage is limited to localhost") ||
    lower.includes("we had to disable html content") ||
    lower.includes("country blocked! your country is blocked") ||
    lower.includes("attention required! | cloudflare") ||
    (lower.includes("<title>just a moment...</title>") && lower.includes("cloudflare"))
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
  const res = await fetch(t.url, { signal, credentials: "omit" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  let text = "";
  if (t.mode === "allorigins-json") {
    const data = await res.json();
    text = typeof data?.contents === "string" ? data.contents : "";
  } else {
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) throw new Error("Respuesta vacía");
    text = decodeHtmlBuffer(buf, res.headers.get("content-type") || "");
  }

  if (!isValidTargetHtml(text, targetUrl)) {
    throw new Error(`HTML no válido desde ${t.id}`);
  }
  return { id: t.id, text };
}

/**
 * Carrera paralela (hedged fetch): lanza los mejores proxies a la vez y se queda con el primero que responda válido (< 0.4-0.8s),
 * abortando al instante las conexiones restantes para no gastar ancho de banda.
 */
export async function fetchText(targetUrl, { timeoutMs = 8000 } = {}) {
  const allTargets = buildTextProxyTargets(targetUrl);

  // Ordenar poniendo el último ganador en primera posición
  if (preferredTextProxyId) {
    const favIdx = allTargets.findIndex((t) => t.id === preferredTextProxyId);
    if (favIdx > 0) {
      const [fav] = allTargets.splice(favIdx, 1);
      allTargets.unshift(fav);
    }
  }

  // Ronda 1: competir en paralelo con los 3 primeros proxies simultáneamente
  const primaryWave = allTargets.slice(0, 3);
  const waveCtrl = new AbortController();
  const waveTimer = setTimeout(() => waveCtrl.abort(), timeoutMs);

  try {
    const winner = await Promise.any(
      primaryWave.map((t) => trySingleTextTarget(t, targetUrl, waveCtrl.signal)),
    );
    clearTimeout(waveTimer);
    waveCtrl.abort(); // cancelar perdedores en vuelo
    preferredTextProxyId = winner.id;
    return winner.text;
  } catch {
    clearTimeout(waveTimer);
    waveCtrl.abort();
  }

  // Ronda 2: respaldos restantes
  const backupWave = allTargets.slice(3);
  let lastErr = null;
  for (const t of backupWave) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await trySingleTextTarget(t, targetUrl, ctrl.signal);
      clearTimeout(timer);
      preferredTextProxyId = res.id;
      return res.text;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }

  throw new Error(
    `No se pudo conectar con ${new URL(targetUrl).hostname} (${lastErr?.message || "red"}). Puedes configurar un proxy propio en Local DB.`,
  );
}

// Caché en memoria de imágenes descargadas en la sesión para que reabrir o unir PDFs sea instantáneo
const imageSessionCache = new Map();

export async function fetchImageForPdf(imageUrl) {
  if (imageSessionCache.has(imageUrl)) {
    return imageSessionCache.get(imageUrl);
  }

  const targets = buildImageProxyTargets(imageUrl);
  let bytes = null;
  let lastErr = null;

  // Intentar primero wsrv.nl (CDN ultrarrápida) con timeout corto de 5s; si falla, competir con el resto
  const first = targets[0];
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    try {
      const res = await fetch(first.url, { signal: ctrl.signal, credentials: "omit" });
      clearTimeout(timer);
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (buf && buf.byteLength >= 64) bytes = new Uint8Array(buf);
      }
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }

  if (!bytes && targets.length > 1) {
    const rest = targets.slice(1);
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
