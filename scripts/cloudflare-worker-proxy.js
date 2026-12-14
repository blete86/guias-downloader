/**
 * Proxy CORS privado y gratuito opcional en Cloudflare Workers (100.000 peticiones/día gratis, ~30 ms).
 * Compatible al 100% con SteamGridDB API (soporta parámetro _bearer sin preflight OPTIONS y cabecera Authorization explícita).
 */
export default {
  async fetch(request) {
    const reqHeadersList =
      request.headers.get("Access-Control-Request-Headers") ||
      "Authorization, Content-Type, Accept, X-Requested-With, x-corsfix-headers";

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": reqHeadersList,
      "Access-Control-Max-Age": "86400",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const reqUrl = new URL(request.url);
    const target = reqUrl.searchParams.get("url");
    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response("OK - Uso: ?url=https://...", { status: 200, headers: corsHeaders });
    }

    const upstreamHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    };

    // Permitir token por parámetro _bearer (evita preflight OPTIONS en todos los navegadores) o por cabecera Authorization
    const bearerParam = reqUrl.searchParams.get("_bearer");
    const authHeader = request.headers.get("Authorization");
    if (bearerParam) {
      upstreamHeaders["Authorization"] = `Bearer ${bearerParam}`;
    } else if (authHeader) {
      upstreamHeaders["Authorization"] = authHeader;
    }

    const accept = request.headers.get("Accept");
    if (accept) upstreamHeaders["Accept"] = accept;

    const upstream = await fetch(target, {
      headers: upstreamHeaders,
      redirect: "follow",
    });

    const headers = new Headers(upstream.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Access-Control-Allow-Headers", reqHeadersList);
    headers.set("Access-Control-Expose-Headers", "*");
    headers.delete("Content-Security-Policy");
    headers.delete("X-Frame-Options");
    headers.delete("Cross-Origin-Resource-Policy");

    return new Response(upstream.body, {
      status: upstream.status,
      headers,
    });
  },
};
