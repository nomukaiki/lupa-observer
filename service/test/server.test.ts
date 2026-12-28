import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Store } from "../src/clickhouse.ts";
import { parseApps } from "../src/config.ts";
import type { EventRow } from "../src/ingest.ts";
import { batch, event, post, serve, signIn, testConfig } from "./helpers.ts";

function memoryStore(): Store & { rows: EventRow[] } {
  const rows: EventRow[] = [];
  return {
    rows,
    insert: async (table, added) => void (table === "events" && rows.push(...(added as EventRow[]))),
    query: async () => [],
  };
}

test("stores a batch and says how much of it", async (t) => {
  const store = memoryStore();
  const base = await serve(t, store);
  const response = await post(base, batch([event(), event({ name: "" })]), { "CF-IPCountry": "PT" });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: 1, rejected: 1 });
  assert.equal(store.rows[0]!.country, "PT");
  assert.ok(!JSON.stringify(store.rows).includes("127.0.0.1"), "the IP address must not be stored");
});

test("refuses what it cannot take", async (t) => {
  const store = memoryStore();
  const base = await serve(t, store);
  const status = async (body: unknown, headers = {}) => (await post(base, body, headers)).status;
  assert.equal(await status("{"), 400);
  assert.equal(await status("null"), 401);
  assert.equal(await status(batch([event()], { write_key: "nope" })), 401);
  assert.equal(await status(batch([])), 400);
  assert.equal(await status(batch(Array.from({ length: 101 }, () => event()))), 400);
  assert.equal((await post(base, "x".repeat(600 * 1024))).headers.get("connection"), "close");
  assert.equal(await status("x".repeat(600 * 1024)), 413);
  assert.equal(store.rows.length, 0);
});

test("a site's key works only from its own origin", async (t) => {
  const store = memoryStore();
  const base = await serve(t, store);
  const body = batch([event()], { write_key: "lw_site_key" });
  assert.equal((await post(base, body, { Origin: "https://elsewhere.example" })).status, 403);
  const allowed = await post(base, body, { Origin: "https://site.example" });
  assert.equal(allowed.status, 202);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "*");
});

test("bots are answered but not stored", async (t) => {
  const store = memoryStore();
  const base = await serve(t, store);
  const web = batch([event()], { context: { platform: "web" } });
  const response = await post(base, web, { "User-Agent": "Googlebot/2.1" });
  assert.deepEqual(await response.json(), { accepted: 0, rejected: 1 });
  assert.equal(store.rows.length, 0);

  await post(base, web, { "User-Agent": "Mozilla/5.0 (Linux; Android 13; CUBOT X70) Chrome/140.0 Mobile" });
  await post(base, batch([event()]), { "User-Agent": "Chatbot/1 CFNetwork/1568 Darwin/24.0" });
  assert.equal(store.rows.length, 2);
});

test("a storage failure asks the SDK to send again", async (t) => {
  t.mock.method(console, "error", () => {});
  const store = { insert: async () => { throw new Error("down"); }, query: async () => [] };
  const base = await serve(t, store);
  assert.equal((await post(base, batch([event()]))).status, 503);
});

test("says which version it is", async (t) => {
  const { version } = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  const base = await serve(t, memoryStore());
  assert.equal(((await (await fetch(`${base}/health`)).json()) as { version: string }).version, version);
  const dashboard = await (await fetch(base, { headers: { Cookie: await signIn(base) } })).text();
  assert.ok(dashboard.includes(`Lupa ${version}<`));
  assert.ok(!dashboard.includes("{{"));
});

test("answers health checks without a password", async (t) => {
  const response = await fetch(`${await serve(t, memoryStore())}/health`);
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { ok: boolean }).ok, true);
});

test("the dashboard and its data need the password", async (t) => {
  const base = await serve(t, memoryStore());
  assert.equal((await fetch(`${base}/api/apps`)).status, 401);
  assert.equal((await fetch(`${base}/api/apps`, { headers: { Cookie: "lupa_session=9999999999.forged" } })).status, 401);
  const home = await fetch(base, { redirect: "manual" });
  assert.equal(home.headers.get("location"), "/login");

  const wrong = await fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password: "guess" }), redirect: "manual" });
  assert.equal(wrong.headers.get("location"), "/login?error=wrong");
  assert.equal(wrong.headers.get("set-cookie"), null);

  const script = await fetch(`${base}/dashboard.js`);
  assert.equal(script.headers.get("cache-control"), "private, no-cache", "a deploy shows at the next page load");

  const cookie = await signIn(base);
  assert.equal((await fetch(`${base}/api/apps`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(base, { headers: { Cookie: cookie } })).status, 200);
});

test("dashboards that ask together whether anything is new cost one query", async (t) => {
  let queries = 0;
  const base = await serve(t, { insert: async () => {}, query: async <T>() => { queries++; return [{ id: "ios", version: "events 1" }] as T[]; } });
  assert.equal((await fetch(`${base}/api/changes`)).status, 401);
  const headers = { Cookie: await signIn(base) };
  const answers = await Promise.all([1, 2, 3].map(async () => (await fetch(`${base}/api/changes`, { headers })).json()));
  assert.deepEqual(answers, Array(3).fill({ ios: "events 1" }));
  assert.equal(queries, 1);
});

test("guessing the password is slowed down", async (t) => {
  const base = await serve(t, memoryStore());
  const attempt = async () => {
    const r = await fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password: "guess" }), redirect: "manual" });
    return r.headers.get("location");
  };
  for (let i = 0; i < 10; i++) assert.equal(await attempt(), "/login?error=wrong");
  assert.equal(await attempt(), "/login?error=too_many");
});

test("app configuration mistakes stop the start", () => {
  const app = { id: "a", name: "A", writeKey: "lw_12345" };
  assert.throws(() => parseApps("[]"), /non-empty/);
  assert.throws(() => parseApps(JSON.stringify([app, { ...app, id: "b" }])), /repeats/);
  assert.throws(() => parseApps(JSON.stringify([{ ...app, origins: ["example.com"] }])), /origins/);
});

test("pictures need a sign-in, a known app and a JPEG", async (t) => {
  const base = await serve(t, memoryStore());
  const address = `${base}/api/picture?app=ios&platform=ios&page=Trips`;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal((await fetch(address, { method: "PUT", body: jpeg })).status, 401);
  const headers = { Cookie: await signIn(base) };
  const put = async (url: string, body: string | Uint8Array) => (await fetch(url, { method: "PUT", body, headers })).status;
  assert.equal(await put(address, jpeg), 200);
  assert.equal(await put(address, "<svg onload='alert(1)'/>"), 415);
  assert.equal(await put(address, new Uint8Array(2 * 1024 * 1024 + 1)), 413);
  assert.equal(await put(address.replace("app=ios", "app=other"), jpeg), 404);
  assert.equal(await put(`${base}/api/picture?app=ios&platform=ios`, jpeg), 400);
  assert.equal(await put(`${address}&layout=fridge`, jpeg), 400);
  assert.equal((await fetch(address, { headers })).status, 404);
  assert.equal(await put(`${base}/api/overview?app=ios`, jpeg), 405);
});

test("an app's applications need a sign-in, a known app and known types", async (t) => {
  const base = await serve(t, memoryStore());
  const put = async (body: string, headers: Record<string, string>, app = "site") => (await fetch(`${base}/api/applications?app=${app}`, { method: "PUT", body, headers })).status;
  const good = '{"types":["website","ios"],"website":["/"]}';
  assert.equal(await put(good, {}), 401);
  const headers = { Cookie: await signIn(base) };
  assert.equal(await put(good, headers), 200);
  assert.equal(await put(good, headers, "other"), 404);
  const many = JSON.stringify({ types: [], website: Array.from({ length: 201 }, (_, i) => `/${i}`) });
  for (const wrong of ["{", "null", "[]", '{"types":["website"]}', '{"types":["fridge"],"website":[]}', '{"types":[],"website":[1]}', many]) {
    assert.equal(await put(wrong, headers), 400, wrong.slice(0, 40));
  }
});

test("takes a picture of a page on the app's own website", async (t) => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const asked: unknown[] = [];
  const camera = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    asked.push(JSON.parse(body));
    if (body.includes("/account")) res.writeHead(422).end(JSON.stringify({ error: "The page leads to another one" }));
    else if (body.includes("/slow")) res.writeHead(502).end("{}");
    else res.end(jpeg);
  });
  await new Promise<void>((resolve) => camera.listen(0, "127.0.0.1", resolve));
  t.after(() => camera.close());
  const stored: unknown[] = [];
  const store: Store = {
    insert: async (_, rows) => void stored.push(...(rows as { page: string; bytes: number }[]).map(({ page, bytes }) => [page, bytes])),
    query: async () => [],
  };
  const base = await serve(t, store, testConfig({ camera: { url: `http://127.0.0.1:${(camera.address() as AddressInfo).port}` } }));
  const take = (query: string, headers?: Record<string, string>) => fetch(`${base}/api/picture?${query}`, { method: "POST", ...(headers && { headers }) });
  const headers = { Cookie: await signIn(base) };
  const about = "app=site&platform=web&layout=phone&page=/about";

  assert.equal((await take(about)).status, 401);
  assert.equal((await take(about, headers)).status, 200);
  assert.deepEqual(asked, [{ url: "https://site.example/about", layout: "phone" }]);
  assert.deepEqual(stored, [["/about", 4]]);

  // Not an address on the website, whatever an event called its page.
  for (const page of ["@evil.example/", ".evil.example/", "Trips", "/invite/:token"]) {
    assert.equal((await take(`app=site&platform=web&layout=phone&page=${encodeURIComponent(page)}`, headers)).status, 404, page);
  }
  assert.equal((await take("app=ios&platform=ios&layout=phone&page=/about", headers)).status, 404);
  assert.equal(asked.length, 1);

  // What can never work is remembered, so that it is not tried at every visit; a bad moment is not.
  const refused = await take("app=site&platform=web&layout=phone&page=/account", headers);
  assert.equal(refused.status, 422);
  assert.deepEqual(await refused.json(), { error: "The page leads to another one" });
  assert.equal((await take("app=site&platform=web&layout=phone&page=/slow", headers)).status, 502);
  assert.deepEqual(stored, [["/about", 4], ["/account", 0]]);
});

test("without a camera, pictures are only added by hand", async (t) => {
  const base = await serve(t, memoryStore());
  const headers = { Cookie: await signIn(base) };
  assert.equal((await fetch(`${base}/api/picture?app=site&platform=web&layout=phone&page=/`, { method: "POST", headers })).status, 404);
});

test("a project sends its own pictures with the picture key, not the write key", async (t) => {
  const stored: unknown[] = [];
  const store: Store = {
    insert: async (_, rows) => void stored.push(...(rows as Record<string, unknown>[]).map(({ app_id, page, platform, layout }) => [app_id, page, platform, layout])),
    query: async () => [],
  };
  const base = await serve(t, store);
  const apps = (await (await fetch(`${base}/api/apps`, { headers: { Cookie: await signIn(base) } })).json()) as { id: string; pictureKey: string }[];
  const [site, ios] = apps.map((a) => a.pictureKey);
  assert.notEqual(site, ios);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const put = async (query: string, key = site, body: string | Uint8Array = jpeg) =>
    (await fetch(`${base}/v1/pictures?${query}`, { method: "PUT", body, headers: { Authorization: `Bearer ${key}` } })).status;

  const home = "platform=web&layout=phone&page=%2Fhome";
  assert.equal(await put(home), 200);
  assert.equal(await put("platform=watchos&page=Trips", ios), 200);
  assert.deepEqual(stored, [["site", "/home", "web", "phone"], ["ios", "Trips", "watchos", ""]]);

  // The write key is in every page, so it must not open this.
  assert.equal(await put(home, "lw_site_key"), 401);
  assert.equal((await fetch(`${base}/v1/pictures?${home}`, { method: "PUT", body: jpeg })).status, 401);
  assert.equal((await fetch(`${base}/v1/pictures`)).status, 401);
  // What would be stored but never shown.
  assert.equal(await put("platform=web&page=%2Fhome"), 400);
  assert.equal(await put("platform=ios&layout=desktop&page=Trips", ios), 400);
  assert.equal(await put("platform=macos&layout=desktop&page=Trips", ios), 400);
  assert.equal(await put("platform=web&layout=phone"), 400);
  assert.equal(await put(home, site, "<svg/>"), 415);
  assert.equal(await put(home, site, new Uint8Array(2 * 1024 * 1024 + 1)), 413);
  assert.equal(stored.length, 2);
});
