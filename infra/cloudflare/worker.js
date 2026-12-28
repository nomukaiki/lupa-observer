// Puts Lupa on its own domain: every request goes to the Cloud Run service (ORIGIN).
// The service reads X-Forwarded-Host for the Google sign-in address and X-Visitor-Country for the
// visitor's country, because Cloudflare drops its own CF-IPCountry on the way out of a Worker.
// X-Visitor-Address is for the limit on events per visitor. Lupa believes it only with PROXY_KEY,
// as anyone can call the Cloud Run address themselves and write what they like in a header.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    const target = new URL(url.pathname + url.search, env.ORIGIN);
    const forwarded = new Request(target, request);
    forwarded.headers.set("X-Forwarded-Host", url.host);
    forwarded.headers.set("X-Visitor-Country", request.cf?.country ?? "");
    forwarded.headers.set("X-Visitor-Address", request.headers.get("CF-Connecting-IP") ?? "");
    forwarded.headers.set("X-Proxy-Key", env.PROXY_KEY ?? "");
    // Redirects belong to the browser, not to this Worker.
    return fetch(forwarded, { redirect: "manual" });
  },
};
