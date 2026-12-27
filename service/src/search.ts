import { createHash } from "node:crypto";
import type { AppConfig, SearchConfig } from "./config.ts";
import {
  bingNumbers, bingSitemap, type EngineAnswer, explain, googleIndex, googleNumbers, googleSitemap, indexNow, type IndexStatus, type SearchRange,
} from "./engines.ts";
import { checkSite, type SiteReport } from "./site.ts";

const KEEP_MS = 10 * 60_000;

/** An app with a website. */
export type Site = AppConfig & { site: string };

export interface Sent {
  to: string;
  /** Missing when it worked. */
  error?: string;
}

/**
 * A site's place in search engines. Nothing is stored: the engines keep 16 months themselves.
 * Answers are only held for some minutes, to stay far from their limits.
 */
export class Search {
  private readonly config: SearchConfig;
  private readonly kept = new Map<string, { until: number; value: Promise<unknown> }>();

  constructor(config: SearchConfig) {
    this.config = config;
  }

  async numbers({ site }: Site, range: SearchRange): Promise<{ google: EngineAnswer; bing: EngineAnswer }> {
    const { google, bing } = this.config;
    const ask = async (name: string, work: (() => Promise<EngineAnswer>) | undefined): Promise<EngineAnswer> => {
      if (!work) return { state: "off" };
      try {
        return await this.keep(`${name} ${site} ${range}`, work);
      } catch (error) {
        return { state: "failed", message: explain(error) };
      }
    };
    const [g, b] = await Promise.all([
      ask("google", google && (() => googleNumbers(google, site, range))),
      ask("bing", bing && (() => bingNumbers(bing, site, range))),
    ]);
    return { google: g, bing: b };
  }

  check(app: Site, fresh = false): Promise<SiteReport> {
    if (fresh) this.kept.delete(`check ${app.site}`);
    return this.keep(`check ${app.site}`, () => checkSite(app.site, indexNowKey(app)));
  }

  /** Whether the checked pages are in Google; nothing without access to the site there. */
  async index(app: Site): Promise<IndexStatus[]> {
    const { google } = this.config;
    if (!google) return [];
    const { pages } = await this.check(app);
    try {
      return await this.keep(`index ${app.site}`, () => googleIndex(google, app.site, pages.map((p) => p.url)));
    } catch (error) {
      explain(error);
      return [];
    }
  }

  /** Hands the sitemaps to the engines that take them. */
  async sendSitemaps(app: Site): Promise<Sent[]> {
    const { google, bing } = this.config;
    const { sitemaps } = await this.check(app);
    const send = (to: string, work: (url: string) => Promise<void>) => attempt(to, async () => {
      for (const { url } of sitemaps) await work(url);
    });
    return Promise.all([
      ...(google ? [send("Google", (url) => googleSitemap(google, app.site, url))] : []),
      ...(bing ? [send("Bing", (url) => bingSitemap(bing, app.site, url))] : []),
    ]);
  }

  /** Tells the IndexNow engines that the listed pages changed. */
  async announce(app: Site): Promise<Sent[]> {
    const { listed, site } = await this.check(app);
    const { host } = new URL(site);
    // The key file on one host does not speak for its www twin.
    const pages = listed.filter((url) => new URL(url).host === host);
    return [await attempt("IndexNow", () => indexNow(this.config.indexNowUrl, site, indexNowKey(app), pages))];
  }

  private keep<T>(key: string, work: () => Promise<T>): Promise<T> {
    const known = this.kept.get(key);
    if (known && known.until > Date.now()) return known.value as Promise<T>;
    const value = work();
    this.kept.set(key, { until: Date.now() + KEEP_MS, value });
    value.catch(() => this.kept.get(key)?.value === value && this.kept.delete(key));
    return value;
  }
}

async function attempt(to: string, work: () => Promise<void>): Promise<Sent> {
  try {
    await work();
    return { to };
  } catch (error) {
    return { to, error: explain(error) };
  }
}

/** Public, as it stands in a file on the site. Made from the write key, so it is one setting less. */
function indexNowKey(app: Site): string {
  return createHash("sha256").update(`indexnow ${app.writeKey}`).digest("hex").slice(0, 32);
}
