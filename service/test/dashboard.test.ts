// The dashboard in Chromium, with invented answers from its API and a clock that the tests move.
import assert from "node:assert/strict";
import { after, before, describe, test, type TestContext } from "node:test";
import { type Browser, chromium, type Page } from "playwright";
import type { Store } from "../src/clickhouse.ts";
import { serve, signIn } from "./helpers.ts";

const NOTHING: Store = { insert: async () => {}, query: async () => [] };
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(() => browser.close());

async function open(t: TestContext, address = "/?app=site") {
  const base = await serve(t, NOTHING);
  const [name, value] = (await signIn(base)).split("=") as [string, string];
  const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
  t.after(() => context.close());
  await context.addCookies([{ name, value, url: base }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));

  /** What the server knows. `views` of the screens are by page, most used first. */
  const state = { views: 10, other: 1, status: 200, wide: null as number | null, screens: [["/", 7], ["/about", 3]] as [string, number][], phones: {} as Record<string, number>, asked: [] as string[], parts: [] as string[], types: [] as string[], website: [] as string[], params: "", added: [] as string[], refuse: "" };
  const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
  const answers: Record<string, () => unknown> = {
    changes: () => ({ site: `events ${state.views}`, ios: `events ${state.other}` }),
    apps: () => [["site", "Site", state.views], ["ios", "iOS app", state.other], ["none", "New app", 0], ...state.added.map((name) => [name.toLowerCase(), name, 0] as const)].map(([id, title, events]) => ({
      id, name: title, activeNow: events, users: events, events, lastEventAt: events ? 1_800_000_000 : null, site: null, writeKey: "lw_x", origins: [], camera: false,
      types: id === "ios" ? [] : state.types,
      parts: id === "ios" ? [] : [...new Set([...(id === "site" ? state.parts : []), ...state.types])].map((part) => ({ id: part, activeNow: 2, lastEventAt: id === "site" && state.parts.includes(part) ? 1_800_000_000 : null })),
    })),
    applications: () => ({ types: state.types, website: state.website, seen: ["/", "/home", "/blog/a"].map((page) => ({ page, views: 1 })) }),
    live: () => ({ activeUsers: state.views, minutes: Array(30).fill(state.views), lastEventAt: 1_800_000_000 }),
    overview: () => {
      const totals = { users: state.views, sessions: state.views, views: state.views, events: state.views };
      return {
        current: totals, previous: totals,
        parts: state.parts.map((id) => ({ id, n: ["website", "ios", "macos"].indexOf(id) + 1 })).map(({ id, n }) => ({ id, users: n, sessions: n, views: n, events: n })),
        series: Array.from({ length: 7 }, (_, i) => ({ t: day(i + 1), users: state.views, views: i === 6 ? state.views : 5 })),
        breakdowns: Object.fromEntries(["event", "page", "referrer", "country", "os", "browser", "device", "app_version"].map((d) => [d, [{ name: `${d} name`, users: state.views, events: state.views }]])),
      };
    },
    screens: () => {
      const use = (views: number, before = views) => ({ users: views, views, before: { users: before, views: before } });
      const pages = state.screens.map(([path, views], i) => {
        const shown = (device: string, views: number) => ({ page: path, platform: "web", layout: device, device, ...use(views), seconds: 10 * (i + 1), clicks: views, heat: [[50, 50, views]], actions: [], picture: 1, leftOut: false, sizes: [] as object[] });
        const desktop = { ...shown("desktop", views),
          sizes: path === "/about" ? [{ size: "standard", clicks: 40, heat: [[50, 50, 40]], picture: null, leftOut: false }, { size: "wide", clicks: 60, heat: [[90, 50, 60]], picture: state.wide, leftOut: false }] : [],
        };
        const phone = state.phones[path];
        const screens = phone ? [desktop, shown("phone", phone)] : [desktop];
        return { page: path, platform: "web", ...use(views + (phone ?? 0), 2), seconds: i === 0 ? null : 65, screens };
      });
      const sum = (device?: string) => pages.flatMap((p) => p.screens).filter((s) => !device || s.device === device).reduce((n, s) => n + s.views, 0);
      return { pages, devices: ["", "desktop", "phone"].map((device) => ({ device, ...use(sum(device)) })).filter((d) => d.views > 0) };
    },
  };
  await page.route("**/api/**", async (route) => {
    const what = new URL(route.request().url()).pathname.replace("/api/", "");
    state.asked.push(what);
    if (what === "overview") state.params = new URL(route.request().url()).search;
    if (what === "applications" && route.request().method() === "PUT") {
      Object.assign(state, route.request().postDataJSON());
      state.parts = state.parts.flatMap((part) => (part === "ios" ? part : state.types.filter((type) => type.startsWith("web"))));
    }
    if (what === "apps" && route.request().method() === "POST") {
      if (state.refuse) return route.fulfill({ status: 409, json: { error: state.refuse } });
      const { name } = route.request().postDataJSON() as { name: string };
      state.added.push(name);
      return route.fulfill({ status: 201, json: { id: name.toLowerCase() } });
    }
    if (state.status !== 200) return route.fulfill({ status: state.status, json: { error: "Not now" } });
    if (what === "picture") {
      return route.request().method() === "GET" ? route.fulfill({ contentType: "image/png", body: PIXEL }) : route.fulfill({ status: 415, json: { error: "Not a picture" } });
    }
    return route.fulfill({ json: answers[what]!() });
  });
  await page.clock.install({ time: 1_800_000_010_000 });
  await page.goto(base + address);
  /** Until the page has had its answers and asks nothing more. */
  const quiet = async () => {
    for (let before = -1; before !== state.asked.length;) {
      before = state.asked.length;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  /** Lets the page's clock run, and what that started finish. */
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 5) {
      await page.clock.runFor(5_000);
      await quiet();
    }
  };
  await page.locator("nav a").nth(1).waitFor();
  await pass(5);
  state.asked = [];
  return { page, state, pass, quiet };
}

/** Opens every page in the table, so that its screenshots and buttons show. */
const openAll = (page: Page) => page.getByRole("button", { name: "Open all" }).click();
const views = (page: Page) => page.locator(".tile", { hasText: "Page and screen views" }).locator(".value");

describe("an open dashboard", { concurrency: 4 }, () => {
  test("shows new data by itself, and loads nothing while there is none", async (t) => {
    const { page, state, pass } = await open(t);
    assert.equal(await views(page).textContent(), "10");
    await pass(20);
    assert.deepEqual([...new Set(state.asked)], ["changes"]);
    state.views = 11;
    await pass(5);
    assert.equal(await views(page).textContent(), "11");
    assert.match(await page.locator("#nav-site .active").innerText(), /^11/);
  });

  test("another app's data only changes the list of apps", async (t) => {
    const { page, state, pass } = await open(t);
    state.other = 25;
    await pass(5);
    assert.match(await page.locator("#nav-ios .active").innerText(), /^25/);
    assert.deepEqual(state.asked, ["changes", "apps"]);
  });

  test("a refresh leaves alone what the person is doing", async (t) => {
    const { page, state, pass } = await open(t);
    await openAll(page);
    await page.locator("details summary").nth(1).click();
    await page.locator(".plot svg").nth(1).focus();
    await page.keyboard.press("ArrowLeft");
    const reading = page.locator(".plot").nth(1).locator(".tooltip");
    assert.equal(await reading.innerText(), "5\nViews, 6 Dec");
    // As text, because the service is not checked against a browser's types.
    await page.evaluate(`{
      scrollTo(0, 300);
      window.marked = { image: document.querySelector(".picture img"), card: document.querySelector(".screen") };
      getSelection().selectAllChildren(document.querySelector("#page-0 span"));
    }`);
    state.views = 12;
    // The order changes too: the marked card is now the second.
    state.screens = [["/about", 9], ["/", 8]];
    await pass(5);

    assert.equal(await views(page).textContent(), "12");
    assert.equal(await page.locator("details").nth(1).getAttribute("open"), "");
    assert.equal(await page.locator("details").nth(1).locator("tbody tr").last().locator(".num").textContent(), "12");
    assert.equal(await reading.innerText(), "5\nViews, 6 Dec");
    assert.deepEqual(await page.locator(".ranking .title button").allTextContents(), ["/about", "/"]);
    assert.deepEqual(await page.evaluate(`(({ image, card }) =>
      [scrollY, document.activeElement.localName, card === document.querySelectorAll(".screen")[1], card.contains(image), card.querySelectorAll(".heat").length, String(getSelection())]
    )(marked)`), [300, "svg", true, true, 1, "/"]);

    await page.locator(".screen").nth(1).locator(".shot").click();
    assert.match(await page.locator("dialog").innerText(), /\/ on Web, computer[^]*8 clicks/, "a button knows the new numbers");
    state.views = 13;
    await pass(5);
    assert.equal(await views(page).textContent(), "13");
    assert.ok(await page.locator("dialog").isVisible());
  });

  test("pages are compared by any number, for all devices or one kind, while new data keeps coming in", async (t) => {
    const { page, state, pass } = await open(t);
    state.screens = [["/", 40], ["/about", 30], ["/join", 5]];
    state.phones = { "/about": 2, "/join": 20 };
    state.views++;
    await pass(5);
    const names = () => page.locator(".ranking .title button").allInnerTexts();
    const numbers = (nth: number) => page.locator(".ranking .page").nth(nth).locator(".num strong").allInnerTexts();
    assert.deepEqual(await names(), ["/", "/about", "/join"]);
    assert.deepEqual(await numbers(0), ["40", "40", "1", "–", "40"], "no time where nobody went on to another page");
    assert.match(await page.locator(".ranking .page").nth(1).innerText(), /▲ 1500%[^]*33% of all[^]*1 m 5 s[^]*Phone 6%, Computer 94%/);
    assert.equal(await page.locator(".screen").count(), 0);

    await page.click("#device-phone");
    assert.deepEqual(await names(), ["/join", "/about"], "only the pages phones have shown, the most used first");
    assert.deepEqual(await numbers(0), ["20", "20", "1", "30 s", "20"]);
    await page.click("#page-0");
    assert.deepEqual(await page.locator(".screen h3").allInnerTexts(), ["Web, phone"]);
    await page.click("#sort-seconds");
    state.phones = { "/": 1, "/about": 2, "/join": 20 };
    state.views++;
    await pass(5);
    assert.deepEqual(await names(), ["/join", "/about", "/"]);
    assert.equal(await page.getAttribute("#device-phone", "aria-pressed"), "true");
    assert.equal(await page.locator("[aria-sort]").innerText(), "Typical time");

    await page.click("#device-all");
    assert.deepEqual(await names(), ["/about", "/join", "/"]);
    assert.deepEqual(await page.locator(".screen h3").allInnerTexts(), ["Web, phone", "Web, computer"], "the page is still open, now for each kind");
    state.phones = {};
    state.views++;
    await pass(5);
    assert.equal(await page.locator(".devices").count(), 0, "nothing to choose between");
  });

  test("every box in the setup prompt and beside a large picture can be ticked", async (t) => {
    const { page } = await open(t);
    await openAll(page);
    await page.click("#setup");
    const prompt = page.locator(".setup-dialog code");
    await page.click("#dialog-clicks");
    assert.equal(await page.isChecked("#dialog-clicks"), true);
    assert.match(await prompt.innerText(), /data-clicks/);
    await page.click("#dialog-pictures");
    assert.equal(await page.isChecked("#dialog-pictures"), false);
    await page.click("#dialog-only");
    assert.equal(await page.isChecked("#dialog-only"), true);
    assert.match(await prompt.innerText(), /^Send Lupa/);
    assert.equal(await page.isVisible("#dialog-clicks"), false, "does not apply to screenshots only");
    await page.click("#dialog-only");
    assert.equal(await page.isChecked("#dialog-clicks"), true, "the choice is kept");
    await page.keyboard.press("Escape");

    await page.click("#screen-0-desktop-open");
    await page.click("dialog input[type=checkbox]");
    assert.equal(await page.isChecked("dialog input[type=checkbox]"), false);
  });

  test("a large picture can show the clicks of one size of window", async (t) => {
    const { page, state, pass } = await open(t);
    await openAll(page);
    await page.click("#screen-0-desktop-open");
    assert.equal(await page.locator("dialog .sizes").count(), 0, "not without enough clicks");
    await page.keyboard.press("Escape");

    await page.click("#screen-1-desktop-open");
    const [count, note, image] = [page.locator("dialog .bar label"), page.locator("dialog .note"), page.locator("dialog img")];
    assert.match(await count.innerText(), /40 clicks/, "starts with the size of the picture");
    assert.equal(await note.isVisible(), false);
    await page.getByRole("button", { name: /^Wide/ }).click();
    assert.match(await count.innerText(), /60 clicks/);
    assert.equal(await note.isVisible(), true, "says that the picture is of another size");
    await page.getByRole("button", { name: "All sizes" }).click();
    assert.match(await count.innerText(), /3 clicks/);
    await page.keyboard.press("Escape");

    state.wide = 5;
    state.views++;
    await pass(5);
    await page.click("#screen-1-desktop-open");
    await page.click("dialog input[type=checkbox]");
    await page.getByRole("button", { name: /^Wide/ }).click();
    assert.match((await image.getAttribute("src"))!, /layout=desktop-wide.*v=5/);
    assert.equal(await note.isVisible(), false);
    assert.equal(await page.locator("dialog .warm").count(), 0, "clicks stay switched off");
  });

  test("a message about a failed upload outlives a refresh", async (t) => {
    const { page, state, pass } = await open(t);
    await openAll(page);
    const card = page.locator(".screen").first();
    await card.getByRole("button", { name: "Remove" }).click();
    await card.locator(".error").waitFor();
    state.views = 14;
    await pass(5);
    assert.equal(await views(page).textContent(), "14");
    assert.equal(await card.locator(".error").innerText(), "Not a picture.");
  });

  test("a signed-out page keeps its place, says so, and carries on after signing in", async (t) => {
    const { page, state, pass } = await open(t);
    state.status = 401;
    state.views = 15;
    await pass(5);
    assert.match(page.url(), /app=site/);
    assert.equal(await views(page).textContent(), "10");
    assert.equal(await page.locator("#freshness").innerText(), "You are signed out, so nothing new shows. Sign in");
    state.status = 200;
    await pass(5);
    assert.equal(await views(page).textContent(), "15");
    assert.match(await page.locator("#freshness").innerText(), /^Last event/);
  });

  test("when Lupa cannot be reached the numbers stay, marked as old", async (t) => {
    const { page, state, pass } = await open(t);
    state.status = 503;
    await pass(5);
    assert.match(await page.locator("#freshness").innerText(), /^Last event/, "one failure is not worth a word");
    await pass(5);
    assert.match(await page.locator("#freshness").innerText(), /^Not up to date/);
    assert.equal(await views(page).textContent(), "10");
  });

  test("a tab in the background asks nothing, and catches up when it is looked at", async (t) => {
    const { page, state, pass, quiet } = await open(t);
    const look = (how: string) => page.evaluate(`{
      Object.defineProperty(document, "visibilityState", { value: "${how}", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }`);
    await look("hidden");
    state.views = 16;
    await pass(30);
    assert.deepEqual(state.asked, []);
    await look("visible");
    await quiet();
    assert.equal(await views(page).textContent(), "16");
  });

  test("the applications of an app are listed under it, and compared", async (t) => {
    const { page, state, pass, quiet } = await open(t);
    assert.equal(await page.locator("nav ul ul, .comparison").count(), 0, "a single one is not listed");
    state.parts = ["ios", "macos", "website"];
    state.types = ["ios", "macos", "website", "watchos"];
    state.views = 17;
    await pass(5);
    const names = page.locator("nav ul ul .name");
    assert.deepEqual(await names.allTextContents(), ["Website", "iOS app", "Mac app", "Watch app"]);
    assert.deepEqual(await page.locator(".comparison tbody tr").evaluateAll((rows) => rows.map((r) => (r as unknown as { innerText: string }).innerText.split(/\s*\t\s*/))), [
      ["Mac app", "3", "3", "3", "3"], ["iOS app", "2", "2", "2", "2"], ["Website", "1", "1", "1", "1"], ["Watch app", "0", "0", "0", "0"],
    ]);
    await page.click('[id="nav-site/ios"]');
    await quiet();
    assert.match(page.url(), /app=site.*&part=ios/);
    assert.match(state.params, /part=ios/);
    assert.equal(await page.locator("h1").textContent(), "Site · iOS app");
    assert.equal(await page.locator("nav [aria-current]").textContent(), "iOS app2 active now");
    assert.equal(await page.locator(".comparison, #tab-search").count(), 0, "a search engine does not list an iPhone app");

    await page.click('[id="nav-site/watchos"]');
    await quiet();
    assert.equal(await page.locator("main h2").first().textContent(), "Nothing from the Watch app of Site yet");
    assert.match(await page.locator("main .prompt code").textContent() ?? "", /This is about an Apple Watch app\./);
    await page.goBack();
    await quiet();
    assert.equal(await page.locator("h1").textContent(), "Site · iOS app");
    await page.click("#nav-ios");
    await quiet();
    assert.doesNotMatch(page.url(), /part=/);
    assert.equal(await names.count(), 0);
  });

  test("an app's owner says what it consists of, while new data keeps coming in", async (t) => {
    const { page, state, pass, quiet } = await open(t);
    state.parts = ["ios", "web"];
    state.views = 18;
    await pass(5);
    await page.click("#applications");
    const box = (name: string) => page.locator(`dialog input[data-page="${name}"]`);
    assert.deepEqual([await page.isChecked("#type-ios"), await page.isChecked("#type-website"), await page.isVisible("#website-pages")], [true, true, false]);
    await page.click("#type-web-app");
    await box("/").click();
    assert.equal(await box("/").isChecked(), true);
    await page.locator("#website-pages").press("Control+End");
    await page.locator("#website-pages").pressSequentially("\n/blog/*");
    state.views = 19;
    await pass(5);
    assert.equal(await views(page).textContent(), "19", "the page behind the window is up to date");
    assert.deepEqual([await box("/").isChecked(), await box("/blog/a").isChecked(), await box("/home").isChecked()], [true, true, false]);
    assert.equal(await box("/blog/a").isDisabled(), true);
    assert.equal(await page.locator("#website-count").textContent(), "Website: 2. Web app: 1.");
    await page.click("dialog button[type=submit]");
    await quiet();
    assert.equal(await page.locator("dialog").count(), 0);
    assert.deepEqual([state.types, state.website], [["website", "web-app", "ios"], ["/", "/blog/*"]]);
    assert.deepEqual(await page.locator("nav ul ul .name").allTextContents(), ["Website", "Web app", "iOS app"]);

    await page.click('[id="nav-site/website"]');
    await quiet();
    await page.click("#applications");
    await page.click("#type-website");
    await page.click("dialog button[type=submit]");
    await quiet();
    assert.equal(await page.locator("h1").textContent(), "Site", "an application that is gone gives way to the whole");
  });

  test("an app is added from the side list, while new data keeps coming in", async (t) => {
    const { page, state, pass, quiet } = await open(t, "/?app=site&part=ios&tab=search");
    await page.click("#nav-add");
    const name = page.locator("#new-name");
    await name.pressSequentially("Gar");
    state.views = 20;
    await pass(10);
    await page.keyboard.type("den");
    assert.equal(await name.inputValue(), "Garden", "a refresh leaves the text and the cursor alone");
    await page.locator("#new-site").fill("garden.example");
    state.refuse = "There is already an app called Garden";
    await page.keyboard.press("Enter");
    await quiet();
    assert.equal(await page.locator("dialog [role=alert]").textContent(), "Not added: There is already an app called Garden.");
    state.refuse = "";
    await page.click("dialog button[type=submit]");
    await quiet();
    assert.equal(await page.locator("dialog").count(), 0);
    assert.deepEqual(state.added, ["Garden"]);
    assert.equal(await page.locator("nav [aria-current]").textContent(), "Garden");
    assert.equal(await page.locator("main h2").first().textContent(), "Nothing from Garden yet");
    assert.match(await page.locator("main .prompt code").textContent() ?? "", /It is called "Garden" in Lupa/);
    await page.click("nav a >> nth=0");
    await quiet();
    assert.ok(await page.locator("#home-add").isVisible());
  });

  test("saying what an app without data consists of changes its prompt", async (t) => {
    const { page, state, quiet } = await open(t, "/?app=none");
    const prompt = page.locator("main .prompt code");
    assert.match(await prompt.textContent() ?? "", /Find every website and every app/);
    await page.click("#applications");
    await page.click("#type-ios");
    await page.click("dialog button[type=submit]");
    await quiet();
    assert.deepEqual(state.types, ["ios"]);
    assert.match(await prompt.textContent() ?? "", /This is about an iPhone and iPad app\./);
  });

  test("the list of all apps is kept up to date as well", async (t) => {
    const { page, state, pass } = await open(t, "/");
    state.other = 31;
    await pass(5);
    assert.equal(await page.locator("main tbody tr").nth(1).locator("td").nth(3).textContent(), "31");
    assert.match((await page.locator("main [data-ago]").first().textContent())!, /^2\d s ago$/);
  });

  test("a wide window shows more side by side, and can be resized while new data keeps coming in", async (t) => {
    const { page, state, pass, quiet } = await open(t);
    state.parts = ["website", "ios"];
    state.screens = Array.from({ length: 12 }, (_, i) => [`/page-${i}`, 20 - i]);
    const resize = async (width: number) => {
      await page.setViewportSize({ width, height: 700 });
      await quiet();
    };
    const box = async (selector: string, nth = 0) => (await page.locator(selector).nth(nth).boundingBox())!;
    const sideways = () => page.evaluate("document.documentElement.scrollWidth - innerWidth");
    await resize(2560);
    state.views++;
    await pass(5);
    assert.equal((await box(".comparison")).y, (await box(".charts > :last-child")).y);
    assert.equal((await box(".ranking .page .num")).y, (await box(".ranking .page .split")).y, "a page's numbers are in one line");
    await openAll(page);
    assert.ok((await box("main")).x + (await box("main")).width > 2500);

    await page.locator(".charts summary").first().click();
    await page.evaluate("scrollTo(0, 500)");
    state.views++;
    await pass(5);
    assert.equal(await page.evaluate("scrollY"), 500);
    assert.notEqual(await page.locator(".charts details").first().getAttribute("open"), null);

    for (const width of [2560, 1920, 1600, 1200, 390]) {
      await resize(width);
      state.views++;
      await pass(5);
      assert.equal(await sideways(), 0, `${width} wide`);
      const { width: plot, height } = await box(".plot");
      assert.equal(await page.locator(".plot svg").first().getAttribute("viewBox"), `0 0 ${Math.round(plot)} ${Math.round(height)}`);
      // Clicks are drawn over the picture, so both have to cover the same place.
      assert.deepEqual(await box(".picture .heat"), await box(".picture img"));
    }
    assert.ok((await box(".comparison")).y < (await box(".charts > :last-child")).y);
  });

  test("a wide window shows the apps as cards, which are still a table to a screen reader", async (t) => {
    const { page } = await open(t, "/");
    await page.setViewportSize({ width: 2560, height: 700 });
    const row = page.getByRole("table").getByRole("row", { name: "iOS app" });
    assert.equal(await row.getByRole("cell").count(), 5);
    const tops = await page.locator(".apps tbody tr").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().top));
    assert.equal(tops.length, 3);
    assert.equal(new Set(tops).size, 1);
  });

  test("an app without data has its prompt open where there is room beside it", async (t) => {
    const { page, pass } = await open(t, "/?app=none");
    const read = page.locator(".waiting .read");
    assert.equal(await read.getAttribute("open"), null);
    await page.setViewportSize({ width: 2560, height: 700 });
    await page.reload();
    await read.waitFor();
    await pass(5);
    assert.notEqual(await read.getAttribute("open"), null);
    const copy = (await page.locator("#waiting-copy").boundingBox())!;
    assert.ok((await read.boundingBox())!.x > copy.x + copy.width);
  });
});
