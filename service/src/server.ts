import { readFileSync } from "node:fs";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { parseSettings, readSettings, saveSettings, webPages } from "./applications.ts";
import { PasswordCheck, pictureKey, same, Sessions } from "./auth.ts";
import { NoPicture, pageAddress, takePicture } from "./camera.ts";
import type { Store } from "./clickhouse.ts";
import type { AppConfig, Config } from "./config.ts";
import { SEARCH_RANGES, type SearchRange } from "./engines.ts";
import { begin, CALLBACK_PATH, finish, forget } from "./google.ts";
import { MAX_BODY_BYTES, MAX_EVENTS, toRows } from "./ingest.ts";
import { isJpeg, LAYOUTS, layoutsOf, MAX_PICTURE_BYTES, type PictureKey, readPicture, savePicture } from "./pictures.ts";
import { apps, changes, live, overview, pictureStates, RANGES, screens, type Range } from "./queries.ts";
import { Search, type Site } from "./search.ts";
import { isBot } from "./useragent.ts";
import { COMMIT, VERSION } from "./version.ts";

const CHANGES_MS = 2_000;
const PUBLIC = new URL("../public/", import.meta.url);
const PAGE_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  // Private keeps Cloudflare out: it would cache the scripts, and tell browsers to for 4 hours,
  // so that a page could run an old script against a new server.
  "Cache-Control": "private, no-cache",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** All of Lupa's HTTP: the public collector, and the dashboard behind its sign-in. */
export function createHandler(config: Config, store: Store): RequestListener {
  const google = "google" in config.signIn ? config.signIn.google : undefined;
  const password = "password" in config.signIn ? new PasswordCheck(config.signIn.password) : undefined;
  const sessions = "google" in config.signIn
    ? new Sessions(config.sessionKey, `google ${config.signIn.google.clientId}`, (who) => google!.allowedEmails.includes(who))
    : new Sessions(config.sessionKey, `password ${config.signIn.password}`);
  const search = new Search(config.search);
  const appsByKey = new Map(config.apps.map((app) => [app.writeKey, app]));
  const page = (file: string, type: string) => ({ body: readFileSync(new URL(file, PUBLIC)), type });
  const assets: Record<string, { body: Buffer; type: string }> = {
    "/login": page(google ? "login-google.html" : "login.html", "text/html; charset=utf-8"),
    "/dashboard.css": page("dashboard.css", "text/css; charset=utf-8"),
    "/dashboard.js": page("dashboard.js", "text/javascript; charset=utf-8"),
    "/search.js": page("search.js", "text/javascript; charset=utf-8"),
    "/screens.js": page("screens.js", "text/javascript; charset=utf-8"),
    "/setup.js": page("setup.js", "text/javascript; charset=utf-8"),
    "/prompt.js": page("prompt.js", "text/javascript; charset=utf-8"),
    "/applications.js": page("applications.js", "text/javascript; charset=utf-8"),
    "/morph.js": page("morph.js", "text/javascript; charset=utf-8"),
    "/heat.js": page("heat.js", "text/javascript; charset=utf-8"),
    "/chart.js": page("chart.js", "text/javascript; charset=utf-8"),
    "/icon.svg": page("icon.svg", "image/svg+xml"),
    "/google.svg": page("google.svg", "image/svg+xml"),
  };
  const index = page("index.html", "text/html; charset=utf-8");
  index.body = Buffer.from(index.body.toString().replace("{{version}}", VERSION).replace("{{commit}}", COMMIT));
  /** Every open dashboard asks this every few seconds; those that ask together share one answer. */
  let checked: { at: number; answer: Promise<Record<string, string>> } | undefined;
  const latestChanges = () => {
    if (!checked || Date.now() - checked.at >= CHANGES_MS) {
      const mine = { at: Date.now(), answer: changes(store, config.workspace) };
      mine.answer.catch(() => { if (checked === mine) checked = undefined; });
      checked = mine;
    }
    return checked.answer;
  };
  let webSdk: Buffer | undefined;
  try {
    webSdk = readFileSync(config.webSdkPath);
  } catch {
    console.warn(`No browser SDK at ${config.webSdkPath}; /lupa.js will answer 404`);
  }

  async function collect(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Any site may call the collector; which origins count is checked per app below.
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      });
      res.end();
      return;
    }
    if (req.method !== "POST") throw new HttpError(405, "Use POST");

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "The body is not JSON");
    }
    const app = typeof body?.write_key === "string" ? appsByKey.get(body.write_key) : undefined;
    if (!app) throw new HttpError(401, "Unknown write_key");
    const origin = req.headers.origin;
    if (origin && app.origins.length > 0 && !app.origins.includes(origin)) {
      throw new HttpError(403, "This origin may not use this write_key");
    }
    if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > MAX_EVENTS) {
      throw new HttpError(400, `events must be a list of 1 to ${MAX_EVENTS}`);
    }

    const userAgent = req.headers["user-agent"] ?? "";
    // Only for the web: an app's user agent starts with its own name, which may say anything.
    const { platform } = (body.context ?? {}) as { platform?: unknown };
    if (platform === "web" && isBot(userAgent)) {
      send(res, 202, { accepted: 0, rejected: body.events.length });
      return;
    }
    const { rows, taps, rejected } = toRows(body, {
      workspace: config.workspace,
      app,
      receivedAt: new Date(),
      userAgent,
      country: country(req.headers[config.countryHeader]),
    });
    try {
      await Promise.all([store.insert("events", rows), store.insert("taps", taps)]);
    } catch (error) {
      console.error("Storing events failed:", error);
      throw new HttpError(503, "Not stored, send again");
    }
    send(res, 202, { accepted: rows.length + taps.length, rejected });
  }

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!password) throw new HttpError(404, "Sign in with Google");
    const form = new URLSearchParams(await readBody(req, 4096));
    const result = password.try(form.get("password") ?? "");
    const headers: Record<string, string> = result === "ok"
      ? { Location: "/", "Set-Cookie": sessions.start("password", isSecure(req)) }
      : { Location: `/login?error=${result}` };
    res.writeHead(303, headers).end();
  }

  async function googleLogin(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (!google) throw new HttpError(404, "Not found");
    const secure = isSecure(req);
    // The address the browser used (the proxy in front passes it on), so a new domain only has to be added to the OAuth client.
    // Google refuses any address that is not listed there.
    const redirectUri = `${secure ? "https" : "http"}://${req.headers["x-forwarded-host"] ?? req.headers.host}${CALLBACK_PATH}`;
    if (url.pathname !== CALLBACK_PATH) {
      const { location, cookie } = begin(google, redirectUri, secure);
      res.writeHead(303, { Location: location, "Set-Cookie": cookie, "Cache-Control": "no-store" }).end();
      return;
    }
    const outcome = await finish(google, url.searchParams, req.headers.cookie, redirectUri);
    const cookies = [forget(secure)];
    if ("email" in outcome) cookies.push(sessions.start(outcome.email, secure));
    const location = "email" in outcome ? "/" : `/login?error=${outcome.error}`;
    res.writeHead(303, { Location: location, "Set-Cookie": cookies, "Cache-Control": "no-store" }).end();
  }

  async function picture(req: IncomingMessage, res: ServerResponse, url: URL, app: AppConfig, platform: string): Promise<void> {
    const page = url.searchParams.get("page") ?? "";
    const layout = url.searchParams.get("layout") ?? "";
    if (!page || page.length > 512 || !platform || platform.length > 32 || !LAYOUTS.has(layout)) {
      throw new HttpError(400, "Say which page, platform and layout");
    }
    const key = { workspace: config.workspace, app: app.id, platform, layout, page };
    if (req.method === "POST") {
      await photograph(app, key);
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "PUT" || req.method === "DELETE") {
      const image = req.method === "PUT" ? await readBytes(req, MAX_PICTURE_BYTES) : Buffer.alloc(0);
      if (req.method === "PUT" && !isJpeg(image)) throw new HttpError(415, "The picture must be a JPEG");
      await savePicture(store, key, image);
      send(res, 200, { ok: true });
      return;
    }
    const image = await readPicture(store, key);
    if (!image) throw new HttpError(404, "No picture");
    res.writeHead(200, {
      ...PAGE_HEADERS,
      "Content-Type": "image/jpeg",
      // The dashboard puts the picture's version in the address, so a new one is a new address.
      "Cache-Control": "private, max-age=31536000, immutable",
    }).end(image);
  }

  /** Which applications an app consists of. */
  async function applications(req: IncomingMessage, res: ServerResponse, app: AppConfig): Promise<void> {
    if (req.method !== "PUT") {
      const [settings, seen] = await Promise.all([readSettings(store, config.workspace, app.id), webPages(store, config.workspace, app.id)]);
      return send(res, 200, { ...settings, seen });
    }
    const settings = parseSettings(await readBody(req, 256 * 1024));
    if (!settings) throw new HttpError(400, "Say which types of application there are, and up to 200 pages of the website");
    await saveSettings(store, config.workspace, app.id, settings);
    send(res, 200, { ok: true });
  }

  /** For an app's own project, which sends pictures of the screens the camera cannot see. */
  async function projectPictures(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const given = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const app = config.apps.find((a) => same(given, pictureKey(config.sessionKey, a)));
    if (!app) throw new HttpError(401, "Unknown picture key. It is not the write key: copy it from the app's setup prompt in Lupa");
    if (req.method === "GET") {
      send(res, 200, { app: app.id, screens: await pictureStates(store, config.workspace, app.id) });
      return;
    }
    if (req.method !== "PUT") throw new HttpError(405, "Use GET or PUT");
    const page = url.searchParams.get("page") ?? "";
    const platform = url.searchParams.get("platform") ?? "";
    const layout = url.searchParams.get("layout") ?? "";
    if (!page || page.length > 512) throw new HttpError(400, "page must be the name of a page or screen, as sent to Lupa");
    if (!/^[a-z]{1,32}$/.test(platform)) throw new HttpError(400, "platform must be web, ios, macos, watchos, tvos or visionos");
    const layouts = layoutsOf(platform);
    // A picture under another layout would be stored and never shown.
    if (!layouts.includes(layout)) throw new HttpError(400, layouts[0] ? `layout must be ${layouts.join(" or ")} for ${platform}` : `Leave layout out for ${platform}`);
    const image = await readBytes(req, MAX_PICTURE_BYTES);
    if (!isJpeg(image)) throw new HttpError(415, "The picture must be a JPEG");
    await savePicture(store, { workspace: config.workspace, app: app.id, platform, layout, page }, image);
    send(res, 200, { ok: true });
  }

  /** Takes the picture of a website's page and stores it. */
  async function photograph(app: AppConfig, key: PictureKey): Promise<void> {
    const address = pageAddress(app, key.platform, key.page);
    if (!config.camera || !address || !key.layout) throw new HttpError(404, "Lupa cannot open this one. Add its screenshot by hand");
    let image: Buffer;
    try {
      image = await takePicture(config.camera, address, key.layout);
    } catch (error) {
      if (!(error instanceof NoPicture)) {
        console.error("Taking a picture failed:", error);
        throw new HttpError(502, "The screenshot could not be taken. Try again later");
      }
      // So that the dashboard does not ask again each time it opens. An earlier picture stays.
      if (!(await readPicture(store, key))) await savePicture(store, key, Buffer.alloc(0));
      throw new HttpError(422, error.message);
    }
    await savePicture(store, key, image);
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (url.pathname === "/api/apps") {
      const found = await apps(store, config.workspace, config.apps);
      send(res, 200, found.map((a) => ({ ...a, camera: Boolean(config.camera && a.site), pictureKey: pictureKey(config.sessionKey, a) })));
      return;
    }
    if (url.pathname === "/api/changes") return send(res, 200, await latestChanges());
    const app = url.searchParams.get("app") ?? "";
    const known = config.apps.find((a) => a.id === app);
    if (!known) throw new HttpError(404, "Unknown app");
    if (url.pathname === "/api/picture") return picture(req, res, url, known, url.searchParams.get("platform") ?? "");
    if (url.pathname === "/api/applications") return applications(req, res, known);
    const part = url.searchParams.get("part") ?? "";
    if (url.pathname === "/api/live") {
      send(res, 200, await live(store, { workspace: config.workspace, app, part }));
      return;
    }
    if (url.pathname === "/api/overview" || url.pathname === "/api/screens") {
      const range = url.searchParams.get("range") ?? "7d";
      if (!Object.hasOwn(RANGES, range)) throw new HttpError(400, "Unknown range");
      const timezone = url.searchParams.get("tz") ?? "UTC";
      if (!isTimezone(timezone)) throw new HttpError(400, "Unknown time zone");
      const answer = url.pathname === "/api/screens" ? screens : overview;
      send(res, 200, await answer(store, { workspace: config.workspace, app, part, range: range as Range, timezone }));
      return;
    }
    throw new HttpError(404, "Not found");
  }

  async function searchApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const app = config.apps.find((a) => a.id === url.searchParams.get("app"));
    if (!app) throw new HttpError(404, "Unknown app");
    if (!app.site) throw new HttpError(404, "This app has no website");
    const site = app as Site;
    // Sending is a POST, which another site cannot make with the visitor's SameSite cookie.
    const what = `${req.method === "HEAD" ? "GET" : req.method} ${url.pathname}`;
    if (what === "GET /api/search") {
      const range = url.searchParams.get("range") ?? "30d";
      if (!Object.hasOwn(SEARCH_RANGES, range)) throw new HttpError(400, "Unknown range");
      return send(res, 200, await search.numbers(site, range as SearchRange));
    }
    if (what === "GET /api/search/check") return send(res, 200, await search.check(site, url.searchParams.has("fresh")));
    if (what === "GET /api/search/index") return send(res, 200, await search.index(site));
    if (what === "POST /api/search/sitemaps") return send(res, 200, await search.sendSitemaps(site));
    if (what === "POST /api/search/announce") return send(res, 200, await search.announce(site));
    throw new HttpError(404, "Not found");
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://lupa");
    const path = url.pathname;
    if (path === "/v1/events") return collect(req, res);
    if (path === "/v1/pictures") return projectPictures(req, res, url);
    if (path === "/login" && req.method === "POST") return login(req, res);
    if (path.startsWith("/api/search")) {
      if (!sessions.isSignedIn(req.headers.cookie)) throw new HttpError(401, "Sign in first");
      return searchApi(req, res, url);
    }
    const changesPicture = path === "/api/picture" && ["PUT", "POST", "DELETE"].includes(req.method ?? "");
    const changesApplications = path === "/api/applications" && req.method === "PUT";
    if (req.method !== "GET" && req.method !== "HEAD" && !changesPicture && !changesApplications) throw new HttpError(405, "Method not allowed");

    // Not /healthz: Cloud Run reserves some paths ending in "z" and answers them itself.
    if (path === "/health") return send(res, 200, { ok: true, version: VERSION, commit: COMMIT });
    if (path === "/lupa.js" && webSdk) {
      res.writeHead(200, {
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
      });
      res.end(webSdk);
      return;
    }
    const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
    if (asset) {
      res.writeHead(200, { ...PAGE_HEADERS, "Content-Type": asset.type }).end(asset.body);
      return;
    }

    if (path === "/login/google" || path === CALLBACK_PATH) return googleLogin(req, res, url);

    const signedIn = sessions.isSignedIn(req.headers.cookie);
    if (path.startsWith("/api/")) {
      if (!signedIn) throw new HttpError(401, "Sign in first");
      return api(req, res, url);
    }
    if (path === "/") {
      if (!signedIn) {
        res.writeHead(303, { Location: "/login" }).end();
        return;
      }
      res.writeHead(200, { ...PAGE_HEADERS, "Content-Type": index.type }).end(index.body);
      return;
    }
    throw new HttpError(404, "Not found");
  }

  return (req, res) => {
    route(req, res).catch((error: unknown) => {
      const known = error instanceof HttpError;
      if (!known) console.error(`${req.method} ${req.url?.split("?")[0]} failed:`, error);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      send(res, known ? error.status : 500, { error: known ? error.message : "Something went wrong" });
    });
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Whether the browser came over HTTPS, which ends at the proxy in front. */
function isSecure(req: IncomingMessage): boolean {
  return req.headers["x-forwarded-proto"] === "https";
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return (await readBytes(req, limit)).toString("utf8");
}

async function readBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "The body is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Two letters or nothing: Cloudflare says XX for unknown and T1 for Tor. */
function country(header: string | string[] | undefined): string {
  return typeof header === "string" && /^[A-Z]{2}$/.test(header) && header !== "XX" ? header : "";
}

function isTimezone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
