import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** One product on one platform or site, with the key its SDK sends. */
export interface AppConfig {
  id: string;
  name: string;
  writeKey: string;
  /** Browser origins allowed to send with this key. Empty: any. Native apps send no origin. */
  origins: string[];
}

export interface Config {
  port: number;
  workspace: string;
  apps: AppConfig[];
  clickhouse: { url: string; user: string; password: string; database: string };
  dashboardPassword: string;
  sessionKey: string;
  /** Request header holding the visitor's two-letter country, set by the proxy in front of Lupa. */
  countryHeader: string;
  /** Built browser SDK, served at /lupa.js. */
  webSdkPath: string;
}

const DEFAULT_SDK_PATH = fileURLToPath(new URL("../../sdk/js/dist/lupa.js", import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const dashboardPassword = required("DASHBOARD_PASSWORD");
  if (dashboardPassword.length < 12) throw new Error("DASHBOARD_PASSWORD must be at least 12 characters");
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
    dashboardPassword,
    sessionKey,
    countryHeader: (env.LUPA_COUNTRY_HEADER ?? "cf-ipcountry").toLowerCase(),
    webSdkPath: env.LUPA_WEB_SDK_PATH ?? DEFAULT_SDK_PATH,
  };
}

export function parseApps(json: string): AppConfig[] {
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("LUPA_APPS must be a non-empty JSON array");
  const ids = new Set<string>();
  const keys = new Set<string>();
  return raw.map((entry: Partial<AppConfig> | null, i) => {
    const { id, name, writeKey, origins = [] } = entry ?? {};
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(id)) {
      throw new Error(`LUPA_APPS[${i}].id must be lowercase letters, digits, dots or dashes`);
    }
    if (typeof writeKey !== "string" || writeKey.length < 8) {
      throw new Error(`LUPA_APPS[${i}].writeKey must be at least 8 characters`);
    }
    if (!Array.isArray(origins) || origins.some((o) => typeof o !== "string" || !URL.canParse(o) || new URL(o).origin !== o)) {
      throw new Error(`LUPA_APPS[${i}].origins must be origins such as "https://example.com"`);
    }
    if (ids.has(id) || keys.has(writeKey)) throw new Error(`LUPA_APPS[${i}] repeats an id or write key`);
    ids.add(id);
    keys.add(writeKey);
    return { id, name: typeof name === "string" && name ? name : id, writeKey, origins };
  });
}
