import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { SearchConfig } from "../src/config.ts";
import { parseApps, parseSearch } from "../src/config.ts";
import { bingDay, searchDays } from "../src/engines.ts";
import { serve, signIn, testConfig } from "./helpers.ts";

const store = { insert: async () => {}, query: async () => [] };
const DAYS = searchDays(7);
const [before, today] = [DAYS[0]!, DAYS.at(-1)!];

interface Call { method: string; path: string; auth?: string; body?: any }

/** Stands in for Google, Bing, IndexNow and the site itself. */
async function world(t: TestContext, { googleSites = ["sc-domain:127.0.0.1"], bingSites = true, fail = false } = {}) {
  const calls: Call[] = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const url = new URL(req.url!, address);
    const call: Call = { method: req.method!, path: decodeURIComponent(url.pathname), ...(req.headers.authorization && { auth: req.headers.authorization }), ...(text && { body: JSON.parse(text) }) };
    calls.push(call);
    const json = (body: unknown, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const { path, body } = call;
    if (path === "/meta/token") return json({ access_token: "token-1" });
    if (path === "/meta/email") return res.end("lupa@project.example\n");
    if (path === "/webmasters/v3/sites") {
      return fail ? json({ error: { message: "API not enabled" } }, 403) : json({ siteEntry: googleSites.map((siteUrl) => ({ siteUrl, permissionLevel: "siteFullUser" })) });
    }
    if (path.endsWith("/searchAnalytics/query")) {
      const row = (key: string, clicks: number, impressions: number, position: number) => ({ keys: [key], clicks, impressions, ctr: clicks / impressions, position });
      if (body.dimensions[0] === "date") return json({ rows: [row(before, 1, 10, 8), row(today, 3, 30, 2), row(DAYS.at(-2)!, 1, 10, 6)] });
      return json({ rows: [row(body.dimensions[0], 4, 40, 3)] });
    }
    if (path.includes("/sitemaps/")) return res.end();
    if (path === "/v1/urlInspection/index:inspect") return json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-01T00:00:00Z" } } });
    if (path === "/bing/GetUserSites") return json({ d: [{ Url: `${address}/`, IsVerified: bingSites }] });
    const date = (day: string) => `/Date(${Date.parse(day) + 7 * 3600_000}-0700)/`;
    if (path === "/bing/GetRankAndTrafficStats") return json({ d: [{ Date: date(today), Clicks: 2, Impressions: 20 }, { Date: date("2020-01-01"), Clicks: 99, Impressions: 99 }] });
    if (path.startsWith("/bing/Get")) {
      return json({ d: [
        { Date: date(today), Query: "a", Clicks: 1, Impressions: 10, AvgImpressionPosition: 2 },
        { Date: date(DAYS.at(-2)!), Query: "a", Clicks: 1, Impressions: 30, AvgImpressionPosition: 6 },
        { Date: date(before), Query: "old", Clicks: 9, Impressions: 9, AvgImpressionPosition: 1 },
      ] });
    }
    if (path === "/bing/SubmitFeed") return json({ d: null });
    if (path === "/indexnow") return res.writeHead(202).end();
    if (path === "/sitemap.xml") return res.end(`<urlset><url><loc>${address}/</loc></url></urlset>`);
    if (path === "/") return res.end("<title>Home</title>");
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const search: SearchConfig = {
    google: { metadataUrl: `${address}/meta`, api: address, inspectApi: address },
    bing: { apiKey: "bing-secret", api: `${address}/bing` },
    indexNowUrl: `${address}/indexnow`,
  };
  const apps = parseApps(JSON.stringify([{ id: "site", name: "Site", writeKey: "lw_site_key", site: address }, { id: "ios", name: "iOS", writeKey: "lw_ios_key" }]));
  const base = await serve(t, store, testConfig({ apps, search }));
  const cookie = await signIn(base);
  const ask = async (path: string, method = "GET"): Promise<any> => (await fetch(`${base}${path}`, { method, headers: { Cookie: cookie } })).json();
  return { base, cookie, address, calls, ask };
}

test("adds up a period and the one before it, for both engines", async (t) => {
  const { ask, calls, address } = await world(t);
  const { google, bing } = await ask("/api/search?app=site&range=7d");
  assert.deepEqual(google.current, { clicks: 4, impressions: 40, position: 3 });
  assert.deepEqual(google.previous, { clicks: 1, impressions: 10, position: 8 });
  assert.equal(google.series.length, 7);
  assert.deepEqual(google.series.at(-1), { t: today, clicks: 3, impressions: 30 });
  assert.deepEqual(google.queries, [{ name: "query", clicks: 4, impressions: 40, position: 3 }]);
  assert.ok(calls.filter((c) => c.path.startsWith("/webmasters")).every((c) => c.auth === "Bearer token-1"));

  assert.equal(bing.property, `${address}/`);
  assert.deepEqual(bing.current, { clicks: 2, impressions: 20, position: null });
  assert.deepEqual(bing.queries, [{ name: "a", clicks: 2, impressions: 40, position: 5 }]);

  const count = calls.length;
  await ask("/api/search?app=site&range=7d");
  assert.equal(calls.length, count, "the engines are not asked twice in a row");
});

test("says how to give access when the site is not in the accounts", async (t) => {
  const { ask } = await world(t, { googleSites: ["sc-domain:other.example"], bingSites: false });
  assert.deepEqual(await ask("/api/search?app=site"), { google: { state: "no_access", account: "lupa@project.example" }, bing: { state: "no_access" } });
});

test("one engine failing leaves the other", async (t) => {
  const { ask } = await world(t, { fail: true });
  const { google, bing } = await ask("/api/search?app=site");
  assert.deepEqual(google, { state: "failed", message: "Google answered 403: API not enabled" });
  assert.equal(bing.state, "ok");
});

test("sends sitemaps and announces pages", async (t) => {
  const { ask, calls, address } = await world(t);
  assert.deepEqual(await ask("/api/search/sitemaps?app=site", "POST"), [{ to: "Google" }, { to: "Bing" }]);
  assert.ok(calls.some((c) => c.method === "PUT" && c.path === `/webmasters/v3/sites/sc-domain:127.0.0.1/sitemaps/${address}/sitemap.xml`));
  assert.deepEqual(calls.find((c) => c.path === "/bing/SubmitFeed")!.body, { siteUrl: `${address}/`, feedUrl: `${address}/sitemap.xml` });

  assert.deepEqual(await ask("/api/search/announce?app=site", "POST"), [{ to: "IndexNow" }]);
  const { body } = calls.find((c) => c.path === "/indexnow")!;
  const { indexNow } = await ask("/api/search/check?app=site");
  assert.deepEqual(body, { host: new URL(address).host, key: indexNow.key, urlList: [`${address}/`] });
  assert.match(indexNow.key, /^[0-9a-f]{32}$/);

  assert.deepEqual(await ask("/api/search/index?app=site"), [{ url: `${address}/`, indexed: true, coverage: "Submitted and indexed", crawledAt: 1796083200 }]);
});

test("needs a sign-in, a website, and POST to send", async (t) => {
  const { base, cookie, calls } = await world(t);
  const status = async (path: string, init: RequestInit = {}) => (await fetch(`${base}${path}`, init)).status;
  assert.equal(await status("/api/search?app=site"), 401);
  assert.equal(await status("/api/search/announce?app=site", { method: "POST" }), 401);
  assert.equal(await status("/api/search?app=ios", { headers: { Cookie: cookie } }), 404);
  assert.equal(await status("/api/search/announce?app=site", { headers: { Cookie: cookie } }), 404);
  assert.equal(await status("/api/search?app=site&range=24h", { headers: { Cookie: cookie } }), 400);
  assert.deepEqual(calls, []);
});

test("settings", () => {
  const app = { id: "a", name: "A", writeKey: "lw_12345" };
  const site = (extra: object) => parseApps(JSON.stringify([{ ...app, ...extra }]))[0]!.site;
  assert.equal(site({}), undefined);
  assert.equal(site({ origins: ["https://a.example"] }), "https://a.example");
  assert.equal(site({ origins: ["https://a.example"], site: "https://b.example" }), "https://b.example");
  assert.throws(() => site({ site: "a.example" }), /site/);
  assert.throws(() => site({ site: "file:///etc" }), /site/);
  assert.deepEqual(Object.keys(parseSearch({})), ["indexNowUrl"]);
  assert.equal(parseSearch({ BING_WEBMASTER_API_KEY: "k", LUPA_SEARCH_CONSOLE: "on" }).bing!.apiKey, "k");
});

test("days", () => {
  assert.deepEqual(searchDays(1, new Date("2026-03-02T05:00:00Z")), ["2026-02-27", "2026-02-28"], "Pacific time is still on 1 March");
  assert.equal(bingDay("/Date(1316156400000-0700)/"), "2011-09-16");
});
