import type { Params, Store } from "./clickhouse.ts";
import type { AppConfig } from "./config.ts";

export const RANGES = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 } as const;
export type Range = keyof typeof RANGES;

export interface Filter {
  workspace: string;
  app: string;
  range: Range;
  /** IANA name; decides where a day starts. */
  timezone: string;
  /** Empty: every platform. */
  platform: string;
}

export interface Totals {
  users: number;
  sessions: number;
  views: number;
  events: number;
}

export interface Point {
  /** "2026-12-23" for a day, unix seconds for an hour. */
  t: string | number;
  users: number;
  views: number;
}

export interface Row {
  name: string;
  users: number;
  events: number;
}

export interface Overview {
  current: Totals;
  previous: Totals;
  series: Point[];
  breakdowns: Record<Dimension, Row[]>;
  platforms: string[];
}

export interface Live {
  activeUsers: number;
  /** Events per minute for the last 30 minutes, oldest first. */
  minutes: number[];
  lastEventAt: number | null;
}

export interface AppSummary {
  id: string;
  name: string;
  activeNow: number;
  users: number;
  events: number;
  lastEventAt: number | null;
  /** The website the Search view is about. */
  site: string | null;
}

/** What each breakdown groups by, and which events it counts. */
const DIMENSIONS = {
  event: { column: "event_name", where: "event_type = 'track'" },
  page: { column: "page", where: "event_type IN ('page', 'screen')" },
  referrer: { column: "referrer", where: "referrer != ''" },
  country: { column: "country", where: "country != ''" },
  os: { column: "os", where: "os != ''" },
  browser: { column: "browser", where: "browser != ''" },
  device: { column: "device", where: "device != ''" },
  app_version: { column: "app_version", where: "app_version != ''" },
} as const;
export type Dimension = keyof typeof DIMENSIONS;

const TOP = 10;

/**
 * Events with a `person`: the user id where the app gave one, also for what the
 * same device did before signing in, else the device's anonymous id.
 */
const PEOPLE = `
  identities AS (
    SELECT anonymous_id, argMax(user_id, event_time) AS known_user
    FROM events
    WHERE workspace_id = {workspace:String} AND app_id = {app:String} AND user_id != '' AND anonymous_id != ''
    GROUP BY anonymous_id
  ),
  e AS (
    SELECT ev.*, multiIf(user_id != '', user_id, known_user != '', known_user, anonymous_id) AS person
    FROM events AS ev FINAL
    LEFT JOIN identities ON ev.anonymous_id = identities.anonymous_id
    WHERE workspace_id = {workspace:String} AND app_id = {app:String}
      AND ({platform:String} = '' OR platform = {platform:String})
  )`;

const TOTALS = `
  uniqExact(person) AS users,
  uniqExactIf(session_id, session_id != '') AS sessions,
  countIf(event_type IN ('page', 'screen')) AS views,
  countIf(event_type != 'identify') AS events`;

/** SQL for the start of the period and for its buckets. */
function period(range: Range) {
  if (range === "24h") {
    return {
      since: "toStartOfHour(now(), {tz:String}) - INTERVAL 23 HOUR",
      bucket: "toStartOfHour(event_time, {tz:String})",
      from: "toStartOfHour(now(), {tz:String}) - INTERVAL 23 HOUR",
      to: "toStartOfHour(now(), {tz:String}) + INTERVAL 1 HOUR",
      step: "INTERVAL 1 HOUR",
      output: "toUnixTimestamp(bucket)",
    };
  }
  return {
    // The day arithmetic is on dates, so a clock change inside the period does no harm.
    since: "toDateTime(toDate(now(), {tz:String}) - ({days:UInt16} - 1), {tz:String})",
    bucket: "toDate(event_time, {tz:String})",
    from: "toDate(now(), {tz:String}) - ({days:UInt16} - 1)",
    to: "toDate(now(), {tz:String}) + 1",
    step: "INTERVAL 1 DAY",
    output: "toString(bucket)",
  };
}

export async function overview(store: Store, filter: Filter): Promise<Overview> {
  const params: Params = {
    workspace: filter.workspace,
    app: filter.app,
    platform: filter.platform,
    tz: filter.timezone,
    days: RANGES[filter.range],
  };
  const p = period(filter.range);
  const totals = (where: string) => store.query<Totals>(`WITH ${PEOPLE} SELECT ${TOTALS} FROM e WHERE ${where}`, params);
  const dimensions = Object.keys(DIMENSIONS) as Dimension[];

  const [current, previous, series, platforms, ...rows] = await Promise.all([
    totals(`event_time >= ${p.since}`),
    // The same stretch one period earlier, up to the same time of day: today is
    // never complete, so comparing with a complete day would always look like a fall.
    totals(`event_time >= ${p.since} - INTERVAL {days:UInt16} DAY AND event_time < now() - INTERVAL {days:UInt16} DAY`),
    store.query<Point>(
      `WITH ${PEOPLE}, buckets AS (
         SELECT ${p.bucket} AS bucket, uniqExact(person) AS users, countIf(event_type IN ('page', 'screen')) AS views
         FROM e WHERE event_time >= ${p.since}
         GROUP BY bucket
         ORDER BY bucket WITH FILL FROM ${p.from} TO ${p.to} STEP ${p.step}
       )
       SELECT ${p.output} AS t, users, views FROM buckets ORDER BY bucket`,
      params,
    ),
    store.query<{ platform: string }>(
      `SELECT DISTINCT platform FROM events
       WHERE workspace_id = {workspace:String} AND app_id = {app:String} ORDER BY platform`,
      { workspace: filter.workspace, app: filter.app },
    ),
    ...dimensions.map((d) =>
      store.query<Row>(
        `WITH ${PEOPLE}
         SELECT ${DIMENSIONS[d].column} AS name, uniqExact(person) AS users, count() AS events
         FROM e WHERE event_time >= ${p.since} AND ${DIMENSIONS[d].where}
         GROUP BY name ORDER BY users DESC, events DESC, name LIMIT ${TOP}`,
        params,
      ),
    ),
  ]);

  return {
    current: current[0]!,
    previous: previous[0]!,
    series,
    platforms: platforms.map((r) => r.platform),
    breakdowns: Object.fromEntries(dimensions.map((d, i) => [d, rows[i]!])) as Record<Dimension, Row[]>,
  };
}

export async function live(store: Store, filter: Pick<Filter, "workspace" | "app" | "platform">): Promise<Live> {
  const params: Params = { workspace: filter.workspace, app: filter.app, platform: filter.platform };
  const [totals, minutes] = await Promise.all([
    store.query<{ users: number; last: number }>(
      `WITH ${PEOPLE}
       SELECT uniqExactIf(person, event_time > now() - INTERVAL 5 MINUTE) AS users,
              toUnixTimestamp(max(received_at)) AS last
       FROM e`,
      params,
    ),
    store.query<{ ago: number; events: number }>(
      `WITH ${PEOPLE}
       SELECT dateDiff('minute', event_time, now()) AS ago, count() AS events
       FROM e WHERE event_time > now() - INTERVAL 30 MINUTE AND event_type != 'identify'
       GROUP BY ago`,
      params,
    ),
  ]);
  const byAge = new Map(minutes.map((m) => [m.ago, m.events]));
  return {
    activeUsers: totals[0]!.users,
    minutes: Array.from({ length: 30 }, (_, i) => byAge.get(29 - i) ?? 0),
    lastEventAt: totals[0]!.last || null,
  };
}

/** Every configured app, also those that have not sent anything yet. */
export async function apps(store: Store, workspace: string, configured: AppConfig[]): Promise<AppSummary[]> {
  const rows = await store.query<Omit<AppSummary, "name" | "site">>(
    `WITH identities AS (
       SELECT app_id, anonymous_id, argMax(user_id, event_time) AS known_user
       FROM events WHERE workspace_id = {workspace:String} AND user_id != '' AND anonymous_id != ''
       GROUP BY app_id, anonymous_id
     ),
     e AS (
       SELECT ev.*, multiIf(user_id != '', user_id, known_user != '', known_user, anonymous_id) AS person
       FROM events AS ev FINAL
       LEFT JOIN identities ON ev.app_id = identities.app_id AND ev.anonymous_id = identities.anonymous_id
       WHERE workspace_id = {workspace:String}
     )
     SELECT app_id AS id,
            uniqExactIf(person, event_time > now() - INTERVAL 5 MINUTE) AS activeNow,
            uniqExactIf(person, event_time > now() - INTERVAL 7 DAY) AS users,
            countIf(event_time > now() - INTERVAL 7 DAY AND event_type != 'identify') AS events,
            toUnixTimestamp(max(received_at)) AS lastEventAt
     FROM e GROUP BY app_id`,
    { workspace },
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return configured.map(({ id, name, site }) => ({
    id,
    activeNow: 0,
    users: 0,
    events: 0,
    lastEventAt: null,
    ...byId.get(id),
    name,
    site: site ?? null,
  }));
}
