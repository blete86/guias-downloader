/**
 * Guías Downloader — Cloudflare Worker Unificado v9:
 *   1. Proxy CORS de alta velocidad con Referer inteligente y soporte es-ES.
 *   2. Agregador Rápido de Trofeos en Español (?trophies_fast=1&q=...):
 *      sondea en paralelo directo LaPS4 (/trofeos/<slug>-ps5|-ps4/), GamerBase (/guias/...),
 *      TrofeosPSN, PSNProfiles (?lang=es) y roadmaps de Datos del Platino con tiempo suficiente
 *      para páginas grandes (guías de +100 trofeos).
 *   3. Buscador y lector directo de HowLongToBeat (?hltb=... y ?hltb_id=...) con soporte Token+Honeypot 2026 y respaldo anti-Fastly.
 *   4. Bóveda Cifrada Zero-Knowledge PC ↔ Móvil en Cloudflare KV (AES-256-GCM):
 *      - Binding KV requerido en Settings → Bindings: GUIAS_KV
 *      - Variable Secreta requerida en Settings → Variables and Secrets: SYNC_SECRET
 */

const VAULT_PRIMARY_KEY = "guias_downloader_vault_v1";
const VAULT_BACKUP_KEY = "guias_downloader_vault_v1_prev";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function buildCorsHeaders(request, env) {
  const configuredOrigin = env && env.ALLOWED_ORIGIN ? String(env.ALLOWED_ORIGIN).trim() : "*";
  const allowOrigin = configuredOrigin || "*";
  const reqHeaders =
    request.headers.get("Access-Control-Request-Headers") ||
    "Authorization, Content-Type, Accept, X-Sync-Token, X-Requested-With, x-corsfix-headers";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": reqHeaders,
    "Access-Control-Max-Age": "86400",
    ...(allowOrigin !== "*" ? { Vary: "Origin" } : {}),
  };
}

function jsonResponse(obj, status = 200, corsHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length || aBytes.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

function getVaultKv(env) {
  if (!env) return null;
  return env.GUIAS_KV || env.VAULT_KV || env.GAMESLIST_KV || null;
}

async function fetchWithEdgeTimeout(url, options = {}, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function copyVaultChunksToBackup(kv, existingRaw) {
  if (!existingRaw) return;
  await kv.put(VAULT_BACKUP_KEY, existingRaw);
  try {
    const prevObj = JSON.parse(existingRaw);
    const prevChunks = Number(prevObj?.ctChunkCount) || 0;
    const prevUploadId = prevObj?.chunkUploadId || "legacy";
    if (prevChunks > 0 && prevChunks <= 32) {
      await Promise.all(
        Array.from({ length: prevChunks }, async (_, idx) => {
          const partVal = await kv.get(`${VAULT_PRIMARY_KEY}_chunk_${prevUploadId}_${idx}`);
          if (partVal) {
            await kv.put(`${VAULT_BACKUP_KEY}_chunk_${idx}`, partVal);
          }
        }),
      );
    }
  } catch {
    // ignore backup chunk error
  }
}

async function cleanupOldPrimaryChunks(kv, oldRaw, keepUploadId = "") {
  if (!oldRaw) return;
  try {
    const oldObj = JSON.parse(oldRaw);
    const oldChunks = Number(oldObj?.ctChunkCount) || 0;
    const oldUploadId = oldObj?.chunkUploadId || "";
    if (oldChunks > 0 && oldUploadId && oldUploadId !== keepUploadId && oldChunks <= 32) {
      await Promise.all(
        Array.from({ length: oldChunks }, (_, idx) =>
          kv.delete(`${VAULT_PRIMARY_KEY}_chunk_${oldUploadId}_${idx}`),
        ),
      );
    }
  } catch {
    // ignore cleanup error
  }
}

async function handleEncryptedVault(request, reqUrl, env, corsHeaders) {
  const kv = getVaultKv(env);
  if (!kv) {
    return jsonResponse(
      {
        ok: false,
        code: "KV_NOT_BOUND",
        error:
          "Falta vincular el KV Namespace con el nombre de variable GUIAS_KV en la pestaña Bindings de tu Worker.",
      },
      500,
      corsHeaders,
    );
  }

  if (!env.SYNC_SECRET || String(env.SYNC_SECRET).trim().length < 6) {
    return jsonResponse(
      {
        ok: false,
        code: "SECRET_NOT_SET",
        error:
          "Falta configurar el secreto SYNC_SECRET (mínimo 6 caracteres) en Settings → Variables and Secrets de tu Worker.",
      },
      500,
      corsHeaders,
    );
  }

  const clientToken = (
    request.headers.get("X-Sync-Token") ||
    reqUrl.searchParams.get("_sync_token") ||
    ""
  ).trim();

  if (!timingSafeEqualStr(clientToken, String(env.SYNC_SECRET).trim())) {
    return jsonResponse(
      {
        ok: false,
        code: "INVALID_TOKEN",
        error: "Cerradura 1 rechazada: el Token del Worker (SYNC_SECRET) no coincide.",
      },
      401,
      corsHeaders,
    );
  }

  const usePrevBackup = reqUrl.searchParams.get("backup") === "1";
  const partParam = reqUrl.searchParams.get("part");
  const uploadIdParam = (reqUrl.searchParams.get("uid") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  const targetKey = usePrevBackup ? VAULT_BACKUP_KEY : VAULT_PRIMARY_KEY;

  // Lectura / escritura de fragmentos individuales (Chunking multi-bloque > 25 MB en Cloudflare KV)
  if (partParam !== null && /^\d{1,2}$/.test(partParam)) {
    const partIdx = Number(partParam);
    if (partIdx < 0 || partIdx >= 32) {
      return jsonResponse({ ok: false, error: "Índice de fragmento fuera de rango (máx. 32 bloques)." }, 400, corsHeaders);
    }

    if (request.method === "GET") {
      const chunkKey = usePrevBackup
        ? `${VAULT_BACKUP_KEY}_chunk_${partIdx}`
        : `${VAULT_PRIMARY_KEY}_chunk_${uploadIdParam || "default"}_${partIdx}`;
      const chunkStr = await kv.get(chunkKey);
      if (!chunkStr) {
        return jsonResponse({ ok: false, error: `Fragmento #${partIdx} no encontrado en KV.` }, 404, corsHeaders);
      }
      return jsonResponse({ ok: true, part: partIdx, chunk: chunkStr }, 200, corsHeaders);
    }

    if (request.method === "PUT" || request.method === "POST") {
      if (!uploadIdParam) {
        return jsonResponse({ ok: false, error: "Falta identificador uid para el fragmento cifrado." }, 400, corsHeaders);
      }
      const rawBody = await request.text();
      if (!rawBody || rawBody.length > 22 * 1024 * 1024) {
        return jsonResponse({ ok: false, error: "Tamaño de fragmento inválido (máx. 22 MB por bloque)." }, 413, corsHeaders);
      }
      let chunkPayload;
      try {
        chunkPayload = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ ok: false, error: "JSON de fragmento inválido." }, 400, corsHeaders);
      }
      if (!chunkPayload || typeof chunkPayload.chunk !== "string" || !chunkPayload.chunk.length) {
        return jsonResponse({ ok: false, error: "Fragmento cifrado vacío." }, 400, corsHeaders);
      }
      const chunkKey = `${VAULT_PRIMARY_KEY}_chunk_${uploadIdParam}_${partIdx}`;
      await kv.put(chunkKey, chunkPayload.chunk);
      return jsonResponse({ ok: true, part: partIdx, uid: uploadIdParam, storedBytes: chunkPayload.chunk.length }, 200, corsHeaders);
    }
  }

  if (request.method === "GET") {
    const rawEnvelope = await kv.get(targetKey);
    if (!rawEnvelope) {
      return jsonResponse({ ok: true, empty: true, envelope: null, chunkingSupported: true }, 200, corsHeaders);
    }
    try {
      const parsed = JSON.parse(rawEnvelope);
      return jsonResponse({ ok: true, empty: false, envelope: parsed, chunkingSupported: true }, 200, corsHeaders);
    } catch {
      return jsonResponse({ ok: false, error: "El paquete almacenado en KV está corrupto." }, 500, corsHeaders);
    }
  }

  if (request.method === "PUT" || request.method === "POST") {
    let bodyText = "";
    try {
      bodyText = await request.text();
    } catch {
      return jsonResponse({ ok: false, error: "No se pudo leer el cuerpo cifrado." }, 400, corsHeaders);
    }

    if (!bodyText || bodyText.length > 24 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: "Tamaño de paquete directo superado (actualiza o usa subida fragmentada)." }, 413, corsHeaders);
    }

    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return jsonResponse({ ok: false, error: "Formato JSON inválido." }, 400, corsHeaders);
    }

    const isChunkedManifest =
      parsed &&
      parsed.alg === "AES-256-GCM" &&
      Number(parsed.ctChunkCount) > 0 &&
      parsed.chunkUploadId &&
      parsed.iv &&
      parsed.salt;
    const isSingleEnvelope = parsed && parsed.alg === "AES-256-GCM" && parsed.ct && parsed.iv && parsed.salt;

    if (!isChunkedManifest && !isSingleEnvelope) {
      return jsonResponse(
        {
          ok: false,
          error: "Rechazado por seguridad: la bóveda solo admite bloques cifrados AES-256-GCM.",
        },
        400,
        corsHeaders,
      );
    }

    const existing = await kv.get(VAULT_PRIMARY_KEY);
    if (existing) {
      await copyVaultChunksToBackup(kv, existing);
    }

    const savedAt = new Date().toISOString();
    await kv.put(
      VAULT_PRIMARY_KEY,
      JSON.stringify({
        ...parsed,
        serverSavedAt: savedAt,
      }),
    );

    if (existing) {
      await cleanupOldPrimaryChunks(kv, existing, isChunkedManifest ? parsed.chunkUploadId : "");
    }

    return jsonResponse(
      {
        ok: true,
        savedAt,
        chunked: Boolean(isChunkedManifest),
        hadPreviousBackup: Boolean(existing),
      },
      200,
      corsHeaders,
    );
  }

  if (request.method === "DELETE") {
    const existing = await kv.get(VAULT_PRIMARY_KEY);
    if (existing) await cleanupOldPrimaryChunks(kv, existing, "");
    await kv.delete(VAULT_PRIMARY_KEY);
    if (reqUrl.searchParams.get("all") === "1") {
      await kv.delete(VAULT_BACKUP_KEY);
    }
    return jsonResponse({ ok: true, deleted: true }, 200, corsHeaders);
  }

  return jsonResponse({ ok: false, error: "Método HTTP no soportado." }, 405, corsHeaders);
}

const HLTB_CLIENT_UA = "GuiasDownloader/1.64 (Mozilla/5.0 compatible; MetadataResolver)";
let cachedHltbSession = null;

function hltbSecToHours(sec) {
  const n = Number(sec);
  return n && !Number.isNaN(n) && n > 0 ? Math.round((n / 3600) * 10) / 10 : null;
}

function parseHltbTextToken(rawVal, unit) {
  if (!rawVal) return null;
  let cleaned = String(rawVal).trim().replace(",", ".");
  let addHalf = false;
  if (cleaned.includes("½")) {
    addHalf = true;
    cleaned = cleaned.replace("½", "").trim();
  }
  const base = cleaned ? parseFloat(cleaned) : 0;
  if (Number.isNaN(base)) return null;
  const val = base + (addHalf ? 0.5 : 0);
  if (val <= 0) return null;
  if (/min/i.test(unit || "")) return Math.max(0.1, Math.round((val / 60) * 10) / 10);
  return Math.round(val * 10) / 10;
}

function parseHltbPageContent(raw, fallbackId = null, fallbackTitle = "") {
  if (!raw || typeof raw !== "string") return null;
  if (/<title>\s*Client Challenge\s*<\/title>/i.test(raw)) return null;

  const nextMatch = raw.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextMatch) {
    try {
      const nd = JSON.parse(nextMatch[1]);
      const g = nd?.props?.pageProps?.game?.data?.game?.[0];
      if (g && (g.game_id || g.comp_main || g.comp_plus || g.comp_100)) {
        return {
          hltbId: String(g.game_id || fallbackId || ""),
          name: g.game_name || fallbackTitle,
          releaseYear: g.release_world ? String(g.release_world).slice(0, 4) : null,
          main: hltbSecToHours(g.comp_main),
          main_extra: hltbSecToHours(g.comp_plus),
          completionist: hltbSecToHours(g.comp_100),
        };
      }
    } catch {
      // continuar con análisis textual
    }
  }

  let detectedTitle = fallbackTitle;
  const titleTag =
    raw.match(/How long is\s+([^?|\n<]+?)\s*\?\s*\|\s*HowLongToBeat/i) ||
    raw.match(/Title:\s*How long is\s+([^?|\n]+?)\s*\?/i);
  if (titleTag && titleTag[1]) detectedTitle = titleTag[1].trim();

  const plain = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&#189;|&frac12;/gi, "½")
    .replace(/\s+/g, " ");

  const grab = (labelRe) => {
    const re = new RegExp(
      labelRe + "[\\s:|\\-–]*([0-9]+(?:[.,][0-9]+)?\\s*½?|½)\\s*(Hours?|Hrs?|Mins?|Minutes?|h\\b)",
      "i",
    );
    const m = plain.match(re);
    return m ? parseHltbTextToken(m[1], m[2]) : null;
  };

  const main = grab("Main\\s+Story") ?? grab("Single-Player");
  const main_extra = grab("Main\\s*\\+\\s*(?:Sides|Extras?)");
  const completionist = grab("Completionist");
  const idInText = fallbackId || raw.match(/howlongtobeat\.com\/game\/(\d{1,8})\b/i)?.[1] || null;

  if (main || main_extra || completionist || (detectedTitle && idInText)) {
    return {
      hltbId: idInText ? String(idInText) : null,
      name: detectedTitle || fallbackTitle,
      releaseYear: null,
      main,
      main_extra,
      completionist,
    };
  }
  return null;
}

async function fetchHltbFicheByIdEdge(gameId, fallbackTitle = "") {
  const cleanId = String(gameId || "").replace(/\D+/g, "");
  if (!cleanId) return null;
  const targetUrl = `https://howlongtobeat.com/game/${cleanId}`;

  for (const ua of [HLTB_CLIENT_UA, BROWSER_UA]) {
    try {
      const r = await fetchWithEdgeTimeout(
        targetUrl,
        {
          headers: {
            "User-Agent": ua,
            Accept: "text/html,application/xhtml+xml",
            Referer: "https://howlongtobeat.com/",
          },
        },
        4200,
      );
      if (r.ok) {
        const html = await r.text();
        const parsed = parseHltbPageContent(html, cleanId, fallbackTitle);
        if (parsed && (parsed.main || parsed.main_extra || parsed.completionist || parsed.name)) {
          return parsed;
        }
      }
    } catch {
      // probar siguiente vía
    }
  }

  try {
    const jinaResp = await fetchWithEdgeTimeout(
      `https://r.jina.ai/${targetUrl}`,
      { headers: { Accept: "text/plain", "User-Agent": HLTB_CLIENT_UA } },
      6500,
    );
    if (jinaResp.ok) {
      const txt = await jinaResp.text();
      const parsed = parseHltbPageContent(txt, cleanId, fallbackTitle);
      if (parsed) return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

async function obtainHltbAuthSession() {
  if (cachedHltbSession && Date.now() < cachedHltbSession.expiresAt) {
    return cachedHltbSession;
  }

  const candidateBases = ["/api/find", "/api/s", "/api/search/site", "/api/search"];

  try {
    const homeResp = await fetchWithEdgeTimeout(
      "https://howlongtobeat.com/",
      { headers: { "User-Agent": HLTB_CLIENT_UA, Referer: "https://howlongtobeat.com/" } },
      2800,
    );
    if (homeResp.ok) {
      const html = await homeResp.text();
      if (!/<title>\s*Client Challenge\s*<\/title>/i.test(html)) {
        const scripts = [...html.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)]
          .map((m) => m[1])
          .slice(0, 4);
        for (const sPath of scripts) {
          try {
            const jsResp = await fetchWithEdgeTimeout(
              `https://howlongtobeat.com${sPath}`,
              { headers: { "User-Agent": HLTB_CLIENT_UA } },
              2500,
            );
            if (!jsResp.ok) continue;
            const jsText = await jsResp.text();
            const mInit = jsText.match(/["'](\/api\/[a-zA-Z0-9_/]+)\/init\b/);
            if (mInit && mInit[1] && !candidateBases.includes(mInit[1])) {
              candidateBases.unshift(mInit[1]);
              break;
            }
          } catch {
            // ignore chunk error
          }
        }
      }
    }
  } catch {
    // usar candidateBases conocidos
  }

  for (const base of candidateBases) {
    for (const ua of [HLTB_CLIENT_UA, BROWSER_UA]) {
      try {
        const initUrl = `https://howlongtobeat.com${base}/init?t=${Date.now()}`;
        const r = await fetchWithEdgeTimeout(
          initUrl,
          {
            headers: {
              "User-Agent": ua,
              Accept: "application/json",
              Referer: "https://howlongtobeat.com/",
              Origin: "https://howlongtobeat.com",
            },
          },
          3000,
        );
        if (!r.ok) continue;
        const ct = (r.headers.get("content-type") || "").toLowerCase();
        const raw = await r.text();
        if (!ct.includes("json") && raw.trim().startsWith("<")) continue;
        const data = JSON.parse(raw);
        if (data && data.token) {
          cachedHltbSession = {
            base,
            ua,
            token: data.token,
            hpKey: data.hpKey || null,
            hpVal: data.hpVal ?? null,
            expiresAt: Date.now() + 10 * 60 * 1000,
          };
          return cachedHltbSession;
        }
      } catch {
        // probar siguiente endpoint
      }
    }
  }
  return null;
}

async function discoverHltbIdsViaSearchEnginesEdge(gameTitle) {
  const ids = [];
  const addId = (id) => {
    const clean = String(id || "").replace(/\D+/g, "");
    if (clean && !ids.includes(clean)) ids.push(clean);
  };
  const qStrict = `site:howlongtobeat.com/game "${gameTitle}"`;
  const qBroad = `site:howlongtobeat.com/game ${gameTitle}`;

  await Promise.allSettled([
    (async () => {
      const r = await fetchWithEdgeTimeout(
        `https://search.yahoo.com/search?p=${encodeURIComponent(qStrict)}`,
        { headers: { "User-Agent": BROWSER_UA } },
        3400,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/howlongtobeat\.com(?:%2F|\/)game(?:%2F|\/)(\d{1,8})\b/gi)) addId(m[1]);
    })(),
    (async () => {
      const r = await fetchWithEdgeTimeout(
        `https://www.bing.com/search?q=${encodeURIComponent(qBroad)}`,
        { headers: { "User-Agent": BROWSER_UA } },
        3400,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/howlongtobeat\.com\/game\/(\d{1,8})\b/gi)) addId(m[1]);
    })(),
    (async () => {
      const r = await fetchWithEdgeTimeout(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(qBroad)}`,
        { headers: { "User-Agent": BROWSER_UA } },
        3600,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/howlongtobeat\.com(?:%2F|\/)game(?:%2F|\/)(\d{1,8})\b/gi)) addId(m[1]);
    })(),
  ]);

  return ids.slice(0, 4);
}

async function handleHltbById(hltbId, corsHeaders) {
  try {
    const item = await fetchHltbFicheByIdEdge(hltbId, "");
    if (!item) return jsonResponse({ ok: false, notFound: true }, 200, corsHeaders);
    return jsonResponse({ ok: true, result: item, results: [item] }, 200, corsHeaders);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) }, 200, corsHeaders);
  }
}

async function handleHltbSearch(gameTitle, corsHeaders) {
  try {
    const cleanTitle = (gameTitle || "").trim();
    if (!cleanTitle) return jsonResponse({ ok: false, notFound: true }, 200, corsHeaders);

    // Si nos pasan directamente un ID numérico o URL /game/<id>, resolver ficha directa
    const directId =
      cleanTitle.match(/howlongtobeat\.com\/game\/(\d{1,8})\b/i)?.[1] ||
      (/^\d{2,8}$/.test(cleanTitle) ? cleanTitle : null);
    if (directId) {
      return handleHltbById(directId, corsHeaders);
    }

    // Vía 1: API oficial JSON de HLTB con token + honeypot dinámicos (/api/find/init -> POST /api/find)
    const session = await obtainHltbAuthSession();
    if (session) {
      const searchTerms = cleanTitle.split(/\s+/).filter(Boolean);
      const payload = {
        searchType: "games",
        searchTerms,
        searchPage: 1,
        size: 8,
        searchOptions: {
          games: {
            userId: 0,
            platform: "",
            sortCategory: "popular",
            rangeCategory: "main",
            rangeTime: { min: null, max: null },
            gameplay: { perspective: "", flow: "", genre: "", difficulty: "" },
            rangeYear: { min: "", max: "" },
            modifier: "",
          },
          users: { sortCategory: "postcount" },
          lists: { sortCategory: "follows" },
          filter: "",
          sort: 0,
          randomizer: 0,
        },
        useCache: true,
      };
      if (session.hpKey) {
        payload[session.hpKey] = session.hpVal;
      }

      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://howlongtobeat.com",
        Referer: "https://howlongtobeat.com/",
        "User-Agent": session.ua || HLTB_CLIENT_UA,
        "x-auth-token": session.token,
      };
      if (session.hpKey) {
        headers["x-hp-key"] = String(session.hpKey);
        headers["x-hp-val"] = String(session.hpVal ?? "");
      }

      const resp = await fetchWithEdgeTimeout(
        `https://howlongtobeat.com${session.base}`,
        { method: "POST", headers, body: JSON.stringify(payload) },
        4200,
      );

      if (resp.ok) {
        const raw = await resp.text();
        if (!raw.trim().startsWith("<")) {
          const data = JSON.parse(raw);
          const list = Array.isArray(data?.data) ? data.data : [];
          if (list.length > 0) {
            return jsonResponse(
              {
                ok: true,
                results: list.map((hit) => ({
                  hltbId: hit.game_id ? String(hit.game_id) : null,
                  name: hit.game_name,
                  releaseYear: hit.release_world || null,
                  main: hltbSecToHours(hit.comp_main),
                  main_extra: hltbSecToHours(hit.comp_plus),
                  completionist: hltbSecToHours(hit.comp_100),
                })),
              },
              200,
              corsHeaders,
            );
          }
        } else {
          cachedHltbSession = null;
        }
      } else if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
        cachedHltbSession = null;
      }
    }

    // Vía 2 (Respaldo anti-Fastly Client Challenge): descubrir IDs howlongtobeat.com/game/<id> y leer ficha
    const candidateIds = await discoverHltbIdsViaSearchEnginesEdge(cleanTitle);
    if (candidateIds.length > 0) {
      const fiches = (
        await Promise.all(candidateIds.slice(0, 3).map((id) => fetchHltbFicheByIdEdge(id, cleanTitle)))
      ).filter(Boolean);
      if (fiches.length > 0) {
        return jsonResponse({ ok: true, results: fiches }, 200, corsHeaders);
      }
    }

    return jsonResponse({ ok: false, notFound: true }, 200, corsHeaders);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) }, 200, corsHeaders);
  }
}

function toSlug(text) {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/['’`:.]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function quickSearchEngineLinks(query, timeoutMs = 3200) {
  const found = [];
  const seen = new Set();
  const add = (raw) => {
    try {
      const u = new URL(raw);
      const clean = `${u.origin}${u.pathname}`;
      if (!seen.has(clean)) {
        seen.add(clean);
        found.push(clean);
      }
    } catch {
      // ignore
    }
  };

  await Promise.allSettled([
    (async () => {
      const r = await fetchWithEdgeTimeout(
        `https://es.search.yahoo.com/search?p=${encodeURIComponent(query)}`,
        { headers: { "User-Agent": BROWSER_UA, "Accept-Language": "es-ES,es;q=0.95" } },
        timeoutMs,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          add(decodeURIComponent(m[1]));
        } catch {
          // ignore
        }
      }
    })(),
    (async () => {
      const r = await fetchWithEdgeTimeout(
        `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=es`,
        { headers: { "User-Agent": BROWSER_UA, "Accept-Language": "es-ES,es;q=0.95" } },
        timeoutMs,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/https?:\/\/(?:www\.)?(?:laps4\.com|gamerbase\.net|trofeospsn\.com|psnprofiles\.com|powerpyx\.com|vandal\.elespanol\.com)\/[^"'\s<>)]+/gi)) {
        add(m[0]);
      }
    })(),
  ]);

  return found;
}

async function handleTrophiesFastBundle(gameTitle, corsHeaders) {
  const cleanTitle = (gameTitle || "").trim();
  if (!cleanTitle) return jsonResponse({ ok: false, bundleVersion: 6 }, 200, corsHeaders);

  const slug = toSlug(cleanTitle);
  const out = {
    ok: true,
    bundleVersion: 6,
    exophase: null,
    spanishGuides: [],
    roadmapHtmls: [],
  };

  // 1) Sondeo directo inmediato de LaPS4 (/trofeos/<slug>-ps5/, -ps4/, <slug>/) y TrofeosPSN (/guia-platino/<slug>/)
  const directUrls = [
    `https://www.laps4.com/trofeos/${slug}-ps5/`,
    `https://www.laps4.com/trofeos/${slug}-ps4/`,
    `https://www.laps4.com/trofeos/${slug}/`,
    `https://trofeospsn.com/guia-platino/${slug}/`,
  ];

  const directProbeTask = Promise.allSettled(
    directUrls.map(async (u) => {
      const r = await fetchWithEdgeTimeout(
        u,
        { headers: { "User-Agent": BROWSER_UA, "Accept-Language": "es-ES,es;q=0.95" }, redirect: "follow" },
        5800,
      );
      if (r.ok) {
        const html = await r.text();
        if (html.length > 2000 && !/error 404|p[áa]gina no encontrada/i.test(html.slice(0, 3000))) {
          out.spanishGuides.push({ url: r.url || u, html });
        }
      }
    }),
  );

  // 2) Búsqueda paralela de GamerBase (/guias/<slug>-<id>), hilos del foro LaPS4 y PSNProfiles (?lang=es)
  const searchGuidesTask = (async () => {
    const links = await quickSearchEngineLinks(
      `"${cleanTitle}" trofeos (site:gamerbase.net/guias OR site:laps4.com/trofeos OR site:laps4.com/comunidad/threads OR site:trofeospsn.com/guia-platino OR site:psnprofiles.com/trophies)`,
      3200,
    );
    const toFetch = [];
    for (const u of links) {
      if (directUrls.includes(u)) continue;
      if (/psnprofiles\.com\/trophies\//i.test(u)) {
        toFetch.push(`${u.split("?")[0]}?lang=es`);
      } else if (
        /(?:gamerbase\.net\/guias\/|laps4\.com\/(?:trofeos|comunidad\/threads)\/|trofeospsn\.com\/guia-platino\/)/i.test(u)
      ) {
        toFetch.push(u);
      }
      if (toFetch.length >= 3) break;
    }

    await Promise.allSettled(
      toFetch.map(async (u) => {
        const r = await fetchWithEdgeTimeout(
          u,
          { headers: { "User-Agent": BROWSER_UA, "Accept-Language": "es-ES,es;q=0.95" }, redirect: "follow" },
          5800,
        );
        if (r.ok) {
          const html = await r.text();
          if (html.length > 2000 && !/error 404|p[áa]gina no encontrada|attention required/i.test(html.slice(0, 3000))) {
            out.spanishGuides.push({ url: r.url || u, html });
          }
        }
      }),
    );
  })();

  // 3) Roadmap de Datos del Platino (PowerPyx / PSNProfiles Guide) para Dificultad X/10, Horas y Partidas
  const roadmapTask = (async () => {
    const links = await quickSearchEngineLinks(
      `"${cleanTitle}" ("trophy guide" OR "estimated trophy difficulty") (site:powerpyx.com OR site:psnprofiles.com/guide)`,
      2800,
    );
    const valid = links.filter((u) => /(?:powerpyx\.com\/.*trophy-guide|psnprofiles\.com\/guide\/)/i.test(u));
    if (valid[0]) {
      try {
        const r = await fetchWithEdgeTimeout(valid[0], { headers: { "User-Agent": BROWSER_UA } }, 4500);
        if (r.ok) {
          out.roadmapHtmls.push({ url: valid[0], html: await r.text() });
        }
      } catch {
        // ignore
      }
    }
  })();

  await Promise.allSettled([directProbeTask, searchGuidesTask, roadmapTask]);
  return jsonResponse(out, 200, corsHeaders);
}

export default {
  async fetch(request, env) {
    const corsHeaders = buildCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (env && env.ALLOWED_ORIGIN && String(env.ALLOWED_ORIGIN).trim() !== "*") {
      const origin = request.headers.get("Origin");
      if (origin && origin !== String(env.ALLOWED_ORIGIN).trim()) {
        return jsonResponse({ ok: false, error: "Origen bloqueado por ALLOWED_ORIGIN" }, 403, corsHeaders);
      }
    }

    const reqUrl = new URL(request.url);

    if (reqUrl.searchParams.get("ping") === "1") {
      const kv = getVaultKv(env);
      return jsonResponse(
        {
          ok: true,
          service: "guias-downloader-worker-vault-v9", chunkingSupported: true,
          kvBound: Boolean(kv),
          secretConfigured: Boolean(env && env.SYNC_SECRET && String(env.SYNC_SECRET).trim().length >= 6),
          timestamp: new Date().toISOString(),
        },
        200,
        corsHeaders,
      );
    }

    if (reqUrl.searchParams.get("vault") === "1" || reqUrl.pathname.endsWith("/vault")) {
      return handleEncryptedVault(request, reqUrl, env, corsHeaders);
    }

    if (reqUrl.searchParams.get("trophies_fast") === "1") {
      return handleTrophiesFastBundle(reqUrl.searchParams.get("q") || "", corsHeaders);
    }

    const hltbIdParam = reqUrl.searchParams.get("hltb_id");
    if (hltbIdParam) {
      return handleHltbById(hltbIdParam, corsHeaders);
    }

    const hltbQuery = reqUrl.searchParams.get("hltb");
    if (hltbQuery) {
      return handleHltbSearch(hltbQuery, corsHeaders);
    }

    let target = reqUrl.searchParams.get("url");
    if (!target && /^\/https?:\/\//i.test(reqUrl.pathname)) {
      target = reqUrl.pathname.slice(1) + reqUrl.search;
    }

    if (!target || !/^https?:\/\//i.test(target)) {
      const kv = getVaultKv(env);
      return jsonResponse(
        {
          ok: true,
          service: "guias-downloader-worker-vault-v9", chunkingSupported: true,
          kvBound: Boolean(kv),
          secretConfigured: Boolean(env && env.SYNC_SECRET && String(env.SYNC_SECRET).trim().length >= 6),
          usage: "?url=https://... | ?trophies_fast=1&q=... | ?hltb=... | ?hltb_id=... | ?ping=1 | ?vault=1",
        },
        200,
        corsHeaders,
      );
    }

    let targetOrigin = "";
    try {
      targetOrigin = new URL(target).origin + "/";
    } catch {
      targetOrigin = "";
    }

    const upstreamHeaders = {
      "User-Agent": BROWSER_UA,
      "Accept-Language": "es-ES,es;q=0.95,en;q=0.7",
    };
    let targetHostname = "";
    try {
      targetHostname = new URL(target).hostname.toLowerCase();
    } catch {
      targetHostname = "";
    }
    const isAllowedAiPostHost =
      targetHostname === "integrate.api.nvidia.com" ||
      targetHostname === "api.groq.com" ||
      targetHostname === "api.mistral.ai";

    if (targetOrigin && !target.includes("steamgriddb.com") && !isAllowedAiPostHost) {
      upstreamHeaders["Referer"] = targetOrigin;
    }

    const bearerParam = reqUrl.searchParams.get("_bearer");
    const authHeader = request.headers.get("Authorization");
    if (bearerParam) {
      upstreamHeaders["Authorization"] = "Bearer " + bearerParam;
    } else if (authHeader) {
      upstreamHeaders["Authorization"] = authHeader;
    }

    const accept = request.headers.get("Accept");
    if (accept) upstreamHeaders["Accept"] = accept;

    const contentType = request.headers.get("Content-Type");
    if (contentType && request.method === "POST" && isAllowedAiPostHost) {
      upstreamHeaders["Content-Type"] = contentType;
    }

    const forwardMethod =
      request.method === "POST" && isAllowedAiPostHost
        ? "POST"
        : request.method === "HEAD"
          ? "HEAD"
          : "GET";

    try {
      const upstream = await fetch(target, {
        method: forwardMethod,
        headers: upstreamHeaders,
        ...(forwardMethod === "POST" ? { body: await request.text() } : {}),
        redirect: "follow",
      });

      const headers = new Headers(upstream.headers);
      for (const [k, v] of Object.entries(corsHeaders)) {
        headers.set(k, v);
      }
      headers.set("Access-Control-Expose-Headers", "*");
      headers.delete("Content-Security-Policy");
      headers.delete("Content-Security-Policy-Report-Only");
      headers.delete("X-Frame-Options");
      headers.delete("Cross-Origin-Resource-Policy");
      headers.delete("Set-Cookie");

      return new Response(upstream.body, {
        status: upstream.status,
        headers,
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: String(err && err.message ? err.message : err) },
        502,
        corsHeaders,
      );
    }
  },
};
