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

function buildProxyTargets(targetUrl, forBinary = false) {
  const custom = getCustomProxy();
  const enc = encodeURIComponent(targetUrl);
  const list = [];

  if (custom) {
    if (custom.includes("{url}")) {
      list.push({ id: "custom", url: custom.replace("{url}", enc), mode: "raw" });
    } else {
      list.push({ id: "custom", url: `${custom}${enc}`, mode: "raw" });
    }
  }

  // En localhost corsproxy.io funciona rápido; en dominios públicos (*.github.io) bloquea HTML gratuito.
  if (isLocalhostEnv()) {
    list.push({ id: "corsproxy", url: `https://corsproxy.io/?url=${enc}`, mode: "raw" });
  }

  list.push(
    { id: "codetabs", url: `https://api.codetabs.com/v1/proxy/?quest=${enc}`, mode: "raw" },
    { id: "codetabs-alt", url: `https://api.codetabs.com/v1/proxy?quest=${enc}`, mode: "raw" },
  );

  if (!forBinary) {
    list.push({ id: "allorigins-json", url: `https://api.allorigins.win/get?url=${enc}`, mode: "allorigins-json" });
  }

  list.push(
    { id: "allorigins-raw", url: `https://api.allorigins.win/raw?url=${enc}`, mode: "raw" },
    { id: "x2u", url: `https://cors.x2u.in/${targetUrl}`, mode: "raw" },
  );

  if (forBinary) {
    list.push({ id: "wsrv", url: `https://wsrv.nl/?url=${enc}`, mode: "raw" });
  } else if (!isLocalhostEnv()) {
    list.push({ id: "corsproxy", url: `https://corsproxy.io/?url=${enc}`, mode: "raw" });
  }

  return list;
}

let preferredProxyId = null;

function orderTargets(targets) {
  if (!preferredProxyId) return targets;
  const fav = targets.find((t) => t.id === preferredProxyId);
  return fav ? [fav, ...targets.filter((t) => t.id !== preferredProxyId)] : targets;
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
  const sample = text.slice(0, 4000);
  const lower = sample.toLowerCase();

  // Detectar respuestas falsas HTTP 200 devueltas por proxies bloqueados o Cloudflare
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

export async function fetchText(targetUrl, { timeoutMs = 9000 } = {}) {
  const targets = orderTargets(buildProxyTargets(targetUrl, false));
  let lastErr = null;

  for (const t of targets) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(t.url, { signal: ctrl.signal, credentials: "omit" });
      clearTimeout(timer);

      if (!res.ok) {
        if (preferredProxyId === t.id) preferredProxyId = null;
        throw new Error(`HTTP ${res.status}`);
      }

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
        if (preferredProxyId === t.id) preferredProxyId = null;
        throw new Error(`Respuesta no válida desde proxy ${t.id}`);
      }

      preferredProxyId = t.id;
      return text;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }

  throw new Error(
    `No se pudo conectar con ${new URL(targetUrl).hostname} (${lastErr?.message || "red"}). Revisa tu conexión o configura un proxy propio en Local DB.`,
  );
}

export async function fetchBytes(targetUrl, { timeoutMs = 12000 } = {}) {
  const targets = orderTargets(buildProxyTargets(targetUrl, true));
  let lastErr = null;

  for (const t of targets) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(t.url, { signal: ctrl.signal, credentials: "omit" });
      clearTimeout(timer);

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength < 32) throw new Error("Binario vacío");
      if (t.id !== "wsrv") preferredProxyId = t.id;
      return new Uint8Array(buf);
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }

  throw lastErr || new Error(`No se pudo descargar: ${targetUrl}`);
}

export async function fetchImageForPdf(imageUrl) {
  const bytes = await fetchBytes(imageUrl, { timeoutMs: 15000 });
  const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;

  const bmp = await createImageBitmap(new Blob([bytes]));
  const width = bmp.width;
  const height = bmp.height;

  if (isJpg || isPng) {
    bmp.close();
    return { bytes, format: isJpg ? "jpg" : "png", width, height };
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(bmp, 0, 0);
  bmp.close();

  const pngBlob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Fallo al convertir imagen"))), "image/png"),
  );
  return {
    bytes: new Uint8Array(await pngBlob.arrayBuffer()),
    format: "png",
    width,
    height,
  };
}
