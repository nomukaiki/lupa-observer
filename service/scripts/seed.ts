// Fills a local Lupa with invented visits to look at, through the real collector:
//   npm run seed -w service
import { parseApps } from "../src/config.ts";

const base = process.env.LUPA_URL ?? "http://localhost:8080";
const apps = parseApps(process.env.LUPA_APPS ?? "[]");
const DAYS = 28;

const pick = <T>(items: T[]): T => items[Math.floor(Math.random() ** 1.7 * items.length)]!;
const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

const WEB = {
  pages: ["/", "/projects", "/about", "/blog/hello", "/contact"],
  events: ["contact_clicked", "project_opened", "cv_downloaded"],
  agents: [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0",
  ],
};
const IOS = {
  pages: ["Trips", "Departures", "Add trip", "Settings"],
  events: ["app_open", "trip_opened", "trip_added", "live_refresh"],
};

/** Where people tap on each screen: [x, y, how often], as parts of the width and height. */
const SPOTS = [[0.5, 0.375, 6], [0.5, 0.165, 3], [0.5, 0.23, 2], [0.1, 0.06, 1]] as const;

for (const app of apps) {
  const web = !app.id.includes("ios");
  // On the web one in four is not recognised, and is another visitor at each visit.
  const visitors = times(60, (i) => ({ id: crypto.randomUUID(), kept: !web || i % 4 !== 0 }));
  for (let day = DAYS; day >= 0; day--) {
    const visits = 8 + Math.round(Math.random() * 10 + (DAYS - day) / 2);
    await Promise.all(times(visits, () => visit(web, app.writeKey, pick(visitors), day)));
  }
  console.log(`Seeded ${app.name}`);
}

async function visit(web: boolean, writeKey: string, visitor: { id: string; kept: boolean }, day: number): Promise<void> {
  const session = crypto.randomUUID();
  const start = Date.now() - day * 86_400_000 - Math.random() * (day === 0 ? 20 * 60_000 : 12 * 3_600_000);
  const event = <T extends object>(i: number, fields: T) => ({
    id: crypto.randomUUID(),
    timestamp: new Date(Math.min(Date.now(), start + i * 20_000)).toISOString(),
    anonymous_id: visitor.kept ? visitor.id : session,
    identity: visitor.kept ? "kept" : "page",
    session_id: session,
    ...fields,
  });
  const { pages, events } = web ? WEB : IOS;
  const steps = 1 + Math.floor(Math.random() * 4);
  const sent = times(steps, (i) => [
    event(i * 2, { type: web ? "page" : "screen", name: web ? "page_view" : "screen_view", page: pick(pages), referrer: web && i === 0 ? pick(["", "google.com", "github.com", "linkedin.com"]) : "" }),
    ...(Math.random() < 0.6 ? [event(i * 2 + 1, { type: "track", name: pick(events) })] : []),
    ...times(3, () => tap(event(i * 2 + 1, { page: pick(pages) }))),
  ]).flat();
  const response = await fetch(`${base}/v1/events`, {
    method: "POST",
    headers: { "User-Agent": web ? pick(WEB.agents) : "Demo/1 CFNetwork", "CF-IPCountry": pick(["GB", "PT", "US", "DE", "FR"]) },
    body: JSON.stringify({
      write_key: writeKey,
      sent_at: new Date().toISOString(),
      context: web ? { platform: "web" } : { platform: pick(["ios", "watchos", "macos"]), os: "iOS", device: pick(["iPhone17,1", "iPhone16,2", "iPhone15,4"]), app_version: pick(["1.1", "1.0"]) },
      events: sent,
    }),
  });
  if (!response.ok) throw new Error(`The collector answered ${response.status}: ${await response.text()}`);
}

function tap({ id, timestamp, page }: { id: string; timestamp: string; page: string }): object {
  let left = Math.random() * SPOTS.reduce((sum, [, , weight]) => sum + weight, 0);
  const [x, y] = SPOTS.find(([, , weight]) => (left -= weight) < 0)!;
  const near = (at: number, spread: number) => Math.min(1, Math.max(0, at + (Math.random() + Math.random() - 1) * spread));
  return { id, timestamp, page, type: "tap", x: near(x, 0.15), y: near(y, 0.02) };
}
