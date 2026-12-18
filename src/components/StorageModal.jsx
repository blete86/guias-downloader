import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Cloud,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  Heart,
  History,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  Sparkles,
  Stethoscope,
  Trash2,
  Zap,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { cleanNonFavoriteCache, clearCacheStores, getStorageStats } from "../lib/db";
import { fetchText, getCustomProxy, normalizeWorkerProxyUrl, setCustomProxy } from "../lib/http";
import { buildLiveGuidesIndex } from "../lib/api";
import {
  getSteamGridDbApiKey,
  searchSteamGridDbGames,
  setSteamGridDbApiKey,
} from "../lib/steamGridDb";
import {
  diagnoseCloudVault,
  getCloudSyncStatus,
  loadCloudCredentials,
  onCloudSyncStateChange,
  runEncryptedCloudSync,
  saveCloudCredentials,
} from "../lib/cloudSync";
import { cn } from "../lib/utils";

export const WORKER_SNIPPET = `/**
 * Guías Downloader — Cloudflare Worker Unificado v4:
 *   1. Proxy CORS de alta velocidad con Referer inteligente y soporte es-ES (LaPS4, GamerBase, Exophase ES, PSNProfiles ES, SteamGridDB).
 *   2. Descubridor directo en el borde para Trofeos en Español (?trophies_discover=1&q=...).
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
    const searchTerms = gameTitle.trim().split(/\\s+/).filter(Boolean);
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
      const homeResp = await fetch("https://howlongtobeat.com/", {
        headers: { "User-Agent": BROWSER_UA },
      });
      const html = await homeResp.text();
      const scriptMatch = html.match(/src="(\\/_next\\/static\\/chunks\\/pages\\/_app-[^"]+\\.js)"/);
      if (scriptMatch) {
        const jsResp = await fetch(\`https://howlongtobeat.com\${scriptMatch[1]}\`);
        const jsText = await jsResp.text();
        const endpointMatch = jsText.match(/fetch\\s*\\(\\s*["'](\\/api\\/[a-zA-Z0-9_/]+)["']/);
        if (endpointMatch && endpointMatch[1]) apiPath = endpointMatch[1];
      }
    } catch {
      // fallback /api/search
    }

    const resp = await fetch(\`https://howlongtobeat.com\${apiPath}\`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://howlongtobeat.com",
        Referer: "https://howlongtobeat.com/",
        "User-Agent": BROWSER_UA,
      },
      body: JSON.stringify(payload),
    });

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
    .replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/['’\`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function extractLinksFromSearchEngine(query, domainPattern) {
  const found = [];
  const seen = new Set();
  const add = (raw) => {
    try {
      const u = new URL(raw);
      if (!domainPattern.test(u.hostname)) return;
      const clean = \`\${u.origin}\${u.pathname}\`;
      if (!seen.has(clean)) {
        seen.add(clean);
        found.push(clean);
      }
    } catch {
      // ignore
    }
  };

  // Yahoo ES + Bing en paralelo desde el borde de Cloudflare
  const engines = [
    \`https://es.search.yahoo.com/search?p=\${encodeURIComponent(query)}\`,
    \`https://www.bing.com/search?q=\${encodeURIComponent(query)}&setlang=es\`,
  ];

  await Promise.allSettled(
    engines.map(async (engUrl) => {
      const r = await fetch(engUrl, {
        headers: {
          "User-Agent": BROWSER_UA,
          "Accept-Language": "es-ES,es;q=0.95",
          Accept: "text/html,application/xhtml+xml",
        },
      });
      if (!r.ok) return;
      const html = await r.text();
      // Yahoo envuelve enlaces en RU=https%3A%2F%2F...
      for (const m of html.matchAll(/RU=(https?%3A%2F%2F[^/&"']+)/gi)) {
        try {
          add(decodeURIComponent(m[1]));
        } catch {
          // ignore
        }
      }
      for (const m of html.matchAll(/https?:\\/\\/(?:www\\.)?(?:laps4\\.com|gamerbase\\.net|exophase\\.com|psnprofiles\\.com)\\/[^"'\\s<>)]+/gi)) {
        add(m[0]);
      }
    }),
  );

  return found;
}

async function handleTrophiesDiscover(gameTitle, corsHeaders) {
  const cleanTitle = (gameTitle || "").trim();
  const slug = toSlug(cleanTitle);
  const out = {
    ok: true,
    laps4: [],
    gamerbase: [],
    exophaseEs: [],
    psnprofilesEs: [],
  };

  if (!cleanTitle) return jsonResponse(out, 200, corsHeaders);

  const directLaps4Candidates = [
    \`https://www.laps4.com/trofeos/\${slug}-ps5/\`,
    \`https://www.laps4.com/trofeos/\${slug}-ps4/\`,
    \`https://www.laps4.com/trofeos/\${slug}/\`,
    \`https://www.laps4.com/trofeos/trofeos-\${slug}/\`,
  ];

  await Promise.allSettled([
    // 1) Sondeo directo ultrarrápido de rutas /trofeos/<slug>-ps5|-ps4/ en LaPS4
    Promise.allSettled(
      directLaps4Candidates.map(async (u) => {
        const r = await fetch(u, {
          method: "GET",
          headers: { "User-Agent": BROWSER_UA, "Accept-Language": "es-ES,es;q=0.95" },
          redirect: "follow",
        });
        if (r.ok && r.url && r.url.includes("/trofeos/")) {
          const sample = (await r.text()).slice(0, 3500);
          if (!/no encontrada|error 404/i.test(sample)) {
            out.laps4.push(r.url);
          }
        }
      }),
    ),
    // 2) Búsqueda de hilos/guías en LaPS4 (incluyendo guías paso a paso del foro)
    extractLinksFromSearchEngine(\`site:laps4.com trofeos "\${cleanTitle}"\`, /laps4\\.com$/i).then((urls) => {
      for (const u of urls) {
        if (/\\/(?:trofeos|comunidad\\/threads)\\//i.test(u) && !out.laps4.includes(u)) {
          out.laps4.push(u);
        }
      }
    }),
    // 3) Búsqueda de guías /guias/<slug>-<id> en GamerBase.net
    extractLinksFromSearchEngine(\`site:gamerbase.net/guias "\${cleanTitle}"\`, /gamerbase\\.net$/i).then((urls) => {
      for (const u of urls) {
        if (/\\/guias\\/[a-z0-9-]+/i.test(u) && !out.gamerbase.includes(u)) {
          out.gamerbase.push(u);
        }
      }
    }),
    // 4) API pública de Exophase -> genera enlaces directos en ESPAÑOL (/trophies/es/)
    (async () => {
      const exoRes = await fetch(
        \`https://api.exophase.com/public/archive/games?q=\${encodeURIComponent(cleanTitle)}\`,
        { headers: { "User-Agent": BROWSER_UA, Accept: "application/json" } },
      );
      if (exoRes.ok) {
        const exoJson = await exoRes.json();
        const list = exoJson?.games?.list || exoJson?.list || [];
        for (const g of list) {
          const plat = JSON.stringify(g?.platforms || g?.console || "").toLowerCase();
          if (!/ps5|ps4|psn|playstation/.test(plat) && !/-ps5|-ps4|-psn/i.test(g?.endpoint_awards || g?.url || "")) {
            continue;
          }
          const rawUrl = g?.url || "";
          if (rawUrl && rawUrl.includes("exophase.com/game/")) {
            const esUrl = rawUrl.replace(/\\/trophies\\/?.*$/i, "/trophies/es/").replace(/\\/?$/, (m) => (rawUrl.includes("/trophies") ? m : "/trophies/es/"));
            if (!out.exophaseEs.includes(esUrl)) out.exophaseEs.push(esUrl);
          }
        }
      }
    })(),
    // 5) Respaldo PSNProfiles forzando español (?lang=es)
    extractLinksFromSearchEngine(\`site:psnprofiles.com/trophies "\${cleanTitle}"\`, /psnprofiles\\.com$/i).then((urls) => {
      for (const u of urls) {
        if (/\\/trophies\\//i.test(u)) {
          const esU = \`\${u.split("?")[0]}?lang=es\`;
          if (!out.psnprofilesEs.includes(esU)) out.psnprofilesEs.push(esU);
        }
      }
    }),
  ]);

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
          service: "guias-downloader-worker-vault-v4",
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

    if (reqUrl.searchParams.get("trophies_discover") === "1") {
      return handleTrophiesDiscover(reqUrl.searchParams.get("q") || "", corsHeaders);
    }

    const hltbQuery = reqUrl.searchParams.get("hltb");
    if (hltbQuery) {
      return handleHltbSearch(hltbQuery, corsHeaders);
    }

    let target = reqUrl.searchParams.get("url");
    if (!target && /^\\/https?:\\/\\//i.test(reqUrl.pathname)) {
      target = reqUrl.pathname.slice(1) + reqUrl.search;
    }

    if (!target || !/^https?:\\/\\//i.test(target)) {
      const kv = getVaultKv(env);
      return jsonResponse(
        {
          ok: true,
          service: "guias-downloader-worker-vault-v4",
          kvBound: Boolean(kv),
          secretConfigured: Boolean(env && env.SYNC_SECRET && String(env.SYNC_SECRET).trim().length >= 6),
          usage: "?url=https://... | ?trophies_discover=1&q=... | ?hltb=... | ?ping=1 | ?vault=1",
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
    if (targetOrigin && !target.includes("steamgriddb.com")) {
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
};`;

export default function StorageModal({
  open,
  onClose,
  onMemoryChanged,
  focusSyncSection = false,
  onSyncMessage,
}) {
  const [stats, setStats] = useState(null);
  const [proxyUrl, setProxyUrl] = useState("");
  const [sgdbKey, setSgdbKey] = useState("");
  const [showSgdbKey, setShowSgdbKey] = useState(false);

  // Estado de Bloque 3: Sincronización Cifrada PC <-> Móvil (Zero-Knowledge AES-256)
  const [syncToken, setSyncToken] = useState("");
  const [masterPass, setMasterPass] = useState("");
  const [rememberMaster, setRememberMaster] = useState(true);
  const [includeApis, setIncludeApis] = useState(true);
  const [showCloudSecrets, setShowCloudSecrets] = useState(false);
  const [syncStatus, setSyncStatus] = useState(() => getCloudSyncStatus());
  const [syncFeedback, setSyncFeedback] = useState(null);

  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [msg, setMsg] = useState(null);

  const syncSectionRef = useRef(null);
  const tokenInputRef = useRef(null);

  const loadAll = async () => {
    const s = await getStorageStats();
    setStats(s);
    setProxyUrl(getCustomProxy());
    setSgdbKey(getSteamGridDbApiKey());

    const creds = loadCloudCredentials();
    setSyncToken(creds.syncToken || "");
    setMasterPass(creds.masterPass || "");
    setRememberMaster(creds.rememberMaster);
    setIncludeApis(creds.includeApis);
    setSyncStatus(getCloudSyncStatus());
  };

  useEffect(() => {
    return onCloudSyncStateChange((st) => {
      setSyncStatus(st);
    });
  }, []);

  useEffect(() => {
    if (open) {
      setMsg(null);
      setSyncFeedback(null);
      setCopied(false);
      setConfirmResetAll(false);
      setShowCloudSecrets(false);
      loadAll().then(() => {
        if (focusSyncSection) {
          setTimeout(() => {
            syncSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            tokenInputRef.current?.focus();
          }, 120);
        }
      });
    }
  }, [open, focusSyncSection]);

  const persistWorkerAndCloudInputs = () => {
    const normalizedWorker = normalizeWorkerProxyUrl(proxyUrl);
    setProxyUrl(normalizedWorker);
    setCustomProxy(normalizedWorker);

    saveCloudCredentials({
      syncToken,
      masterPass,
      rememberMaster,
      includeApis,
    });

    setSyncStatus(getCloudSyncStatus());
    return {
      workerBaseUrl: normalizedWorker,
      syncToken: syncToken.trim(),
      masterPass: masterPass.trim(),
      rememberMaster,
      includeApis,
    };
  };

  const handleSaveCloudCredentials = () => {
    const saved = persistWorkerAndCloudInputs();
    if (!saved.workerBaseUrl) {
      setSyncFeedback({ tone: "warn", text: "Pega también arriba la URL de tu Cloudflare Worker (https://...workers.dev)." });
      return;
    }
    if (!saved.syncToken) {
      setSyncFeedback({ tone: "warn", text: "Introduce el Token del Worker (SYNC_SECRET) en Cerradura 1." });
      return;
    }
    if (!saved.masterPass || saved.masterPass.length < 8) {
      setSyncFeedback({ tone: "warn", text: "La Contraseña Maestra (Cerradura 2) debe tener al menos 8 caracteres." });
      return;
    }
    setSyncFeedback({
      tone: "ok",
      text: "🔒 Credenciales guardadas localmente. Ya puedes pulsar «Sincronizar Ahora» o usar el botón de la cabecera.",
    });
  };

  const handleDiagnoseVault = async () => {
    const creds = persistWorkerAndCloudInputs();
    setBusy(true);
    setSyncFeedback({ tone: "info", text: "Diagnosticando conexión con tu Worker y Bóveda KV en Cloudflare…" });
    try {
      const report = await diagnoseCloudVault(creds);
      setSyncFeedback({ tone: "ok", text: report });
    } catch (err) {
      setSyncFeedback({ tone: "err", text: err?.message || "Error al diagnosticar la bóveda KV." });
    } finally {
      setBusy(false);
    }
  };

  const handleRunSyncMode = async (mode) => {
    const creds = persistWorkerAndCloudInputs();
    setBusy(true);
    const loadingText =
      mode === "push"
        ? "🔒 Cifrando con AES-256-GCM y subiendo copia a Cloudflare KV…"
        : mode === "pull"
          ? "☁️ Descargando y descifrando bóveda desde Cloudflare KV…"
          : mode === "restore-prev"
            ? "⏪ Recuperando copia previa de respaldo desde Cloudflare KV…"
            : "☁️ Sincronizando y fusionando datos cifrados PC ↔ Móvil…";
    setSyncFeedback({ tone: "info", text: loadingText });

    try {
      const resultMsg = await runEncryptedCloudSync(mode, creds);
      await loadAll();
      onMemoryChanged?.();
      onSyncMessage?.(resultMsg);
      setSyncFeedback({ tone: "ok", text: resultMsg });
    } catch (err) {
      setSyncFeedback({ tone: "err", text: err?.message || "Error en la sincronización cifrada." });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSgdbKey = async () => {
    const clean = (sgdbKey || "").trim();
    setSteamGridDbApiKey(clean);
    if (!clean) {
      setMsg("API Key de SteamGridDB eliminada del almacenamiento local.");
      return;
    }
    setBusy(true);
    setMsg("Guardando en local y verificando API Key de SteamGridDB…");
    try {
      const test = await searchSteamGridDbGames("Elden Ring", clean);
      setMsg(
        `API Key de SteamGridDB guardada solo en local y verificada (${test.length} resultados de prueba).`,
      );
    } catch (err) {
      setMsg(`Clave guardada en local (aviso en prueba: ${err?.message || "red"})`);
    } finally {
      setBusy(false);
    }
  };

  const handleClearSgdbKey = () => {
    setSteamGridDbApiKey("");
    setSgdbKey("");
    setMsg("API Key de SteamGridDB borrada de este navegador.");
  };

  const handleSaveAndTestProxy = async () => {
    const clean = normalizeWorkerProxyUrl(proxyUrl);
    setProxyUrl(clean);
    setCustomProxy(clean);
    setSyncStatus(getCloudSyncStatus());
    setBusy(true);
    setMsg(clean ? "Probando tu Cloudflare Worker…" : "Probando pasarelas automáticas…");
    try {
      const t0 = performance.now();
      await fetchText("https://www.eliteguias.com/guias/guias.php", { timeoutMs: 10000 });
      const ms = Math.round(performance.now() - t0);
      setMsg(`✅ Worker conectado y verificado en ${ms} ms.`);
    } catch (err) {
      setMsg(`Aviso en prueba: ${err?.message || "No se pudo conectar"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyWorker = async () => {
    try {
      await navigator.clipboard.writeText(WORKER_SNIPPET);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      setMsg("Copia el archivo scripts/cloudflare-worker-proxy.js del proyecto.");
    }
  };

  const handleRebuildIndex = async () => {
    setBusy(true);
    setMsg("Actualizando índice de guías en IndexedDB…");
    try {
      const list = await buildLiveGuidesIndex((done, total) => {
        setMsg(`Descargando índice alfabético (${done}/${total})…`);
      });
      await loadAll();
      onMemoryChanged?.();
      setMsg(`Índice actualizado: ${list.length} guías guardadas en local.`);
    } catch (err) {
      setMsg(`Error: ${err?.message || "No se pudo actualizar"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSmartCleanMemory = async () => {
    setBusy(true);
    setConfirmResetAll(false);
    try {
      const freedMb = stats?.nonFavPdfMb || 0;
      await cleanNonFavoriteCache();
      await loadAll();
      onMemoryChanged?.();
      setMsg(
        `Memoria temporal liberada (${freedMb} MB liberados). Tus Favoritos y sus PDFs siguen disponibles sin regenerar.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleClearEverything = async () => {
    if (!confirmResetAll) {
      setConfirmResetAll(true);
      setMsg("Pulsa de nuevo 'Confirmar borrado total' si también quieres eliminar tus Favoritos locales.");
      return;
    }
    setBusy(true);
    try {
      await clearCacheStores({ includeFavorites: true, clearIndex: false });
      setConfirmResetAll(false);
      await loadAll();
      onMemoryChanged?.();
      setMsg("Toda la memoria caché y los Favoritos locales se han vaciado.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl p-6 max-h-[92vh] overflow-y-auto" data-testid="storage-settings-modal">
        <div className="flex items-center gap-2.5 text-cyan-400">
          <Database className="h-5 w-5" />
          <DialogTitle className="font-heading text-xl font-black uppercase tracking-tight text-white">
            Configuración, Memoria y Sincronización
          </DialogTitle>
        </div>
        <DialogDescription className="mt-1 text-xs text-slate-400">
          Gestiona IndexedDB, tus claves locales y la sincronización cifrada entre tu PC y tu móvil.
        </DialogDescription>

        {/* BLOQUE 1: MEMORIA LOCAL INDEXEDDB */}
        <div className="mt-4 rounded-2xl border border-cyan-500/20 bg-[#070a10]/75 p-4 space-y-3">
          <h3 className="flex items-center gap-2 text-xs font-mono2 font-bold uppercase tracking-wider text-cyan-400">
            <HardDrive className="h-3.5 w-3.5" /> 1. Memoria Local (IndexedDB)
          </h3>

          <div className="grid grid-cols-4 gap-2.5 text-center">
            <div className="rounded-xl border border-cyan-500/20 bg-[#0b111c] p-2.5">
              <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Índice</p>
              <p className="mt-1 font-heading text-xl font-black text-cyan-400">{stats?.guidesCount ?? "—"}</p>
            </div>
            <div className="rounded-xl border border-pink-500/25 bg-pink-500/5 p-2.5">
              <p className="text-[10px] font-mono2 uppercase tracking-wider text-pink-300">Favoritos</p>
              <p className="mt-1 font-heading text-xl font-black text-pink-400">{stats?.favoritesCount ?? 0}</p>
            </div>
            <div className="rounded-xl border border-cyan-500/20 bg-[#0b111c] p-2.5">
              <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Fichas</p>
              <p className="mt-1 font-heading text-xl font-black text-fuchsia-400">{stats?.gamesCount ?? "—"}</p>
            </div>
            <div className="rounded-xl border border-cyan-500/20 bg-[#0b111c] p-2.5">
              <p className="text-[10px] font-mono2 uppercase tracking-wider text-slate-400">PDFs</p>
              <p className="mt-1 font-heading text-xl font-black text-emerald-400">{stats?.pdfsCount ?? "—"}</p>
            </div>
          </div>

          <div className="rounded-xl border border-cyan-500/15 bg-[#0b111c]/80 p-3 text-xs space-y-1.5">
            <div className="flex items-center justify-between text-slate-300">
              <span className="flex items-center gap-1.5">
                <Heart className="h-3.5 w-3.5 text-pink-400" /> Protegido en Favoritos ({stats?.favPdfsCount ?? 0} PDF):
              </span>
              <span className="font-mono2 font-bold text-pink-300">{stats?.favPdfMb ?? 0} MB</span>
            </div>
            <div className="flex items-center justify-between text-slate-300">
              <span className="flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-amber-400" /> Caché temporal ({stats?.nonFavGamesCount ?? 0} fichas · {stats?.nonFavPdfsCount ?? 0} PDF):
              </span>
              <span className="font-mono2 font-bold text-amber-300">{stats?.nonFavPdfMb ?? 0} MB</span>
            </div>
            {stats?.quotaUsageMb != null && (
              <div className="flex items-center justify-between border-t border-cyan-500/10 pt-1.5 text-[11px] text-slate-400">
                <span>Uso total en navegador:</span>
                <span className="font-mono2">
                  {stats.quotaUsageMb} MB{stats.quotaTotalMb ? ` / ${stats.quotaTotalMb} MB` : ""}
                </span>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <button
              type="button"
              data-testid="smart-clean-memory-button"
              disabled={busy}
              onClick={handleSmartCleanMemory}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              Limpiar memoria temporal (Conserva Favoritos)
            </button>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleRebuildIndex}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-cyan-500/40 px-3 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/15 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Actualizar índice
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleClearEverything}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {confirmResetAll ? "Confirmar borrado total" : "Borrar todo (incl. Favoritos)"}
              </button>
            </div>
          </div>
        </div>

        {/* BLOQUE 2: CLOUDFLARE WORKER Y STEAMGRIDDB */}
        <div className="mt-4 rounded-2xl border border-cyan-500/20 bg-[#070a10]/75 p-4 space-y-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-xs font-mono2 font-bold uppercase tracking-wider text-cyan-400">
                <Zap className="h-3.5 w-3.5" /> 2. Cloudflare Worker y Claves API (Solo en local)
              </h3>
              <button
                type="button"
                onClick={handleCopyWorker}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/20"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "¡Código Worker copiado!" : "Copiar código Worker (Proxy + KV)"}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              URL de tu Worker en Cloudflare (acelera las descargas, desbloquea SteamGridDB y aloja tu Bóveda Cifrada KV):
            </p>
            <div className="mt-2 flex gap-2">
              <input
                type="url"
                data-testid="worker-url-input"
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
                placeholder="https://guias-proxy.tu-usuario.workers.dev"
                className="min-w-0 flex-1 rounded-xl border border-cyan-500/25 bg-[#0b111c] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveAndTestProxy}
                className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Guardar
              </button>
            </div>
          </div>

          <div className="border-t border-cyan-500/15 pt-3">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <KeyRound className="h-3.5 w-3.5 text-cyan-400" /> API Key de SteamGridDB
              </label>
              <a
                href="https://www.steamgriddb.com/profile/preferences/api"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
              >
                Obtener clave en SteamGridDB <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="mt-1.5 flex gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showSgdbKey ? "text" : "password"}
                  data-testid="storage-sgdb-key-input"
                  value={sgdbKey}
                  onChange={(e) => setSgdbKey(e.target.value)}
                  placeholder="Pega tu API Key de SteamGridDB…"
                  autoComplete="off"
                  className="w-full rounded-xl border border-cyan-500/25 bg-[#0b111c] pl-3 pr-9 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                <button
                  type="button"
                  onClick={() => setShowSgdbKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label={showSgdbKey ? "Ocultar clave" : "Mostrar clave"}
                >
                  {showSgdbKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveSgdbKey}
                className="flex items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Guardar
              </button>
              {sgdbKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleClearSgdbKey}
                  title="Borrar API Key local"
                  className="rounded-xl border border-rose-500/40 px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {msg && <p className="text-xs text-cyan-300">{msg}</p>}
        </div>

        {/* BLOQUE 3: SINCRONIZACIÓN CIFRADA PC <-> MÓVIL (ZERO-KNOWLEDGE AES-256) */}
        <div
          ref={syncSectionRef}
          data-testid="cloud-sync-panel"
          className="mt-4 rounded-2xl border border-indigo-400/35 bg-gradient-to-br from-cyan-500/[0.08] via-indigo-500/[0.08] to-slate-900/90 p-5 space-y-4"
        >
          <div className="space-y-2">
            <h3 className="flex items-center gap-2 font-heading text-base font-black tracking-tight text-white">
              <Cloud className="h-4 w-4 text-sky-300" />
              <span>3. Sincronización Cifrada PC ↔ Móvil (Zero-Knowledge AES-256)</span>
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Tus favoritos, progreso de capítulos, trofeos y portadas se cifran en tu dispositivo antes de enviarse a
              Cloudflare KV. Ni Cloudflare ni terceros pueden leerlos.
            </p>
            <div>
              <span
                data-testid="cloud-sync-status-badge"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold",
                  syncStatus.configured
                    ? "border-emerald-400/45 bg-emerald-500/15 text-emerald-300"
                    : "border-slate-600 bg-slate-800/80 text-slate-400",
                )}
              >
                <Lock className="h-3 w-3 text-amber-400" />
                {syncStatus.badgeText}
              </span>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="input-sync-token" className="block text-xs font-semibold text-slate-300">
                Cerradura 1: Token del Worker (<code className="text-cyan-300">SYNC_SECRET</code>)
              </label>
              <input
                ref={tokenInputRef}
                id="input-sync-token"
                data-testid="sync-token-input"
                type={showCloudSecrets ? "text" : "password"}
                value={syncToken}
                onChange={(e) => setSyncToken(e.target.value)}
                placeholder="El secreto configurado en tu Cloudflare Worker…"
                autoComplete="off"
                className="w-full rounded-xl border border-slate-700/80 bg-[#05080f] px-3.5 py-2.5 text-xs text-slate-100 outline-none focus:border-indigo-400"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="input-master-pass" className="block text-xs font-semibold text-slate-300">
                Cerradura 2: Contraseña Maestra (Cifrado AES-256)
              </label>
              <input
                id="input-master-pass"
                data-testid="master-password-input"
                type={showCloudSecrets ? "text" : "password"}
                value={masterPass}
                onChange={(e) => setMasterPass(e.target.value)}
                placeholder="Mínimo 8 caracteres (jamás sale de tu navegador)…"
                autoComplete="off"
                className="w-full rounded-xl border border-slate-700/80 bg-[#05080f] px-3.5 py-2.5 text-xs text-slate-100 outline-none focus:border-indigo-400"
              />
            </div>
          </div>

          <div className="space-y-2 pt-0.5">
            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberMaster}
                onChange={(e) => setRememberMaster(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-400"
              />
              <span>Recordar Contraseña Maestra en este dispositivo</span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeApis}
                  onChange={(e) => setIncludeApis(e.target.checked)}
                  className="h-4 w-4 rounded accent-sky-400"
                />
                <span>Incluir también mis claves API (SteamGridDB) en el paquete cifrado</span>
              </label>

              <button
                type="button"
                onClick={() => setShowCloudSecrets((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/80 bg-slate-800/70 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700/80 transition-colors"
              >
                {showCloudSecrets ? <EyeOff className="h-3.5 w-3.5 text-amber-400" /> : <Eye className="h-3.5 w-3.5 text-amber-400" />}
                {showCloudSecrets ? "Ocultar claves" : "Ver claves"}
              </button>
            </div>
          </div>

          {/* Fila principal de acciones de sincronización */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              data-testid="save-cloud-credentials-button"
              disabled={busy}
              onClick={handleSaveCloudCredentials}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-600/80 bg-slate-800/80 px-3.5 py-2.5 text-xs font-bold text-slate-100 hover:bg-slate-700/90 transition-colors disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5 text-pink-300" /> Guardar Credenciales
            </button>

            <button
              type="button"
              data-testid="diagnose-vault-button"
              disabled={busy}
              onClick={handleDiagnoseVault}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-600/80 bg-slate-800/80 px-3.5 py-2.5 text-xs font-bold text-slate-100 hover:bg-slate-700/90 transition-colors disabled:opacity-50"
            >
              <Stethoscope className="h-3.5 w-3.5 text-cyan-300" /> Diagnosticar Bóveda KV
            </button>

            <button
              type="button"
              data-testid="cloud-smart-sync-button"
              disabled={busy}
              onClick={() => handleRunSyncMode("merge")}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-black text-white shadow-[0_0_20px_rgba(99,102,241,0.45)] hover:bg-indigo-500 transition-colors disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Cloud className="h-4 w-4" />}
              Sincronizar Ahora (Fusión PC ↔ Móvil)
            </button>
          </div>

          {/* Fila secundaria: Forzar Subida, Forzar Descarga, Copia Previa KV */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleRunSyncMode("push")}
              title="Sobrescribe la nube con los datos actuales de este dispositivo"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-[11px] font-bold text-slate-200 hover:border-sky-400/50 hover:text-sky-300 transition-colors disabled:opacity-50"
            >
              <ArrowUpFromLine className="h-3.5 w-3.5 text-sky-400" /> Forzar Subida
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleRunSyncMode("pull")}
              title="Reemplaza los datos de este dispositivo con la copia guardada en la nube"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-[11px] font-bold text-slate-200 hover:border-sky-400/50 hover:text-sky-300 transition-colors disabled:opacity-50"
            >
              <ArrowDownToLine className="h-3.5 w-3.5 text-sky-400" /> Forzar Descarga
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleRunSyncMode("restore-prev")}
              title="Recupera la versión anterior guardada automáticamente en Cloudflare KV"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-[11px] font-bold text-slate-200 hover:border-amber-400/50 hover:text-amber-300 transition-colors disabled:opacity-50"
            >
              <History className="h-3.5 w-3.5 text-sky-400" /> Copia Previa KV
            </button>
          </div>

          {syncFeedback && (
            <p
              className={cn(
                "rounded-xl border px-3.5 py-2.5 text-xs",
                syncFeedback.tone === "ok"
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                  : syncFeedback.tone === "err"
                    ? "border-rose-500/35 bg-rose-500/10 text-rose-300"
                    : syncFeedback.tone === "warn"
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-300"
                      : "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
              )}
            >
              {syncFeedback.text}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
