import assert from "node:assert/strict";
import { test } from "node:test";
import type { Store } from "../src/clickhouse.ts";
import { parseApps } from "../src/config.ts";
import type { EventRow } from "../src/ingest.ts";
import { batch, event, post, serve, signIn } from "./helpers.ts";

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

test("answers health checks without a password", async (t) => {
  const response = await fetch(`${await serve(t, memoryStore())}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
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
