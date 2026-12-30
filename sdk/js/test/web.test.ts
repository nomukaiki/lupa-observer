// Runs the built script in Chromium, against a small collector that can be told to fail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test, type TestContext } from "node:test";
import { fromBinary, toJson } from "@bufbuild/protobuf";
import { type Browser, chromium, type Page } from "playwright";
import { CollectRequestSchema } from "../../../service/src/gen/lupa/v1/collector_pb.js";

const SCRIPT = readFileSync(new URL("../dist/lupa.js", import.meta.url));
const COLLECT = "/lupa.v1.CollectorService/Collect";
type Sent = Record<string, any>;

/** Reads a request with the code generated from the contract, events and taps in one list. */
function read(body: Buffer): Sent {
  const { events = [], taps = [], ...batch } = toJson(CollectRequestSchema, fromBinary(CollectRequestSchema, body), { useProtoFieldName: true }) as Sent;
  return { ...batch, events: [
    ...events.map((e: Sent) => ({ ...e, type: e.type.replace("EVENT_TYPE_", "").toLowerCase() })),
    ...taps.map((e: Sent) => ({ ...e, type: "tap" })),
  ] };
}

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(() => browser.close());

async function site(t: TestContext, attributes = "", timezoneId = "Europe/London") {
  const state = { status: 200, batches: [] as Sent[], requests: [] as string[] };
  const server = createServer(async (req, res) => {
    if (req.url === COLLECT) {
      state.requests.push(`${req.method} ${req.headers["content-type"] ?? "no type"}`);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      state.batches.push(read(Buffer.concat(chunks)));
      res.writeHead(state.status, { "Access-Control-Allow-Origin": "*" }).end();
    } else if (req.url === "/lupa.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(SCRIPT);
    } else {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><script defer src="/lupa.js" data-write-key="lw_test" ${attributes}></script><a href="/next">next</a>`);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const context = await browser.newContext({ timezoneId });
  t.after(async () => {
    await context.close();
    server.closeAllConnections();
    server.close();
  });
  const page = await context.newPage();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const events = () => state.batches.flatMap((b) => b.events as Sent[]);
  /** Waits until the collector has seen `count` different events. */
  const seen = async (count: number) => {
    const deadline = Date.now() + 15_000;
    const ids = () => new Set(events().map((e) => e.id)).size;
    while (ids() < count && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.equal(ids(), count);
    return events();
  };
  return { state, page, base, events, seen };
}

/** A page sends what is left again when it closes, with the same id. */
const different = (events: Sent[]) => [...new Map(events.map((e) => [e.id, e])).values()];

const lupa = (page: Page, code: string) => page.evaluate(`window.lupa.${code}`);

describe("browser SDK", { concurrency: 4 }, () => {
  test("a page view is sent by itself, without the query string", async (t) => {
    const { page, base, seen, state } = await site(t);
    await page.goto(`${base}/pricing?email=a@b.c&utm_source=newsletter`);
    const [view] = await seen(1);
    assert.equal(view!.type, "page");
    assert.equal(view!.page, "/pricing");
    assert.deepEqual(view!.utm, { source: "newsletter" });
    assert.equal(state.batches[0]!.write_key, "lw_test");
    assert.ok(!JSON.stringify(state.batches).includes("a@b.c"));
  });

  test("route changes in a single-page app count once each", async (t) => {
    const { page, base, seen } = await site(t);
    await page.goto(`${base}/a`);
    await page.evaluate(() => {
      history.pushState(null, "", "/b");
      history.replaceState({ scroll: 10 }, "", "/b");
      history.pushState(null, "", "/b?tab=2");
    });
    await page.goBack();
    await page.goBack();
    const views = await seen(3);
    assert.deepEqual(views.map((e) => e.page), ["/a", "/b", "/a"]);
  });

  test("visitor and session survive a page load, and the last events do too", async (t) => {
    const { page, base, seen } = await site(t);
    await page.goto(`${base}/a`);
    await lupa(page, `track("clicked", { button: "next" })`);
    await page.click("a"); // At once: well before the batch timer.
    const events = await seen(3);
    assert.equal(new Set(events.map((e) => e.anonymous_id)).size, 1);
    assert.equal(new Set(events.map((e) => e.session_id)).size, 1);
    assert.deepEqual(events.find((e) => e.name === "clicked")!.properties, { button: "next" });
  });

  test("events are sent again after a failure, with the same id", async (t) => {
    const { page, base, seen, state, events } = await site(t);
    state.status = 503;
    await page.goto(base);
    await seen(1);
    state.status = 200;
    const deadline = Date.now() + 15_000;
    while (events().length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.equal(events().length, 2);
    assert.equal(events()[0]!.id, events()[1]!.id);
  });

  test("events wait for a server that is older than the script", async (t) => {
    const { page, base, seen, state, events } = await site(t);
    state.status = 405;
    await page.goto(base);
    await seen(1);
    state.status = 200;
    const deadline = Date.now() + 15_000;
    while (events().length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.equal(events()[0]!.id, events()[1]!.id);
  });

  test("sending to another address costs no CORS preflight", async (t) => {
    const lupaSite = await site(t);
    const { page, base } = await site(t, `data-endpoint="${lupaSite.base.replace("127.0.0.1", "localhost")}"`);
    await page.goto(base);
    await lupaSite.seen(1);
    assert.deepEqual(lupaSite.state.requests, ["POST no type"]);
  });

  test("properties of every kind arrive as they were", async (t) => {
    const { page, base, seen, state } = await site(t);
    await page.goto(base);
    await page.evaluate(() => (window as unknown as { lupa: { track: (name: string, properties: unknown) => void } }).lupa.track("all", {
      text: "São Bento 🚆", empty: "", stops: 300, below: -1.5, on: true, off: false, none: null, missing: undefined, odd: NaN,
      date: new Date(0), list: [1, { a: "b" }], long: "x".repeat(300_000),
    }));
    const { properties, timestamp } = (await seen(2)).find((e) => e.name === "all")!;
    assert.deepEqual({ ...properties, long: properties.long.length }, {
      text: "São Bento 🚆", empty: "", stops: 300, below: -1.5, on: true, off: false, date: "1970-01-01T00:00:00.000Z", list: `[1,{"a":"b"}]`, long: 300_000,
    });
    assert.ok(Math.abs(Date.parse(timestamp) - Date.now()) < 20_000);
    assert.ok(Math.abs(Date.parse(state.batches[0]!.sent_at) - Date.now()) < 20_000);
    assert.deepEqual(state.batches[0]!.context, { platform: "web", locale: "en-US", sdk_name: "lupa-web", sdk_version: "0.4.0" });
  });

  test("what the script before this one left behind still goes out", async (t) => {
    const { page, base, seen } = await site(t);
    const old = { id: "old", type: "page", name: "page_view", timestamp: new Date().toISOString(), anonymous_id: "a", session_id: "s", page: "/before" };
    await page.route("**/lupa.js", (route) => route.abort());
    await page.goto(base);
    await page.evaluate((saved) => localStorage.setItem("lupa.queue", saved), JSON.stringify([old]));
    await page.unroute("**/lupa.js");
    await page.reload();
    assert.ok((await seen(2)).some((e) => e.id === "old" && e.page === "/before"));
  });

  test("a refused key is not tried again", async (t) => {
    const { page, base, seen, state } = await site(t);
    state.status = 401;
    await page.goto(base);
    await seen(1);
    await page.waitForTimeout(500);
    await lupa(page, "flush()");
    assert.equal(state.batches.length, 1);
  });

  test("identify ties events to a person until reset", async (t) => {
    const { page, base, seen } = await site(t);
    await page.goto(base);
    await lupa(page, `identify("user-7")`);
    await lupa(page, `track("in")`);
    await lupa(page, "reset()");
    await lupa(page, `track("out")`);
    const events = await seen(4);
    const by = (name: string) => events.find((e) => e.name === name)!;
    assert.equal(by("identify").user_id, "user-7");
    assert.equal(by("in").user_id, "user-7");
    assert.equal(by("in").anonymous_id, by("page_view").anonymous_id);
    assert.equal(by("out").user_id, undefined);
    assert.notEqual(by("out").anonymous_id, by("in").anonymous_id);
  });

  test("with requireConsent nothing is stored or sent before optIn", async (t) => {
    const { page, base, seen, state } = await site(t, "data-require-consent");
    await page.goto(`${base}/a`);
    await lupa(page, `track("early")`);
    await lupa(page, "flush()");
    assert.equal(await page.evaluate("localStorage.length"), 0);
    assert.equal(state.batches.length, 0);
    await lupa(page, "optIn()");
    assert.deepEqual((await seen(1)).map((e) => e.page), ["/a"]);
  });

  test("optOut stops everything, also on the next page", async (t) => {
    const { page, base, state } = await site(t);
    await page.goto(base);
    await lupa(page, "optOut()");
    await page.goto(`${base}/next`);
    await lupa(page, `track("late")`);
    await lupa(page, "flush()");
    await page.waitForTimeout(300);
    assert.equal(state.batches.length, 0);
    assert.deepEqual(await page.evaluate("Object.keys(localStorage)"), ["lupa.consent"]);
  });

  test("clicks are off unless asked for", async (t) => {
    const { page, base, seen, events } = await site(t);
    await page.goto(base);
    await page.mouse.click(300, 300);
    await seen(1);
    assert.equal(events()[0]!.type, "page");
  });

  test("a click is sent as a place on the whole page, without the visitor", async (t) => {
    const { page, base, seen, events } = await site(t, "data-clicks");
    await page.setViewportSize({ width: 1000, height: 500 });
    await page.goto(`${base}/a`);
    await page.evaluate(() => {
      document.body.innerHTML = `<div style="position:absolute;top:0;left:0;width:100%;height:2000px"></div>
        <nav style="position:fixed;top:0;height:50px;width:100%"></nav>`;
      document.body.addEventListener("click", (event) => event.stopImmediatePropagation(), true);
      scrollTo(0, 1000);
    });
    await page.mouse.click(250, 300);
    await page.mouse.click(500, 20); // The fixed bar, which a picture of the page has at its top.
    await page.evaluate(() => document.body.click());
    const taps = (await seen(3)).filter((e) => e.type === "tap");
    assert.deepEqual(taps.map(({ page, x, y }) => ({ page, x, y })), [{ page: "/a", x: 0.25, y: 0.65 }, { page: "/a", x: 0.5, y: 0.01 }]);
    assert.deepEqual(Object.keys(taps[0]!).sort(), ["id", "page", "timestamp", "type", "window", "x", "y"]);
    for (const event of events()) assert.deepEqual(event.window, { width: 1000, height: 500 });
  });

  test("a click never gives away an address the site has not named", async (t) => {
    const { page, base, seen, state } = await site(t, `data-clicks data-auto-page-views="false"`);
    await page.goto(`${base}/invite/secret-code`);
    await page.mouse.click(300, 300);
    await lupa(page, `page("/invite")`);
    await page.mouse.click(300, 300);
    assert.deepEqual((await seen(2)).map((e) => [e.type, e.page]), [["page", "/invite"], ["tap", "/invite"]]);
    assert.ok(!JSON.stringify(state.batches).includes("secret-code"));
  });

  test("memory persistence leaves nothing on the device", async (t) => {
    const { page, base, seen } = await site(t, `data-persistence="memory"`);
    await page.goto(base);
    await seen(1);
    assert.equal(await page.evaluate("localStorage.length"), 0);
  });

  test("a visitor is recognised after remember(), and no longer after forget()", async (t) => {
    const { page, base, seen, events } = await site(t, `data-persistence="memory"`);
    const identity = (e: Sent) => String(e.identity).replace("VISITOR_IDENTITY_", "");
    await page.goto(base);
    assert.equal(await lupa(page, "remembered"), undefined);
    const [before] = await seen(1);
    assert.equal(identity(before!), "PAGE");
    await lupa(page, "remember()");
    await page.goto(`${base}/a`);
    await page.goto(`${base}/b`);
    await seen(3);
    const kept = different(events()).slice(1);
    assert.deepEqual(kept.map(identity), ["KEPT", "KEPT"]);
    assert.deepEqual(kept.map((e) => e.anonymous_id), [before!.anonymous_id, before!.anonymous_id], "the visit goes on as the same visitor");
    assert.equal(await lupa(page, "remembered"), true);

    await lupa(page, "forget()");
    assert.deepEqual(await page.evaluate("Object.keys(localStorage)"), ["lupa.remember"]);
    await page.goto(`${base}/c`);
    await seen(4);
    const last = different(events()).at(-1)!;
    assert.equal(identity(last), "PAGE");
    assert.notEqual(last.anonymous_id, before!.anonymous_id);
    assert.equal(await lupa(page, "remembered"), false);
  });

  test("a no comes before the site's own setting", async (t) => {
    const { page, base, seen, events } = await site(t);
    await page.goto(base);
    await seen(1);
    await lupa(page, "forget()");
    await page.goto(`${base}/a`);
    await seen(2);
    const [first, second] = different(events());
    assert.notEqual(first!.anonymous_id, second!.anonymous_id);
    assert.deepEqual(await page.evaluate("Object.keys(localStorage)"), ["lupa.remember"]);
  });

  test("a kept id is replaced after 13 months", async (t) => {
    const { page, base, seen, events } = await site(t);
    await page.goto(base);
    await page.evaluate(`localStorage.setItem("lupa.since", String(Date.now() - 394 * 86400000))`);
    await page.goto(`${base}/a`);
    await page.evaluate(`localStorage.setItem("lupa.since", String(Date.now() - 396 * 86400000))`);
    await page.goto(`${base}/b`);
    const [a, b, c] = (await seen(3).then(different)).map((e) => e.anonymous_id);
    assert.equal(a, b);
    assert.notEqual(b, c);
  });

  for (const [zone, asks] of [["Europe/Lisbon", true], ["Europe/London", false], ["America/New_York", false], ["UTC", true]] as const) {
    test(`with "region", ${zone} is ${asks ? "asked first" : "recognised without a question"}`, async (t) => {
      const { page, base, seen } = await site(t, `data-persistence="region"`, zone);
      await page.goto(base);
      await seen(1);
      assert.equal(await lupa(page, "shouldAsk"), asks);
      assert.equal(await page.evaluate("localStorage.length") === 0, asks);
      await lupa(page, asks ? "remember()" : "forget()");
      assert.equal(await lupa(page, "shouldAsk"), false);
      assert.equal(await page.evaluate(`localStorage.getItem("lupa.id") !== null`), asks);
    });
  }
});
