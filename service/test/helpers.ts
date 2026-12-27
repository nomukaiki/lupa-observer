import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import type { Store } from "../src/clickhouse.ts";
import { type Config, parseApps } from "../src/config.ts";
import { createHandler } from "../src/server.ts";

export const PASSWORD = "correct horse battery";
export const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 0,
    workspace: "test",
    apps: parseApps(JSON.stringify([
      { id: "site", name: "Site", writeKey: "lw_site_key", origins: ["https://site.example"] },
      { id: "ios", name: "iOS app", writeKey: "lw_ios_key" },
    ])),
    clickhouse: { url: "http://localhost:8123", user: "lupa", password: "lupa", database: "lupa_test" },
    signIn: { password: PASSWORD },
    sessionKey: "test-session-key-test-session-key",
    countryHeader: "cf-ipcountry",
    webSdkPath: "/nonexistent",
    search: { indexNowUrl: "http://127.0.0.1:9/" },
    ...overrides,
  };
}

/** Starts the service on a free port and returns its address. */
export async function serve(t: TestContext, store: Store, config = testConfig()): Promise<string> {
  const server = createServer(createHandler(config, store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    type: "track",
    name: "signup",
    timestamp: new Date().toISOString(),
    anonymous_id: "anon-1",
    session_id: "session-1",
    ...overrides,
  };
}

export function batch(events: unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { write_key: "lw_ios_key", sent_at: new Date().toISOString(), context: { platform: "ios" }, events, ...overrides };
}

export function post(base: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/v1/events`, {
    method: "POST",
    headers: { "User-Agent": CHROME, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export async function signIn(base: string): Promise<string> {
  const response = await fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password: PASSWORD }), redirect: "manual" });
  return response.headers.get("set-cookie")!.split(";")[0]!;
}
