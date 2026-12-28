// The applications of one brand: its website, its web app and its native apps.
// They share a write key. Which one an event belongs to is worked out when it is
// read, so a change here also counts for what is already stored.
import type { Store } from "./clickhouse.ts";

/** The native ones are platforms, by the name their SDK sends. */
export const TYPES = ["website", "web-app", "ios", "macos", "watchos", "tvos", "visionos"];
const MAX_PAGES = 200;

/**
 * SQL for the application an event belongs to: its platform, or for the web the
 * type its owner gave it, and "web" without one. `types` and `website` are SQL for
 * the columns of the applications table. public/applications.js matches pages in the same way.
 */
export const applicationOf = (types: string, website: string) => `multiIf(
  platform != 'web', platform,
  has(${types}, 'website') AND has(${types}, 'web-app'),
    if(arrayExists(p -> if(endsWith(p, '*'), startsWith(page, substring(p, 1, length(p) - 1)), page = p), ${website}), 'website', 'web-app'),
  has(${types}, 'web-app'), 'web-app',
  has(${types}, 'website'), 'website',
  'web')`;

const newest = (column: string) =>
  `(SELECT argMax(${column}, updated_at) FROM applications WHERE workspace_id = {workspace:String} AND app_id = {app:String})`;
/** The same for a query about one app. */
export const APPLICATION = applicationOf(newest("types"), newest("website"));

export interface Settings {
  /** From TYPES. Empty: its owner has not said. */
  types: string[];
  /** The pages of the website, where there is a web app too: names, or beginnings of names that end in "*". */
  website: string[];
}

export async function readSettings(store: Store, workspace: string, app: string): Promise<Settings> {
  const [row] = await store.query<Settings>(
    "SELECT types, website FROM applications FINAL WHERE workspace_id = {workspace:String} AND app_id = {app:String}",
    { workspace, app },
  );
  return row ?? { types: [], website: [] };
}

/** The web pages people opened in the last 90 days, most opened first. */
export function webPages(store: Store, workspace: string, app: string): Promise<{ page: string; views: number }[]> {
  return store.query(
    `SELECT page, count() AS views FROM events FINAL
     WHERE workspace_id = {workspace:String} AND app_id = {app:String} AND event_time >= now() - INTERVAL 90 DAY
       AND platform = 'web' AND event_type = 'page' AND page != ''
     GROUP BY page ORDER BY views DESC, page LIMIT 500`,
    { workspace, app },
  );
}

/** The settings in a request, tidied up, or null when they are not any. */
export function parseSettings(json: string): Settings | null {
  let body: Partial<Record<keyof Settings, unknown>> | null;
  try {
    body = JSON.parse(json);
  } catch {
    return null;
  }
  const { types, website } = body ?? {};
  if (!Array.isArray(types) || !types.every((t) => TYPES.includes(t))) return null;
  if (!Array.isArray(website) || !website.every((p) => typeof p === "string" && p.length <= 512)) return null;
  const pages = [...new Set((website as string[]).map((p) => p.trim()).filter(Boolean))];
  return pages.length > MAX_PAGES ? null : { types: TYPES.filter((t) => types.includes(t)), website: pages };
}

export async function saveSettings(store: Store, workspace: string, app: string, { types, website }: Settings): Promise<void> {
  await store.insert("applications", [{
    workspace_id: workspace,
    app_id: app,
    types,
    website,
    updated_at: new Date().toISOString().replace("T", " ").replace("Z", ""),
  }]);
}
