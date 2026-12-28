import type { Params, Store } from "./clickhouse.ts";
import { APPLICATION, applicationOf } from "./applications.ts";
import type { AppConfig } from "./config.ts";
import { listPictures } from "./pictures.ts";

export const RANGES = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 } as const;
export type Range = keyof typeof RANGES;

export interface Filter {
  workspace: string;
  app: string;
  range: Range;
  /** IANA name; decides where a day starts. */
  timezone: string;
  /** One of the app's applications, as in applications.ts. Empty: all of them. */
  part: string;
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
  /** The same period by application, those with the most people first. */
  parts: (Totals & { id: string })[];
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
  /** The types of application its owner says it has, as in applications.ts. */
  types: string[];
  /** Those, and any other that has sent something. */
  parts: { id: string; activeNow: number; lastEventAt: number | null }[];
  users: number;
  events: number;
  lastEventAt: number | null;
  /** The website the Search view is about. */
  site: string | null;
  /** For the setup prompt. In the page or the app anyway, so not a secret. */
  writeKey: string;
  origins: string[];
}

/** One screen or page as one kind of device shows it, and what people do while it is showing. */
export interface Screen {
  page: string;
  platform: string;
  /** "phone", "tablet" or "desktop"; empty where the platform has one shape only. */
  layout: string;
  users: number;
  views: number;
  actions: Row[];
  /** When its picture was stored; null without one. */
  picture: number | null;
  /** Its picture was removed, or could not be taken: the camera leaves it alone unless asked. */
  leftOut: boolean;
  clicks: number;
  /** Where the clicks were: [x, y, how many], x in HEAT_COLUMNS and y in HEAT_ROWS parts. */
  heat: [number, number, number][];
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
const TOP_SCREENS = 12;
const TOP_ACTIONS = 3;
/** Fine enough for a button, also on a page many times taller than it is wide. dashboard's heat.js has the same. */
const HEAT_COLUMNS = 200;
const HEAT_ROWS = 2000;
const HEAT_SPOTS = 1000;

/** The same as layoutOf in ingest.ts. */
const LAYOUT = `multiIf(
  platform = 'web', multiIf(device = 'Phone', 'phone', device = 'Tablet', 'tablet', 'desktop'),
  platform = 'ios', if(startsWith(device, 'iPad'), 'tablet', 'phone'),
  '')`;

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
    SELECT ev.*, multiIf(user_id != '', user_id, known_user != '', known_user, anonymous_id) AS person, ${APPLICATION} AS part
    FROM events AS ev FINAL
    LEFT JOIN identities ON ev.anonymous_id = identities.anonymous_id
    WHERE workspace_id = {workspace:String} AND app_id = {app:String}
      AND ({part:String} = '' OR part = {part:String})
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
    part: filter.part,
    tz: filter.timezone,
    days: RANGES[filter.range],
  };
  const p = period(filter.range);
  const totals = (where: string) => store.query<Totals>(`WITH ${PEOPLE} SELECT ${TOTALS} FROM e WHERE ${where}`, params);
  const dimensions = Object.keys(DIMENSIONS) as Dimension[];

  const [current, previous, series, parts, ...rows] = await Promise.all([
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
    store.query<Totals & { id: string }>(`WITH ${PEOPLE} SELECT part AS id, ${TOTALS} FROM e WHERE event_time >= ${p.since} GROUP BY part ORDER BY users DESC, events DESC, id`, params),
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
    parts,
    breakdowns: Object.fromEntries(dimensions.map((d, i) => [d, rows[i]!])) as Record<Dimension, Row[]>,
  };
}

type Place = Pick<Screen, "page" | "platform" | "layout">;

/** The most used screens, each with its most used actions and its picture. */
export async function screens(store: Store, filter: Filter): Promise<Screen[]> {
  const params: Params = {
    workspace: filter.workspace,
    app: filter.app,
    part: filter.part,
    tz: filter.timezone,
    days: RANGES[filter.range],
  };
  const { since } = period(filter.range);
  const top = `
    top AS (
      SELECT page, platform, ${LAYOUT} AS layout, uniqExact(person) AS users, count() AS views
      FROM e WHERE event_time >= ${since} AND event_type IN ('page', 'screen') AND page != ''
      GROUP BY page, platform, layout ORDER BY users DESC, views DESC, page, platform, layout LIMIT ${TOP_SCREENS}
    )`;
  const [found, actions, spots, pictures] = await Promise.all([
    store.query<Pick<Screen, "page" | "platform" | "layout" | "users" | "views">>(`WITH ${PEOPLE}, ${top} SELECT * FROM top ORDER BY users DESC, views DESC, page, platform, layout`, params),
    // Where an app does not say on which screen something was done, that is the
    // last one shown before it in the same session. The Swift SDK sends app_open by itself.
    store.query<Row & Place>(
      `WITH ${PEOPLE}, ${top},
       placed AS (
         SELECT platform, ${LAYOUT} AS layout, person, event_type, event_name,
                if(page != '', page, anyLastIf(page, event_type IN ('page', 'screen')) OVER (
                  PARTITION BY platform, anonymous_id, session_id ORDER BY event_time
                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)) AS shown
         FROM e WHERE event_time >= ${since}
       )
       SELECT shown AS page, platform, layout, event_name AS name, uniqExact(person) AS users, count() AS events
       FROM placed WHERE event_type = 'track' AND event_name != 'app_open' AND (shown, platform, layout) IN (SELECT page, platform, layout FROM top)
       GROUP BY shown, platform, layout, name ORDER BY users DESC, events DESC, name
       LIMIT ${TOP_ACTIONS} BY shown, platform, layout`,
      params,
    ),
    store.query<Place & { cx: number; cy: number; n: number; total: number }>(
      `WITH ${PEOPLE}, ${top}
       SELECT page, platform, layout,
              least(toUInt16(x * ${HEAT_COLUMNS}), ${HEAT_COLUMNS - 1}) AS cx, least(toUInt16(y * ${HEAT_ROWS}), ${HEAT_ROWS - 1}) AS cy,
              count() AS n, sum(count()) OVER (PARTITION BY page, platform, layout) AS total
       FROM taps FINAL
       WHERE workspace_id = {workspace:String} AND app_id = {app:String} AND hour >= ${since}
         AND (page, platform, layout) IN (SELECT page, platform, layout FROM top)
       GROUP BY page, platform, layout, cx, cy
       ORDER BY n DESC, cy, cx LIMIT ${HEAT_SPOTS} BY page, platform, layout`,
      params,
    ),
    listPictures(store, filter.workspace, filter.app),
  ]);
  const same = (a: Place) => (b: Place) => a.page === b.page && a.platform === b.platform && a.layout === b.layout;
  return found.map((screen) => {
    const stored = pictures.find(same(screen));
    return {
      ...screen,
      clicks: spots.find(same(screen))?.total ?? 0,
      heat: spots.filter(same(screen)).map(({ cx, cy, n }) => [cx, cy, n]),
      actions: actions.filter(same(screen)).map(({ name, users, events }) => ({ name, users, events })),
      picture: stored?.bytes ? stored.version : null,
      leftOut: stored?.bytes === 0,
    };
  });
}

export interface PictureState {
  page: string;
  platform: string;
  layout: string;
  views: number;
  /** When its picture was stored; null without one. */
  picture: string | null;
}

/** Every screen shown in the last 90 days, for a project that takes the pictures itself. */
export async function pictureStates(store: Store, workspace: string, app: string): Promise<PictureState[]> {
  const [found, pictures] = await Promise.all([
    store.query<Omit<PictureState, "picture">>(
      `SELECT page, platform, ${LAYOUT} AS layout, count() AS views
       FROM events FINAL
       WHERE workspace_id = {workspace:String} AND app_id = {app:String} AND event_time >= now() - INTERVAL 90 DAY
         AND event_type IN ('page', 'screen') AND page != ''
       GROUP BY page, platform, layout ORDER BY views DESC, page, platform, layout LIMIT 500`,
      { workspace, app },
    ),
    listPictures(store, workspace, app),
  ]);
  return found.map((screen) => {
    const stored = pictures.find((p) => p.bytes > 0 && p.page === screen.page && p.platform === screen.platform && p.layout === screen.layout);
    return { ...screen, picture: stored ? new Date(stored.version).toISOString() : null };
  });
}

export async function live(store: Store, filter: Pick<Filter, "workspace" | "app" | "part">): Promise<Live> {
  const params: Params = { workspace: filter.workspace, app: filter.app, part: filter.part };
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

/**
 * For each app a text that is another one once something has come in. Cheap enough
 * to ask all the time: it reads two columns of the last two days, by event time, and
 * the few rows about pictures. An event that is older, such as from a phone that was offline for a week, does not show here.
 */
export async function changes(store: Store, workspace: string): Promise<Record<string, string>> {
  // Counted as well, because events are not always written in the order they were received.
  const rows = await store.query<{ id: string; version: string }>(
    `SELECT id, arrayStringConcat(arraySort(groupArray(part)), ' ') AS version FROM (
       SELECT app_id AS id, concat('events ', toString(count()), ' ', toString(toUnixTimestamp64Milli(max(received_at)))) AS part
       FROM events WHERE workspace_id = {workspace:String} AND toDate(event_time) >= toDate(now(), 'UTC') - 1 GROUP BY app_id
       UNION ALL
       SELECT app_id AS id, concat('taps ', toString(count())) AS part
       FROM taps WHERE workspace_id = {workspace:String} AND hour >= toStartOfDay(now(), 'UTC') - INTERVAL 1 DAY GROUP BY app_id
       UNION ALL
       SELECT app_id AS id, concat('pictures ', toString(count()), ' ', toString(toUnixTimestamp64Milli(max(updated_at)))) AS part
       FROM pictures WHERE workspace_id = {workspace:String} GROUP BY app_id
       UNION ALL
       SELECT app_id AS id, concat('applications ', toString(toUnixTimestamp64Milli(max(updated_at)))) AS part
       FROM applications WHERE workspace_id = {workspace:String} GROUP BY app_id
     ) GROUP BY id`,
    { workspace },
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.version]));
}

/** Every configured app, also those that have not sent anything yet. */
export async function apps(store: Store, workspace: string, configured: AppConfig[]): Promise<AppSummary[]> {
  // For each app a row for all of it, and one for each of its parts.
  const found = store.query<Pick<AppSummary, "id" | "activeNow" | "users" | "events" | "lastEventAt"> & { part: string; whole: number }>(
    `WITH identities AS (
       SELECT app_id, anonymous_id, argMax(user_id, event_time) AS known_user
       FROM events WHERE workspace_id = {workspace:String} AND user_id != '' AND anonymous_id != ''
       GROUP BY app_id, anonymous_id
     ),
     settings AS (
       SELECT app_id, argMax(types, updated_at) AS types, argMax(website, updated_at) AS website FROM applications
       WHERE workspace_id = {workspace:String} GROUP BY app_id
     ),
     placed AS (
       SELECT ev.*, ${applicationOf("types", "website")} AS part
       FROM events AS ev FINAL
       LEFT JOIN settings ON ev.app_id = settings.app_id
       WHERE workspace_id = {workspace:String}
     ),
     e AS (
       SELECT ev.*, multiIf(user_id != '', user_id, known_user != '', known_user, anonymous_id) AS person
       FROM placed AS ev
       LEFT JOIN identities ON ev.app_id = identities.app_id AND ev.anonymous_id = identities.anonymous_id
     )
     SELECT app_id AS id, part, grouping(part) AS whole,
            uniqExactIf(person, event_time > now() - INTERVAL 5 MINUTE) AS activeNow,
            uniqExactIf(person, event_time > now() - INTERVAL 7 DAY) AS users,
            countIf(event_time > now() - INTERVAL 7 DAY AND event_type != 'identify') AS events,
            toUnixTimestamp(max(received_at)) AS lastEventAt
     FROM e GROUP BY GROUPING SETS ((app_id), (app_id, part)) ORDER BY id, part`,
    { workspace },
  );
  const [rows, said] = await Promise.all([
    found,
    store.query<{ id: string; types: string[] }>("SELECT app_id AS id, types FROM applications FINAL WHERE workspace_id = {workspace:String}", { workspace }),
  ]);
  return configured.map(({ id, name, site, writeKey, origins }) => {
    const mine = rows.filter((r) => r.id === id);
    const { activeNow = 0, users = 0, events = 0, lastEventAt = null } = mine.find((r) => r.whole) ?? {};
    const types = said.find((s) => s.id === id)?.types ?? [];
    const parts = mine.filter((r) => !r.whole).map((r) => ({ id: r.part, activeNow: r.activeNow, lastEventAt: r.lastEventAt }));
    for (const type of types) {
      if (!parts.some((p) => p.id === type)) parts.push({ id: type, activeNow: 0, lastEventAt: null });
    }
    return { id, name, activeNow, users, events, lastEventAt, types, parts, site: site ?? null, writeKey, origins };
  });
}
