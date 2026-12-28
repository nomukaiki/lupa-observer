import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL } from "./google.ts";

/** One product on one platform or site, with the key its SDK sends. */
export interface AppConfig {
  id: string;
  name: string;
  writeKey: string;
  /** Browser origins allowed to send with this key. Empty: any. Native apps send no origin. */
  origins: string[];
  /** Its website, such as "https://example.com": what the Search view is about. Without one there is no such view. */
  site?: string;
}

/** Access to search engines. The check of a site itself needs none. */
export interface SearchConfig {
  /** Google Search Console, as the service account the machine runs as. */
  google?: { metadataUrl: string; api: string; inspectApi: string };
  bing?: { apiKey: string; api: string };
  indexNowUrl: string;
}

/** The browser that takes pictures of websites (camera/ in the repository). */
export interface CameraConfig {
  url: string;
  /** Where to get a token for it. Missing: it asks for none, as on your own computer. */
  metadataUrl?: string;
}

/** Google sign-in for the dashboard, open only to the listed addresses. */
export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Lowercase. */
  allowedEmails: string[];
  authUrl: string;
  tokenUrl: string;
}

export interface Config {
  port: number;
  workspace: string;
  apps: AppConfig[];
  clickhouse: { url: string; user: string; password: string; database: string };
  /** How people get into the dashboard: Google when it is set up, or else the shared password. */
  signIn: { google: GoogleConfig } | { password: string };
  sessionKey: string;
  /** Request header holding the visitor's two-letter country, set by the proxy in front of Lupa. */
  countryHeader: string;
  /** Shared with the proxy in front, which proves with it that the visitor's address it passes on is real. Without it, events are limited per app only. */
  proxyKey?: string;
  /** Built browser SDK, served at /lupa.js. */
  webSdkPath: string;
  search: SearchConfig;
  /** Without it, pictures are only added by hand. */
  camera?: CameraConfig;
}

const METADATA_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default";
const DEFAULT_SDK_PATH = fileURLToPath(new URL("../../sdk/js/dist/lupa.js", import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const sessionKey = required("SESSION_KEY");
  if (sessionKey.length < 32) throw new Error("SESSION_KEY must be at least 32 characters");

  return {
    port: Number(env.PORT ?? 8080),
    workspace: env.LUPA_WORKSPACE ?? "default",
    apps: parseApps(env.LUPA_APPS_FILE ? readFileSync(env.LUPA_APPS_FILE, "utf8") : required("LUPA_APPS")),
    clickhouse: {
      url: required("CLICKHOUSE_URL"),
      user: env.CLICKHOUSE_USER ?? "default",
      password: env.CLICKHOUSE_PASSWORD ?? "",
      database: env.CLICKHOUSE_DATABASE ?? "lupa",
    },
    signIn: parseSignIn(env),
    sessionKey,
    countryHeader: (env.LUPA_COUNTRY_HEADER ?? "cf-ipcountry").toLowerCase(),
    ...(env.PROXY_KEY && { proxyKey: env.PROXY_KEY }),
    webSdkPath: env.LUPA_WEB_SDK_PATH ?? DEFAULT_SDK_PATH,
    search: parseSearch(env),
    ...(env.LUPA_CAMERA_URL && { camera: { url: env.LUPA_CAMERA_URL, ...(env.LUPA_CAMERA_URL.startsWith("https:") && { metadataUrl: METADATA_URL }) } }),
  };
}

export function parseSearch(env: NodeJS.ProcessEnv): SearchConfig {
  return {
    ...(env.LUPA_SEARCH_CONSOLE === "on" && {
      google: {
        metadataUrl: METADATA_URL,
        api: "https://www.googleapis.com",
        inspectApi: "https://searchconsole.googleapis.com",
      },
    }),
    ...(env.BING_WEBMASTER_API_KEY && { bing: { apiKey: env.BING_WEBMASTER_API_KEY, api: "https://ssl.bing.com/webmaster/api.svc/json" } }),
    indexNowUrl: "https://api.indexnow.org/indexnow",
  };
}

export function parseSignIn(env: NodeJS.ProcessEnv): Config["signIn"] {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, DASHBOARD_PASSWORD: password } = env;
  const allowedEmails = (env.LUPA_ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (clientId || clientSecret || allowedEmails.length > 0) {
    // Half a setup stops the start: it must neither let everyone in nor fall back to the password unnoticed.
    if (!clientId || !clientSecret || allowedEmails.length === 0) {
      throw new Error("Google sign-in needs all of GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and LUPA_ALLOWED_EMAILS");
    }
    const wrong = allowedEmails.find((e) => !/^[^\s@*]+@[^\s@*]+$/.test(e));
    if (wrong) throw new Error(`LUPA_ALLOWED_EMAILS: "${wrong}" is not an email address`);
    return { google: { clientId, clientSecret, allowedEmails, authUrl: GOOGLE_AUTH_URL, tokenUrl: GOOGLE_TOKEN_URL } };
  }
  if (!password) throw new Error("Set up Google sign-in, or set DASHBOARD_PASSWORD");
  if (password.length < 12) throw new Error("DASHBOARD_PASSWORD must be at least 12 characters");
  return { password };
}

export function parseApps(json: string): AppConfig[] {
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("LUPA_APPS must be a non-empty JSON array");
  const ids = new Set<string>();
  const keys = new Set<string>();
  return raw.map((entry: Partial<AppConfig> | null, i) => {
    const { id, name, writeKey, origins = [], site = origins[0] } = entry ?? {};
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(id)) {
      throw new Error(`LUPA_APPS[${i}].id must be lowercase letters, digits, dots or dashes`);
    }
    if (typeof writeKey !== "string" || writeKey.length < 8) {
      throw new Error(`LUPA_APPS[${i}].writeKey must be at least 8 characters`);
    }
    if (!Array.isArray(origins) || origins.some((o) => typeof o !== "string" || !URL.canParse(o) || new URL(o).origin !== o)) {
      throw new Error(`LUPA_APPS[${i}].origins must be origins such as "https://example.com"`);
    }
    if (site !== undefined && (typeof site !== "string" || !/^https?:/.test(site) || !URL.canParse(site) || new URL(site).origin !== site)) {
      throw new Error(`LUPA_APPS[${i}].site must be an address such as "https://example.com"`);
    }
    if (ids.has(id) || keys.has(writeKey)) throw new Error(`LUPA_APPS[${i}] repeats an id or write key`);
    ids.add(id);
    keys.add(writeKey);
    return { id, name: typeof name === "string" && name ? name : id, writeKey, origins, ...(site && { site }) };
  });
}
