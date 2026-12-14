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
    let target = reqUrl.searchParams.get("url");

    // Soportar también formato /https://... por si se invoca como ruta
    if (!target && /^\/https?:\/\//i.test(reqUrl.pathname)) {
      target = reqUrl.pathname.slice(1) + reqUrl.search;
    }

    if (!target || !/^https?:\/\//i.test(target)) {
      return new Response(
        JSON.stringify({ ok: true, service: "guias-downloader-worker", usage: "?url=https://..." }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
        },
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
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Access-Control-Allow-Headers", reqHeadersList);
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
      return new Response(
        JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }),
        {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
        },
      );
    }
  },
};
