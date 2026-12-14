/**
 * Guías Downloader — Cloudflare Worker Unificado:
 *   1. Proxy CORS de alta velocidad (Eliteguías, SteamGridDB con _bearer / Authorization, Metacritic, HLTB, TrofeosPSN).
 *   2. Bóveda Cifrada Zero-Knowledge PC ↔ Móvil en Cloudflare KV (AES-256-GCM):
 *      - Binding KV requerido en Settings → Bindings: GUIAS_KV
 *      - Variable Secreta requerida en Settings → Variables and Secrets: SYNC_SECRET
 *      - Variable opcional: ALLOWED_ORIGIN (por defecto "*" permite tu GitHub Pages y localhost)
 */

const VAULT_PRIMARY_KEY = "guias_downloader_vault_v1";
const VAULT_BACKUP_KEY = "guias_downloader_vault_v1_prev";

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

// Comparación en tiempo constante (Timing-Safe) para Cerradura 1 (SYNC_SECRET)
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

    // 1. Diagnóstico de salud y estado de Bóveda KV (?ping=1)
    if (reqUrl.searchParams.get("ping") === "1") {
      const kv = getVaultKv(env);
      return jsonResponse(
        {
          ok: true,
          service: "guias-downloader-worker-vault-v2",
          kvBound: Boolean(kv),
          secretConfigured: Boolean(env && env.SYNC_SECRET && String(env.SYNC_SECRET).trim().length >= 6),
          timestamp: new Date().toISOString(),
        },
        200,
        corsHeaders,
      );
    }

    // 2. Bóveda Cifrada Zero-Knowledge PC ↔ Móvil (?vault=1 o /vault)
    if (reqUrl.searchParams.get("vault") === "1" || reqUrl.pathname.endsWith("/vault")) {
      return handleEncryptedVault(request, reqUrl, env, corsHeaders);
    }

    // 3. Proxy CORS para guías, portadas SteamGridDB, Metacritic, HLTB y TrofeosPSN (?url=https://...)
    let target = reqUrl.searchParams.get("url");
    if (!target && /^\/https?:\/\//i.test(reqUrl.pathname)) {
      target = reqUrl.pathname.slice(1) + reqUrl.search;
    }

    if (!target || !/^https?:\/\//i.test(target)) {
      const kv = getVaultKv(env);
      return jsonResponse(
        {
          ok: true,
          service: "guias-downloader-worker-vault-v2",
          kvBound: Boolean(kv),
          secretConfigured: Boolean(env && env.SYNC_SECRET && String(env.SYNC_SECRET).trim().length >= 6),
          usage: "?url=https://... | ?ping=1 | ?vault=1",
        },
        200,
        corsHeaders,
      );
    }

    const upstreamHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    };

    const bearerParam = reqUrl.searchParams.get("_bearer");
    const authHeader = request.headers.get("Authorization");
    if (bearerParam) {
      upstreamHeaders["Authorization"] = "Bearer " + bearerParam;
    } else if (authHeader) {
      upstreamHeaders["Authorization"] = authHeader;
    }

    const accept = request.headers.get("Accept");
    if (accept) upstreamHeaders["Accept"] = accept;

    try {
      const upstream = await fetch(target, {
        method: request.method === "HEAD" ? "HEAD" : "GET",
        headers: upstreamHeaders,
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
