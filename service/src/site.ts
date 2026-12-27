import { CRAWLERS, type Purpose } from "./crawlers.ts";
import { isAllowed, NO_ROBOTS, parseRobots, type Robots } from "./robots.ts";

export const MAX_PAGES = 25;
const MAX_SITEMAPS = 10;
const MAX_REDIRECTS = 5;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** Google reads no more of robots.txt than this. */
const MAX_ROBOTS_BYTES = 500 * 1024;
const MAX_SITEMAP_BYTES = 10 * 1024 * 1024;
const FETCH_MS = 8_000;
const CHECK_MS = 45_000;
const USER_AGENT = "Mozilla/5.0 (compatible; LupaSiteCheck/1.0; +https://lupa.observer)";

export interface Finding {
  /** A problem keeps pages out of search, a warning can hurt, a note is worth knowing. */
  level: "problem" | "warning" | "note";
  title: string;
  detail: string;
  /** The first few pages it is about, and how many there are. */
  pages?: string[];
  count?: number;
}

export interface CrawlerAccess {
  name: string;
  purpose: Purpose;
  what: string;
  /** Pages it may read, of those checked. */
  allowed: number;
  home: boolean;
}

export interface PageReport {
  url: string;
  status: number;
  title: string;
  description: string;
  /** What is wrong with it, in a few words each. */
  issues: string[];
}

export interface SiteReport {
  /** Its address, after any redirect from the one in the settings. */
  site: string;
  checkedAt: number;
  /** False when the site did not answer, or turned the check away. Then only `findings` says something. */
  reached: boolean;
  robots: { url: string; status: number; text: string };
  sitemaps: { url: string; pages: number }[];
  /** Every page the sitemaps list on this site. */
  listed: string[];
  crawlers: CrawlerAccess[];
  pages: PageReport[];
  findings: Finding[];
  /** The file that lets Lupa announce pages through IndexNow. */
  indexNow: { file: string; key: string; ready: boolean };
}

interface Answer {
  status: number;
  /** Where the redirects ended. A 3xx status means the next one leaves the site. */
  url: string;
  redirected: boolean;
  headers: Headers;
  body: string;
  truncated: boolean;
}

/** Looks at a site the way a crawler does: robots.txt, sitemaps, and what each page says about itself. */
export async function checkSite(address: string, indexNowKey: string): Promise<SiteReport> {
  const deadline = AbortSignal.timeout(CHECK_MS);
  const get = (url: string, limit = MAX_PAGE_BYTES) => read(url, address, limit, deadline);
  const home = await get(`${address}/`);
  // With example.com leading to www.example.com, the second is the site.
  const site = home ? new URL(home.url).origin : address;
  const report: SiteReport = {
    site,
    checkedAt: Math.floor(Date.now() / 1000),
    reached: false,
    robots: { url: `${site}/robots.txt`, status: 0, text: "" },
    sitemaps: [],
    listed: [],
    crawlers: [],
    pages: [],
    findings: [],
    indexNow: { file: `${site}/${indexNowKey}.txt`, key: indexNowKey, ready: false },
  };
  const find = (level: Finding["level"], title: string, detail: string, pages?: string[]) => {
    if (pages?.length === 0) return;
    report.findings.push({ level, title, detail, ...(pages && { pages: pages.slice(0, 5), count: pages.length }) });
  };

  if (!home || home.status >= 300) {
    const refused = home && [401, 403, 429].includes(home.status);
    find("problem", refused ? "The site turned Lupa's check away" : "The site does not answer",
      refused
        ? `It answered ${home.status}. A firewall or bot protection may do that to search engines too: check there that known crawlers get in.`
        : !home ? "There was no answer in time."
          : home.status < 400 ? "Its address leads to another site. If that is the one you mean, use its address in the settings."
            : `The home page answered ${home.status}.`);
    return report;
  }
  report.reached = true;

  const robots = readRobots(await get(report.robots.url, MAX_ROBOTS_BYTES), report, find);

  const guessed = robots.sitemaps.length === 0;
  const { sitemaps, listed, broken, foreign } = await readSitemaps(guessed ? [`${site}/sitemap.xml`] : robots.sitemaps, site, get);
  report.sitemaps = sitemaps;
  report.listed = listed;
  if (sitemaps.length === 0) {
    if (guessed) find("warning", "There is no sitemap", "Without one, search engines only find pages that others link to. Add /sitemap.xml and name it in robots.txt.");
  } else if (guessed) {
    find("note", "robots.txt does not name the sitemap", `Add the line "Sitemap: ${sitemaps[0]!.url}" so that every search engine finds it.`);
  }
  if (!guessed || sitemaps.length > 0) find("problem", "A sitemap cannot be read", "It is missing, on another site, or not a sitemap in XML.", broken);
  find("warning", "The sitemap lists pages of another site", "Search engines ignore them. Check the address the sitemap is made with.", foreign);

  const homePage = parsePage(home.body);
  // Without a sitemap, the links on the home page stand in for it.
  const others = listed.length > 0 ? listed : homePage.links.map((href) => resolve(href, home.url)).filter((u) => u !== undefined && sameSite(u, site));
  const urls = [...new Set([`${site}/`, ...(others as string[])])].slice(0, MAX_PAGES);
  const answers = await inParallel(urls, (url) => (url === `${site}/` ? Promise.resolve(home) : get(url)));
  checkPages(urls, answers, new Set(listed), robots, report, find);

  report.crawlers = CRAWLERS.map(({ name, follows, purpose, what }) => {
    const may = (url: string) => isAllowed(robots, follows ? [name, follows] : [name], pathOf(url));
    return { name, purpose, what, home: may(`${site}/`), allowed: urls.filter(may).length };
  });
  for (const [purpose, level, who, effect] of [
    ["search", "problem", "search engines", "Their results will not show the site properly."],
    ["assistant", "warning", "AI assistants", "Their answers will not link to the site. That is fine if you meant it."],
  ] as const) {
    const shut = report.crawlers.filter((c) => c.purpose === purpose && !c.home).map((c) => c.name);
    if (shut.length > 0) find(level, `robots.txt keeps out ${who}`, `${shut.join(", ")} may not read the home page. ${effect}`);
  }
  const googlebot = (url: string) => isAllowed(robots, ["Googlebot"], pathOf(url));
  find("problem", "The sitemap lists pages that robots.txt blocks", "Google may not read them. Take them out of the sitemap, or allow them.", listed.filter((u) => !googlebot(u)));
  const assets = homePage.assets.map((href) => resolve(href, home.url)).filter((u) => u !== undefined && sameSite(u, site)) as string[];
  find("warning", "robots.txt blocks styles or scripts", "Google draws a page to understand it, and needs these files.", googlebot(`${site}/`) ? assets.filter((u) => !googlebot(u)) : []);

  await checkAddresses(site, homePage.canonical, get, deadline, find);
  const keyFile = await get(report.indexNow.file, 1024);
  report.indexNow.ready = keyFile?.status === 200 && keyFile.body.trim() === indexNowKey;

  const order = { problem: 0, warning: 1, note: 2 };
  report.findings.sort((a, b) => order[a.level] - order[b.level]);
  return report;
}

type Get = (url: string, limit?: number) => Promise<Answer | undefined>;
type Find = (level: Finding["level"], title: string, detail: string, pages?: string[]) => void;

function readRobots(file: Answer | undefined, report: SiteReport, find: Find): Robots {
  report.robots.status = file?.status ?? 0;
  if (!file || file.status >= 500 || file.status === 429) {
    find("problem", "robots.txt cannot be read", `${file ? `It answered ${file.status}` : "It did not answer"}. Google stops reading a site while that lasts.`);
    return NO_ROBOTS;
  }
  if (file.status >= 300 && file.status < 400) {
    find("warning", "robots.txt leads to another site", "Lupa does not follow it there, so the rules below may be wrong.");
    return NO_ROBOTS;
  }
  if (file.status >= 400) {
    find("note", "There is no robots.txt", "So every crawler may read every page. Add one to name the sitemap, or to keep some crawlers out.");
    return NO_ROBOTS;
  }
  if (/^\s*<(!doctype|html)/i.test(file.body)) {
    find("warning", "robots.txt is a web page", "The site answers with a page instead of a text file, so crawlers find no rules in it.");
    return NO_ROBOTS;
  }
  report.robots.text = file.body.slice(0, 20_000);
  if (file.truncated) find("problem", "robots.txt is too long", "Google ignores everything after the first 500 KB.");
  const robots = parseRobots(file.body);
  if (robots.unknown.length > 0) {
    find("warning", "robots.txt has lines crawlers do not understand", `They skip them, for example "${robots.unknown[0]!.slice(0, 80)}".`);
  }
  return robots;
}

async function readSitemaps(start: string[], site: string, get: Get) {
  const sitemaps: SiteReport["sitemaps"] = [];
  const listed = new Set<string>();
  const broken: string[] = [];
  const foreign: string[] = [];
  const seen = new Set<string>();
  let queue = start;
  while (queue.length > 0 && seen.size < MAX_SITEMAPS) {
    const batch = [...new Set(queue)].filter((url) => !seen.has(url)).slice(0, MAX_SITEMAPS - seen.size);
    queue = [];
    batch.forEach((url) => seen.add(url));
    const answers = await inParallel(batch, (url) => get(url, MAX_SITEMAP_BYTES));
    batch.forEach((url, i) => {
      const file = answers[i];
      const kind = file?.status === 200 ? /<(?:\w+:)?(urlset|sitemapindex)[\s>]/.exec(file.body)?.[1] : undefined;
      if (!file || !kind) {
        broken.push(url);
        return;
      }
      const places = [...file.body.matchAll(/<(?:\w+:)?loc>([^<]*)</g)].map((m) => decode(m[1]!).trim());
      if (kind === "sitemapindex") {
        queue.push(...places);
        return;
      }
      sitemaps.push({ url, pages: places.length });
      for (const place of places) {
        const page = resolve(place, url);
        if (page && sameSite(page, site)) listed.add(page);
        else foreign.push(place);
      }
    });
  }
  return { sitemaps, listed: [...listed], broken, foreign };
}

function checkPages(urls: string[], answers: (Answer | undefined)[], listed: Set<string>, robots: Robots, report: SiteReport, find: Find): void {
  const groups = new Map<string, string[]>();
  const titles = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, url: string) => map.set(key, [...(map.get(key) ?? []), url]);

  urls.forEach((url, i) => {
    const answer = answers[i];
    const issues: string[] = [];
    const issue = (name: string) => {
      issues.push(name);
      add(groups, name, url);
    };
    const row: PageReport = { url, status: answer?.status ?? 0, title: "", description: "", issues };
    report.pages.push(row);
    // Said once for the whole sitemap in the findings.
    if (!isAllowed(robots, ["Googlebot"], pathOf(url))) issues.push("Blocked by robots.txt");
    if (!answer || answer.status >= 400) {
      issue("Does not open");
      return;
    }
    // A page that moved is judged at its new address, if that is in the list too. The home page always is.
    const moved = answer.status >= 300 || (answer.redirected && resolve(answer.url) !== url);
    if (moved && (answer.status >= 300 || url !== `${report.site}/`)) {
      if (listed.has(url)) issue("Redirects");
      return;
    }
    if (!/html/i.test(answer.headers.get("content-type") ?? "html")) return;

    const page = parsePage(answer.body);
    row.title = page.title;
    row.description = page.description;
    const rules = `${page.robots},${headerRules(answer.headers.get("x-robots-tag") ?? "")}`.toLowerCase();
    if (/(^|[\s,])(googlebot:\s*)?(noindex|none)\s*(,|$)/.test(rules)) {
      if (listed.has(url) || url === `${report.site}/`) issue("Hidden from search");
      return;
    }
    if (/\bnosnippet\b|max-snippet:\s*0\b/.test(rules)) issue("No text in results");
    if (page.title) add(titles, page.title, url);
    else issue("No title");
    if (!page.description) issue("No description");
    const canonical = page.canonical && resolve(page.canonical, answer.url);
    if (!canonical) issue("No main address");
    else if (canonical !== resolve(answer.url)) issue("Points to another address");
    if (!page.viewport) issue("Not made for phones");
    if (!page.language) issue("No language");
    if (!page.shareImage) issue("No sharing picture");
  });
  for (const [, same] of titles) {
    if (same.length < 2) continue;
    for (const url of same) {
      add(groups, "Same title", url);
      report.pages.find((p) => p.url === url)!.issues.push("Same title");
    }
  }

  const on = (name: string) => groups.get(name) ?? [];
  find("problem", "Pages do not open", "They answer with an error or not at all.", on("Does not open"));
  find("problem", "Pages are hidden from search", "They say noindex, in a robots meta tag or an X-Robots-Tag header. Remove it, or take them out of the sitemap.", on("Hidden from search"));
  find("problem", "Pages have no title", "The title is the headline of a search result.", on("No title"));
  find("warning", "The sitemap lists pages that redirect", "List the final address instead.", on("Redirects"));
  find("warning", "Pages share the same title", "Give each its own, so that people can tell the results apart.", on("Same title"));
  find("warning", "Pages have no description", "Search engines then pick some text from the page to show under the title.", on("No description"));
  find("warning", "Pages forbid showing their text", "They say nosnippet, which also keeps them out of Google's AI answers.", on("No text in results"));
  find("warning", "Pages say their main address is another one", "Google then usually shows the other address (rel=canonical). Check that it is meant.", on("Points to another address"));
  find("warning", "Pages are not made for phones", "They have no viewport tag, and Google judges a site by its phone version.", on("Not made for phones"));
  find("note", "Pages do not say their main address", "Add rel=canonical, so that copies with other addresses count as one page.", on("No main address"));
  find("note", "Pages do not say their language", "Add lang to the html tag, for browsers and screen readers.", on("No language"));
  find("note", "Pages have no sharing picture", "Links to them look plain in messages and social networks. Add og:image.", on("No sharing picture"));
}

/** The site under its other addresses, and an address that does not exist. */
async function checkAddresses(site: string, canonical: string, get: Get, deadline: AbortSignal, find: Find): Promise<void> {
  const url = new URL(site);
  const other = new URL(site);
  other.hostname = url.hostname.startsWith("www.") ? url.hostname.slice(4) : `www.${url.hostname}`;
  // Numbers, and names without a dot, have no www address.
  const hasOther = /\.[a-z][a-z0-9-]*$/i.test(url.hostname);
  const [missing, plain, alias] = await Promise.all([
    get(`${site}/lupa-check-this-page-does-not-exist`),
    url.protocol === "https:" ? firstHop(`http://${url.host}/`, deadline) : undefined,
    hasOther ? get(`${other.origin}/`) : undefined,
  ]);
  if (missing?.status === 200) {
    find("warning", "Missing pages look like real ones", "An address that does not exist answers 200 instead of 404, so search engines may list empty pages.");
  }
  if (plain && plain.status < 400 && !plain.location.startsWith("https://")) {
    find("warning", "The http address does not lead to https", "Redirect it, so that visitors and search engines use the secure one.");
  }
  if (alias?.status === 200 && new URL(alias.url).hostname === other.hostname && !canonical.startsWith(site)) {
    find("warning", `${other.hostname} shows the site too`, `Search engines see two copies. Redirect it to ${url.hostname}.`);
  }
}

async function firstHop(url: string, deadline: AbortSignal): Promise<{ status: number; location: string } | undefined> {
  try {
    const response = await fetch(url, { redirect: "manual", headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.any([deadline, AbortSignal.timeout(FETCH_MS)]) });
    await response.body?.cancel();
    return { status: response.status, location: response.headers.get("location") ?? "" };
  } catch {
    return undefined;
  }
}

/**
 * Fetches an address of the site, and follows redirects only within it: a sitemap or a redirect
 * must not make Lupa fetch something from the network it runs in.
 */
async function read(start: string, site: string, limit: number, deadline: AbortSignal): Promise<Answer | undefined> {
  let url = start;
  try {
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      if (!sameSite(url, site)) return undefined;
      const response = await fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xml,text/plain;q=0.9,*/*;q=0.8" },
        signal: AbortSignal.any([deadline, AbortSignal.timeout(FETCH_MS)]),
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const next = new URL(location, url).href;
        if (!sameSite(next, site)) return { status: response.status, url, redirected: true, headers: response.headers, body: "", truncated: false };
        url = next;
        continue;
      }
      return { status: response.status, url, redirected: hops > 0, headers: response.headers, ...(await readText(response, limit)) };
    }
  } catch {
    // No answer, or no address: the caller says what that means for this file.
  }
  return undefined;
}

async function readText(response: Response, limit: number): Promise<{ body: string; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > limit) break;
  }
  return { body: Buffer.concat(chunks).subarray(0, limit).toString("utf8"), truncated: size > limit };
}

/** The same host, with or without www, on the site's port or the standard ones. */
export function sameSite(address: string, site: string): boolean {
  if (!URL.canParse(address)) return false;
  const a = new URL(address);
  const b = new URL(site);
  const bare = (host: string) => host.replace(/^www\./, "");
  return /^https?:$/.test(a.protocol) && bare(a.hostname) === bare(b.hostname) && (a.port === b.port || a.port === "");
}

function resolve(href: string, base?: string): string | undefined {
  if (!URL.canParse(href, base)) return undefined;
  const url = new URL(href, base);
  url.hash = "";
  return url.href;
}

function pathOf(address: string): string {
  const { pathname, search } = new URL(address);
  return pathname + search;
}

async function inParallel<T, R>(items: T[], work: (item: T) => Promise<R>, width = 5): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  }));
  return results;
}

/** X-Robots-Tag without the rules meant for crawlers other than Google. */
function headerRules(header: string): string {
  let agent = "";
  return header.split(",").filter((part) => {
    const named = /^\s*([\w-]+)\s*:/.exec(part)?.[1]?.toLowerCase();
    if (named && !/^(max-|unavailable_after)/.test(named)) agent = named;
    return agent === "" || agent === "googlebot";
  }).join(",");
}

export interface PageFacts {
  title: string;
  description: string;
  /** The rules in robots and googlebot meta tags. */
  robots: string;
  canonical: string;
  language: string;
  viewport: boolean;
  shareImage: boolean;
  links: string[];
  /** Styles and scripts. */
  assets: string[];
}

/** Reads what a page says about itself in its HTML, before any script runs. */
export function parsePage(html: string): PageFacts {
  const facts: PageFacts = { title: "", description: "", robots: "", canonical: "", language: "", viewport: false, shareImage: false, links: [], assets: [] };
  const text = html.replace(/<!--[\s\S]*?-->/g, "").replace(/(<(script|style|svg|template)\b[^>]*>)[\s\S]*?<\/\2\s*>/gi, "$1");
  facts.title = decode(/<title\b[^>]*>([^<]*)/i.exec(text)?.[1] ?? "").replace(/\s+/g, " ").trim();
  for (const [, name, inside] of text.matchAll(/<(html|meta|link|script|a)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi)) {
    const at: Record<string, string> = {};
    for (const [, key, a, b, c] of inside!.matchAll(/([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) {
      at[key!.toLowerCase()] ??= decode(a ?? b ?? c ?? "").trim();
    }
    switch (name!.toLowerCase()) {
      case "html":
        facts.language ||= at.lang ?? "";
        break;
      case "meta": {
        const what = (at.name ?? at.property ?? "").toLowerCase();
        const content = at.content ?? "";
        if (what === "description") facts.description ||= content;
        else if (what === "robots" || what === "googlebot") facts.robots += `,${content}`;
        else if (what === "viewport") facts.viewport = true;
        else if (what === "og:image" && content) facts.shareImage = true;
        break;
      }
      case "link": {
        const rel = (at.rel ?? "").toLowerCase().split(/\s+/);
        if (rel.includes("canonical")) facts.canonical ||= at.href ?? "";
        if (rel.includes("stylesheet") && at.href) facts.assets.push(at.href);
        break;
      }
      case "script":
        if (at.src) facts.assets.push(at.src);
        break;
      case "a":
        if (at.href) facts.links.push(at.href);
    }
  }
  return facts;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", middot: "·" };

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? all;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}
