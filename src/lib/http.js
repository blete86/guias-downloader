const CUSTOM_PROXY_KEY = "guias_custom_cors_proxy";

export function normalizeWorkerProxyUrl(rawUrl) {
  let clean = (rawUrl || "").trim();
  if (!clean) return "";
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  if (!clean.includes("{url}") && !clean.includes("?url=") && !clean.includes("&url=")) {
    clean = clean.includes("?")
      ? `${clean.replace(/[?&]+$/, "")}&url=`
      : `${clean.replace(/\/+$/, "")}/?url=`;
  }
  return clean;
}

export function getCustomProxy() {
  try {
    const raw = localStorage.getItem(CUSTOM_PROXY_KEY) || import.meta.env.VITE_CORS_PROXY || "";
    return normalizeWorkerProxyUrl(raw);
  } catch {
    return normalizeWorkerProxyUrl(import.meta.env.VITE_CORS_PROXY || "");
  }
}

export function setCustomProxy(url) {
  try {
    const clean = normalizeWorkerProxyUrl(url);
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
    { id: "wsrv", url: `https://wsrv.nl/?url=${enc}&w=560&we&output=jpg&q=76` },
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

const MOJIBAKE_RE = /(?:Ã[\x80-\xbf¡-ÿ\ufffd]|Â[\x80-\xbf¡-ÿ]|â€[\x80-\xbfœ™˜”—–¦¢\ufffd]|â‚¬|\b(?:[Gg]u|[Hh]ab|[Tt]en|[Pp]odr|[Dd]eber|[Ee]star|[Ss]er|[Vv]en|[Ss]al|[Aa]h|[Aa]qu|[Aa]ll|[Aa]s|[Ss]|[Dd])Ã(?:\s|\ufffd))/;

export function hasMojibake(str) {
  return !!str && MOJIBAKE_RE.test(str);
}

function repairMojibakeOnce(str) {
  if (!str || !MOJIBAKE_RE.test(str)) return str;

  let canReverseFull = true;
  const fullBytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0xff) {
      fullBytes[i] = code;
    } else if (CP1252_REVERSE.has(code)) {
      fullBytes[i] = CP1252_REVERSE.get(code);
    } else {
      canReverseFull = false;
      break;
    }
  }

  if (canReverseFull) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(fullBytes);
    } catch {
      // Páginas PHP con mezcla de cuerpo UTF-8 y algún byte Latin-1 aislado (ej. © 0xA9): reparar secuencia por secuencia debajo
    }
  }

  const out = [];
  const cpByteOf = (chCode) => {
    if (chCode <= 0xff) return chCode;
    return CP1252_REVERSE.has(chCode) ? CP1252_REVERSE.get(chCode) : -1;
  };

  let i = 0;
  const n = str.length;
  const utf8Fatal = new TextDecoder("utf-8", { fatal: true });

  while (i < n) {
    const b0 = cpByteOf(str.charCodeAt(i));
    if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < n) {
      const b1 = cpByteOf(str.charCodeAt(i + 1));
      if (b1 >= 0x80 && b1 <= 0xbf) {
        try {
          out.push(utf8Fatal.decode(new Uint8Array([b0, b1])));
          i += 2;
          continue;
        } catch {
          // continuar
        }
      }
      if (b0 === 0xc3 && str.charCodeAt(i + 1) === 0xfffd) {
        out.push("í");
        i += 2;
        continue;
      }
    }
    if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < n) {
      const b1 = cpByteOf(str.charCodeAt(i + 1));
      const c2 = str.charCodeAt(i + 2);
      const b2 = cpByteOf(c2);
      if (b1 >= 0x80 && b1 <= 0xbf && b2 >= 0x80 && b2 <= 0xbf) {
        try {
          out.push(utf8Fatal.decode(new Uint8Array([b0, b1, b2])));
          i += 3;
          continue;
        } catch {
          // continuar
        }
      }
      if (b0 === 0xe2 && b1 === 0x80 && c2 === 0xfffd) {
        out.push("”");
        i += 3;
        continue;
      }
    }
    if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < n) {
      const b1 = cpByteOf(str.charCodeAt(i + 1));
      const b2 = cpByteOf(str.charCodeAt(i + 2));
      const b3 = cpByteOf(str.charCodeAt(i + 3));
      if (b1 >= 0x80 && b1 <= 0xbf && b2 >= 0x80 && b2 <= 0xbf && b3 >= 0x80 && b3 <= 0xbf) {
        try {
          out.push(utf8Fatal.decode(new Uint8Array([b0, b1, b2, b3])));
          i += 4;
          continue;
        } catch {
          // continuar
        }
      }
    }

    out.push(str[i]);
    i += 1;
  }

  return out
    .join("")
    .replace(/\b(Gu|gu|Hab|hab|Ten|ten|Podr|podr|Deber|deber|Estar|estar|Ser|ser|Ven|ven|Sal|sal|Sab|sab|Hac|hac|Dec|dec|quer|Quer|viv|Viv|segu|Segu|consegu|Consegu|ab|Ab|sub|Sub|part|Part|dorm|Dorm|mor|Mor|eleg|Eleg|dirig|Dirig)Ã\s+(a|as|an|amos|ais)\b/g, "$1í$2")
    .replace(/\b(as|As|ah|Ah|aqu|Aqu|all|All|s|S)Ã(?=\s|[.,;:!?)]|$)/g, "$1í")
    .replace(/\b(d|D)Ã\s+(a|as)\b/g, "$1í$2");
}

export function repairMojibake(str) {
  if (!str) return str;
  let res = repairMojibakeOnce(str);
  if (MOJIBAKE_RE.test(res)) {
    res = repairMojibakeOnce(res);
  }
  return res;
}

export function decodeHtmlBuffer(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  try {
    const utf8Strict = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return repairMojibake(utf8Strict);
  } catch {
    // Si hay 1 byte Latin-1 aislado en una página UTF-8, decodificar como Windows-1252 conserva todos los bytes 0x80..0xFF y repairMojibake restaura el 100% del UTF-8
    const win1252 = new TextDecoder("windows-1252").decode(bytes);
    return repairMojibake(win1252);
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

/**
 * Espera inmune al freno de 1.000 ms de pestañas en segundo plano para pausas cortas (<= 120 ms),
 * usando MessageChannel cuando la pestaña está oculta para que la cola de descargas no se congele al cambiar de ventana.
 */
export function backgroundSafeDelay(ms = 0) {
  if (typeof document !== "undefined" && document.visibilityState === "hidden" && ms <= 150) {
    if (typeof MessageChannel !== "undefined") {
      return new Promise((resolve) => {
        let hops = Math.max(1, Math.min(8, Math.round(ms / 15) || 1));
        const ch = new MessageChannel();
        ch.port1.onmessage = () => {
          hops -= 1;
          if (hops <= 0) {
            ch.port1.onmessage = null;
            resolve();
          } else {
            ch.port2.postMessage(0);
          }
        };
        ch.port2.postMessage(0);
      });
    }
  }
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Mantiene un Web Lock activo (navigator.locks) durante operaciones largas (creación/unión de PDFs y ZIP)
 * para indicar a Chrome/Edge/Brave que la pestaña tiene trabajo crítico activo y evitar que la suspenda en segundo plano.
 */
export async function runWithBackgroundKeepAlive(taskName, fn) {
  if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
    const lockId = `guias-downloader-${taskName || "job"}-${Date.now()}`;
    return navigator.locks.request(lockId, { mode: "exclusive" }, async () => fn());
  }
  return fn();
}

function releaseTextSlot() {
  if (textQueue.length > 0) {
    const next = textQueue.shift();
    // Pausa suave sin bloqueo de 1 s cuando el navegador está en otra ventana
    backgroundSafeDelay(65).then(next);
  } else {
    activeTextCount = Math.max(0, activeTextCount - 1);
  }
}

const sleep = (ms) => backgroundSafeDelay(ms);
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
    if ((isJpg && bytes.byteLength <= 13 * 1024 && width <= 560) || (isPng && bytes.byteLength <= 12 * 1024)) {
      bmp.close();
      result = { bytes, format: isJpg ? "jpg" : "png", width, height };
    } else {
      const maxDimW = width > 560 ? 560 : width;
      const scale = width > maxDimW ? maxDimW / width : 1;
      const outW = Math.max(1, Math.round(width * scale));
      const outH = Math.max(1, Math.round(height * scale));
      let jpgBlob;
      if (typeof OffscreenCanvas !== "undefined") {
        const off = new OffscreenCanvas(outW, outH);
        const ctx2d = off.getContext("2d");
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect(0, 0, outW, outH);
        ctx2d.drawImage(bmp, 0, 0, outW, outH);
        bmp.close();
        jpgBlob = await off.convertToBlob({ type: "image/jpeg", quality: 0.75 });
      } else {
        const canvas = document.createElement("canvas");
        canvas.width = outW;
        canvas.height = outH;
        const ctx2d = canvas.getContext("2d");
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect(0, 0, outW, outH);
        ctx2d.drawImage(bmp, 0, 0, outW, outH);
        bmp.close();
        jpgBlob = await new Promise((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Fallo al convertir imagen"))), "image/jpeg", 0.75),
        );
      }
      const recompressedBytes = new Uint8Array(await jpgBlob.arrayBuffer());
      // Conservar siempre el buffer más ligero cuando no hubo redimensionado
      if (isJpg && scale === 1 && bytes.byteLength <= recompressedBytes.byteLength) {
        result = { bytes, format: "jpg", width, height };
      } else {
        result = {
          bytes: recompressedBytes,
          format: "jpg",
          width: outW,
          height: outH,
        };
      }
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
      low.includes("<title>client challenge</title>") ||
      (low.includes("client challenge") && low.includes("javascript is disabled")) ||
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
