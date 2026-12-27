import assert from "node:assert/strict";
import { test } from "node:test";
import { batch, serve, signIn } from "./helpers.ts";

type App = { name: string; writeKey: string; origins: string[] };
const { setupPrompt } = await import(new URL("../public/prompt.js", import.meta.url).href) as {
  setupPrompt: (app: App, endpoint: string, clicks?: boolean) => string;
};
const site: App = { name: "Site", writeKey: "lw_site_key", origins: ["https://site.example"] };

test("the setup prompt needs nothing filled in", () => {
  const prompt = setupPrompt(site, "https://lupa.example");
  assert.ok(prompt.includes('<script defer src="https://lupa.example/lupa.js" data-write-key="lw_site_key"></script>'));
  assert.ok(prompt.includes('Lupa.start(writeKey: "lw_site_key", endpoint: URL(string: "https://lupa.example")!)'));
  assert.ok(prompt.includes("only from https://site.example."));
  assert.doesNotMatch(prompt, /undefined|YOUR_|lw_…/);
});

test("the setup prompt turns clicks on only when asked", () => {
  assert.doesNotMatch(setupPrompt(site, "https://lupa.example"), /" data-clicks|recordsTaps: true/);
  const prompt = setupPrompt(site, "https://lupa.example", true);
  assert.equal(prompt.match(/" data-clicks/g)?.length, 2, "in both script tags");
  assert.match(prompt, /recordsTaps: true/);
});

test("the dashboard gets what the prompt needs, after sign-in", async (t) => {
  const base = await serve(t, { insert: async () => {}, query: async () => [] });
  const answer = await fetch(`${base}/api/apps`, { headers: { Cookie: await signIn(base) } });
  const [first, second] = await answer.json() as App[];
  assert.deepEqual([first!.writeKey, first!.origins], ["lw_site_key", ["https://site.example"]]);
  assert.deepEqual([second!.writeKey, second!.origins], [batch([]).write_key, []]);
  for (const file of ["setup.js", "prompt.js"]) assert.equal((await fetch(`${base}/${file}`)).status, 200);
});
