/**
 * Proxy CORS privado y gratuito opcional en Cloudflare Workers (100.000 peticiones/día gratis, ~30 ms).
 * Compatible también con cabeceras Authorization (SteamGridDB API).
 */
export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "*",
        },
      });
    }

    const reqUrl = new URL(request.url);
    const target = reqUrl.searchParams.get("url");
    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response("Uso: ?url=https://...", { status: 400 });
    }

    const reqHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    };
    const auth = request.headers.get("Authorization");
    if (auth) reqHeaders["Authorization"] = auth;
    const accept = request.headers.get("Accept");
    if (accept) reqHeaders["Accept"] = accept;

    const upstream = await fetch(target, {
      headers: reqHeaders,
      redirect: "follow",
    });

    const headers = new Headers(upstream.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Access-Control-Expose-Headers", "*");
    headers.delete("Content-Security-Policy");
    headers.delete("X-Frame-Options");

    return new Response(upstream.body, {
      status: upstream.status,
      headers,
    });
  },
};
