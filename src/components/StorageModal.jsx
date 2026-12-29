import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileJson,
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
  ScrollText,
  Sparkles,
  Stethoscope,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import {
  buildFullAppBackupJson,
  cleanNonFavoriteCache,
  clearCacheStores,
  clearSelectiveCache,
  deleteSpecificGameData,
  getAllStoredGamesList,
  getInfoRetentionDays,
  getStorageStats,
  purgeExpiredPlayingCaches,
  restoreFullAppBackupJson,
  RETENTION_OPTIONS_DAYS,
  setInfoRetentionDays,
} from "../lib/db";
import { fetchText, getCustomProxy, normalizeWorkerProxyUrl, setCustomProxy } from "../lib/http";
import { buildLiveGuidesIndex, getGuidesCatalogSyncMeta, pinGameToPlaying } from "../lib/api";
import {
  getSteamGridDbApiKey,
  searchSteamGridDbGames,
  setSteamGridDbApiKey,
} from "../lib/steamGridDb";
import {
  AI_PROVIDER_OPTIONS,
  getDiscoveredModelsForProvider,
  getGeminiApiKey,
  getGroqApiKey,
  getManualAiOnlyMode,
  getMistralApiKey,
  getNvidiaApiKey,
  getPinnedModelForProvider,
  getPreferredAiProvider,
  setGeminiApiKey,
  setGroqApiKey,
  setManualAiOnlyMode,
  setMistralApiKey,
  setNvidiaApiKey,
  setPinnedModelForProvider,
  setPreferredAiProvider,
  verifyGeminiApiKey,
  verifyProviderApiKey,
} from "../lib/geminiAi";
import {
  diagnoseCloudVault,
  getCloudSyncStatus,
  loadCloudCredentials,
  onCloudSyncStateChange,
  runEncryptedCloudSync,
  saveCloudCredentials,
  scheduleAutoCloudSync,
} from "../lib/cloudSync";
import {
  buildBatchGamesRequestTemplate,
  buildSingleGameRequestTemplate,
  getPlayingAndFavoritesDropdownList,
  prepareManualGamesJsonPreview,
} from "../lib/manualGameImporter";
import JsonImportPreviewModal from "./JsonImportPreviewModal";
import {
  APP_VERSION,
  clearEventLogsHistory,
  loadLastTwoEventLogs,
  notifyAppEvent,
  onAppLogHistoryChange,
} from "../lib/appLogger";
import { queryClient } from "../lib/queryClient";
import { cn } from "../lib/utils";

export const WORKER_SNIPPET = `/**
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
          const partVal = await kv.get(\`\${VAULT_PRIMARY_KEY}_chunk_\${prevUploadId}_\${idx}\`);
          if (partVal) {
            await kv.put(\`\${VAULT_BACKUP_KEY}_chunk_\${idx}\`, partVal);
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
          kv.delete(\`\${VAULT_PRIMARY_KEY}_chunk_\${oldUploadId}_\${idx}\`),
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
  if (partParam !== null && /^\\d{1,2}$/.test(partParam)) {
    const partIdx = Number(partParam);
    if (partIdx < 0 || partIdx >= 32) {
      return jsonResponse({ ok: false, error: "Índice de fragmento fuera de rango (máx. 32 bloques)." }, 400, corsHeaders);
    }

    if (request.method === "GET") {
      const chunkKey = usePrevBackup
        ? \`\${VAULT_BACKUP_KEY}_chunk_\${partIdx}\`
        : \`\${VAULT_PRIMARY_KEY}_chunk_\${uploadIdParam || "default"}_\${partIdx}\`;
      const chunkStr = await kv.get(chunkKey);
      if (!chunkStr) {
        return jsonResponse({ ok: false, error: \`Fragmento #\${partIdx} no encontrado en KV.\` }, 404, corsHeaders);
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
      const chunkKey = \`\${VAULT_PRIMARY_KEY}_chunk_\${uploadIdParam}_\${partIdx}\`;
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

const HLTB_CLIENT_UA = "GuiasDownloader/1.65 (Mozilla/5.0 compatible; MetadataResolver)";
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
  if (/<title>\\s*Client Challenge\\s*<\\/title>/i.test(raw)) return null;

  const nextMatch = raw.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\\s\\S]*?)<\\/script>/i);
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
    raw.match(/How long is\\s+([^?|\\n<]+?)\\s*\\?\\s*\\|\\s*HowLongToBeat/i) ||
    raw.match(/Title:\\s*How long is\\s+([^?|\\n]+?)\\s*\\?/i);
  if (titleTag && titleTag[1]) detectedTitle = titleTag[1].trim();

  const plain = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&#189;|&frac12;/gi, "½")
    .replace(/\\s+/g, " ");

  const grab = (labelRe) => {
    const re = new RegExp(
      labelRe + "[\\\\s:|\\\\-–]*([0-9]+(?:[.,][0-9]+)?\\\\s*½?|½)\\\\s*(Hours?|Hrs?|Mins?|Minutes?|h\\\\b)",
      "i",
    );
    const m = plain.match(re);
    return m ? parseHltbTextToken(m[1], m[2]) : null;
  };

  const main = grab("Main\\\\s+Story") ?? grab("Single-Player");
  const main_extra = grab("Main\\\\s*\\\\+\\\\s*(?:Sides|Extras?)");
  const completionist = grab("Completionist");
  const idInText = fallbackId || raw.match(/howlongtobeat\\.com\\/game\\/(\\d{1,8})\\b/i)?.[1] || null;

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
  const cleanId = String(gameId || "").replace(/\\D+/g, "");
  if (!cleanId) return null;
  const targetUrl = \`https://howlongtobeat.com/game/\${cleanId}\`;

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
      \`https://r.jina.ai/\${targetUrl}\`,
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
      if (!/<title>\\s*Client Challenge\\s*<\\/title>/i.test(html)) {
        const scripts = [...html.matchAll(/src="(\\/_next\\/static\\/chunks\\/[^"]+\\.js)"/g)]
          .map((m) => m[1])
          .slice(0, 4);
        for (const sPath of scripts) {
          try {
            const jsResp = await fetchWithEdgeTimeout(
              \`https://howlongtobeat.com\${sPath}\`,
              { headers: { "User-Agent": HLTB_CLIENT_UA } },
              2500,
            );
            if (!jsResp.ok) continue;
            const jsText = await jsResp.text();
            const mInit = jsText.match(/["'](\\/api\\/[a-zA-Z0-9_/]+)\\/init\\b/);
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
        const initUrl = \`https://howlongtobeat.com\${base}/init?t=\${Date.now()}\`;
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
    const clean = String(id || "").replace(/\\D+/g, "");
    if (clean && !ids.includes(clean)) ids.push(clean);
  };
  const qStrict = \`site:howlongtobeat.com/game "\${gameTitle}"\`;
  const qBroad = \`site:howlongtobeat.com/game \${gameTitle}\`;

  await Promise.allSettled([
    (async () => {
      const r = await fetchWithEdgeTimeout(
        \`https://search.yahoo.com/search?p=\${encodeURIComponent(qStrict)}\`,
        { headers: { "User-Agent": BROWSER_UA } },
        3400,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/howlongtobeat\\.com(?:%2F|\\/)game(?:%2F|\\/)(\\d{1,8})\\b/gi)) addId(m[1]);
    })(),
    (async () => {
      const r = await fetchWithEdgeTimeout(
        \`https://www.bing.com/search?q=\${encodeURIComponent(qBroad)}\`,
        { headers: { "User-Agent": BROWSER_UA } },
        3400,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/howlongtobeat\\.com\\/game\\/(\\d{1,8})\\b/gi)) addId(m[1]);
    })(),
    (async () => {
      const r = await fetchWithEdgeTimeout(
        \`https://html.duckduckgo.com/html/?q=\${encodeURIComponent(qBroad)}\`,
        { headers: { "User-Agent": BROWSER_UA } },
        3600,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/howlongtobeat\\.com(?:%2F|\\/)game(?:%2F|\\/)(\\d{1,8})\\b/gi)) addId(m[1]);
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
      cleanTitle.match(/howlongtobeat\\.com\\/game\\/(\\d{1,8})\\b/i)?.[1] ||
      (/^\\d{2,8}$/.test(cleanTitle) ? cleanTitle : null);
    if (directId) {
      return handleHltbById(directId, corsHeaders);
    }

    // Vía 1: API oficial JSON de HLTB con token + honeypot dinámicos (/api/find/init -> POST /api/find)
    const session = await obtainHltbAuthSession();
    if (session) {
      const searchTerms = cleanTitle.split(/\\s+/).filter(Boolean);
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
        \`https://howlongtobeat.com\${session.base}\`,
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
    .replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/['’\`:.]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function quickSearchEngineLinks(query, timeoutMs = 3200) {
  const found = [];
  const seen = new Set();
  const add = (raw) => {
    try {
      const u = new URL(raw);
      const clean = \`\${u.origin}\${u.pathname}\`;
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
        \`https://es.search.yahoo.com/search?p=\${encodeURIComponent(query)}\`,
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
        \`https://www.bing.com/search?q=\${encodeURIComponent(query)}&setlang=es\`,
        { headers: { "User-Agent": BROWSER_UA, "Accept-Language": "es-ES,es;q=0.95" } },
        timeoutMs,
      );
      if (!r.ok) return;
      const html = await r.text();
      for (const m of html.matchAll(/https?:\\/\\/(?:www\\.)?(?:laps4\\.com|gamerbase\\.net|trofeospsn\\.com|psnprofiles\\.com|powerpyx\\.com|vandal\\.elespanol\\.com)\\/[^"'\\s<>)]+/gi)) {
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
    \`https://www.laps4.com/trofeos/\${slug}-ps5/\`,
    \`https://www.laps4.com/trofeos/\${slug}-ps4/\`,
    \`https://www.laps4.com/trofeos/\${slug}/\`,
    \`https://trofeospsn.com/guia-platino/\${slug}/\`,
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
      \`"\${cleanTitle}" trofeos (site:gamerbase.net/guias OR site:laps4.com/trofeos OR site:laps4.com/comunidad/threads OR site:trofeospsn.com/guia-platino OR site:psnprofiles.com/trophies)\`,
      3200,
    );
    const toFetch = [];
    for (const u of links) {
      if (directUrls.includes(u)) continue;
      if (/psnprofiles\\.com\\/trophies\\//i.test(u)) {
        toFetch.push(\`\${u.split("?")[0]}?lang=es\`);
      } else if (
        /(?:gamerbase\\.net\\/guias\\/|laps4\\.com\\/(?:trofeos|comunidad\\/threads)\\/|trofeospsn\\.com\\/guia-platino\\/)/i.test(u)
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
      \`"\${cleanTitle}" ("trophy guide" OR "estimated trophy difficulty") (site:powerpyx.com OR site:psnprofiles.com/guide)\`,
      2800,
    );
    const valid = links.filter((u) => /(?:powerpyx\\.com\\/.*trophy-guide|psnprofiles\\.com\\/guide\\/)/i.test(u));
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
    if (!target && /^\\/https?:\\/\\//i.test(reqUrl.pathname)) {
      target = reqUrl.pathname.slice(1) + reqUrl.search;
    }

    if (!target || !/^https?:\\/\\//i.test(target)) {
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
};`;

export default function StorageModal({
  open,
  onClose,
  onMemoryChanged,
  focusSyncSection = false,
  onSyncMessage,
}) {
  const [stats, setStats] = useState(null);
  const [proxyUrl, setProxyUrl] = useState(() => getCustomProxy());
  const [sgdbKey, setSgdbKey] = useState(() => getSteamGridDbApiKey());
  const [showSgdbKey, setShowSgdbKey] = useState(false);
  const [geminiKey, setGeminiKey] = useState(() => getGeminiApiKey());
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [geminiFeedback, setGeminiFeedback] = useState(null);

  const [groqKey, setGroqKey] = useState(() => getGroqApiKey());
  const [showGroqKey, setShowGroqKey] = useState(false);
  const [groqFeedback, setGroqFeedback] = useState(null);

  const [mistralKey, setMistralKey] = useState(() => getMistralApiKey());
  const [showMistralKey, setShowMistralKey] = useState(false);
  const [mistralFeedback, setMistralFeedback] = useState(null);

  const [recentLogs, setRecentLogs] = useState(() => loadLastTwoEventLogs());
  const [manualDropActive, setManualDropActive] = useState(false);
  const [jsonPreviewDrafts, setJsonPreviewDrafts] = useState(null);
  const [backupDropActive, setBackupDropActive] = useState(false);

  useEffect(() => {
    const unsub = onAppLogHistoryChange((logs) => setRecentLogs(logs));
    return unsub;
  }, []);

  useEffect(() => {
    if (!open) return;
    setSgdbKey(getSteamGridDbApiKey());
    setGeminiKey(getGeminiApiKey());
    setGroqKey(getGroqApiKey());
    setMistralKey(getMistralApiKey());
    setNvidiaKey(getNvidiaApiKey());
    setPreferredAi(getPreferredAiProvider());
    setManualAiOnly(getManualAiOnlyMode());
    setRecentLogs(loadLastTwoEventLogs());
  }, [open]);

  const [nvidiaKey, setNvidiaKey] = useState(() => getNvidiaApiKey());
  const [showNvidiaKey, setShowNvidiaKey] = useState(false);
  const [nvidiaFeedback, setNvidiaFeedback] = useState(null);

  const [preferredAi, setPreferredAi] = useState(() => getPreferredAiProvider());
  const [manualAiOnly, setManualAiOnly] = useState(() => getManualAiOnlyMode());
  const [catalogMeta, setCatalogMeta] = useState({ count: 0, updatedAt: null });
  const [pinnedModels, setPinnedModels] = useState(() => ({
    gemini: getPinnedModelForProvider("gemini") || "auto",
    groq: getPinnedModelForProvider("groq") || "auto",
    nvidia: getPinnedModelForProvider("nvidia") || "auto",
  }));
  const [discoveredByProv, setDiscoveredByProv] = useState(() => ({
    gemini: getDiscoveredModelsForProvider("gemini"),
    groq: getDiscoveredModelsForProvider("groq"),
    nvidia: getDiscoveredModelsForProvider("nvidia"),
  }));
  const [retentionDays, setRetentionDaysState] = useState(() => getInfoRetentionDays());

  // Estado de Bloque 3: Sincronización Cifrada PC <-> Móvil (Zero-Knowledge AES-256)
  const [syncToken, setSyncToken] = useState(() => loadCloudCredentials().syncToken || "");
  const [masterPass, setMasterPass] = useState(() => loadCloudCredentials().masterPass || "");
  const [rememberMaster, setRememberMaster] = useState(() => loadCloudCredentials().rememberMaster);
  const [includeApis, setIncludeApis] = useState(() => loadCloudCredentials().includeApis);
  const [showCloudSecrets, setShowCloudSecrets] = useState(false);
  const [syncStatus, setSyncStatus] = useState(() => getCloudSyncStatus());
  const [syncFeedback, setSyncFeedback] = useState(null);

  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [msg, setMsgRaw] = useState(null);
  const setMsg = (val) => {
    setMsgRaw(val);
    if (val && typeof val === "string") {
      const low = val.toLowerCase();
      const tone = low.includes("error") || low.includes("falló")
        ? "err"
        : low.includes("borrad") || low.includes("eliminad") || low.includes("limpi")
          ? "warn"
          : "ok";
      notifyAppEvent(val, tone);
    }
  };

  // Estado de Limpieza Selectiva por Categorías
  const [cleanOpts, setCleanOpts] = useState({
    trophies: false,
    guidesPdfs: true,
    coversAndFichas: true,
    recents: false,
  });

  // Estado para Eliminar Datos o Ficha de un Juego Concreto elegido de un desplegable
  const [storedGames, setStoredGames] = useState([]);
  const [selectedGameUrl, setSelectedGameUrl] = useState("");
  const [perGameOpts, setPerGameOpts] = useState({
    images: true,
    video: false,
    trophies: false,
    pdfs: false,
    progress: false,
    all: false,
  });
  const [perGameFeedback, setPerGameFeedback] = useState(null);

  // Estado de Backup JSON Local (Exportar / Importar)
  const [backupIncludeKeys, setBackupIncludeKeys] = useState(false);
  const [backupReplaceMode, setBackupReplaceMode] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState(null);

  // Estado de Actualización Manual de Juegos por Plantilla JSON (Modo Individual y Modo Listado Múltiple)
  const [manualMode, setManualMode] = useState("single"); // "single" | "batch"
  const [pinnedGames, setPinnedGames] = useState([]);
  const [manualTargetUrl, setManualTargetUrl] = useState("");
  const [manualLogs, setManualLogs] = useState([]);
  const [copiedManualLog, setCopiedManualLog] = useState(false);

  const syncSectionRef = useRef(null);
  const tokenInputRef = useRef(null);
  const fileImportRef = useRef(null);
  const manualJsonFileRef = useRef(null);

  const refreshLocalInputs = () => {
    setProxyUrl(getCustomProxy());
    setSgdbKey(getSteamGridDbApiKey());
    setGeminiKey(getGeminiApiKey());
    setGroqKey(getGroqApiKey());
    setMistralKey(getMistralApiKey());
    setNvidiaKey(getNvidiaApiKey());
    setPreferredAi(getPreferredAiProvider());
    setRetentionDaysState(getInfoRetentionDays());

    const creds = loadCloudCredentials();
    setSyncToken(creds.syncToken || "");
    setMasterPass(creds.masterPass || "");
    setRememberMaster(creds.rememberMaster);
    setIncludeApis(creds.includeApis);
    setSyncStatus(getCloudSyncStatus());
  };

  const loadAll = async () => {
    // 1) Cargar al instante todas las claves locales y cerraduras sin depender de IndexedDB
    refreshLocalInputs();
    // 2) Después calcular estadísticas de memoria IndexedDB
    await purgeExpiredPlayingCaches().catch(() => {});
    const [s, gamesList, pinnedList, catMeta] = await Promise.all([
      getStorageStats(),
      getAllStoredGamesList(),
      getPlayingAndFavoritesDropdownList(),
      getGuidesCatalogSyncMeta(),
    ]);
    setCatalogMeta(catMeta);
    setManualAiOnly(getManualAiOnlyMode());
    setDiscoveredByProv({
      gemini: getDiscoveredModelsForProvider("gemini"),
      groq: getDiscoveredModelsForProvider("groq"),
      nvidia: getDiscoveredModelsForProvider("nvidia"),
    });
    setStats(s);
    setStoredGames(gamesList);
    setSelectedGameUrl((prev) => (prev && gamesList.some((g) => g.url === prev) ? prev : gamesList[0]?.url || ""));
    setPinnedGames(pinnedList);
    setManualTargetUrl((prev) =>
      prev === "__NEW__" || (prev && pinnedList.some((p) => p.url === prev))
        ? prev
        : pinnedList[0]?.url || "__NEW__",
    );
    refreshLocalInputs();
  };

  useEffect(() => {
    return onCloudSyncStateChange((st) => {
      setSyncStatus(st);
    });
  }, []);

  useEffect(() => {
    if (open) {
      setMsg(null);
      setGeminiFeedback(null);
      setGroqFeedback(null);
      setMistralFeedback(null);
      setNvidiaFeedback(null);
      setSyncFeedback(null);
      setBackupFeedback(null);
      setPerGameFeedback(null);
      setCopiedManualLog(false);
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

  const handleRetentionChange = (daysVal) => {
    const num = Number(daysVal);
    setRetentionDaysState(num);
    setInfoRetentionDays(num);
    setMsg(
      num === 0
        ? "Conservación configurada: las fichas y trofeos se mantendrán sin caducidad."
        : `Conservación configurada (${RETENTION_OPTIONS_DAYS.find((o) => o.days === num)?.label || `${num} días`}). Los juegos en Jugando jamás se borran.`,
    );
  };

  const handleSaveGeminiKey = async () => {
    const clean = (geminiKey || "").trim();
    setGeminiApiKey(clean);
    setGeminiKey(clean);
    scheduleAutoCloudSync(900);
    if (!clean) {
      onMemoryChanged?.();
      const warnTxt = "API Key de Google AI Studio eliminada y sincronizada.";
      setGeminiFeedback({ tone: "warn", text: warnTxt });
      notifyAppEvent(warnTxt, "warn");
      return;
    }
    setBusy(true);
    setGeminiFeedback({ tone: "info", text: "Guardando en local y verificando conexión con Google AI Studio…" });
    try {
      const modelUsed = await verifyGeminiApiKey(clean);
      onMemoryChanged?.();
      setGeminiFeedback({
        tone: "ok",
        text: `✅ API Key guardada en este navegador y verificada correctamente con Google AI Studio (${modelUsed}).`,
      });
    } catch (err) {
      setGeminiFeedback({
        tone: "err",
        text: `La clave se guardó en local, pero falló la verificación: ${err?.message || "Revisa que la API Key sea correcta."}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClearGeminiKey = () => {
    setGeminiApiKey("");
    setGeminiKey("");
    onMemoryChanged?.();
    scheduleAutoCloudSync(900);
    const warnTxt = "API Key de Google AI Studio borrada y sincronizada.";
    setGeminiFeedback({ tone: "warn", text: warnTxt });
    notifyAppEvent(warnTxt, "warn");
  };

  const handlePreferredAiChange = (val) => {
    setPreferredAi(val);
    setPreferredAiProvider(val);
    scheduleAutoCloudSync(1200);
    notifyAppEvent(`Motor IA preferido cambiado a: ${val}`, "info");
  };

  const handleSaveExtraProvider = async (providerId, rawKey, setterFn, storageFn, setFbFn, label) => {
    const clean = (rawKey || "").trim();
    storageFn(clean);
    setterFn(clean);
    scheduleAutoCloudSync(900);
    if (!clean) {
      onMemoryChanged?.();
      const delMsg = `API Key de ${label} eliminada y sincronizada.`;
      setFbFn({ tone: "warn", text: delMsg });
      notifyAppEvent(delMsg, "warn");
      return;
    }
    setBusy(true);
    setFbFn({ tone: "info", text: `Guardando y verificando conexión con ${label}…` });
    try {
      const modelUsed = await verifyProviderApiKey(providerId, clean);
      onMemoryChanged?.();
      const okMsg = `Clave de ${label} guardada y verificada (${modelUsed}).`;
      setFbFn({ tone: "ok", text: `✅ ${okMsg}` });
      notifyAppEvent(okMsg, "ok");
    } catch (err) {
      const errMsg = `Clave de ${label} guardada, pero falló la prueba: ${err?.message || "Revisa la clave o tu Worker."}`;
      setFbFn({ tone: "err", text: errMsg });
      notifyAppEvent(errMsg, "err");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSgdbKey = async () => {
    const clean = (sgdbKey || "").trim();
    setSteamGridDbApiKey(clean);
    scheduleAutoCloudSync(900);
    if (!clean) {
      const delMsg = "API Key de SteamGridDB eliminada y sincronizada.";
      setMsg(delMsg);
      notifyAppEvent(delMsg, "warn");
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
        `Memoria temporal liberada (${freedMb} MB liberados). Tus juegos en Jugando (con sus PDFs y trofeos) y tus Favoritos se han conservado intactos.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleOpenClearEverythingPrompt = () => {
    setConfirmResetAll((v) => !v);
  };

  const executeClearEverything = async ({ preserveEssentialGameData = true } = {}) => {
    setBusy(true);
    try {
      await clearCacheStores({
        includeFavorites: true,
        clearIndex: false,
        preserveEssentialGameData,
      });
      scheduleAutoCloudSync(700, { urgent: true });
      setConfirmResetAll(false);
      await loadAll();
      onMemoryChanged?.();
      setMsg(
        preserveEssentialGameData
          ? "Datos borrados conservando intactos los códigos HLTB, enlaces de Metacritic y todos los Trofeos (iconos y textos)."
          : "Toda la memoria local (incluidos Favoritos, HLTB, Metacritic y Trofeos) se ha vaciado por completo.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRunSelectiveClean = async () => {
    if (!cleanOpts.trophies && !cleanOpts.guidesPdfs && !cleanOpts.coversAndFichas && !cleanOpts.recents) {
      setMsg("Marca al menos un elemento de la lista de limpieza selectiva.");
      return;
    }
    setBusy(true);
    setConfirmResetAll(false);
    try {
      const removed = await clearSelectiveCache({
        clearTrophies: cleanOpts.trophies,
        clearGuidesPdfs: cleanOpts.guidesPdfs,
        clearCoversAndFichas: cleanOpts.coversAndFichas,
        clearRecents: cleanOpts.recents,
        protectPlayingAndFavorites: true,
      });
      scheduleAutoCloudSync(700, { urgent: true });
      await loadAll();
      onMemoryChanged?.();
      setMsg(
        `✅ Limpieza selectiva completada (${removed} elementos en desuso eliminados). Los juegos en Jugando se han protegido.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSelectedGameParts = async () => {
    if (!selectedGameUrl) {
      setPerGameFeedback({ tone: "warn", text: "Selecciona primero un juego del desplegable." });
      return;
    }
    const { images, video, trophies, pdfs, progress, all } = perGameOpts;
    if (!all && !images && !video && !trophies && !pdfs && !progress) {
      setPerGameFeedback({ tone: "warn", text: "Marca qué deseas borrar del juego seleccionado (Imágenes, Vídeo, Trofeos, Todo…)." });
      return;
    }

    const targetInfo = storedGames.find((g) => g.url === selectedGameUrl);
    const gameLabel = targetInfo?.title || "Juego seleccionado";

    setBusy(true);
    setPerGameFeedback(null);
    try {
      await deleteSpecificGameData(selectedGameUrl, {
        clearImages: images,
        clearVideo: video,
        clearTrophies: trophies,
        clearPdfs: pdfs,
        clearProgress: progress,
        deleteAll: all,
      });
      scheduleAutoCloudSync(700, { urgent: true });
      queryClient.invalidateQueries();
      await loadAll();
      onMemoryChanged?.();

      const deletedParts = all
        ? "ficha completa eliminada de la app"
        : [
            images ? "imágenes" : null,
            video ? "vídeo" : null,
            trophies ? "trofeos" : null,
            pdfs ? "PDFs" : null,
            progress ? "progreso" : null,
          ]
            .filter(Boolean)
            .join(", ");

      setPerGameFeedback({
        tone: "ok",
        text: `✅ «${gameLabel}»: ${deletedParts}.`,
      });
    } catch (err) {
      setPerGameFeedback({
        tone: "err",
        text: err?.message || "No se pudieron eliminar los datos del juego seleccionado.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExportJsonBackup = async () => {
    setBusy(true);
    setBackupFeedback(null);
    try {
      const backupObj = await buildFullAppBackupJson({ includeLocalKeys: backupIncludeKeys });
      const blob = new Blob([JSON.stringify(backupObj, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const dateTag = new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `guias-downloader-backup-${dateTag}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);

      setBackupFeedback({
        tone: "ok",
        text: `✅ Backup JSON exportado (${backupObj.data.playing.length} jugando · ${backupObj.data.favorites.length} favoritos · ${backupObj.data.trophies.length} listas de trofeos).`,
      });
    } catch (err) {
      setBackupFeedback({ tone: "err", text: err?.message || "No se pudo generar el archivo JSON de backup." });
    } finally {
      setBusy(false);
    }
  };

  const handleImportJsonFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await processBackupJsonFile(file);
  };

  const handleBackupJsonDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setBackupDropActive(false);
    const file = Array.from(e.dataTransfer?.files || []).find(
      (f) => f && (/\.json$/i.test(f.name) || f.type.includes("json") || f.type.startsWith("text/")),
    ) || e.dataTransfer?.files?.[0];
    if (file) await processBackupJsonFile(file);
  };

  const processBackupJsonFile = async (file) => {
    if (!file || busy) return;

    setBusy(true);
    setBackupFeedback({ tone: "info", text: "Leyendo e importando backup JSON…" });
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);
      const res = await restoreFullAppBackupJson(parsed, { replaceExisting: backupReplaceMode });
      scheduleAutoCloudSync(900, { urgent: true });
      await loadAll();
      onMemoryChanged?.();

      // Si había juegos en Jugando cuyos PDFs aún no estaban descargados en este navegador, descargarlos en 2.º plano
      if (res.missingPlayingGames?.length > 0) {
        (async () => {
          for (const g of res.missingPlayingGames.slice(0, 5)) {
            try {
              await pinGameToPlaying(g);
              onMemoryChanged?.();
            } catch {
              // silencioso
            }
          }
        })();
      }

      setBackupFeedback({
        tone: "ok",
        text: `✅ Backup restaurado con éxito (${res.playingCount} jugando · ${res.favoritesCount} favoritos · ${res.trophiesCount} listas de trofeos · ${res.progressCount} progresos).`,
      });
    } catch (err) {
      setBackupFeedback({
        tone: "err",
        text: err?.message || "El archivo JSON no es válido o está dañado.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadRequestTemplate = (targetMode) => {
    const selectedPinned = pinnedGames.find((p) => p.url === manualTargetUrl);
    const tplObj =
      targetMode === "batch"
        ? buildBatchGamesRequestTemplate()
        : buildSingleGameRequestTemplate(selectedPinned?.title || "");

    const blob = new Blob([JSON.stringify(tplObj, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download =
      targetMode === "batch"
        ? `plantilla-solicitud-listado-multiple-${APP_VERSION}.json`
        : `plantilla-solicitud-individual-${APP_VERSION}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  };

  const handleManualGameJsonUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await processManualGameJsonFile(file);
  };

  const handleManualGameJsonDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setManualDropActive(false);
    const file = Array.from(e.dataTransfer?.files || []).find(
      (f) => f && (/\.json$/i.test(f.name) || f.type.includes("json") || f.type.startsWith("text/")),
    ) || e.dataTransfer?.files?.[0];
    if (file) await processManualGameJsonFile(file);
  };

  const selectedTargetPinned =
    manualMode === "single" && manualTargetUrl && manualTargetUrl !== "__NEW__"
      ? pinnedGames.find((p) => p.url === manualTargetUrl) || null
      : null;
  const isManualTargetLocked = Boolean(selectedTargetPinned?.fichaLocked);

  const processManualGameJsonFile = async (file) => {
    if (!file || busy) return;
    if (isManualTargetLocked) {
      const lockWarn = `La ficha de «${selectedTargetPinned?.title || "este juego"}» está bloqueada con el candado. Desbloquéala primero para subir un JSON.`;
      notifyAppEvent(lockWarn, "err");
      setManualLogs([{ time: new Date().toLocaleTimeString("es-ES"), level: "ERR", msg: lockWarn }]);
      return;
    }

    setBusy(true);
    setCopiedManualLog(false);
    setManualLogs([
      {
        time: new Date().toLocaleTimeString("es-ES"),
        level: "INFO",
        msg: `Analizando vista previa de «${file.name}» (${Math.round(file.size / 1024) || 1} KB)…`,
      },
    ]);

    try {
      const rawText = await file.text();
      const effectiveTarget =
        manualMode === "single" && manualTargetUrl && manualTargetUrl !== "__NEW__" ? manualTargetUrl : "";
      const prep = await prepareManualGamesJsonPreview(rawText, {
        mode: manualMode,
        targetGameUrl: effectiveTarget,
      });
      setManualLogs(prep.logs);
      if (prep.blockedByLock) {
        notifyAppEvent(prep.lockMessage || "La ficha destino está bloqueada con el candado.", "err");
        return;
      }
      if (prep.ok && prep.draftGames?.length > 0) {
        setJsonPreviewDrafts(prep.draftGames);
      }
    } catch (err) {
      setManualLogs((prev) => [
        ...prev,
        {
          time: new Date().toLocaleTimeString("es-ES"),
          level: "ERR",
          msg: `Fallo inesperado al procesar el archivo: ${err?.message || String(err)}`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyManualLogs = async () => {
    if (!manualLogs.length) return;
    const formatted = manualLogs.map((l) => `[${l.time}] [${l.level}] ${l.msg}`).join("\n");
    try {
      await navigator.clipboard.writeText(formatted);
      setCopiedManualLog(true);
      setTimeout(() => setCopiedManualLog(false), 2500);
    } catch {
      // ignore
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl p-4 sm:p-6 max-h-[92vh] overflow-y-auto overflow-x-hidden" data-testid="storage-settings-modal">
        <div className="flex items-start sm:items-center gap-2.5 pr-7 text-cyan-400">
          <Database className="mt-0.5 sm:mt-0 h-5 w-5 shrink-0" />
          <DialogTitle className="flex flex-wrap items-center gap-2 font-heading text-lg sm:text-xl font-black uppercase tracking-tight text-white leading-tight">
            <span>Configuración, Memoria y Sincronización</span>
            <span className="rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 font-mono2 text-[11px] font-bold tracking-wider text-cyan-300">
              {APP_VERSION}
            </span>
          </DialogTitle>
        </div>
        <DialogDescription className="mt-1 text-xs text-slate-400">
          Gestiona IndexedDB, tus claves locales y la sincronización cifrada entre tu PC y tu móvil.
        </DialogDescription>

        {/* BLOQUE 1: MEMORIA LOCAL INDEXEDDB */}
        <div className="mt-4 rounded-2xl border border-cyan-500/20 bg-[#070a10]/75 p-3.5 sm:p-4 space-y-3">
          <h3 className="flex items-center gap-2 text-xs font-mono2 font-bold uppercase tracking-wider text-cyan-400">
            <HardDrive className="h-3.5 w-3.5 shrink-0" /> 1. Memoria Local (IndexedDB)
          </h3>

          <div className="grid grid-cols-6 sm:grid-cols-5 gap-2 text-center">
            <div className="col-span-2 sm:col-span-1 min-w-0 overflow-hidden rounded-xl border border-cyan-500/20 bg-[#0b111c] px-2 py-2.5">
              <p className="truncate text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Índice</p>
              <p className="mt-1 truncate font-heading text-lg sm:text-xl font-black text-cyan-400">{stats?.guidesCount ?? "—"}</p>
            </div>
            <div className="col-span-2 sm:col-span-1 min-w-0 overflow-hidden rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-2 py-2.5">
              <p className="truncate text-[10px] font-mono2 uppercase tracking-wider text-emerald-300">Jugando</p>
              <p className="mt-1 truncate font-heading text-lg sm:text-xl font-black text-emerald-400">{stats?.playingCount ?? 0}</p>
            </div>
            <div className="col-span-2 sm:col-span-1 min-w-0 overflow-hidden rounded-xl border border-pink-500/25 bg-pink-500/5 px-2 py-2.5">
              <p className="truncate text-[10px] font-mono2 uppercase tracking-wider text-pink-300">Favoritos</p>
              <p className="mt-1 truncate font-heading text-lg sm:text-xl font-black text-pink-400">{stats?.favoritesCount ?? 0}</p>
            </div>
            <div className="col-span-3 sm:col-span-1 min-w-0 overflow-hidden rounded-xl border border-cyan-500/20 bg-[#0b111c] px-2 py-2.5">
              <p className="truncate text-[10px] font-mono2 uppercase tracking-wider text-slate-400">Fichas</p>
              <p className="mt-1 truncate font-heading text-lg sm:text-xl font-black text-fuchsia-400">{stats?.gamesCount ?? "—"}</p>
            </div>
            <div className="col-span-3 sm:col-span-1 min-w-0 overflow-hidden rounded-xl border border-cyan-500/20 bg-[#0b111c] px-2 py-2.5">
              <p className="truncate text-[10px] font-mono2 uppercase tracking-wider text-slate-400">PDFs</p>
              <p className="mt-1 truncate font-heading text-lg sm:text-xl font-black text-emerald-400">{stats?.pdfsCount ?? "—"}</p>
            </div>
          </div>

          <div className="rounded-xl border border-cyan-500/15 bg-[#0b111c]/80 p-3 text-xs space-y-1.5">
            <div className="flex items-center justify-between text-slate-300">
              <span className="flex items-center gap-1.5">
                <Heart className="h-3.5 w-3.5 text-pink-400" /> Protegido en Jugando ({stats?.favPdfsCount ?? 0} PDF):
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

          <div className="rounded-xl border border-cyan-500/20 bg-[#0b111c]/90 p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="info-retention-select" className="text-xs font-semibold text-slate-200">
                Conservar trofeos y fichas en IndexedDB durante:
              </label>
              <select
                id="info-retention-select"
                data-testid="info-retention-select"
                value={retentionDays}
                onChange={(e) => handleRetentionChange(e.target.value)}
                className="rounded-lg border border-cyan-500/35 bg-[#070a10] px-2.5 py-1.5 text-xs font-bold text-cyan-300 outline-none focus:border-cyan-400"
              >
                {RETENTION_OPTIONS_DAYS.map((opt) => (
                  <option key={opt.days} value={opt.days}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-slate-400">
              Por defecto en <strong className="text-cyan-300">No borrar nunca</strong>: las fichas y trofeos JSON (IA) casi no ocupan espacio y no caducan. La limpieza automática actúa agresivamente <strong>solo sobre los PDFs pesados</strong> fuera de <strong className="text-emerald-300">Jugando</strong> (24 h / máx. 8 capítulos temporales).
            </p>
          </div>

          {/* Sub-sección de Limpieza Selectiva de elementos en desuso */}
          <div className="rounded-xl border border-cyan-500/20 bg-[#0b111c]/90 p-3 space-y-2.5" data-testid="selective-cleanup-panel">
            <p className="text-[11px] font-mono2 font-bold uppercase tracking-wider text-cyan-300">
              Limpieza selectiva de datos en desuso (protege Jugando):
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cleanOpts.guidesPdfs}
                  onChange={(e) => setCleanOpts((o) => ({ ...o, guidesPdfs: e.target.checked }))}
                  className="h-4 w-4 rounded accent-cyan-400"
                />
                <span>Guías PDF temporales ({stats?.nonFavPdfsCount ?? 0})</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cleanOpts.coversAndFichas}
                  onChange={(e) => setCleanOpts((o) => ({ ...o, coversAndFichas: e.target.checked }))}
                  className="h-4 w-4 rounded accent-cyan-400"
                />
                <span>Fichas y carátulas en desuso ({stats?.nonFavGamesCount ?? 0})</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cleanOpts.trophies}
                  onChange={(e) => setCleanOpts((o) => ({ ...o, trophies: e.target.checked }))}
                  className="h-4 w-4 rounded accent-cyan-400"
                />
                <span>Trofeos fuera de Jugando ({stats?.trophiesCount ?? 0} total)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cleanOpts.recents}
                  onChange={(e) => setCleanOpts((o) => ({ ...o, recents: e.target.checked }))}
                  className="h-4 w-4 rounded accent-cyan-400"
                />
                <span>Historial recientes ({stats?.recentCount ?? 0})</span>
              </label>
            </div>

            <div className="flex flex-wrap gap-2 pt-0.5">
              <button
                type="button"
                data-testid="selective-clean-button"
                disabled={busy}
                onClick={handleRunSelectiveClean}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-3 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition-colors disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5 text-cyan-300" />}
                Limpiar seleccionados
              </button>

              <button
                type="button"
                data-testid="smart-clean-memory-button"
                disabled={busy}
                onClick={handleSmartCleanMemory}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-cyan-500 px-3 py-2 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Limpiar solo PDFs temp.
              </button>
            </div>
          </div>

          {/* Estado y actualización en vivo del Catálogo de +1.300 Guías (además del cron automático de los lunes en GitHub) */}
          <div className="rounded-xl border border-cyan-500/25 bg-[#0b111c]/85 p-3 flex flex-wrap items-center justify-between gap-2.5">
            <div className="space-y-0.5">
              <p className="text-[11px] font-mono2 font-bold uppercase tracking-wider text-cyan-300">
                Catálogo de Guías ({catalogMeta.count || 0} indexadas)
              </p>
              <p className="text-[11px] text-slate-400">
                Se actualiza solo cada lunes en GitHub Pages
                {catalogMeta.updatedAt
                  ? ` · Última sincr. local: ${new Date(catalogMeta.updatedAt).toLocaleDateString("es-ES")}`
                  : ""}
                .
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleRebuildIndex}
              data-testid="refresh-guides-catalog-button"
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/45 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", busy ? "animate-spin" : "")} />
              Actualizar catálogo ahora
            </button>
          </div>

          {/* Sub-sección para eliminar fichas o partes concretas de un juego elegido desde un desplegable */}
          <div className="rounded-xl border border-rose-500/25 bg-[#0b111c]/90 p-3 space-y-2.5" data-testid="per-game-cleanup-panel">
            <p className="text-[11px] font-mono2 font-bold uppercase tracking-wider text-rose-300">
              Eliminar ficha o datos de un juego concreto ({storedGames.length} en la app):
            </p>

            {storedGames.length === 0 ? (
              <p className="text-xs text-slate-400">Aún no hay fichas de juegos almacenadas en la memoria local.</p>
            ) : (
              <>
                <select
                  data-testid="per-game-select"
                  value={selectedGameUrl}
                  onChange={(e) => {
                    setSelectedGameUrl(e.target.value);
                    setPerGameFeedback(null);
                  }}
                  className="w-full rounded-xl border border-cyan-500/30 bg-[#070a10] px-3 py-2 text-xs font-semibold text-slate-100 outline-none focus:border-cyan-400"
                >
                  {storedGames.map((g) => {
                    const tags = [
                      g.inPlaying ? "Jugando" : null,
                      g.inFavorites ? "Favorito" : null,
                      g.screenshotsCount > 0 ? `${g.screenshotsCount} img` : null,
                      g.hasVideo ? "vídeo" : null,
                      g.trophiesCount > 0 ? `${g.trophiesCount} trof.` : null,
                      g.pdfsCount > 0 ? `${g.pdfsCount} PDF` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <option key={g.url} value={g.url}>
                        {g.title}{tags ? ` (${tags})` : ""}
                      </option>
                    );
                  })}
                </select>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs text-slate-300 pt-0.5">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={perGameOpts.all}
                      checked={perGameOpts.all || perGameOpts.images}
                      onChange={(e) => setPerGameOpts((o) => ({ ...o, images: e.target.checked }))}
                      className="h-4 w-4 rounded accent-rose-400"
                    />
                    <span>Imágenes</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={perGameOpts.all}
                      checked={perGameOpts.all || perGameOpts.video}
                      onChange={(e) => setPerGameOpts((o) => ({ ...o, video: e.target.checked }))}
                      className="h-4 w-4 rounded accent-rose-400"
                    />
                    <span>Vídeo</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={perGameOpts.all}
                      checked={perGameOpts.all || perGameOpts.trophies}
                      onChange={(e) => setPerGameOpts((o) => ({ ...o, trophies: e.target.checked }))}
                      className="h-4 w-4 rounded accent-rose-400"
                    />
                    <span>Trofeos</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={perGameOpts.all}
                      checked={perGameOpts.all || perGameOpts.pdfs}
                      onChange={(e) => setPerGameOpts((o) => ({ ...o, pdfs: e.target.checked }))}
                      className="h-4 w-4 rounded accent-rose-400"
                    />
                    <span>Guías PDF</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={perGameOpts.all}
                      checked={perGameOpts.all || perGameOpts.progress}
                      onChange={(e) => setPerGameOpts((o) => ({ ...o, progress: e.target.checked }))}
                      className="h-4 w-4 rounded accent-rose-400"
                    />
                    <span>Progreso</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none font-bold text-rose-300">
                    <input
                      type="checkbox"
                      checked={perGameOpts.all}
                      onChange={(e) => setPerGameOpts((o) => ({ ...o, all: e.target.checked }))}
                      className="h-4 w-4 rounded accent-rose-500"
                    />
                    <span>Todo (Ficha entera)</span>
                  </label>
                </div>

                <button
                  type="button"
                  data-testid="per-game-delete-button"
                  disabled={busy || !selectedGameUrl}
                  onClick={handleDeleteSelectedGameParts}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 transition-colors disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-300" />
                  {perGameOpts.all ? "Eliminar ficha completa del juego elegido" : "Borrar elementos seleccionados de este juego"}
                </button>
              </>
            )}

            {perGameFeedback && (
              <p
                className={cn(
                  "rounded-xl border px-3 py-2 text-xs",
                  perGameFeedback.tone === "ok"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : perGameFeedback.tone === "err"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      : "border-amber-500/35 bg-amber-500/10 text-amber-300",
                )}
              >
                {perGameFeedback.text}
              </p>
            )}
          </div>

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
              data-testid="trigger-clear-everything-btn"
              disabled={busy}
              onClick={handleOpenClearEverythingPrompt}
              className={cn(
                "flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50",
                confirmResetAll
                  ? "border-rose-400 bg-rose-500/20 text-rose-100"
                  : "border-rose-500/40 text-rose-300 hover:bg-rose-500/15",
              )}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Borrar todo (incl. Favoritos)
            </button>
          </div>

          {confirmResetAll && (
            <div
              data-testid="clear-everything-prompt-box"
              className="rounded-xl border border-amber-400/45 bg-[#0e1320] p-3.5 space-y-3 text-xs"
            >
              <p className="font-semibold text-amber-200 leading-relaxed">
                ¿Quieres dejar guardados sin borrar el <strong className="text-cyan-300">código de HLTB</strong>, el{" "}
                <strong className="text-cyan-300">enlace de Metacritic</strong> y todos los{" "}
                <strong className="text-cyan-300">Trofeos</strong> (iconos, textos y DLCs) de las fichas?
              </p>
              <div className="flex flex-col sm:flex-row flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="clear-keep-essential-btn"
                  disabled={busy}
                  onClick={() => executeClearEverything({ preserveEssentialGameData: true })}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-cyan-400/60 bg-cyan-500/20 px-3 py-2 font-bold text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-50 transition-colors"
                >
                  <Check className="h-3.5 w-3.5 text-cyan-300" />
                  Sí, conservar HLTB, Metacritic y Trofeos
                </button>
                <button
                  type="button"
                  data-testid="clear-wipe-absolutely-all-btn"
                  disabled={busy}
                  onClick={() => executeClearEverything({ preserveEssentialGameData: false })}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/55 bg-rose-500/20 px-3 py-2 font-bold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-300" />
                  No, borrar absolutamente todo
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmResetAll(false)}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-slate-300 hover:text-white transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>

        {/* BLOQUE DE ACTUALIZACIÓN MANUAL DE FICHAS POR PLANTILLA JSON (INDIVIDUAL Y LISTADO MÚLTIPLE) */}
        <div
          className="mt-4 rounded-2xl border border-amber-400/30 bg-gradient-to-br from-amber-500/[0.07] via-[#070a10]/90 to-[#070a10]/95 p-4 space-y-3.5"
          data-testid="manual-json-updater-panel"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-xs font-mono2 font-bold uppercase tracking-wider text-amber-300">
              <FileJson className="h-3.5 w-3.5 text-amber-400" /> Actualización Manual de Juegos por JSON (Individual / Listado)
            </h3>

            {/* Selector Modo Individual vs Modo Listado Múltiple */}
            <div className="inline-flex rounded-xl border border-amber-400/30 bg-[#070a10] p-1 gap-1">
              <button
                type="button"
                data-testid="manual-mode-single"
                onClick={() => setManualMode("single")}
                className={cn(
                  "rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors",
                  manualMode === "single"
                    ? "bg-amber-400 text-slate-950"
                    : "text-slate-300 hover:text-amber-200",
                )}
              >
                Modo Individual (1 juego)
              </button>
              <button
                type="button"
                data-testid="manual-mode-batch"
                onClick={() => setManualMode("batch")}
                className={cn(
                  "rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors",
                  manualMode === "batch"
                    ? "bg-amber-400 text-slate-950"
                    : "text-slate-300 hover:text-amber-200",
                )}
              >
                Modo Listado (Varios juegos)
              </button>
            </div>
          </div>

          <p className="text-[11px] text-slate-300 leading-relaxed">
            {manualMode === "single"
              ? "1.º Descarga la plantilla individual, escribe el nombre del juego y envíasela al asistente para que te genere su JSON completo. 2.º Elige el juego de tu lista de Jugando/Favoritos (o Crear nuevo) y sube el JSON recibido: quedará completo, marcado en Favoritos ♥ y sin caducidad."
              : "1.º Descarga la plantilla de listado múltiple, escribe dentro todos los juegos que quieras (ej. 5 juegos) y envíasela al asistente. 2.º Sube aquí el JSON múltiple recibido: la app creará o actualizará cada juego de forma individual, los marcará automáticamente en Favoritos ♥ y sus datos no caducarán."}
          </p>

          {manualMode === "single" && (
            <div className="space-y-1.5">
              <label htmlFor="manual-target-game-select" className="block text-xs font-semibold text-amber-200">
                Juego destino en Jugando o Favoritos ({pinnedGames.length} disponibles):
              </label>
              <select
                id="manual-target-game-select"
                data-testid="manual-target-game-select"
                value={manualTargetUrl}
                onChange={(e) => setManualTargetUrl(e.target.value)}
                className="w-full rounded-xl border border-amber-400/35 bg-[#070a10] px-3 py-2 text-xs font-semibold text-slate-100 outline-none focus:border-amber-400"
              >
                {pinnedGames.map((pg) => {
                  const badge =
                    pg.inPlaying && pg.inFavorites
                      ? "Jugando + Favorito"
                      : pg.inPlaying
                        ? "Jugando"
                        : "Favorito";
                  return (
                    <option key={pg.url} value={pg.url}>
                      {pg.fichaLocked ? "🔒 " : ""}{pg.title} ({pg.fichaLocked ? "BLOQUEADA" : badge})
                    </option>
                  );
                })}
                <option value="__NEW__">➕ Crear / detectar automáticamente por el título del JSON (y añadir a Favoritos)</option>
              </select>
            </div>
          )}

          <div className="flex flex-wrap gap-2.5 pt-0.5">
            <button
              type="button"
              data-testid="download-manual-template-button"
              disabled={busy}
              onClick={() => handleDownloadRequestTemplate(manualMode)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-400/45 bg-amber-500/10 px-3.5 py-2.5 text-xs font-bold text-amber-200 hover:bg-amber-500/20 transition-colors disabled:opacity-50"
            >
              <Download className="h-4 w-4 text-amber-300" />
              {manualMode === "single"
                ? "1. Descargar Plantilla Individual"
                : "1. Descargar Plantilla de Listado"}
            </button>

            <input
              ref={manualJsonFileRef}
              type="file"
              accept="application/json,.json"
              onChange={handleManualGameJsonUpload}
              className="hidden"
            />
            <button
              type="button"
              data-testid="upload-manual-game-json-button"
              disabled={busy || isManualTargetLocked}
              title={
                isManualTargetLocked
                  ? "Ficha bloqueada con el candado: desbloquéala en su página para poder subir un JSON"
                  : "Subir o arrastrar archivo JSON para revisar su vista previa antes de aplicar"
              }
              onClick={() => {
                if (!isManualTargetLocked) manualJsonFileRef.current?.click();
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!busy && !isManualTargetLocked) setManualDropActive(true);
              }}
              onDragLeave={() => setManualDropActive(false)}
              onDrop={handleManualGameJsonDrop}
              className={cn(
                "inline-flex flex-1 flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 rounded-xl border-2 px-3.5 py-2.5 text-xs font-black uppercase tracking-wider transition-all disabled:opacity-50",
                manualDropActive
                  ? "border-dashed border-cyan-300 bg-cyan-400 text-slate-950 ring-2 ring-cyan-300 scale-[1.01]"
                  : "border-transparent bg-amber-400 text-slate-950 hover:bg-amber-300",
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {isManualTargetLocked
                  ? "🔒 Ficha bloqueada (desbloquéala para subir JSON)"
                  : manualDropActive
                    ? "Suelta aquí el archivo .JSON"
                    : manualMode === "single"
                      ? "2. Subir JSON (Vista previa)"
                      : "2. Subir JSON Múltiple (Vista previa)"}
              </span>
            </button>
          </div>

          {/* Consola / Log de avisos y diagnóstico para poder copiar y mostrar cualquier problema */}
          {manualLogs.length > 0 && (
            <div className="rounded-xl border border-slate-700/90 bg-[#05080f] p-3 space-y-2" data-testid="manual-json-log-box">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono2 font-bold uppercase tracking-wider text-slate-400">
                  Registro de actualización manual ({manualLogs.length} eventos)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyManualLogs}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-300 hover:bg-cyan-500/20"
                  >
                    {copiedManualLog ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedManualLog ? "Log copiado" : "Copiar log"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualLogs([])}
                    className="text-[10px] text-slate-500 hover:text-slate-300"
                  >
                    Limpiar
                  </button>
                </div>
              </div>

              <div className="max-h-40 overflow-y-auto space-y-1 font-mono2 text-[11px] leading-relaxed">
                {manualLogs.map((entry, i) => (
                  <p
                    key={i}
                    className={cn(
                      "break-words",
                      entry.level === "OK"
                        ? "text-emerald-300"
                        : entry.level === "ERR"
                          ? "text-rose-300"
                          : entry.level === "WARN"
                            ? "text-amber-300"
                            : "text-cyan-300",
                    )}
                  >
                    <span className="text-slate-500">[{entry.time}]</span>{" "}
                    <span className="font-bold">[{entry.level}]</span> {entry.msg}
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* BLOQUE DE COPIA DE SEGURIDAD JSON LOCAL (EXPORTAR / IMPORTAR) */}
        <div className="mt-4 rounded-2xl border border-emerald-500/25 bg-[#070a10]/80 p-4 space-y-3" data-testid="json-backup-panel">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-xs font-mono2 font-bold uppercase tracking-wider text-emerald-400">
              <FileJson className="h-3.5 w-3.5" /> Copia de Seguridad Local (Exportar / Importar JSON)
            </h3>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Guarda o restaura en un archivo <code className="text-emerald-300">.json</code> tus juegos en{" "}
            <strong>Jugando</strong>, <strong>Favoritos</strong>, progreso de capítulos y trofeos, carátulas
            personalizadas, listas de trofeos en caché y ajustes de retención.
          </p>

          <div className="space-y-1.5 text-xs text-slate-300">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={backupIncludeKeys}
                onChange={(e) => setBackupIncludeKeys(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-400"
              />
              <span>Incluir mis claves API locales (Google, Groq, Mistral, NVIDIA y SteamGridDB) al exportar</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={backupReplaceMode}
                onChange={(e) => setBackupReplaceMode(e.target.checked)}
                className="h-4 w-4 rounded accent-amber-400"
              />
              <span>Al importar: reemplazar mis listas actuales en lugar de fusionarlas</span>
            </label>
          </div>

          <div className="flex flex-wrap gap-2.5 pt-0.5">
            <button
              type="button"
              data-testid="export-json-backup-button"
              disabled={busy}
              onClick={handleExportJsonBackup}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
            >
              <Download className="h-4 w-4" /> Exportar Backup JSON
            </button>

            <input
              ref={fileImportRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportJsonFile}
              className="hidden"
            />
            <button
              type="button"
              data-testid="import-json-backup-button"
              disabled={busy}
              onClick={() => fileImportRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!busy) setBackupDropActive(true);
              }}
              onDragLeave={() => setBackupDropActive(false)}
              onDrop={handleBackupJsonDrop}
              className={cn(
                "inline-flex flex-1 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold uppercase tracking-wider transition-all disabled:opacity-50",
                backupDropActive
                  ? "border-2 border-dashed border-cyan-300 bg-cyan-500/25 text-white ring-2 ring-cyan-400/50"
                  : "border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25",
              )}
            >
              <Upload className="h-4 w-4" />
              {backupDropActive ? "Suelta aquí el Backup .JSON" : "Importar o arrastrar Backup JSON"}
            </button>
          </div>

          {backupFeedback && (
            <p
              className={cn(
                "rounded-xl border px-3 py-2 text-xs",
                backupFeedback.tone === "ok"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : backupFeedback.tone === "err"
                    ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                    : "border-cyan-500/35 bg-cyan-500/10 text-cyan-300",
              )}
            >
              {backupFeedback.text}
            </p>
          )}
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" /> API Key de Google AI Studio (Trofeos en Español + Datos Técnicos)
              </label>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
              >
                Obtener clave gratis en Google AI Studio <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <p className="mt-0.5 text-[10px] text-slate-400">
              100 % privada: se guarda exclusivamente en el almacenamiento local de tu dispositivo, jamás en internet ni en GitHub.
            </p>
            <div className="mt-1.5 flex gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showGeminiKey ? "text" : "password"}
                  data-testid="storage-gemini-key-input"
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  placeholder="Pega tu API Key de Google AI Studio (AIza…)…"
                  autoComplete="off"
                  className="w-full rounded-xl border border-emerald-500/30 bg-[#0b111c] pl-3 pr-9 py-2 text-xs text-slate-100 outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowGeminiKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label={showGeminiKey ? "Ocultar clave" : "Mostrar clave"}
                >
                  {showGeminiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveGeminiKey}
                className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Guardar
              </button>
              {geminiKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleClearGeminiKey}
                  title="Borrar API Key local"
                  className="rounded-xl border border-rose-500/40 px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {geminiFeedback ? (
              <p
                data-testid="gemini-key-feedback"
                className={cn(
                  "mt-2 rounded-xl border px-3 py-2 text-xs font-medium",
                  geminiFeedback.tone === "ok"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : geminiFeedback.tone === "err"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      : geminiFeedback.tone === "warn"
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        : "border-cyan-500/35 bg-cyan-500/10 text-cyan-300",
                )}
              >
                {geminiFeedback.text}
              </p>
            ) : geminiKey.trim().length >= 20 ? (
              <p className="mt-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400">
                <Check className="h-3.5 w-3.5" /> Clave almacenada en local en este dispositivo.
              </p>
            ) : null}
          </div>

          {/* Selector de Modo / Prioridad Multi-IA con salto automático anti-bucle */}
          <div className="rounded-xl border border-emerald-500/25 bg-[#0b111c]/90 p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="preferred-ai-select" className="text-xs font-semibold text-emerald-300">
                Enrutador Multi-IA (salto automático si una falla):
              </label>
              <select
                id="preferred-ai-select"
                data-testid="preferred-ai-select"
                value={preferredAi}
                onChange={(e) => handlePreferredAiChange(e.target.value)}
                className="max-w-full rounded-lg border border-emerald-500/35 bg-[#070a10] px-2.5 py-1.5 text-xs font-bold text-emerald-300 outline-none focus:border-emerald-400"
              >
                {AI_PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-slate-400">
              Los modelos activos se descubren en tiempo real desde <code>/models</code> con ranking automático por nueva
              generación (sin quedarse obsoletos cuando salgan nuevos modelos).
            </p>

            {/* Opción C: Modo Cero IA Automática (Solo bajo clic manual) */}
            <label className="mt-2 flex items-start gap-2.5 rounded-xl border border-fuchsia-400/30 bg-fuchsia-500/[0.07] p-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="manual-ai-only-toggle"
                checked={manualAiOnly}
                onChange={(e) => {
                  const next = e.target.checked;
                  setManualAiOnly(next);
                  setManualAiOnlyMode(next);
                }}
                className="mt-0.5 h-4 w-4 rounded accent-fuchsia-400"
              />
              <span className="text-[11px] text-slate-200 leading-snug">
                <strong className="text-fuchsia-300">Usar IA solo manualmente (Ahorro máximo de tokens):</strong> al
                entrar a un juego nuevo carga gratis sus datos web y no consume ningún token de IA salvo que pulses tú
                expresamente un botón con el icono de IA.
              </span>
            </label>

            {/* Selectores opcionales de modelo vivo descubierto por proveedor */}
            {(discoveredByProv.gemini.length > 0 ||
              discoveredByProv.groq.length > 0 ||
              discoveredByProv.nvidia.length > 0) && (
              <div className="pt-2 grid gap-2 sm:grid-cols-3">
                {[
                  { id: "gemini", label: "Modelo Gemini vivo" },
                  { id: "groq", label: "Modelo Groq vivo" },
                  { id: "nvidia", label: "Modelo NVIDIA vivo" },
                ].map((prov) =>
                  discoveredByProv[prov.id]?.length > 0 ? (
                    <div key={prov.id} className="space-y-1">
                      <span className="block text-[10px] font-mono2 uppercase text-slate-400">{prov.label}</span>
                      <select
                        value={pinnedModels[prov.id] || "auto"}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPinnedModels((p) => ({ ...p, [prov.id]: val }));
                          setPinnedModelForProvider(prov.id, val);
                        }}
                        className="w-full rounded-lg border border-cyan-500/25 bg-[#070a10] px-2 py-1 text-[11px] text-cyan-200 outline-none focus:border-cyan-400"
                      >
                        <option value="auto">Auto (Mejor generación activa)</option>
                        {discoveredByProv[prov.id].map((mId) => (
                          <option key={mId} value={mId}>
                            {mId}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null,
                )}
              </div>
            )}
          </div>

          {/* 2.B GROQ API KEY */}
          <div className="border-t border-cyan-500/15 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                <Zap className="h-3.5 w-3.5 text-amber-400" /> API Key de Groq (Ultrarrápida para listas largas de trofeos)
              </label>
              <a
                href="https://console.groq.com/keys"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
              >
                Obtener clave gratis en Groq <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="mt-1.5 flex gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showGroqKey ? "text" : "password"}
                  data-testid="storage-groq-key-input"
                  value={groqKey}
                  onChange={(e) => setGroqKey(e.target.value)}
                  placeholder="Pega tu API Key de Groq (gsk_…)…"
                  autoComplete="off"
                  className="w-full rounded-xl border border-amber-500/30 bg-[#0b111c] pl-3 pr-9 py-2 text-xs text-slate-100 outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={() => setShowGroqKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label={showGroqKey ? "Ocultar clave" : "Mostrar clave"}
                >
                  {showGroqKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleSaveExtraProvider("groq", groqKey, setGroqKey, setGroqApiKey, setGroqFeedback, "Groq")
                }
                className="flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3.5 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Guardar
              </button>
              {groqKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setGroqApiKey("");
                    setGroqKey("");
                    onMemoryChanged?.();
                    scheduleAutoCloudSync(900);
                    setGroqFeedback({ tone: "warn", text: "API Key de Groq eliminada y sincronizada." });
                    notifyAppEvent("API Key de Groq eliminada y sincronizada.", "warn");
                  }}
                  title="Borrar API Key local"
                  className="rounded-xl border border-rose-500/40 px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {groqFeedback && (
              <p
                className={cn(
                  "mt-2 rounded-xl border px-3 py-2 text-xs",
                  groqFeedback.tone === "ok"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : groqFeedback.tone === "err"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      : "border-amber-500/35 bg-amber-500/10 text-amber-300",
                )}
              >
                {groqFeedback.text}
              </p>
            )}
          </div>

          {/* 2.C MISTRAL AI API KEY */}
          <div className="border-t border-cyan-500/15 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-300">
                <Sparkles className="h-3.5 w-3.5 text-sky-400" /> API Key de Mistral AI (Opcional — requiere plan activo en Mistral)
              </label>
              <a
                href="https://console.mistral.ai/api-keys"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
              >
                Obtener clave en Mistral <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="mt-1.5 flex gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showMistralKey ? "text" : "password"}
                  data-testid="storage-mistral-key-input"
                  value={mistralKey}
                  onChange={(e) => setMistralKey(e.target.value)}
                  placeholder="Pega tu API Key de Mistral AI…"
                  autoComplete="off"
                  className="w-full rounded-xl border border-sky-500/30 bg-[#0b111c] pl-3 pr-9 py-2 text-xs text-slate-100 outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  onClick={() => setShowMistralKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label={showMistralKey ? "Ocultar clave" : "Mostrar clave"}
                >
                  {showMistralKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleSaveExtraProvider(
                    "mistral",
                    mistralKey,
                    setMistralKey,
                    setMistralApiKey,
                    setMistralFeedback,
                    "Mistral AI",
                  )
                }
                className="flex items-center gap-1.5 rounded-xl border border-sky-400/50 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Guardar
              </button>
              {mistralKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setMistralApiKey("");
                    setMistralKey("");
                    onMemoryChanged?.();
                    scheduleAutoCloudSync(900);
                    setMistralFeedback({ tone: "warn", text: "API Key de Mistral eliminada y sincronizada." });
                    notifyAppEvent("API Key de Mistral eliminada y sincronizada.", "warn");
                  }}
                  title="Borrar API Key local"
                  className="rounded-xl border border-rose-500/40 px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {mistralFeedback && (
              <p
                className={cn(
                  "mt-2 rounded-xl border px-3 py-2 text-xs",
                  mistralFeedback.tone === "ok"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : mistralFeedback.tone === "err"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      : "border-sky-500/35 bg-sky-500/10 text-sky-300",
                )}
              >
                {mistralFeedback.text}
              </p>
            )}
          </div>

          {/* 2.D NVIDIA NIM API KEY */}
          <div className="border-t border-cyan-500/15 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-lime-300">
                <KeyRound className="h-3.5 w-3.5 text-lime-400" /> API Key de NVIDIA NIM (Usa tu Worker v9 como pasarela CORS)
              </label>
              <a
                href="https://build.nvidia.com/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
              >
                Obtener clave en NVIDIA NIM <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="mt-1.5 flex gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type={showNvidiaKey ? "text" : "password"}
                  data-testid="storage-nvidia-key-input"
                  value={nvidiaKey}
                  onChange={(e) => setNvidiaKey(e.target.value)}
                  placeholder="Pega tu API Key de NVIDIA (nvapi-…)…"
                  autoComplete="off"
                  className="w-full rounded-xl border border-lime-500/30 bg-[#0b111c] pl-3 pr-9 py-2 text-xs text-slate-100 outline-none focus:border-lime-400"
                />
                <button
                  type="button"
                  onClick={() => setShowNvidiaKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label={showNvidiaKey ? "Ocultar clave" : "Mostrar clave"}
                >
                  {showNvidiaKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleSaveExtraProvider(
                    "nvidia",
                    nvidiaKey,
                    setNvidiaKey,
                    setNvidiaApiKey,
                    setNvidiaFeedback,
                    "NVIDIA NIM",
                  )
                }
                className="flex items-center gap-1.5 rounded-xl border border-lime-400/50 bg-lime-500/15 px-3.5 py-2 text-xs font-bold text-lime-200 hover:bg-lime-500/25 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Guardar
              </button>
              {nvidiaKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setNvidiaApiKey("");
                    setNvidiaKey("");
                    onMemoryChanged?.();
                    scheduleAutoCloudSync(900);
                    setNvidiaFeedback({ tone: "warn", text: "API Key de NVIDIA eliminada y sincronizada." });
                    notifyAppEvent("API Key de NVIDIA eliminada y sincronizada.", "warn");
                  }}
                  title="Borrar API Key local"
                  className="rounded-xl border border-rose-500/40 px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {nvidiaFeedback && (
              <p
                className={cn(
                  "mt-2 rounded-xl border px-3 py-2 text-xs",
                  nvidiaFeedback.tone === "ok"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : nvidiaFeedback.tone === "err"
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      : "border-lime-500/35 bg-lime-500/10 text-lime-300",
                )}
              >
                {nvidiaFeedback.text}
              </p>
            )}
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

          <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
            <div className="flex h-full flex-col justify-between gap-1.5">
              <label htmlFor="input-sync-token" className="block text-xs font-semibold leading-snug text-slate-300">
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

            <div className="flex h-full flex-col justify-between gap-1.5">
              <label htmlFor="input-master-pass" className="block text-xs font-semibold leading-snug text-slate-300">
                Cerradura 2: Contraseña Maestra (<span className="text-indigo-300 font-mono2 text-[11px]">AES-256</span>)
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
                <span>Incluir también todas mis claves API (Google, Groq, Mistral, NVIDIA y SteamGridDB) en el paquete cifrado</span>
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

        {/* REGISTRO DE LOG (ÚLTIMOS 2 EVENTOS DE LA APP) */}
        <div
          data-testid="settings-event-log-section"
          className="mt-4 rounded-2xl border border-cyan-500/25 bg-[#080d17]/95 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ScrollText className="h-4 w-4 text-cyan-400" />
              <h4 className="font-heading text-xs sm:text-sm font-black uppercase tracking-wider text-white">
                Registro de Log (Últimos 2 registros)
              </h4>
            </div>
            {recentLogs.length > 0 && (
              <button
                type="button"
                onClick={clearEventLogsHistory}
                className="text-[11px] font-semibold text-slate-400 hover:text-rose-300 transition-colors"
              >
                Limpiar log
              </button>
            )}
          </div>

          {recentLogs.length === 0 ? (
            <p className="text-xs text-slate-500">
              Aún no hay eventos registrados.
            </p>
          ) : (
            <div className="space-y-1.5">
              {recentLogs.slice(0, 2).map((entry) => (
                <div
                  key={entry.id}
                  data-testid="settings-event-log-item"
                  className={cn(
                    "flex items-start gap-2.5 rounded-xl border px-3 py-2 text-xs",
                    entry.tone === "err"
                      ? "border-rose-500/35 bg-rose-500/[0.07] text-rose-200"
                      : entry.tone === "warn"
                        ? "border-amber-400/35 bg-amber-500/[0.07] text-amber-200"
                        : entry.tone === "info"
                          ? "border-indigo-400/35 bg-indigo-500/[0.07] text-indigo-200"
                          : "border-cyan-500/25 bg-cyan-500/[0.06] text-cyan-100",
                  )}
                >
                  <span className="shrink-0 font-mono2 text-[10px] uppercase tracking-wider text-slate-400 mt-0.5">
                    {entry.date ? `${entry.date} · ` : ""}{entry.time}
                  </span>
                  <span className="min-w-0 flex-1 leading-relaxed break-words">{entry.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>

      <JsonImportPreviewModal
        open={Boolean(jsonPreviewDrafts?.length)}
        initialDraftGames={jsonPreviewDrafts || []}
        onClose={() => setJsonPreviewDrafts(null)}
        onCommitted={async (res) => {
          setJsonPreviewDrafts(null);
          setManualLogs(res.logs || []);
          await loadAll();
          onMemoryChanged?.();
          if (res.ok) {
            notifyAppEvent(
              `Importación JSON aplicada (${res.updatedCount} ${res.updatedCount === 1 ? "ficha actualizada" : "fichas actualizadas"}).`,
              "ok",
            );
          }
        }}
      />
    </Dialog>
  );
}
