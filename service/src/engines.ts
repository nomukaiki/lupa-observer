// What Google Search Console and Bing Webmaster Tools know about a site.
import type { SearchConfig } from "./config.ts";

export const SEARCH_RANGES = { "7d": 7, "30d": 30, "90d": 90 } as const;
export type SearchRange = keyof typeof SEARCH_RANGES;

const TOP = 10;
const REQUEST_MS = 15_000;

export interface SearchTotals {
  clicks: number;
  impressions: number;
}

export interface SearchRow extends SearchTotals {
  name: string;
  /** Average place in the results, 1 being the top. */
  position: number;
}

export interface SearchNumbers {
  state: "ok";
  /** The site's name in that engine's console. */
  property: string;
  current: SearchTotals & { position: number | null };
  previous: SearchTotals & { position: number | null };
  series: (SearchTotals & { t: string })[];
  queries: SearchRow[];
  pages: SearchRow[];
}

/** `off`: not set up in Lupa. `no_access`: set up, but the site is not in that account. */
export type EngineAnswer = SearchNumbers | { state: "off" } | { state: "no_access"; account?: string } | { state: "failed"; message: string };

export interface IndexStatus {
  url: string;
  indexed: boolean;
  /** Google's words, such as "Crawled - currently not indexed". */
  coverage: string;
  /** Unix seconds. */
  crawledAt: number | null;
}

class EngineError extends Error {}

/** Two periods of `days` full days, one after the other. The engines count days in Pacific time. */
export function searchDays(days: number, now = new Date()): string[] {
  const today = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now));
  return Array.from({ length: days * 2 }, (_, i) => new Date(today - (days * 2 - i) * 86_400_000).toISOString().slice(0, 10));
}

const bareHost = (address: string) => (URL.canParse(address) ? new URL(address).hostname.replace(/^www\./, "") : "");

// --- Google -----------------------------------------------------------------
// https://developers.google.com/webmaster-tools/v1/api_reference_index

type Google = NonNullable<SearchConfig["google"]>;

/** The service account Lupa runs as: whoever owns a site adds this address to it in Search Console, so there is no key to keep. */
async function metadata(google: Google, path: string): Promise<Response> {
  const response = await fetch(`${google.metadataUrl}/${path}`, { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new EngineError(`No Google service account here (${response.status})`);
  return response;
}

async function callGoogle<T>(google: Google, method: string, url: string, body?: object): Promise<T> {
  const scope = encodeURIComponent("https://www.googleapis.com/auth/webmasters");
  const { access_token: token } = (await (await metadata(google, `token?scopes=${scope}`)).json()) as { access_token: string };
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    let reason = text.slice(0, 200);
    try {
      reason = (JSON.parse(text) as { error: { message: string } }).error.message;
    } catch {
      // Not the usual error document.
    }
    throw new EngineError(`Google answered ${response.status}: ${reason}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

async function googleProperty(google: Google, site: string): Promise<string | undefined> {
  const { siteEntry = [] } = await callGoogle<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(google, "GET", `${google.api}/webmasters/v3/sites`);
  const mine = siteEntry.filter((s) => s.permissionLevel !== "siteUnverifiedUser").map((s) => s.siteUrl);
  const host = bareHost(site);
  // A domain property has every address of the site; the others only those that start like them.
  return mine.find((p) => p === `sc-domain:${host}`) ?? mine.find((p) => p === `${site}/`) ?? mine.find((p) => bareHost(p) === host && new URL(p).pathname === "/");
}

interface GoogleRow extends SearchTotals {
  keys: string[];
  position: number;
}

export async function googleNumbers(google: Google, site: string, range: SearchRange): Promise<EngineAnswer> {
  const property = await googleProperty(google, site);
  if (!property) return { state: "no_access", account: (await (await metadata(google, "email")).text()).trim() };
  const days = searchDays(SEARCH_RANGES[range]);
  const middle = days.length / 2;
  const ask = async (dimension: string, startDate: string, rowLimit: number) => {
    const { rows = [] } = await callGoogle<{ rows?: GoogleRow[] }>(
      google, "POST", `${google.api}/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`,
      { startDate, endDate: days.at(-1), dimensions: [dimension], rowLimit, dataState: "all" },
    );
    return rows.map((r) => ({ name: r.keys[0]!, clicks: r.clicks, impressions: r.impressions, position: r.position }));
  };
  const [daily, queries, pages] = await Promise.all([ask("date", days[0]!, days.length), ask("query", days[middle]!, TOP), ask("page", days[middle]!, TOP)]);
  return {
    state: "ok",
    property,
    current: sum(daily.filter((d) => d.name >= days[middle]!)),
    previous: sum(daily.filter((d) => d.name < days[middle]!)),
    series: fill(days.slice(middle), daily),
    queries,
    pages,
  };
}

export async function googleSitemap(google: Google, site: string, sitemap: string): Promise<void> {
  const property = await googleProperty(google, site);
  if (!property) throw new EngineError("The site is not in Lupa's Search Console account");
  await callGoogle(google, "PUT", `${google.api}/webmasters/v3/sites/${encodeURIComponent(property)}/sitemaps/${encodeURIComponent(sitemap)}`);
}

/** Whether each page is in Google's index. Google allows 2,000 of these a day for a site. */
export async function googleIndex(google: Google, site: string, urls: string[]): Promise<IndexStatus[]> {
  const siteUrl = await googleProperty(google, site);
  if (!siteUrl) return [];
  const one = async (inspectionUrl: string): Promise<IndexStatus> => {
    const { inspectionResult } = await callGoogle<{ inspectionResult: { indexStatusResult?: { verdict?: string; coverageState?: string; lastCrawlTime?: string } } }>(
      google, "POST", `${google.inspectApi}/v1/urlInspection/index:inspect`, { inspectionUrl, siteUrl },
    );
    const { verdict, coverageState = "Unknown", lastCrawlTime } = inspectionResult.indexStatusResult ?? {};
    return { url: inspectionUrl, indexed: verdict === "PASS", coverage: coverageState, crawledAt: lastCrawlTime ? Math.floor(Date.parse(lastCrawlTime) / 1000) : null };
  };
  return Promise.all(urls.map(one));
}

// --- Bing -------------------------------------------------------------------
// https://learn.microsoft.com/en-us/bingwebmaster/

type Bing = NonNullable<SearchConfig["bing"]>;

async function callBing<T>(bing: Bing, method: string, params: Record<string, string> = {}, body?: object): Promise<T> {
  const query = new URLSearchParams({ ...params, apikey: bing.apiKey });
  let response: Response;
  try {
    response = await fetch(`${bing.api}/${method}?${query}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_MS),
    });
  } catch (error) {
    // The address holds the key, so only the kind of failure may be told.
    throw new EngineError(`Bing did not answer (${(error as Error).name})`);
  }
  const answer = (await response.json().catch(() => ({}))) as { d?: T; Message?: string };
  if (!response.ok) throw new EngineError(`Bing answered ${response.status}: ${answer.Message ?? "no reason given"}`);
  return answer.d as T;
}

async function bingSite(bing: Bing, site: string): Promise<string | undefined> {
  const sites = (await callBing<{ Url: string; IsVerified: boolean }[] | null>(bing, "GetUserSites")) ?? [];
  return sites.find((s) => s.IsVerified && bareHost(s.Url) === bareHost(site))?.Url;
}

interface BingRow {
  Date: string;
  Clicks: number;
  Impressions: number;
  Query?: string;
  AvgImpressionPosition?: number;
}

/** The day in "/Date(1316156400000-0700)/", in the time zone it names. */
export function bingDay(date: string): string {
  const [, ms, sign, hours, minutes] = /\((-?\d+)(?:([+-])(\d\d)(\d\d))?\)/.exec(date) ?? [];
  const offset = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * 60_000 * (sign === "-" ? -1 : 1);
  return new Date(Number(ms ?? 0) + offset).toISOString().slice(0, 10);
}

export async function bingNumbers(bing: Bing, site: string, range: SearchRange): Promise<EngineAnswer> {
  const siteUrl = await bingSite(bing, site);
  if (!siteUrl) return { state: "no_access" };
  const days = searchDays(SEARCH_RANGES[range]);
  const middle = days.length / 2;
  const [traffic, queries, pages] = await Promise.all(["GetRankAndTrafficStats", "GetQueryStats", "GetPageStats"].map(
    async (method) => ((await callBing<BingRow[] | null>(bing, method, { siteUrl })) ?? [])
      .map((r) => ({ day: bingDay(r.Date), name: r.Query ?? "", clicks: r.Clicks, impressions: r.Impressions, position: r.AvgImpressionPosition ?? 0 })),
  ));
  // Bing gives searches and pages by the week, so a period holds the weeks that are dated inside it.
  const top = (rows: typeof traffic & object) => {
    const byName = Map.groupBy(rows.filter((r) => r.day >= days[middle]!), (r) => r.name);
    return [...byName].map(([name, same]) => {
      const { clicks, impressions, position } = sum(same);
      return { name, clicks, impressions, position: position ?? 0 };
    }).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, TOP);
  };
  const daily = traffic!.map((r) => ({ ...r, name: r.day }));
  return {
    state: "ok",
    property: siteUrl,
    current: { ...sum(daily.filter((d) => d.day >= days[middle]!)), position: null },
    previous: { ...sum(daily.filter((d) => d.day >= days[0]! && d.day < days[middle]!)), position: null },
    series: fill(days.slice(middle), daily),
    queries: top(queries!),
    pages: top(pages!),
  };
}

export async function bingSitemap(bing: Bing, site: string, feedUrl: string): Promise<void> {
  const siteUrl = await bingSite(bing, site);
  if (!siteUrl) throw new EngineError("The site is not in Lupa's Bing Webmaster account");
  await callBing(bing, "SubmitFeed", {}, { siteUrl, feedUrl });
}

// --- IndexNow ---------------------------------------------------------------
// Bing, Yandex, Seznam, Naver and others share what one of them is told. Google takes no part.
// https://www.indexnow.org/documentation

export async function indexNow(url: string, site: string, key: string, urlList: string[]): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: new URL(site).host, key, urlList: urlList.slice(0, 10_000) }),
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (response.ok) return;
  const reasons: Record<number, string> = { 403: "the key file is not on the site", 422: "the pages are not on this site", 429: "too many requests; try again later" };
  throw new EngineError(`IndexNow answered ${response.status}: ${reasons[response.status] ?? "it did not take the pages"}`);
}

// --- Both -------------------------------------------------------------------

function sum(rows: (SearchTotals & { position: number })[]): SearchTotals & { position: number | null } {
  const clicks = rows.reduce((n, r) => n + r.clicks, 0);
  const impressions = rows.reduce((n, r) => n + r.impressions, 0);
  const position = impressions > 0 ? rows.reduce((n, r) => n + r.position * r.impressions, 0) / impressions : null;
  return { clicks, impressions, position };
}

/** Days without a search are missing from the answers; the charts need them. */
function fill(days: string[], rows: (SearchTotals & { name: string })[]): SearchNumbers["series"] {
  const byDay = new Map(rows.map((r) => [r.name, r]));
  return days.map((t) => ({ t, clicks: byDay.get(t)?.clicks ?? 0, impressions: byDay.get(t)?.impressions ?? 0 }));
}

/** A reason that may be shown; anything unexpected only goes to the log. */
export function explain(error: unknown): string {
  if (error instanceof EngineError) return error.message;
  console.error("A search engine call failed:", error);
  return "It did not answer";
}
