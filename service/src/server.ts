import { readFileSync } from "node:fs";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { Auth } from "./auth.ts";
import type { Store } from "./clickhouse.ts";
import type { Config } from "./config.ts";
import { MAX_BODY_BYTES, MAX_EVENTS, toRows } from "./ingest.ts";
import { apps, live, overview, RANGES, type Range } from "./queries.ts";
import { isBot } from "./useragent.ts";

const PUBLIC = new URL("../public/", import.meta.url);
const PAGE_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-cache",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** All of Lupa's HTTP: the public collector, and the dashboard behind its password. */
export function createHandler(config: Config, store: Store): RequestListener {
  const auth = new Auth(config.dashboardPassword, config.sessionKey);
  const appsByKey = new Map(config.apps.map((app) => [app.writeKey, app]));
  const page = (file: string, type: string) => ({ body: readFileSync(new URL(file, PUBLIC)), type });
  const assets: Record<string, { body: Buffer; type: string }> = {
    "/login": page("login.html", "text/html; charset=utf-8"),
    "/dashboard.css": page("dashboard.css", "text/css; charset=utf-8"),
    "/dashboard.js": page("dashboard.js", "text/javascript; charset=utf-8"),
    "/chart.js": page("chart.js", "text/javascript; charset=utf-8"),
    "/icon.svg": page("icon.svg", "image/svg+xml"),
  };
  const index = page("index.html", "text/html; charset=utf-8");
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
    const { rows, rejected } = toRows(body, {
      workspace: config.workspace,
      app,
      receivedAt: new Date(),
      userAgent,
      country: country(req.headers[config.countryHeader]),
    });
    try {
      await store.insert("events", rows);
    } catch (error) {
      console.error("Storing events failed:", error);
      throw new HttpError(503, "Not stored, send again");
    }
    send(res, 202, { accepted: rows.length, rejected });
  }

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req, 4096));
    const secure = req.headers["x-forwarded-proto"] === "https";
    const result = auth.login(form.get("password") ?? "", secure);
    const headers: Record<string, string> = "cookie" in result
      ? { Location: "/", "Set-Cookie": result.cookie }
      : { Location: `/login?error=${result.error}` };
    res.writeHead(303, headers).end();
  }

  async function api(url: URL, res: ServerResponse): Promise<void> {
    if (url.pathname === "/api/apps") {
      send(res, 200, await apps(store, config.workspace, config.apps));
      return;
    }
    const app = url.searchParams.get("app") ?? "";
    if (!config.apps.some((a) => a.id === app)) throw new HttpError(404, "Unknown app");
    const platform = url.searchParams.get("platform") ?? "";
    if (url.pathname === "/api/live") {
      send(res, 200, await live(store, { workspace: config.workspace, app, platform }));
      return;
    }
    if (url.pathname === "/api/overview") {
      const range = url.searchParams.get("range") ?? "7d";
      if (!Object.hasOwn(RANGES, range)) throw new HttpError(400, "Unknown range");
      const timezone = url.searchParams.get("tz") ?? "UTC";
      if (!isTimezone(timezone)) throw new HttpError(400, "Unknown time zone");
      send(res, 200, await overview(store, { workspace: config.workspace, app, platform, range: range as Range, timezone }));
      return;
    }
    throw new HttpError(404, "Not found");
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://lupa");
    const path = url.pathname;
    if (path === "/v1/events") return collect(req, res);
    if (path === "/login" && req.method === "POST") return login(req, res);
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");

    // Not /healthz: Cloud Run reserves some paths ending in "z" and answers them itself.
    if (path === "/health") return send(res, 200, { ok: true });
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

    const signedIn = auth.isSignedIn(req.headers.cookie);
    if (path.startsWith("/api/")) {
      if (!signedIn) throw new HttpError(401, "Sign in first");
      return api(url, res);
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

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "The body is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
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
