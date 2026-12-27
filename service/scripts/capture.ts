// Takes pictures of a website's pages, as a new visitor sees them on a phone and
// on a computer, to add to the dashboard with "Add several screenshots":
//   npm run capture -w service -- https://example.com [/about /pricing …]
// Without paths it takes the start page and the pages it links to.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, devices, type Page } from "playwright";

const MAX_PAGES = 12;
/** The dashboard shrinks taller pictures to this, and past 16,384 pixels Chromium repeats the top of the page. */
const MAX_HEIGHT = 10_000;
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
    await writeFile(file, await picture(page));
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
  // Instantly, even on a site that scrolls smoothly, or a sticky header is caught halfway.
  await page.evaluate("scrollTo({ top: 0, behavior: 'instant' })");
  await page.waitForFunction("scrollY === 0");
  await page.waitForTimeout(500);
}

/** The whole page, less sharp when it would be taller than MAX_HEIGHT. */
async function picture(page: Page): Promise<Buffer> {
  const { width, height, ratio } = await page.evaluate<{ width: number; height: number; ratio: number }>(
    "({ width: innerWidth, height: document.documentElement.scrollHeight, ratio: devicePixelRatio })",
  );
  if (height * ratio <= MAX_HEIGHT) return page.screenshot({ type: "jpeg", quality: 85, fullPage: true });
  const client = await page.context().newCDPSession(page);
  const { data } = await client.send("Page.captureScreenshot", {
    format: "jpeg",
    quality: 85,
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height, scale: MAX_HEIGHT / height },
  });
  return Buffer.from(data, "base64");
}
