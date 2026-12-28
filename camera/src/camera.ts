import { type Browser, chromium, devices, type Page } from "playwright-core";

const phone = devices["iPhone 15"]!;
const computer = devices["Desktop Chrome"]!;
/** By the names and with the widths of WIDTHS in the service's layouts.ts. */
export const LAYOUTS = {
  phone,
  "phone-small": { ...phone, viewport: { width: 375, height: 667 } },
  "phone-large": { ...phone, viewport: { width: 430, height: 932 } },
  tablet: devices["iPad (gen 7)"]!,
  desktop: { ...computer, viewport: { width: 1280, height: 800 } },
  "desktop-wide": { ...computer, viewport: { width: 1920, height: 1080 } },
};
export type Layout = keyof typeof LAYOUTS;

/** Large enough to read. The dashboard's screens.js shrinks pictures added by hand to the same size. */
const MAX_WIDTH = 1280;
const MAX_HEIGHT = 10_000;
/** The service takes no more than 2 MB. */
const MAX_BYTES = 1_900_000;
const LOAD_MS = 25_000;

/** Where the SDKs send events: the gRPC method, and the address before it. */
const COLLECTOR = /\/(lupa\.v1\.CollectorService\/|v1\/events$)/;

/** The page cannot be pictured, and trying again would not help. */
export class Refused extends Error {}

/** One browser, started at the first picture. Every picture has a new, empty profile. */
export class Camera {
  private readonly executablePath: string | undefined;
  private browser: Promise<Browser> | undefined;

  constructor(executablePath?: string) {
    this.executablePath = executablePath;
  }

  /** The whole page, as a new visitor sees it on that kind of device. */
  async take(url: string, layout: Layout): Promise<Buffer> {
    const { defaultBrowserType: _, ...device } = LAYOUTS[layout];
    // Service workers would send requests past the route below.
    const context = await (await this.running()).newContext({ ...device, reducedMotion: "reduce", serviceWorkers: "block" });
    try {
      // These visits are ours: keep them out of the numbers.
      await context.route(COLLECTOR, (route) => route.abort());
      // What a page sends as it closes goes past the route, so it is not told that it closes.
      await context.addInitScript(`for (const type of ["visibilitychange", "pagehide", "beforeunload", "unload"]) {
        addEventListener(type, (event) => event.stopImmediatePropagation(), true);
      }`);
      const page = await context.newPage();
      const response = await page.goto(url, { waitUntil: "load", timeout: LOAD_MS });
      if (!response?.ok()) throw new Refused(`The site answered ${response?.status() ?? "nothing"}`);
      await settle(page);
      if (!samePage(page.url(), url)) throw new Refused("This page opens another one instead, perhaps because it needs a sign-in");
      return await picture(page);
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    await (await this.browser)?.close();
  }

  private running(): Promise<Browser> {
    this.browser ??= chromium.launch({ executablePath: this.executablePath }).then((browser) => {
      browser.on("disconnected", () => { this.browser = undefined; });
      return browser;
    }, (error: unknown) => {
      this.browser = undefined;
      throw error;
    });
    return this.browser;
  }
}

/** A site may add or drop "www." and a slash at the end. */
export function samePage(a: string, b: string): boolean {
  const plain = (url: string) => {
    const { host, pathname } = new URL(url);
    return host.replace(/^www\./, "") + pathname.replace(/\/$/, "");
  };
  return plain(a) === plain(b);
}

/** Scrolls through once, for what only loads when it comes into view. */
async function settle(page: Page): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, 800);
    await page.waitForTimeout(100);
  }
  // Instantly, even on a site that scrolls smoothly, or a sticky header is caught halfway.
  await page.evaluate("scrollTo({ top: 0, behavior: 'instant' })");
  await page.waitForTimeout(500);
}

async function picture(page: Page): Promise<Buffer> {
  const { width, height, ratio } = await page.evaluate<{ width: number; height: number; ratio: number }>(
    "({ width: innerWidth, height: document.documentElement.scrollHeight, ratio: devicePixelRatio })",
  );
  // Not page.screenshot: past 16,384 pixels it repeats the top of the page.
  const client = await page.context().newCDPSession(page);
  const clip = { x: 0, y: 0, width, height, scale: Math.min(ratio, MAX_WIDTH / width, MAX_HEIGHT / height) };
  for (const quality of [85, 60, 35]) {
    const { data } = await client.send("Page.captureScreenshot", { format: "jpeg", quality, captureBeyondViewport: true, clip });
    const image = Buffer.from(data, "base64");
    if (image.length <= MAX_BYTES) return image;
  }
  throw new Refused("The picture is too large");
}
