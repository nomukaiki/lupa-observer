import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { checkSite, parsePage, sameSite } from "../src/site.ts";

type Reply = string | { status?: number; headers?: Record<string, string>; body?: string };
const KEY = "0123456789abcdef";

/** A website made of `files`; `$SITE` in them becomes its address. */
async function website(t: TestContext, files: Record<string, Reply>): Promise<{ site: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url!);
    const file = files[req.url!] ?? files["*"] ?? { status: 404 };
    const { status = 200, headers = {}, body = "" } = typeof file === "string" ? { body: file } : file;
    const type = req.url!.endsWith(".xml") ? "application/xml" : req.url!.endsWith(".txt") ? "text/plain" : "text/html";
    res.writeHead(status, { "Content-Type": type, ...headers }).end(body.replaceAll("$SITE", site));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { site, asked };
}

const page = (path: string, title: string, head = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="About ${title}"><meta name="viewport" content="width=device-width"><meta property="og:image" content="/i.png"><link rel="canonical" href="$SITE${path}">${head}</head><body></body></html>`;
const sitemap = (...paths: string[]) => `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>${p.startsWith("http") ? p : `$SITE${p}`}</loc></url>`).join("")}</urlset>`;

test("a site in order has nothing to fix", async (t) => {
  const { site } = await website(t, {
    "/": page("/", "Home"),
    "/about": page("/about", "About"),
    "/robots.txt": "User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: $SITE/index.xml",
    "/index.xml": "<sitemapindex><sitemap><loc>$SITE/pages.xml</loc></sitemap></sitemapindex>",
    "/pages.xml": sitemap("/", "/about"),
    [`/${KEY}.txt`]: `${KEY}\n`,
  });
  const report = await checkSite(site, KEY);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.sitemaps, [{ url: `${site}/pages.xml`, pages: 2 }]);
  assert.deepEqual(report.pages.map((p) => [p.title, p.issues]), [["Home", []], ["About", []]]);
  assert.equal(report.indexNow.ready, true);
  const allowed = Object.fromEntries(report.crawlers.map((c) => [c.name, c.allowed]));
  assert.deepEqual([allowed.Googlebot, allowed.GPTBot], [2, 0]);
});

test("says what keeps pages out of search", async (t) => {
  const { site } = await website(t, {
    "/": page("/", "Same", '<link rel="stylesheet" href="/css/a.css">'),
    "/hidden": page("/hidden", "Hidden", '<META content="NOINDEX, follow" name="robots">'),
    "/header": { headers: { "X-Robots-Tag": "otherbot: nofollow, googlebot: noindex" }, body: page("/header", "Header") },
    "/other-bot": { headers: { "X-Robots-Tag": "otherbot: noindex, nofollow" }, body: page("/other-bot", "Other bot") },
    "/copy": page("/", "Same"),
    "/bare": "<html><body>Hello</body></html>",
    "/old": { status: 301, headers: { Location: "/" } },
    "/private/x": page("/private/x", "Private"),
    "/robots.txt": "User-agent: *\nDisallow: /private\nDisallow: /css\nDissalow: /typo\n\nUser-agent: bingbot\nDisallow: /\n",
    "/sitemap.xml": sitemap("/", "/hidden", "/header", "/other-bot", "/copy", "/bare", "/old", "/gone", "/private/x", "https://elsewhere.example/a"),
  });
  const { findings } = await checkSite(site, KEY);
  const pages = (title: string) => findings.find((f) => f.title === title)?.pages?.map((p) => p.replace(site, ""));
  assert.deepEqual(pages("Pages are hidden from search"), ["/hidden", "/header"]);
  assert.deepEqual(pages("Pages do not open"), ["/gone"]);
  assert.deepEqual(pages("Pages have no title"), ["/bare"]);
  assert.deepEqual(pages("Pages share the same title"), ["/", "/copy"]);
  assert.deepEqual(pages("Pages say their main address is another one"), ["/copy"]);
  assert.deepEqual(pages("The sitemap lists pages that redirect"), ["/old"]);
  assert.deepEqual(pages("The sitemap lists pages that robots.txt blocks"), ["/private/x"]);
  assert.deepEqual(pages("The sitemap lists pages of another site"), ["https://elsewhere.example/a"]);
  assert.deepEqual(pages("robots.txt blocks styles or scripts"), ["/css/a.css"]);
  assert.match(findings.find((f) => f.title === "robots.txt keeps out search engines")!.detail, /^bingbot may not/);
  assert.match(findings.find((f) => f.title.includes("do not understand"))!.detail, /Dissalow/);
  assert.equal(findings[0]!.level, "problem");
  assert.equal(findings.at(-1)!.level, "note");
});

test("an app that answers every address with its page", async (t) => {
  const { site } = await website(t, { "*": { headers: { "Content-Type": "text/html" }, body: page("/", "App") } });
  const titles = (await checkSite(site, KEY)).findings.map((f) => f.title);
  assert.ok(titles.includes("robots.txt is a web page"));
  assert.ok(titles.includes("There is no sitemap"));
  assert.ok(titles.includes("Missing pages look like real ones"));
});

test("a site that is down, or turns the check away", async (t) => {
  const { site } = await website(t, { "*": { status: 403 } });
  const refused = await checkSite(site, KEY);
  assert.equal(refused.reached, false);
  assert.deepEqual(refused.findings.map((f) => f.title), ["The site turned Lupa's check away"]);
  assert.deepEqual((await checkSite("http://127.0.0.1:9", KEY)).findings.map((f) => f.title), ["The site does not answer"]);
});

test("a site cannot send the check anywhere else", async (t) => {
  const inside = await website(t, { "*": "secret" });
  const { site } = await website(t, {
    "/": page("/", "Home"),
    "/away": { status: 302, headers: { Location: `${inside.site.replace("127.0.0.1", "localhost")}/token` } },
    "/robots.txt": `Sitemap: ${inside.site.replace("127.0.0.1", "localhost")}/sitemap.xml\nSitemap: $SITE/sitemap.xml`,
    "/sitemap.xml": sitemap("/", "/away"),
  });
  const { findings } = await checkSite(site, KEY);
  assert.deepEqual(inside.asked, []);
  assert.ok(findings.some((f) => f.title === "A sitemap cannot be read"));
  assert.equal(sameSite("http://169.254.169.254/", "https://example.com"), false);
  assert.equal(sameSite("https://example.com.evil.example/", "https://example.com"), false);
  assert.equal(sameSite("https://www.example.com/a", "https://example.com"), true);
});

test("links that lead away, and a home page that moves within the site", async (t) => {
  const { site } = await website(t, {
    "/": { status: 303, headers: { Location: "/welcome" } },
    "/welcome": '<html><title>Welcome</title><meta name="robots" content="max-image-preview:none, index"><a href="/sign-in">Sign in</a>',
    "/sign-in": { status: 303, headers: { Location: "https://accounts.example/" } },
  });
  const report = await checkSite(site, KEY);
  assert.deepEqual(report.pages.map((p) => [p.title, p.issues.includes("No description"), p.issues.length > 0]), [["Welcome", true, true], ["", false, false]]);
  assert.ok(report.findings.some((f) => f.title === "Pages have no description"));
  assert.ok(!report.findings.some((f) => f.title === "Pages are hidden from search"));

  const away = await website(t, { "/": { status: 301, headers: { Location: "https://elsewhere.example/" } } });
  assert.match((await checkSite(away.site, KEY)).findings[0]!.detail, /leads to another site/);
});

test("reads a page's head as browsers do", () => {
  const facts = parsePage(`<html lang=pt><title>
    A &amp; B &#8211; C</title><!-- <meta name="robots" content="noindex"> --><script>"<meta name='robots' content='noindex'>"</script>
    <meta property='og:image' content='x'><meta name="description" content="1 > 0"><a href="/a?x=1&amp;y=2">x</a>`);
  assert.deepEqual([facts.title, facts.description, facts.robots, facts.language, facts.shareImage], ["A & B – C", "1 > 0", "", "pt", true]);
  assert.deepEqual(facts.links, ["/a?x=1&y=2"]);
});
