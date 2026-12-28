// The apps Lupa knows: those in the LUPA_APPS setting, and those added in the
// dashboard, which are in ClickHouse, so that adding one needs no deploy.
import { randomBytes } from "node:crypto";
import type { Store } from "./clickhouse.ts";
import type { AppConfig, Config } from "./config.ts";
import { HttpError } from "./http.ts";

/** Made-up keys must not each cost a query. So long can an app added through another instance be unknown here. */
const RELOAD_MS = 2_000;
const MAX_NAME = 60;

export interface NewApp {
  name: string;
  site?: string;
}

/**
 * Every instance of the service has one of these. An app added through another
 * instance is found when it is asked for, because what is not known here is
 * looked up before the answer is no. Apps are never taken out, so what is known stays true.
 */
export class Apps {
  private readonly store: Store;
  private readonly workspace: string;
  private readonly byId: Map<string, AppConfig>;
  private last: { at: number; done: Promise<void> } | undefined;

  constructor({ apps, workspace }: Config, store: Store) {
    this.store = store;
    this.workspace = workspace;
    this.byId = new Map(apps.map((app) => [app.id, app]));
  }

  /** All of them as of now. */
  async list(): Promise<AppConfig[]> {
    await this.load();
    return [...this.byId.values()];
  }

  /** Fails when the database cannot be asked: nobody may be told "unknown" because of that. */
  async find(matches: (app: AppConfig) => boolean): Promise<AppConfig | undefined> {
    const known = () => [...this.byId.values()].find(matches);
    const app = known();
    if (app) return app;
    if (!this.last || Date.now() - this.last.at >= RELOAD_MS) void this.load().catch(() => {});
    await this.last!.done;
    return known();
  }

  async add({ name, site }: NewApp): Promise<AppConfig> {
    const existing = await this.list();
    if (existing.some((app) => app.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `There is already an app called ${name}`);
    // Data can outlast its app in the settings. A new app must not start with it.
    const used = await this.store.query<{ id: string }>("SELECT DISTINCT app_id AS id FROM events WHERE workspace_id = {workspace:String}", { workspace: this.workspace });
    const id = freeId(name, new Set([...existing, ...used].map((app) => app.id)));
    const writeKey = `lw_${randomBytes(12).toString("hex")}`;
    await this.store.insert("apps", [{
      workspace_id: this.workspace,
      app_id: id,
      name,
      write_key: writeKey,
      site: site ?? "",
      created_at: new Date().toISOString().replace("T", " ").replace("Z", ""),
    }]);
    await this.load();
    const app = this.byId.get(id);
    // Someone else took the id in the same moment.
    if (app?.writeKey !== writeKey) throw new HttpError(409, "Another app was added at the same time. Try again");
    return app;
  }

  private load(): Promise<void> {
    const done = this.read();
    this.last = { at: Date.now(), done };
    return done;
  }

  private async read(): Promise<void> {
    const rows = await this.store.query<{ id: string; name: string; writeKey: string; site: string }>(
      `SELECT app_id AS id, name, write_key AS writeKey, site FROM apps
       WHERE workspace_id = {workspace:String} ORDER BY created_at, write_key`,
      { workspace: this.workspace },
    );
    for (const { id, name, writeKey, site } of rows) {
      // The settings come first, and so does the app that had the id first.
      if (!this.byId.has(id)) this.byId.set(id, { id, name, writeKey, origins: [], ...(site && { site }) });
    }
  }
}

/** What someone filled in, tidied up. Throws what to tell them when it cannot be used. */
export function parseNewApp(json: string): NewApp {
  let body: { name?: unknown; site?: unknown } | null;
  try {
    body = JSON.parse(json);
  } catch {
    body = null;
  }
  const name = typeof body?.name === "string" ? body.name.replace(/[\s\p{C}]+/gu, " ").trim() : "";
  if (!name) throw new HttpError(400, "Give the app a name");
  if (name.length > MAX_NAME) throw new HttpError(400, `The name can have up to ${MAX_NAME} characters`);
  const address = typeof body?.site === "string" ? body.site.trim() : "";
  if (!address) return { name };
  const site = publicOrigin(address);
  if (!site) throw new HttpError(400, "The website must be a public address, such as example.com");
  return { name, site };
}

/**
 * "example.com/about" becomes "https://example.com". Lupa reads this address itself, for the
 * Search view, so names that only mean something inside a network are refused.
 */
function publicOrigin(address: string): string | undefined {
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`;
  if (!URL.canParse(full)) return undefined;
  const { protocol, hostname, origin } = new URL(full);
  const isPublic = /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(hostname) && !/\.(internal|local|localhost|localdomain|lan|home|corp|arpa)$/.test(hostname);
  return protocol === "https:" && isPublic ? origin : undefined;
}

/** "Café Olé!" becomes "cafe-ole", or "cafe-ole-2" when that is taken. */
function freeId(name: string, taken: Set<string>): string {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const base = plain.replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+/, "").slice(0, 56).replace(/[-.]+$/, "") || "app";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}
