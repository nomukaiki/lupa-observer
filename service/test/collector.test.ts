import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { create, fromBinary, type MessageInitShape, toBinary } from "@bufbuild/protobuf";
import { timestampFromDate, timestampNow } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createConnectTransport, createGrpcWebTransport } from "@connectrpc/connect-node";
import type { Store } from "../src/clickhouse.ts";
import { COLLECT_PATH } from "../src/collector.ts";
import { CollectorService, CollectRequestSchema, EventType, VisitorIdentity } from "../src/gen/lupa/v1/collector_pb.js";
import { PER_ADDRESS } from "../src/limits.ts";
import { CHROME, post, serve, testConfig } from "./helpers.ts";

function memoryStore() {
  const tables: Record<string, Record<string, unknown>[]> = { events: [], taps: [] };
  const store: Store = { insert: async (table, rows) => void tables[table]!.push(...(rows as unknown as Record<string, unknown>[])), query: async () => [] };
  return { store, tables };
}

type Batch = Omit<Exclude<MessageInitShape<typeof CollectRequestSchema>, { $typeName: string }>, "$typeName">;
const event = (id: string) => ({ id, type: EventType.TRACK, name: "signup", timestamp: timestampNow(), anonymousId: "anon-1" });
const batch = (overrides: Batch = {}): Batch => ({ writeKey: "lw_ios_key", sentAt: timestampNow(), context: { platform: "ios" }, events: [event("e-1")], ...overrides });
const bytes = (value: Batch) => toBinary(CollectRequestSchema, create(CollectRequestSchema, value)) as Uint8Array<ArrayBuffer>;

const send = (base: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  fetch(base + COLLECT_PATH, { method: "POST", headers: { "User-Agent": CHROME, ...headers }, body });

test("the address is the one the SDKs have built in", () => {
  assert.equal(COLLECT_PATH, "/lupa.v1.CollectorService/Collect");
});

test("generated clients can call it, over Connect and over gRPC-Web", async (t) => {
  const { store, tables } = memoryStore();
  const baseUrl = await serve(t, store);
  for (const transport of [
    createConnectTransport({ baseUrl, httpVersion: "1.1" }),
    createConnectTransport({ baseUrl, httpVersion: "1.1", useBinaryFormat: false }),
    createGrpcWebTransport({ baseUrl, httpVersion: "1.1" }),
  ]) {
    const client = createClient(CollectorService, transport);
    const answer = await client.collect(batch({ events: [event("good"), { ...event("bad"), name: "" }] }));
    assert.deepEqual([answer.accepted, answer.rejected], [1, 1]);
    await assert.rejects(client.collect(batch({ writeKey: "nope" })), (error) => ConnectError.from(error).code === Code.Unauthenticated);
  }
  assert.equal(tables.events!.length, 3);
});

test("the contract and the older JSON store the same rows", async (t) => {
  const { store, tables } = memoryStore();
  const base = await serve(t, store);
  const at = new Date(Date.now() - 60_000);
  const context = { platform: "ios", os: "iOS", device: "iPhone17,1", locale: "en-GB" };
  const properties = { from: "LST", stops: 3, km: 1.5, direct: true, none: null, nested: { a: [1] }, empty: "" };
  const utm = { source: "newsletter", medium: "email", campaign: "spring" };
  const window = { width: 393, height: 852 };
  const headers = { "CF-IPCountry": "PT" };
  assert.equal((await send(base, bytes(batch({
    context: { ...context, appVersion: "1.4", osVersion: "18.2", sdkName: "lupa-swift", sdkVersion: "0.2.0" },
    events: [{ id: "e", type: EventType.SCREEN, name: "screen_view", timestamp: timestampFromDate(at), anonymousId: "a", userId: "u", sessionId: "s", page: "Trips", referrer: "r.example", utm, window, identity: VisitorIdentity.KEPT, properties }],
    taps: [{ id: "t", timestamp: timestampFromDate(at), page: "Trips", x: 0, y: 0.25, window }],
  })), headers)).status, 200);
  assert.equal((await post(base, {
    write_key: "lw_ios_key",
    sent_at: new Date().toISOString(),
    context: { ...context, app_version: "1.4", os_version: "18.2", sdk_name: "lupa-swift", sdk_version: "0.2.0" },
    events: [
      { id: "e", type: "screen", name: "screen_view", timestamp: at.toISOString(), anonymous_id: "a", user_id: "u", session_id: "s", page: "Trips", referrer: "r.example", utm, window, identity: "kept", properties },
      { id: "t", type: "tap", timestamp: at.toISOString(), page: "Trips", x: 0, y: 0.25, window },
    ],
  }, headers)).status, 202);
  for (const rows of Object.values(tables)) {
    assert.equal(rows.length, 2);
    const [contract, json] = rows.map(({ received_at: _, ...row }) => row);
    assert.deepEqual(contract, json);
  }
  assert.equal(tables.events![0]!.country, "PT");
  for (const [row] of Object.values(tables)) assert.deepEqual([row!.window_width, row!.window_height], [393, 852]);
});

test("refuses what it cannot take, with a status that says whether to send again", async (t) => {
  t.mock.method(console, "error", () => {});
  const { store, tables } = memoryStore();
  const base = await serve(t, store);
  const status = async (body: Uint8Array<ArrayBuffer>, headers = {}) => (await send(base, body, headers)).status;
  assert.equal(await status(new Uint8Array([0xff, 0xff, 0xff])), 400);
  assert.equal(await status(new Uint8Array()), 401);
  assert.equal(await status(bytes(batch({ events: [] }))), 400);
  assert.equal(await status(bytes(batch({ events: Array.from({ length: 100 }, (_, i) => event(`e-${i}`)), taps: [{ id: "t" }] }))), 400);
  assert.equal(await status(bytes(batch({ writeKey: "x".repeat(600 * 1024) }))), 413);
  assert.equal(await status(bytes(batch({ writeKey: "lw_site_key" })), { Origin: "https://elsewhere.example" }), 403);
  assert.equal((await fetch(base + COLLECT_PATH)).status, 405);
  assert.equal(tables.events!.length, 0);

  const down = await serve(t, { insert: async () => { throw new Error("down"); }, query: async () => [] });
  assert.equal((await send(down, bytes(batch()))).status, 503);
});

test("odd values cost one event, not the batch or the service", async (t) => {
  const { store, tables } = memoryStore();
  const base = await serve(t, store);
  const answer = await send(base, bytes(batch({ events: [
    event("good"),
    { ...event("no type"), type: 99 as EventType },
    { ...event("no time"), timestamp: undefined },
    { ...event("far off"), timestamp: { seconds: 9_000_000_000_000_000n } },
  ], taps: [{ id: "t", timestamp: timestampNow(), page: "Trips", x: NaN, y: 0.5 }] })));
  assert.equal(answer.status, 200);
  assert.deepEqual([tables.events!.map((row) => row.event_id), tables.taps], [["good"], []]);

  // Properties inside properties, 3,000 deep.
  let deep: number[] = [];
  const varint = (n: number): number[] => n > 127 ? [(n % 128) | 128, ...varint(Math.floor(n / 128))] : [n];
  const wrap = (field: number, inner: number[]) => [field * 8 + 2, ...varint(inner.length), ...inner];
  for (let i = 0; i < 3_000; i++) deep = wrap(1, wrap(2, wrap(5, deep)));
  const status = (await send(base, new Uint8Array(wrap(4, wrap(11, deep))))).status;
  assert.ok(status >= 400, `${status}`);
  assert.equal((await send(base, bytes(batch()))).status, 200, "still up");
});

test("a browser may call it from any site", async (t) => {
  const base = await serve(t, memoryStore().store);
  const preflight = await fetch(base + COLLECT_PATH, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers")!, /Connect-Protocol-Version/);
  assert.equal((await send(base, bytes(batch({ writeKey: "lw_site_key" })), { Origin: "https://site.example" })).headers.get("access-control-allow-origin"), "*");
});

test("bots are answered but not stored", async (t) => {
  const { store, tables } = memoryStore();
  const base = await serve(t, store);
  assert.equal((await send(base, bytes(batch({ context: { platform: "web" } })), { "User-Agent": "Googlebot/2.1" })).status, 200);
  assert.equal(tables.events!.length, 0);
});

test("what the Swift SDK writes is what the contract says", async () => {
  // The Swift tests check that the SDK writes exactly this file.
  const hex = await readFile(new URL("../../proto/testdata/swift-batch.hex", import.meta.url), "utf8");
  const at = timestampFromDate(new Date("2027-01-15T08:00:00.250Z"));
  assert.deepEqual(fromBinary(CollectRequestSchema, Buffer.from(hex.trim(), "hex")), create(CollectRequestSchema, {
    writeKey: "lw_test",
    sentAt: timestampFromDate(new Date("2027-01-15T08:00:05Z")),
    context: { platform: "ios", appVersion: "1.2", os: "iOS", osVersion: "18.1", device: "iPhone17,1", locale: "en-GB", sdkName: "lupa-swift", sdkVersion: "test" },
    events: [
      { id: "e-1", type: EventType.SCREEN, name: "screen_view", timestamp: at, anonymousId: "anon", userId: "user-7", sessionId: "s", page: "Trips", window: { width: 393, height: 852 }, properties: {} },
      { id: "e-2", type: EventType.TRACK, name: "trip_added", timestamp: at, anonymousId: "anon", sessionId: "s", properties: { direct: true, from: "São Bento 🚆", km: 1.5, none: "", stops: 300 } },
      { id: "e-3", type: EventType.IDENTIFY, name: "identify", timestamp: at, anonymousId: "anon", userId: "user-7", sessionId: "s", properties: {} },
    ],
    taps: [{ id: "t-1", timestamp: at, page: "Trips", x: 0, y: 0.75, window: { width: 393, height: 852 } }],
  }));
});

test("both ways in share the limits", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { store, tables } = memoryStore();
  const base = await serve(t, store, testConfig({ proxyKey: "test-proxy-key" }));
  const headers = { "X-Visitor-Address": "203.0.113.7", "X-Proxy-Key": "test-proxy-key" };
  const hundred = (prefix: string) => Array.from({ length: 100 }, (_, i) => event(`${prefix}-${i}`));
  const json = { write_key: "lw_ios_key", context: { platform: "ios" }, events: hundred("j").map(({ id }) => ({ id, type: "track", name: "signup", timestamp: new Date().toISOString(), anonymous_id: "a" })) };
  // All but 50 of what one address may send, so that a batch of 100 is refused once it has been read.
  assert.equal((await send(base, bytes(batch({ events: hundred("first").slice(50) })), headers)).status, 200);
  assert.equal((await post(base, json, headers)).status, 202);
  for (let i = 1; i < PER_ADDRESS.burst / 200; i++) {
    assert.equal((await send(base, bytes(batch({ events: hundred(`c${i}`) })), headers)).status, 200);
    assert.equal((await post(base, json, headers)).status, 202);
  }
  const refused = await send(base, bytes(batch({ events: hundred("late") })), headers);
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  assert.equal(refused.headers.get("access-control-allow-origin"), "*");
  assert.equal((await refused.json() as { code: string }).code, "resource_exhausted");
  assert.equal((await post(base, json, headers)).status, 429);
  assert.equal(tables.events!.length, PER_ADDRESS.burst - 50);
  assert.equal((await send(base, bytes(batch()), { ...headers, "X-Visitor-Address": "203.0.113.8" })).status, 200);
});
