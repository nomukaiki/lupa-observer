import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { Allowances, PER_ADDRESS, PER_APP, visitorAddress } from "../src/limits.ts";
import { batch, event, post, serve, testConfig } from "./helpers.ts";

const PROXY_KEY = "test-proxy-key";
const store = { insert: async () => {}, query: async () => [] };
const full = (overrides = {}) => batch(Array.from({ length: 100 }, () => event()), overrides);
const from = (address: string) => ({ "X-Visitor-Address": address, "X-Proxy-Key": PROXY_KEY });

test("an allowance runs out and fills up again", () => {
  const allowances = new Allowances({ burst: 100, perMinute: 60 });
  assert.equal(allowances.wait("a", 100, 0), 0);
  allowances.take("a", 100, 0);
  assert.equal(allowances.wait("a", 10, 0), 10);
  assert.equal(allowances.wait("a", 10, 9_000), 1);
  assert.equal(allowances.wait("a", 10, 10_000), 0);
  assert.equal(allowances.wait("b", 100, 0), 0, "others are not affected");
  assert.equal(allowances.wait("a", 101, 3600_000), 1, "it never holds more than the burst");
});

test("forgets who has been away, and never remembers too many", () => {
  const allowances = new Allowances({ burst: 60, perMinute: 60 }, 3);
  allowances.take("a", 1, 0);
  allowances.take("b", 1, 61_000);
  assert.equal(allowances.size, 1);
  for (const key of ["c", "d", "e", "f"]) allowances.take(key, 1, 61_000);
  assert.equal(allowances.size, 3);
});

test("refuses a flood from one address, and only that", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const base = await serve(t, store, testConfig({ proxyKey: PROXY_KEY }));
  for (let sent = 0; sent < PER_ADDRESS.burst; sent += 100) {
    assert.equal((await post(base, full(), from("203.0.113.7"))).status, 202);
  }
  const refused = await post(base, full(), from("203.0.113.7"));
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  assert.equal(refused.headers.get("access-control-allow-origin"), "*");
  assert.equal((await post(base, full(), from("203.0.113.8"))).status, 202);
  assert.ok(!warn.mock.calls.some((c) => String(c.arguments[0]).includes("203.0.113")), "the address must not be logged");
});

test("nonsense and unknown keys use up the allowance too", async (t) => {
  t.mock.method(console, "warn", () => {});
  const base = await serve(t, store, testConfig({ proxyKey: PROXY_KEY }));
  const statuses: number[] = [];
  for (let i = 0; i < PER_ADDRESS.burst + 50; i += 50) {
    statuses.push(...await Promise.all(Array.from({ length: 50 }, async () => (await post(base, "{", from("203.0.113.7"))).status)));
  }
  assert.equal(statuses[0], 400);
  assert.equal(statuses.at(-1), 429);
});

test("refuses a flood for one app from many addresses, and only that app", async (t) => {
  t.mock.method(console, "warn", () => {});
  const base = await serve(t, store, testConfig({ proxyKey: PROXY_KEY }));
  let sent = 0;
  const next = () => from(`198.51.100.${Math.floor(sent++ / 5)}`);
  for (let i = 0; i < PER_APP.burst; i += 100) assert.equal((await post(base, full(), next())).status, 202);
  assert.equal((await post(base, full(), from("203.0.113.7"))).status, 429);
  assert.equal((await post(base, full({ write_key: "lw_site_key" }), from("203.0.113.7"))).status, 202);
});

test("without a proxy key, only apps are limited", async (t) => {
  const base = await serve(t, store);
  for (let sent = 0; sent <= PER_ADDRESS.burst; sent += 100) assert.equal((await post(base, full())).status, 202);
});

test("believes a visitor's address only from the proxy", () => {
  const address = (headers: Record<string, string>, key: string | undefined = PROXY_KEY) =>
    visitorAddress({ headers, socket: { remoteAddress: "::ffff:127.0.0.1" } } as unknown as IncomingMessage, key);
  const visitor = { "x-visitor-address": "203.0.113.7", "x-forwarded-for": "10.0.0.1, 192.0.2.9" };
  assert.equal(address({ ...visitor, "x-proxy-key": PROXY_KEY }), "203.0.113.7");
  assert.equal(address({ ...visitor, "x-proxy-key": "guess" }), "192.0.2.9");
  assert.equal(address(visitor), "192.0.2.9", "what the caller wrote in front does not count");
  assert.equal(address({}), "127.0.0.1");
  assert.equal(visitorAddress({ headers: visitor, socket: {} } as unknown as IncomingMessage, undefined), undefined);
});

test("an IPv6 network counts as one address", () => {
  const address = (ip: string) => visitorAddress({ headers: { "x-forwarded-for": ip }, socket: {} } as unknown as IncomingMessage, PROXY_KEY);
  assert.equal(address("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(address("2001:0db8:0001:0002:ffff:1:2:3"), "2001:db8:1:2::/64");
  assert.equal(address("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(address("::1"), "0:0:0:0::/64");
  assert.notEqual(address("2001:db8:1:3::1"), address("2001:db8:1:2::1"));
  assert.equal(address("::ffff:203.0.113.7"), "203.0.113.7");
});
