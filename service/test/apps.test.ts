import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNewApp } from "../src/apps.ts";
import type { Store } from "../src/clickhouse.ts";
import { batch, event, post, serve, signIn } from "./helpers.ts";

type Row = Record<string, unknown>;

/** The apps table and the events, as every instance sees them. `events` is also what apps outside the settings left behind. */
function database(): Store & { apps: Row[]; events: Row[]; asked: number; down: boolean } {
  const db = {
    apps: [] as Row[],
    events: [] as Row[],
    asked: 0,
    down: false,
    insert: async (table: string, rows: object[]) => {
      if (table === "apps") db.apps.push(...(rows as Row[]));
      if (table === "events") db.events.push(...(rows as Row[]));
    },
    query: async <T>(sql: string): Promise<T[]> => {
      if (db.down) throw new Error("down");
      if (sql.startsWith("SELECT DISTINCT app_id")) return db.events.map((e) => ({ id: e.app_id })) as T[];
      if (!sql.includes("FROM apps\n")) return [];
      db.asked++;
      return db.apps.map((a) => ({ id: a.app_id, name: a.name, writeKey: a.write_key, site: a.site })) as T[];
    },
  };
  return db;
}

async function dashboard(base: string) {
  const headers = { Cookie: await signIn(base) };
  return {
    add: (body: unknown) => fetch(`${base}/api/apps`, { method: "POST", headers, body: JSON.stringify(body) }),
    list: async () => (await (await fetch(`${base}/api/apps`, { headers })).json()) as (Row & { id: string; writeKey: string; pictureKey: string })[],
    get: (path: string) => fetch(base + path, { headers }),
  };
}

test("an app added in the dashboard works without a restart, through every instance", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const db = database();
  const [one, two] = [await serve(t, db), await serve(t, db)];
  const [here, there] = [await dashboard(one), await dashboard(two)];
  assert.equal((await there.list()).length, 2);

  const response = await here.add({ name: "  Café  Olé! ", site: "cafe.example/menu" });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { id: "cafe-ole" });

  // The other instance has not been told, and gets the events first.
  t.mock.timers.tick(2_000);
  const added = (await here.list()).at(-1)!;
  assert.match(added.writeKey, /^lw_[0-9a-f]{24}$/);
  assert.equal((await post(two, batch([event()], { write_key: added.writeKey }), { Origin: "https://app.cafe.example" })).status, 202);
  assert.equal(db.events.at(-1)!.app_id, "cafe-ole");
  assert.deepEqual({ name: added.name, site: added.site, origins: added.origins }, { name: "Café Olé!", site: "https://cafe.example", origins: [] });
  assert.deepEqual((await there.list()).map((a) => a.id), ["site", "ios", "cafe-ole"]);
  assert.equal((await there.get("/api/live?app=cafe-ole")).status !== 404, true);
  const pictures = await fetch(`${two}/v1/pictures`, { headers: { Authorization: `Bearer ${added.pictureKey}` } });
  assert.equal(((await pictures.json()) as { app: string }).app, "cafe-ole");
});

test("adding an app needs a sign-in, a name, and a public website if any", async (t) => {
  const db = database();
  const base = await serve(t, db);
  assert.equal((await fetch(`${base}/api/apps`, { method: "POST", body: JSON.stringify({ name: "Mine" }) })).status, 401);
  const { add } = await dashboard(base);
  assert.equal((await add({ name: " " })).status, 400);
  assert.equal((await add(null)).status, 400);
  assert.equal((await add({ name: "x".repeat(61) })).status, 400);
  assert.equal((await add({ name: "ios APP" })).status, 409, "the settings have one of that name");
  assert.equal(db.apps.length, 0);

  assert.deepEqual(parseNewApp('{"name":"A\\n## B"}'), { name: "A ## B" }, "it goes into the setup prompt");
  const site = (address: string) => parseNewApp(JSON.stringify({ name: "A", site: address })).site;
  assert.equal(site("https://www.Example.com/a?b"), "https://www.example.com");
  assert.equal(site(""), undefined);
  for (const inside of ["http://example.com", "localhost", "127.0.0.1", "0x7f.1", "[::1]", "metadata.google.internal", "nas.local", "javascript:alert(1)", "not an address"]) {
    assert.throws(() => site(inside), /public address/, inside);
  }
});

test("a new app never takes over an id, a key or old data", async (t) => {
  const db = database();
  db.events.push({ app_id: "blog" });
  const { add, list } = await dashboard(await serve(t, db));
  const id = async (name: string) => ((await (await add({ name })).json()) as { id: string }).id;
  assert.equal(await id("Site!"), "site-2");
  assert.equal(await id("Blog"), "blog-2");
  assert.equal(await id("例"), "app");
  assert.equal(await id("é"), "e");
  // As if a row had the id and key of an app in the settings.
  db.apps.push({ app_id: "ios", name: "Other", write_key: "lw_other_key", site: "" });
  assert.equal((await list()).find((a) => a.id === "ios")!.writeKey, "lw_ios_key");
});

test("a key nobody can look up now is not called unknown, and made-up keys cost few queries", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = database();
  const base = await serve(t, db);
  const status = async (key: string) => (await post(base, batch([event()], { write_key: key }))).status;
  assert.deepEqual(await Promise.all(Array.from({ length: 20 }, (_, i) => status(`lw_made_up_${i}`))), Array(20).fill(401));
  assert.equal(db.asked, 1);

  db.down = true;
  const other = await serve(t, db);
  assert.equal((await post(other, batch([event()], { write_key: "lw_new_app_key" }))).status, 503, "the SDK keeps the events");
  assert.equal((await post(other, batch([event()]))).status, 202, "apps in the settings need no look-up");
});
