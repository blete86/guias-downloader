/**
 * Proxy CORS privado y gratuito opcional en Cloudflare Workers (100.000 peticiones/día gratis, ~30 ms).
 * Si quieres velocidad idéntica a un servidor dedicado sin pagar nada:
 *  1. Entra en https://workers.cloudflare.com -> Create Worker
 *  2. Pega este archivo y pulsa Deploy
 *  3. En Guías Downloader -> botón "Local DB" -> pega tu URL: https://tu-worker.tu-cuenta.workers.dev/?url=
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
      return new Response("Uso: ?url=https://www.eliteguias.com/...", { status: 400 });
    }

    const upstream = await fetch(target, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
      },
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
