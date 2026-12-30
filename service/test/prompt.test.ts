import assert from "node:assert/strict";
import { test } from "node:test";
import { batch, serve, signIn } from "./helpers.ts";

type App = { name: string; writeKey: string; origins: string[]; camera?: boolean; pictureKey?: string; types?: string[] };
const { screenshotPrompt, setupPrompt } = await import(new URL("../public/prompt.js", import.meta.url).href) as {
  setupPrompt: (app: App, endpoint: string, options?: { clicks?: boolean; pictures?: boolean }) => string;
  screenshotPrompt: (app: App, endpoint: string) => string;
};
const site: App = { name: "Site", writeKey: "lw_site_key", origins: ["https://site.example"] };

test("the setup prompt needs nothing filled in", () => {
  const prompt = setupPrompt(site, "https://lupa.example");
  assert.ok(prompt.includes('<script defer src="https://lupa.example/lupa.js" data-write-key="lw_site_key" data-persistence="region"></script>'));
  assert.ok(prompt.includes('Lupa.start(writeKey: "lw_site_key", endpoint: URL(string: "https://lupa.example")!)'));
  assert.ok(prompt.includes("only from https://site.example."));
  assert.match(prompt, /shouldAsk is true, show a small question/);
  assert.doesNotMatch(prompt, /undefined|YOUR_|lw_…/);
});

test("the setup prompt turns clicks on only when asked", () => {
  assert.doesNotMatch(setupPrompt(site, "https://lupa.example"), /" data-clicks|recordsTaps: true/);
  const prompt = setupPrompt(site, "https://lupa.example", { clicks: true });
  assert.equal(prompt.match(/" data-clicks/g)?.length, 2, "in both script tags");
  assert.match(prompt, /recordsTaps: true/);
});

test("the picture key is only in a prompt that asks for screenshots", () => {
  const app = { ...site, camera: true, pictureKey: "lp_secret" };
  assert.doesNotMatch(setupPrompt(app, "https://lupa.example", { clicks: true }), /lp_secret|undefined/);
  for (const prompt of [setupPrompt(app, "https://lupa.example", { pictures: true }), screenshotPrompt(app, "https://lupa.example")]) {
    assert.equal(prompt.split("lp_secret").length, 2, "once");
    assert.ok(prompt.includes('"https://lupa.example/v1/pictures?platform=web&layout=phone&page=%2Fhome"'));
    assert.doesNotMatch(prompt, /undefined|\[object/);
  }
});

test("the setup prompt is about the types the project has, and nothing else", () => {
  const all = { clicks: true, pictures: true };
  const of = (...types: string[]) => setupPrompt({ ...site, camera: true, pictureKey: "lp_secret", types }, "https://lupa.example", all);
  const phone = of("ios");
  assert.match(phone, /This is about an iPhone and iPad app\./);
  assert.match(phone, /App Store Connect/);
  assert.ok(phone.includes('/v1/pictures?platform=ios&layout=phone&page=Trip%20details"'));
  assert.doesNotMatch(phone, /<script|window\.lupa|Playwright|security policy|entitlement|platform=web/);
  const website = of("website");
  assert.match(website, /<script/);
  assert.doesNotMatch(website, /Lupa\.start|Swift|App Store|Simulator|list of routes|under "Applications"/);
  const both = of("website", "web-app", "macos");
  assert.match(both, /This is about a public website, a web app, and a Mac app\./);
  for (const part of [/list of routes/, /under "Applications"/, /entitlement/, /App Store/]) assert.match(both, part);
  for (const prompt of [phone, website, both, of()]) {
    assert.doesNotMatch(prompt, /undefined|[^"]false|\[object|\n\n\n/);
    const numbers = [...prompt.matchAll(/^## (\d+)\./gm)].map((m) => Number(m[1]));
    assert.deepEqual(numbers, numbers.map((_, i) => i + 1));
  }
});

test("the dashboard gets what the prompt needs, after sign-in", async (t) => {
  const base = await serve(t, { insert: async () => {}, query: async () => [] });
  const answer = await fetch(`${base}/api/apps`, { headers: { Cookie: await signIn(base) } });
  const [first, second] = await answer.json() as App[];
  assert.deepEqual([first!.writeKey, first!.origins], ["lw_site_key", ["https://site.example"]]);
  assert.deepEqual([second!.writeKey, second!.origins], [batch([]).write_key, []]);
  for (const file of ["setup.js", "prompt.js"]) assert.equal((await fetch(`${base}/${file}`)).status, 200);
});
