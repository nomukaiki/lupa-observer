# Architecture

```
website ──lupa.js──┐
                   ├─HTTPS─▶ collector ──▶ ClickHouse ──▶ query API ──▶ dashboard
iOS app ──Swift────┘         (service/)     events        (service/)     (service/public)
```

One service does all of it, and one ClickHouse table holds the events. The service keeps nothing in memory between requests except failed sign-in attempts, so it can scale to zero and to several instances.

## Decisions

| Decision | Why |
|----------|-----|
| Own SDKs and collector, no GA4 or Firebase | Events arrive in seconds and stay ours |
| ClickHouse serves everything; BigQuery only for archives and heavy one-off queries | Fast dashboards at a flat cost |
| ClickHouse on one small VM, not ClickHouse Cloud | Live events would keep a paid-by-the-hour service awake all day. One machine means a minute away at a restart, which the SDKs bridge |
| TypeScript on plain Node 22, no runtime dependencies | Same language as the web SDK; nothing to compile, patch or audit |
| No Postgres yet: apps are a setting | A handful of our own apps does not need sign-up or an admin screen |
| No queue in front of ClickHouse | A request is acknowledged only once ClickHouse has written it; until then the SDKs keep the events and send again |
| Search numbers are asked of Google and Bing when someone looks, and not stored | Google keeps 16 months itself. Storing them needs a schedule and a table, for nothing the dashboard shows |
| Search Console sees Lupa as its own service account | No key and no sign-in to renew. A site's owner adds or removes that address in Search Console |
| Google sign-in with a list of addresses in the settings; a shared password only where Google is not set up | No accounts or passwords to keep. The list is checked on every request, so taking someone off it signs them out |

## An event's way in

`POST /v1/events`, up to 100 events and 512 KB:

```json
{
  "write_key": "lw_…",
  "sent_at": "2026-12-23T21:00:05Z",
  "context": { "platform": "ios", "app_version": "1.4", "os": "iOS", "os_version": "18.2", "device": "iPhone17,1", "locale": "en-GB", "sdk_name": "lupa-swift", "sdk_version": "0.1.0" },
  "events": [
    {
      "id": "b3f1…", "type": "track", "name": "trip_added", "timestamp": "2026-12-23T21:00:00Z",
      "anonymous_id": "9c2e…", "user_id": "optional", "session_id": "77aa…",
      "page": "Trips", "properties": { "from": "LST" }
    }
  ]
}
```

`type` is `track`, `page`, `screen` or `identify`. Web events can also carry `referrer` and `utm`.

| Answer | Meaning | What an SDK does |
|--------|---------|------------------|
| 202 `{ accepted, rejected }` | Stored. Malformed events, and those over 30 days old, are left out and counted | Forgets the batch |
| 400, 401, 403, 413 | Will never work | Forgets the batch |
| 408, 429, 5xx, no answer | Not stored | Keeps it and tries again, waiting longer each time |

- **Sent twice, stored once.** The event id is part of the table's sorting key, `ReplacingMergeTree` drops the copies, and queries read with `FINAL`.
- **Wrong device clocks** are corrected with `sent_at` when they are more than 5 minutes off.
- **People.** Once an anonymous id is seen with a user id, all its events count as that user, including those from before signing in.
- **Tenants.** `workspace_id` comes first in the sorting key and is in every query. There is one workspace today.

## Search

For an app with a `site`, the Search view has two halves.

**The check** needs no account. Lupa reads the site as a crawler does: robots.txt by the rules of RFC 9309, the sitemaps, and up to 25 pages. It says which of the well-known crawlers get in (`crawlers.ts`), and what keeps pages out of search. It fetches only from the site's own host, so a sitemap or redirect cannot point it at the network it runs in. What it cannot see:

- a firewall that turns crawlers away, unless it also turns Lupa away. Pretending to be Googlebot would prove nothing, since firewalls check who is asking;
- text that only appears once scripts have run.

**The numbers** come from the Search Console and Bing Webmaster APIs, and are held in memory for 10 minutes. Google names only some of the searches, so the listed ones add up to less than the total. Bing gives searches and pages by the week.

**What Lupa can change:** it sends sitemaps to Google and Bing, and announces pages through [IndexNow](https://www.indexnow.org), which needs a small key file on the site and does not reach Google. Google takes single pages through an API only for job adverts and live streams. No API sets a site's place in the results.

## Privacy

- The IP address is never stored. The country comes from the `CF-IPCountry` header that Cloudflare adds (`LUPA_COUNTRY_HEADER` names another; the Worker in `infra/cloudflare` sends `X-Visitor-Country`), so without a proxy in front there is no country, and a client could make one up. The host's own request logs may still hold IP addresses for a while: Cloud Run's do.
- The web SDK sends the path of a page, never its query string, and only the host of the page that linked to it.
- Browser and system are stored as families ("Safari", "iOS"), not as the full user agent.
- The SDKs keep a random id on the device but set no cookies. In the EU and UK that id needs consent just as a cookie does: use `requireConsent`, or `persistence: "memory"` on the web.
- Both SDKs have `optOut()`, which also deletes what is on the device.

## Next

1. Archive to Cloud Storage as Parquet: today the disk snapshots are the only other copy.
2. Connectors for App Store Connect and Google Play, into a `metric_observations` table.
3. Funnels and retention.
