// Needs a ClickHouse server: CLICKHOUSE_URL, or http://localhost:8123 with user and password "lupa".
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { ClickHouse } from "../../src/clickhouse.ts";
import { migrate } from "../../src/migrate.ts";
import { apps, live, overview, type Filter } from "../../src/queries.ts";
import { batch, event, post, serve, testConfig } from "../helpers.ts";

const config = testConfig({
  workspace: `test-${crypto.randomUUID()}`,
  clickhouse: { url: process.env.CLICKHOUSE_URL ?? "http://localhost:8123", user: "lupa", password: "lupa", database: "lupa_test" },
});
const db = new ClickHouse(config.clickhouse);
const filter: Filter = { workspace: config.workspace, app: "ios", range: "7d", timezone: "Europe/London", platform: "" };
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 3600_000).toISOString();

before(async () => {
  await migrate(db, config.clickhouse.database);
  assert.deepEqual(await migrate(db, config.clickhouse.database), [], "a second run has nothing to do");
});

test("counts what was sent, once, for the person who did it", async (t) => {
  const base = await serve(t, db, config);
  const send = async (body: unknown) => assert.equal((await post(base, body)).status, 202);

  const first = batch([
    event({ type: "screen", name: "screen_view", page: "Trips", anonymous_id: "phone" }),
    event({ name: "trip_added", anonymous_id: "phone", properties: { from: "LST" } }),
    event({ type: "identify", name: "identify", anonymous_id: "phone", user_id: "user-1" }),
    event({ name: "trip_added", anonymous_id: "phone", user_id: "user-1" }),
  ]);
  await send(first);
  await send(first); // The SDK did not see the first answer.
  // The same person on another device, and somebody else.
  await send(batch([event({ name: "trip_added", anonymous_id: "watch", user_id: "user-1", session_id: "session-2" })], { context: { platform: "watchos" } }));
  await send(batch([event({ name: "trip_added", anonymous_id: "stranger", session_id: "session-3" })]));
  // Last week, and another app.
  await send(batch([event({ name: "trip_added", anonymous_id: "old", timestamp: daysAgo(8), session_id: "session-4" })]));
  await send(batch([event({ name: "other_app" })], { write_key: "lw_site_key" }));

  const all = await overview(db, filter);
  assert.deepEqual(all.current, { users: 2, sessions: 3, views: 1, events: 5 });
  assert.deepEqual(all.previous, { users: 1, sessions: 1, views: 0, events: 1 });
  assert.deepEqual(all.breakdowns.event, [{ name: "trip_added", users: 2, events: 4 }]);
  assert.deepEqual(all.breakdowns.page, [{ name: "Trips", users: 1, events: 1 }]);
  assert.deepEqual(all.platforms, ["ios", "watchos"]);
  assert.equal(all.series.length, 7);
  assert.equal(all.series.at(-1)!.users, 2);

  const watch = await overview(db, { ...filter, platform: "watchos" });
  assert.equal(watch.current.events, 1);

  const hours = await overview(db, { ...filter, range: "24h" });
  assert.equal(hours.series.length, 24);
  assert.equal(hours.series.reduce((sum, p) => sum + p.views, 0), 1);

  const now = await live(db, filter);
  assert.equal(now.activeUsers, 2);
  assert.equal(now.minutes.length, 30);
  assert.equal(now.minutes.reduce((a, b) => a + b, 0), 5);
  assert.ok(now.lastEventAt! > Date.now() / 1000 - 60);

  const summary = await apps(db, config.workspace, config.apps);
  assert.deepEqual(summary.map((a) => [a.id, a.activeNow, a.users, a.events]), [["site", 1, 1, 1], ["ios", 2, 2, 5]]);
});

test("an app that never sent anything has zeros, not an error", async () => {
  const empty = { ...filter, workspace: "nobody" };
  assert.deepEqual((await overview(db, empty)).current, { users: 0, sessions: 0, views: 0, events: 0 });
  assert.equal((await live(db, empty)).lastEventAt, null);
  assert.equal((await apps(db, "nobody", config.apps))[0]!.lastEventAt, null);
});

test("names from outside cannot change a query", async () => {
  const hostile = { ...filter, platform: "' OR 1=1 --" };
  assert.equal((await overview(db, hostile)).current.events, 0);
});
