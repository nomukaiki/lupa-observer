// Puts Lupa on its own domain: every request goes to the Cloud Run service (ORIGIN).
// The service reads X-Forwarded-Host for the Google sign-in address and X-Visitor-Country for the
// visitor's country, because Cloudflare drops its own CF-IPCountry on the way out of a Worker.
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
    // Redirects belong to the browser, not to this Worker.
    return fetch(forwarded, { redirect: "manual" });
  },
};
