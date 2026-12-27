// Takes pictures of a website's pages, as a new visitor sees them on a phone and
// on a computer, to add to the dashboard with "Add several screenshots":
//   npm run capture -w service -- https://example.com [/about /pricing …]
// Without paths it takes the start page and the pages it links to.
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, devices, type Page } from "playwright";

const MAX_PAGES = 12;
const LAYOUTS = {
  phone: devices["iPhone 15"]!,
  desktop: { ...devices["Desktop Chrome"]!, viewport: { width: 1280, height: 800 } },
};

const [site, ...given] = process.argv.slice(2);
if (!site || !URL.canParse(site)) {
  console.error("Say which site: npm run capture -w service -- https://example.com [/about …]");
  process.exit(1);
}
const { origin, host } = new URL(site);
const directory = resolve("captures", host.replace(":", "_"));
await mkdir(directory, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
let paths = given;
for (const [layout, { defaultBrowserType: _, ...device }] of Object.entries(LAYOUTS)) {
  const context = await browser.newContext({ ...device, reducedMotion: "reduce" });
  // These visits are ours: keep them out of the numbers.
  await context.route("**/v1/events", (route) => route.abort());
  const page = await context.newPage();
  if (paths.length === 0) {
    await page.goto(site, { waitUntil: "load" });
    paths = await linkedPaths(page);
  }
  for (const path of paths) {
    const response = await page.goto(origin + path, { waitUntil: "load" });
    if (!response?.ok()) {
      console.warn(`Left out ${path}: ${response?.status()}`);
      continue;
    }
    await settle(page);
    const file = join(directory, `${encodeURIComponent(new URL(page.url()).pathname)}.${layout}.jpg`);
    await page.screenshot({ path: file, type: "jpeg", quality: 85, fullPage: true });
    console.log(file);
  }
  await context.close();
}
await browser.close();

/** The start page and what it links to on the same site. */
async function linkedPaths(page: Page): Promise<string[]> {
  const links = await page.locator("a[href]").evaluateAll((all) => all.map((a) => (a as unknown as { href: string }).href));
  const own = links.filter((href) => URL.canParse(href) && new URL(href).origin === origin).map((href) => new URL(href).pathname);
  return [...new Set([new URL(page.url()).pathname, ...own.filter((path) => !/\.\w+$/.test(path) || path.endsWith(".html"))])].slice(0, MAX_PAGES);
}

/** Scrolls through once, for what only loads when it comes into view. */
async function settle(page: Page): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, 800);
    await page.waitForTimeout(100);
  }
  await page.evaluate("scrollTo(0, 0)");
  await page.waitForTimeout(500);
}
