/**
 * Guías Downloader — Cloudflare Worker Unificado v6:
 *   1. Proxy CORS de alta velocidad con Referer inteligente y soporte es-ES.
 *   2. Agregador Rápido de Trofeos en Español (?trophies_fast=1&q=...):
 *      sondea en paralelo directo LaPS4 (/trofeos/<slug>-ps5|-ps4/), GamerBase (/guias/...),
 *      TrofeosPSN, PSNProfiles (?lang=es) y roadmaps de Datos del Platino con tiempo suficiente
 *      para páginas grandes (guías de +100 trofeos).
 *   3. Buscador directo de HowLongToBeat (?hltb=...).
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
  const targetKey = usePrevBackup ? VAULT_BACKUP_KEY : VAULT_PRIMARY_KEY;

  if (request.method === "GET") {
    const rawEnvelope = await kv.get(targetKey);
    if (!rawEnvelope) {
      return jsonResponse({ ok: true, empty: true, envelope: null }, 200, corsHeaders);
    }
    try {
      const parsed = JSON.parse(rawEnvelope);
      return jsonResponse({ ok: true, empty: false, envelope: parsed }, 200, corsHeaders);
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
      return jsonResponse({ ok: false, error: "Tamaño de paquete inválido (máximo 24 MB)." }, 413, corsHeaders);
    }

    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return jsonResponse({ ok: false, error: "Formato JSON inválido." }, 400, corsHeaders);
    }

    if (!parsed || parsed.alg !== "AES-256-GCM" || !parsed.ct || !parsed.iv || !parsed.salt) {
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
      await kv.put(VAULT_BACKUP_KEY, existing);
    }

    const savedAt = new Date().toISOString();
    await kv.put(
      VAULT_PRIMARY_KEY,
      JSON.stringify({
        ...parsed,
        serverSavedAt: savedAt,
      }),
    );

    return jsonResponse(
      {
        ok: true,
        savedAt,
        hadPreviousBackup: Boolean(existing),
      },
      200,
      corsHeaders,
    );
  }

  if (request.method === "DELETE") {
    await kv.delete(VAULT_PRIMARY_KEY);
    if (reqUrl.searchParams.get("all") === "1") {
      await kv.delete(VAULT_BACKUP_KEY);
    }
    return jsonResponse({ ok: true, deleted: true }, 200, corsHeaders);
  }

  return jsonResponse({ ok: false, error: "Método HTTP no soportado." }, 405, corsHeaders);
}

async function handleHltbSearch(gameTitle, corsHeaders) {
  try {
    const searchTerms = gameTitle.trim().split(/\s+/).filter(Boolean);
    const payload = {
      searchType: "games",
      searchTerms,
      searchPage: 1,
      size: 5,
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

    let apiPath = "/api/search";
    try {
      const homeResp = await fetchWithEdgeTimeout("https://howlongtobeat.com/", {
        headers: { "User-Agent": BROWSER_UA },
      }, 3000);
      const html = await homeResp.text();
      const scriptMatch = html.match(/src="(\/_next\/static\/chunks\/pages\/_app-[^"]+\.js)"/);
      if (scriptMatch) {
        const jsResp = await fetchWithEdgeTimeout(`https://howlongtobeat.com${scriptMatch[1]}`, {}, 3000);
        const jsText = await jsResp.text();
        const endpointMatch = jsText.match(/fetch\s*\(\s*["'](\/api\/[a-zA-Z0-9_/]+)["']/);
        if (endpointMatch && endpointMatch[1]) apiPath = endpointMatch[1];
      }
    } catch {
      // fallback /api/search
    }

    const resp = await fetchWithEdgeTimeout(`https://howlongtobeat.com${apiPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://howlongtobeat.com",
        Referer: "https://howlongtobeat.com/",
        "User-Agent": BROWSER_UA,
      },
      body: JSON.stringify(payload),
    }, 3800);

    if (!resp.ok) return jsonResponse({ ok: false, status: resp.status }, 200, corsHeaders);
    const data = await resp.json();
    const list = Array.isArray(data?.data) ? data.data : [];
    if (!list.length) return jsonResponse({ ok: false, notFound: true }, 200, corsHeaders);

    const toHours = (sec) => (sec && sec > 0 ? Math.round((sec / 3600) * 10) / 10 : null);
    return jsonResponse(
      {
        ok: true,
        results: list.map((hit) => ({
          hltbId: hit.game_id,
          name: hit.game_name,
          releaseYear: hit.release_world || null,
          main: toHours(hit.comp_main),
          main_extra: toHours(hit.comp_plus),
          completionist: toHours(hit.comp_100),
        })),
      },
      200,
      corsHeaders,
    );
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
          service: "guias-downloader-worker-vault-v7",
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
          service: "guias-downloader-worker-vault-v7",
          kvBound: Boolean(kv),
          secretConfigured: Boolean(env && env.SYNC_SECRET && String(env.SYNC_SECRET).trim().length >= 6),
          usage: "?url=https://... | ?trophies_fast=1&q=... | ?hltb=... | ?ping=1 | ?vault=1",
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
