// Needs a ClickHouse server: CLICKHOUSE_URL, or http://localhost:8123 with user and password "lupa".
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { ClickHouse } from "../../src/clickhouse.ts";
import { migrate } from "../../src/migrate.ts";
import { savePicture } from "../../src/pictures.ts";
import { changes, live, overview, type PictureState, pictureStates, screens, summaries, type Filter } from "../../src/queries.ts";
import { batch, event, post, serve, signIn, testConfig } from "../helpers.ts";

const config = testConfig({
  workspace: `test-${crypto.randomUUID()}`,
  clickhouse: { url: process.env.CLICKHOUSE_URL ?? "http://localhost:8123", user: "lupa", password: "lupa", database: "lupa_test" },
});
const db = new ClickHouse(config.clickhouse);
const filter: Filter = { workspace: config.workspace, app: "ios", range: "7d", timezone: "Europe/London", part: "" };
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
  assert.equal(all.series.length, 7);
  assert.equal(all.series.at(-1)!.users, 2);

  const watch = await overview(db, { ...filter, part: "watchos" });
  assert.equal(watch.current.events, 1);

  const hours = await overview(db, { ...filter, range: "24h" });
  assert.equal(hours.series.length, 24);
  assert.equal(hours.series.reduce((sum, p) => sum + p.views, 0), 1);

  const now = await live(db, filter);
  assert.equal(now.activeUsers, 2);
  assert.equal(now.minutes.length, 30);
  assert.equal(now.minutes.reduce((a, b) => a + b, 0), 5);
  assert.ok(now.lastEventAt! > Date.now() / 1000 - 60);

  const summary = await summaries(db, config.workspace, config.apps);
  assert.deepEqual(summary.map((a) => [a.id, a.activeNow, a.users, a.events]), [["site", 1, 1, 1], ["ios", 2, 2, 5]]);
  assert.deepEqual(summary[1]!.parts.map((p) => [p.id, p.activeNow]), [["ios", 2], ["watchos", 1]]);
});

test("an app that never sent anything has zeros, not an error", async () => {
  const empty = { ...filter, workspace: "nobody" };
  assert.deepEqual((await overview(db, empty)).current, { users: 0, sessions: 0, views: 0, events: 0 });
  assert.equal((await live(db, empty)).lastEventAt, null);
  assert.equal((await summaries(db, "nobody", config.apps))[0]!.lastEventAt, null);
});

test("the sign of a change is another one for the app that got something, and only then", async (t) => {
  const own = { ...config, workspace: `test-${crypto.randomUUID()}` };
  const base = await serve(t, db, own);
  const now = () => changes(db, own.workspace);
  assert.deepEqual(await now(), {});
  await post(base, batch([event()]));
  await post(base, batch([event()], { write_key: "lw_site_key" }));
  const first = await now();
  assert.deepEqual(Object.keys(first).sort(), ["ios", "site"]);
  assert.deepEqual(await now(), first);
  await post(base, batch([event()]));
  const second = await now();
  assert.notEqual(second.ios, first.ios);
  assert.equal(second.site, first.site);
  await post(base, batch([{ id: crypto.randomUUID(), type: "tap", page: "Trips", x: 0.5, y: 0.5, timestamp: new Date().toISOString() }]));
  const third = await now();
  assert.notEqual(third.ios, second.ios);
  await savePicture(db, { workspace: own.workspace, app: "ios", platform: "ios", layout: "phone", page: "Trips" }, Buffer.from([0xff, 0xd8, 0xff]));
  assert.notEqual((await now()).ios, third.ios);
});

test("a list of pages divides the web into a website and a web app, also what is already stored", async (t) => {
  const own = { ...config, workspace: `test-${crypto.randomUUID()}` };
  const mine = { ...filter, workspace: own.workspace, app: "ios" };
  const base = await serve(t, db, own);
  const view = (page: string, who: string) => event({ type: "page", name: "page_view", page, anonymous_id: who, session_id: who });
  // One visitor reads the website and goes on to the app.
  await post(base, batch([view("/", "ana"), view("/blog/hello", "ana"), view("/home", "ana"), event({ name: "saved", page: "/home", anonymous_id: "ana", session_id: "ana" }), view("/", "ben")], { context: { platform: "web" } }));
  await post(base, batch([event({ type: "screen", name: "screen_view", page: "/", anonymous_id: "phone", session_id: "phone" })]));
  const parts = async () => (await summaries(db, own.workspace, config.apps))[1]!.parts.map((p) => [p.id, p.activeNow, p.lastEventAt !== null]);
  const count = async (part: string) => {
    const { current: { users, views, events } } = await overview(db, { ...mine, part });
    return [users, views, events];
  };
  assert.deepEqual(await parts(), [["ios", 1, true], ["web", 2, true]]);

  const headers = { Cookie: await signIn(base) };
  const put = async (types: string[], website: string[] = []) => (await fetch(`${base}/api/applications?app=ios`, { method: "PUT", headers, body: JSON.stringify({ types, website }) })).status;
  const before = await changes(db, own.workspace);
  assert.equal(await put(["macos", "web-app", "ios", "website"], ["/", " /blog/* ", "/", "/it's\\odd"]), 200);
  assert.notEqual((await changes(db, own.workspace)).ios, before.ios, "other open dashboards follow");
  const saved = (await (await fetch(`${base}/api/applications?app=ios`, { headers })).json()) as object;
  assert.deepEqual(saved, { types: ["website", "web-app", "ios", "macos"], website: ["/", "/blog/*", "/it's\\odd"], seen: [{ page: "/", views: 2 }, { page: "/blog/hello", views: 1 }, { page: "/home", views: 1 }] });

  assert.deepEqual(await parts(), [["ios", 1, true], ["web-app", 1, true], ["website", 2, true], ["macos", 0, false]]);
  assert.deepEqual(await count("website"), [2, 3, 3]);
  assert.deepEqual(await count("web-app"), [1, 1, 2]);
  assert.deepEqual(await count("ios"), [1, 1, 1], "a screen of the iPhone app is not the website's page of that name");
  assert.deepEqual((await overview(db, mine)).parts.map((p) => [p.id, p.users, p.views]), [["website", 2, 3], ["web-app", 1, 1], ["ios", 1, 1]]);
  assert.deepEqual(await count(""), [3, 5, 6], "someone in two of them is one person in the whole");
  assert.deepEqual((await screens(db, { ...mine, part: "web-app" })).pages.map((p) => p.page), ["/home"]);
  assert.equal((await live(db, { ...mine, part: "web-app" })).activeUsers, 1);

  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await put(["web-app"], ["/"]), 200);
  assert.deepEqual(await parts(), [["ios", 1, true], ["web-app", 2, true]], "a web app alone has every page");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await put([]), 200);
  assert.deepEqual((await parts()).map(([id]) => id), ["ios", "web"]);
});

test("names from outside cannot change a query", async () => {
  const hostile = { ...filter, part: "' OR 1=1 --" };
  assert.equal((await overview(db, hostile)).current.events, 0);
});

test("a screen has its numbers, what was done on it, and its picture", async (t) => {
  const own = { ...config, workspace: `test-${crypto.randomUUID()}` };
  const mine = { ...filter, workspace: own.workspace };
  const base = await serve(t, db, own);
  const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
  const show = (page: string, secondsAgo: number) => event({ type: "screen", name: "screen_view", page, timestamp: at(secondsAgo) });
  // Apps send no screen with an action; websites do.
  await post(base, batch([
    event({ name: "too_early", timestamp: at(60) }),
    show("Trips", 50), event({ name: "trip_added", timestamp: at(40) }),
    show("Settings", 30), event({ name: "theme_changed", timestamp: at(20) }), event({ name: "app_open", timestamp: at(15) }),
    show("Trips", 10),
  ]));
  await post(base, batch([show("Trips", 45)], { context: { platform: "watchos" } }));
  await post(base, batch([event({ name: "clicked", page: "Trips", timestamp: at(5), session_id: "other" })]));

  const tap = (x: number, y: number, page = "Trips") => ({ id: crypto.randomUUID(), type: "tap", page, x, y, timestamp: at(5) });
  const taps = batch([tap(0.5, 0.5), tap(0.501, 0.5), tap(1, 0), tap(0.1, 0.1, "Never seen")]);
  await post(base, taps);
  await post(base, taps); // Sent twice, counted once.
  // A tablet has a picture and a heatmap of its own.
  await post(base, batch([tap(0.9, 0.9)], { context: { platform: "ios", device: "iPad14,1" } }));

  const headers = { Cookie: await signIn(base) };
  const address = `${base}/api/picture?${new URLSearchParams({ app: "ios", platform: "ios", layout: "phone", page: "Trips" })}`;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x80]);
  assert.equal((await fetch(address, { method: "PUT", body: jpeg, headers })).status, 200);

  const shown = async () => (await screens(db, mine)).pages.flatMap((p) => p.screens);
  const [trips, ...rest] = await shown();
  assert.deepEqual({ ...trips, picture: null }, {
    page: "Trips", platform: "ios", layout: "phone", device: "phone", users: 1, views: 2, before: { users: 0, views: 0 }, seconds: 20, picture: null, leftOut: false,
    clicks: 3, heat: [[100, 1000, 2], [199, 0, 1]], sizes: [],
    actions: [{ name: "clicked", users: 1, events: 1 }, { name: "trip_added", users: 1, events: 1 }],
  });
  assert.ok(trips!.picture! > Date.now() - 60_000);
  assert.deepEqual(rest, [
    { page: "Settings", platform: "ios", layout: "phone", device: "phone", clicks: 0, heat: [], users: 1, views: 1, before: { users: 0, views: 0 }, seconds: 20, actions: [{ name: "theme_changed", users: 1, events: 1 }], picture: null, leftOut: false, sizes: [] },
    { page: "Trips", platform: "watchos", layout: "", device: "watch", clicks: 0, heat: [], users: 1, views: 1, before: { users: 0, views: 0 }, seconds: null, actions: [], picture: null, leftOut: false, sizes: [] },
  ]);

  const stored = await fetch(address, { headers });
  assert.equal(stored.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await stored.arrayBuffer()), jpeg);

  // The app's own project sees which screens there are, and sends one.
  const [, { pictureKey }] = (await (await fetch(`${base}/api/apps`, { headers })).json()) as [unknown, { pictureKey: string }];
  const project = { Authorization: `Bearer ${pictureKey}` };
  const listed = async () => ((await (await fetch(`${base}/v1/pictures`, { headers: project })).json()) as { screens: PictureState[] }).screens;
  const before = await listed();
  assert.deepEqual(before.map((s) => [s.page, s.platform, s.layout, s.views, s.picture !== null]), [
    ["Trips", "ios", "phone", 2, true], ["Settings", "ios", "phone", 1, false], ["Trips", "watchos", "", 1, false],
  ]);
  assert.equal((await fetch(`${base}/v1/pictures?platform=watchos&page=Trips`, { method: "PUT", body: jpeg, headers: project })).status, 200);
  assert.deepEqual((await listed()).map((s) => s.picture !== null), [true, false, true]);
  assert.ok((await shown()).find((s) => s.platform === "watchos")!.picture);

  assert.equal((await fetch(address, { method: "DELETE", headers })).status, 200);
  assert.equal((await fetch(address, { headers })).status, 404);
  const removed = (await shown())[0]!;
  assert.deepEqual([removed.picture, removed.leftOut], [null, true]);
});

test("a page is counted for each kind of device, once for the person who used two, and against the period before", async (t) => {
  const own = { ...config, workspace: `test-${crypto.randomUUID()}` };
  const mine = { ...filter, workspace: own.workspace };
  const base = await serve(t, db, own);
  const now = Date.now();
  const visit = async (who: string, width: number, days: number, ...pages: [string, number][]) => {
    const id = { anonymous_id: `${who}-${width}`, session_id: `${who}-${width}-${days}`, user_id: who };
    const views = pages.map(([page, second]) =>
      event({ ...id, type: "page", name: "page_view", page, window: { width, height: 800 }, timestamp: new Date(now - days * 24 * 3600_000 - 3600_000 + second * 1000).toISOString() }));
    await post(base, batch(views, { context: { platform: "web" } }));
  };
  await visit("ana", 390, 1, ["/", 0], ["/about", 10]);
  await visit("ana", 1440, 1, ["/", 0], ["/about", 40]);
  await visit("ben", 1440, 2, ["/", 0], ["/", 60], ["/about", 2000]); // Away for longer than half an hour.
  await visit("cem", 800, 8, ["/", 0], ["/old", 5]);

  const { devices, pages } = await screens(db, mine);
  const row = (use: { users: number; views: number; before: { users: number; views: number } }) => [use.users, use.views, use.before.users, use.before.views];
  assert.deepEqual(Object.fromEntries(devices.map((d) => [d.device, row(d)])), {
    "": [2, 7, 1, 2], desktop: [2, 5, 0, 0], phone: [1, 2, 0, 0], tablet: [0, 0, 1, 2],
  });
  assert.deepEqual(pages.map((p) => [p.page, ...row(p), p.seconds]), [["/", 2, 4, 1, 1, 40], ["/about", 2, 3, 0, 0, null]]);
  assert.deepEqual(pages[0]!.screens.map((s) => [s.device, ...row(s), s.seconds]), [["desktop", 2, 3, 0, 0, 50], ["phone", 1, 1, 0, 0, 10]]);
});

test("clicks are kept apart by the size of the window, once there are enough", async (t) => {
  const own = { ...config, workspace: `test-${crypto.randomUUID()}` };
  const mine = { ...filter, workspace: own.workspace };
  const base = await serve(t, db, own);
  const session = { type: "page", name: "page_view", page: "/", timestamp: new Date(Date.now() - 60_000).toISOString() };
  const wide = { width: 1920, height: 1080 };
  const small = { width: 1280, height: 800 };
  const web = { context: { platform: "web" } };
  const clicks = (n: number, x: number, window?: object) =>
    batch(Array.from({ length: n }, () => ({ id: crypto.randomUUID(), type: "tap", page: "/", x, y: 0.5, window, timestamp: new Date().toISOString() })), web);
  await post(base, batch([event({ ...session, window: wide })], web));
  // A narrow window on a computer is a phone, for the page and for what is done on it.
  await post(base, batch([event({ ...session, anonymous_id: "n", session_id: "n", window: { width: 500, height: 800 } }), event({ name: "joined", anonymous_id: "n", session_id: "n" })], web));

  await post(base, clicks(25, 0.4, wide));
  await post(base, clicks(19, 0.3, small));
  await post(base, clicks(2, 0.4)); // From an SDK that does not say.
  const [desktop, phone] = (await screens(db, mine)).pages[0]!.screens.sort((a, b) => a.layout.localeCompare(b.layout));
  assert.deepEqual([desktop!.layout, desktop!.clicks, desktop!.heat, desktop!.sizes], ["desktop", 46, [[80, 1000, 27], [60, 1000, 19]], []]);
  assert.deepEqual([phone!.layout, phone!.actions.map((a) => a.name)], ["phone", ["joined"]]);

  await post(base, clicks(1, 0.3, small));
  await savePicture(db, { workspace: own.workspace, app: "ios", platform: "web", layout: "desktop-wide", page: "/" }, Buffer.from([0xff, 0xd8, 0xff]));
  const { sizes } = (await screens(db, mine)).pages[0]!.screens.find((s) => s.layout === "desktop")!;
  assert.deepEqual(sizes.map((s) => [s.size, s.clicks, s.heat, s.picture !== null]), [["standard", 20, [[60, 1000, 20]], false], ["wide", 25, [[80, 1000, 25]], true]]);
  const listed = await pictureStates(db, own.workspace, "ios");
  assert.deepEqual(listed.map((s) => [s.layout, s.width, s.picture !== null]).sort(), [["desktop", 1280, false], ["desktop-wide", 1920, true], ["phone", 393, false]]);
});

test("an app added in the dashboard is there after a restart, and counts what it is sent", async (t) => {
  const own = { ...config, workspace: `test-${crypto.randomUUID()}` };
  const base = await serve(t, db, own);
  const headers = { Cookie: await signIn(base) };
  const before = await changes(db, own.workspace);
  const added = await fetch(`${base}/api/apps`, { method: "POST", headers, body: JSON.stringify({ name: "It's new", site: "new.example" }) });
  assert.deepEqual(await added.json(), { id: "it-s-new" });
  assert.notDeepEqual(await changes(db, own.workspace), before, "other open dashboards follow");

  const again = await serve(t, db, own);
  const list = async () => (await (await fetch(`${again}/api/apps`, { headers })).json()) as { id: string; name: string; site: string; writeKey: string; events: number; lastEventAt: number | null }[];
  const app = (await list())[2]!;
  assert.deepEqual([app.name, app.site, app.lastEventAt], ["It's new", "https://new.example", null]);
  assert.equal((await post(again, batch([event()], { write_key: app.writeKey }))).status, 202);
  assert.equal((await list())[2]!.events, 1);
  assert.equal((await fetch(`${again}/api/overview?app=it-s-new`, { headers })).status, 200);
});
