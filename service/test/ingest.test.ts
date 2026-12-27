import assert from "node:assert/strict";
import { test } from "node:test";
import { toRows } from "../src/ingest.ts";
import { batch, CHROME, event, testConfig } from "./helpers.ts";

const receivedAt = new Date("2026-12-23T12:00:00.000Z");
const info = { workspace: "test", app: testConfig().apps[1]!, receivedAt, userAgent: CHROME, country: "GB" };
const one = (e: Record<string, unknown>, overrides = {}) => toRows(batch([e], { sent_at: receivedAt.toISOString(), ...overrides }), info);

test("a good event keeps its own time", () => {
  const { rows, rejected } = one(event({ timestamp: "2026-12-23T11:58:00.500Z" }));
  assert.equal(rejected, 0);
  assert.equal(rows[0]!.event_time, "2026-12-23 11:58:00.500");
  assert.equal(rows[0]!.app_id, "ios");
  assert.equal(rows[0]!.country, "GB");
});

test("malformed events are counted and the rest of the batch is kept", () => {
  const good = event({ timestamp: receivedAt.toISOString() });
  const bad = [
    null,
    "text",
    { ...good, id: "" },
    { ...good, type: "purchase" },
    { ...good, name: 7 },
    { ...good, timestamp: "yesterday" },
    { ...good, anonymous_id: "", user_id: "" },
    { ...good, timestamp: "2026-11-01T00:00:00Z" },
  ];
  const { rows, rejected } = toRows(batch([...bad, good], { sent_at: receivedAt.toISOString() }), info);
  assert.equal(rows.length, 1);
  assert.equal(rejected, bad.length);
});

test("a wrong device clock is corrected, the same way each time the batch is sent", () => {
  // The device is two hours ahead, and the second try reaches us 4 seconds later.
  const e = event({ timestamp: "2026-12-23T13:59:00.000Z" });
  const first = one(e, { sent_at: "2026-12-23T13:59:58.000Z" }).rows[0]!;
  const again = one(e, { sent_at: "2026-12-23T13:59:54.000Z" }).rows[0]!;
  assert.equal(first.event_time, "2026-12-23 11:59:00.000");
  assert.equal(again.event_time, first.event_time);
});

test("an event is never in the future", () => {
  const row = one(event({ timestamp: "2026-12-23T12:00:30.000Z" })).rows[0]!;
  assert.equal(row.event_time, "2026-12-23 12:00:00.000");
});

test("properties become short strings and their number is capped", () => {
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`p${i}`, i]));
  const { properties } = one(event({ timestamp: receivedAt.toISOString(), properties: { ok: true, nested: { a: 1 }, none: null, long: "x".repeat(5000), ...many } })).rows[0]!;
  assert.equal(properties.ok, "true");
  assert.equal(properties.nested, '{"a":1}');
  assert.ok(!("none" in properties));
  assert.equal(properties.long!.length, 1024);
  assert.ok(Object.keys(properties).length <= 50);
});

test("browser details come from the user agent on the web and from the SDK in an app", () => {
  const e = event({ timestamp: receivedAt.toISOString() });
  const web = one(e, { context: { platform: "web", os: "ignored" } }).rows[0]!;
  assert.deepEqual([web.browser, web.os, web.device], ["Chrome", "macOS", "Desktop"]);
  const app = one(e, { context: { platform: "ios", os: "iOS", device: "iPhone17,1" } }).rows[0]!;
  assert.deepEqual([app.browser, app.os, app.device], ["", "iOS", "iPhone17,1"]);
});

test("a tap keeps the place and loses the person and the minute", () => {
  const tap = { id: "tap-1", type: "tap", page: "Trips", x: 0.25, y: 1, timestamp: "2026-12-23T11:58:30Z", anonymous_id: "someone", session_id: "s" };
  const { rows, taps, rejected } = one(tap, { context: { platform: "ios", device: "iPad14,1" } });
  assert.deepEqual([rows.length, rejected], [0, 0]);
  assert.deepEqual(taps, [{
    workspace_id: "test", app_id: "ios", platform: "ios", layout: "tablet", page: "Trips", hour: "2026-12-23 11:00:00", x: 0.25, y: 1, event_id: "tap-1",
  }]);
  for (const bad of [{ x: -0.1 }, { y: 1.1 }, { x: "0.5" }, { page: "" }, { timestamp: "then" }]) assert.equal(one({ ...tap, ...bad }).rejected, 1);
  assert.equal(one(tap, { context: { platform: "web" } }).taps[0]!.layout, "desktop");
});
