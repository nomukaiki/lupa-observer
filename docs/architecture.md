# Architecture

```
website ──lupa.js──┐
                   ├─Connect▶ collector ──▶ ClickHouse ──▶ query API ──▶ dashboard
iOS app ──Swift────┘         (service/)     events        (service/)     (service/public)
```

One service does all of it, except for [pictures of websites](#pictures-of-websites), and one ClickHouse table holds the events. The service keeps nothing in memory between requests except failed sign-in attempts, [how much was sent lately](#limits) and short-lived answers, so it can scale to zero and to several instances.

## Decisions

| Decision | Why |
|----------|-----|
| Own SDKs and collector, no GA4 or Firebase | Events arrive in seconds and stay ours |
| ClickHouse serves everything; BigQuery only for archives and heavy one-off queries | Fast dashboards at a flat cost |
| ClickHouse on one small VM, not ClickHouse Cloud | Live events would keep a paid-by-the-hour service awake all day. One machine means a minute away at a restart, which the SDKs bridge |
| TypeScript on plain Node 22; the only runtime dependencies are Connect and protobuf | Same language as the web SDK; nothing to compile, and little to patch or audit |
| Events follow a [protobuf contract](../proto/lupa/v1/collector.proto) and travel over [Connect](https://connectrpc.com/docs/protocol), not native gRPC | One typed contract for the service and every SDK, and CI refuses a change that would break copies already installed. Native gRPC needs HTTP/2 trailers all the way: Cloudflare Workers offer that only in a private beta, Cloud Run would need a port that speaks nothing but HTTP/2, and browsers cannot do it at all. The same `.proto` would serve it later |
| The SDKs write protobuf by hand, in about 100 lines each | A library would take the web script from 3 KB to over 20, and give every Apple app a dependency. Tests read what they write with the generated code |
| The dashboard's own `/api` and `/v1/pictures` stay HTTP with JSON and JPEG | The dashboard is served by the service it talks to, so the two cannot drift apart, and a project sends pictures with `curl` |
| No Postgres yet: apps are a setting, or a row in ClickHouse when [added in the dashboard](#apps-added-in-the-dashboard) | A handful of our own apps does not need sign-up or an admin screen |
| The applications of a product share one key, and are told apart when the data is read | Nothing changes in a website or an app, and a new division also counts for the past |
| No queue in front of ClickHouse | A request is acknowledged only once ClickHouse has written it; until then the SDKs keep the events and send again |
| The dashboard asks every few seconds whether anything is new, and holds no connection open | Cloud Run bills an open connection for as long as it lasts and cuts it at its time limit, and an event may reach another instance than the one a dashboard is connected to |
| Search numbers are asked of Google and Bing when someone looks, and not stored | Google keeps 16 months itself. Storing them needs a schedule and a table, for nothing the dashboard shows |
| Search Console sees Lupa as its own service account | No key and no sign-in to renew. A site's owner adds or removes that address in Search Console |
| Lupa pictures public website pages itself, and the owner adds the other screens; the SDKs never take any | A capture of a real screen can hold personal data, and would change what apps must declare |
| Pictures live in ClickHouse, in a small table of their own | A few hundred KB per screen does not need a bucket, and the disk snapshots cover them |
| Google sign-in with a list of addresses in the settings; a shared password only where Google is not set up | No accounts or passwords to keep. The list is checked on every request, so taking someone off it signs them out |

## An event's way in

[`proto/lupa/v1/collector.proto`](../proto/lupa/v1/collector.proto) says what a batch holds: one method, `lupa.v1.CollectorService/Collect`, with up to 100 events and 512 KB. The SDKs call it with a plain `POST` of the protobuf message, as the Connect protocol has it. The service takes gRPC-Web and JSON at the same address, so it can be tried by hand:

```bash
curl https://lupa.observer/lupa.v1.CollectorService/Collect -H 'Content-Type: application/json' -d '{
  "writeKey": "lw_…",
  "context": { "platform": "ios", "appVersion": "1.4" },
  "events": [{
    "id": "b3f1…", "type": "EVENT_TYPE_TRACK", "name": "trip_added", "timestamp": "2026-12-23T21:00:00Z",
    "anonymousId": "9c2e…", "sessionId": "77aa…", "page": "Trips", "properties": { "from": "LST" }
  }]
}'
```

| Answer | Meaning | What an SDK does |
|--------|---------|------------------|
| 200 `{ accepted, rejected }` | Stored. Malformed events, and those over 30 days old, are left out and counted | Forgets the batch |
| 400, 401, 403, 413 | Will never work | Forgets the batch |
| 404, 405 | A Lupa older than the SDK, during a deploy or after a rollback | Keeps it and tries again, waiting longer each time |
| 408, 429, 5xx, no answer | Not stored | The same |

- **Changing the contract.** Add fields; never reuse or renumber one. `npm run generate` writes the service's code from it. The SDKs' encoders are `sdk/js/src/wire.ts` and `sdk/swift/Sources/Lupa/Wire.swift`.
- **No content type from the web SDK.** Naming one would make browsers ask for permission (a CORS preflight) before each batch, so the service takes a request without one as protobuf.
- **The older way in**, `POST /v1/events` with JSON, stays for the copies of apps already on people's devices. The SDKs before 0.2.0 use it, and so may a site with a client of its own, so the way to know that nobody does is the host's request log, not the events:

  ```bash
  gcloud logging read 'resource.labels.service_name="lupa" httpRequest.requestUrl:"/v1/events"' --freshness=30d --limit=10 --format='value(timestamp, httpRequest.userAgent)'
  ```
- **Sent twice, stored once.** The event id is part of the table's sorting key, `ReplacingMergeTree` drops the copies, and queries read with `FINAL`.
- **Wrong device clocks** are corrected with `sent_at` when they are more than 5 minutes off.
- **People.** Once an anonymous id is seen with a user id, all its events count as that user, including those from before signing in.
- **Tenants.** `workspace_id` comes first in the sorting key and is in every query. There is one workspace today.

### Limits

Write keys are public, so anyone can copy one and send made-up events. `limits.ts` keeps that from becoming a flood, whichever way in is used. It counts events, not requests:

| For | At once | After that |
|---|---|---|
| One visitor's address | 1,000 | 300 a minute |
| One app, all visitors together | 10,000 | 3,000 a minute |

A batch over the limit gets 429 and nothing of it is stored. The SDKs keep it and send it again, so a real rush arrives late. Events are lost only once a device has more waiting than its SDK keeps.

- **One address cannot shut an app out:** it takes at least ten to use up an app's allowance.
- **What it does not stop:** a few made-up events, or a flood from many addresses, up to the app's limit.
- **Whose address.** Anyone can write a header, and Cloud Run can be called without going through the proxy. So the proxy's `X-Visitor-Address` counts only together with `PROXY_KEY`, which only the two of them know. Everyone else counts by the address Cloud Run saw. Without `PROXY_KEY` there is only the limit per app.
- **Only in memory.** An address is forgotten a few minutes after its last request, and is never stored or logged. An IPv6 address counts as its /64 network, since one connection has all of those.
- **Per instance.** Cloud Run may run up to three, and each counts for itself, so in the worst case the limits are three times as high.

## New data on an open page

An open dashboard asks `GET /api/changes` every 5 seconds. For each app that is a short text, made of how many events and taps the last two days have, when the last event was received, when its pictures and its applications last changed, and whether it was added here. When it is another one than before, the page loads its numbers again. Dashboards that ask within 2 seconds of each other share one answer.

- **In place.** `morph.js` changes only what differs, so scroll position, focus, an open table, a chart reading and an open dialog stay as they are.
- **At most a tenth of the time.** After a refresh the page waits 10 times as long as it took, so an app with constant traffic does not keep the small ClickHouse machine busy.
- **Not in the background.** A tab nobody sees asks nothing, and catches up when it is looked at.
- **When it stops working,** because the sign-in ran out or Lupa cannot be reached, the numbers stay and the top of the page says that they are old.
- **Once a minute anyway,** since people stop being active without sending anything. That also brings in events from more than two days ago that have only now been sent.
- **Not the Search view.** Its numbers are by the day, and load when it is opened.

## Apps added in the dashboard

`POST /api/apps` with a name and maybe a website stores a row in the table `apps` (`apps.ts`), with an id made from the name and a random write key. The apps in `LUPA_APPS` come first and stay as they are.

- **Every instance knows it.** Before one answers that a key or an app is unknown, it reads the table, at most every 2 seconds. If the table cannot be read, the answer is 503 and not 401, because after a 401 the SDKs throw the events away.
- **Never old data.** An id that already has events is not given out again.
- **Limits and picture keys** need nothing more: both go by the app's id.
- **Only public websites.** Lupa fetches the website itself, so the address must be `https` and a name from the public internet.
- **No origin limit.** A website is often also served from `www.` or a web app's address, and events refused for that are lost. Write keys are public anyway.
- **Google and Bing** still have to be told that Lupa may see the website ([infra/README.md](../infra/README.md#search-engines)).
- **Not possible yet:** renaming or removing one, and changing its website.

## Applications

One product can be a website, a web app and an iPhone app. They are one entry in the dashboard, with a view of each and a comparison of their users. The owner says under "Applications" which types there are, which is stored in the table `applications`. No deploy is needed.

- **Native apps** are told apart by their platform.
- **On the web** a list of pages says what is the website; every other page is the web app. The list holds page names, and `/blog/*` for all that start with `/blog/`. Events carry no host name, so two addresses such as `example.com` and `app.example.com` cannot be told apart by address.
- **Worked out when read** (`applications.ts`), so a change also counts for what is stored already.
- **People** who use two applications count in both, and once in the whole if both are known to be the same person: the same device id on one website, or the same user id.
- **What depends on the type:** the setup prompt covers only the types ticked, one without data shows its own prompt, and the Search view is there for websites only.

## Search

For an app with a `site`, the Search view has two halves.

**The check** needs no account. Lupa reads the site as a crawler does: robots.txt by the rules of RFC 9309, the sitemaps, and up to 25 pages. It says which of the well-known crawlers get in (`crawlers.ts`), and what keeps pages out of search. It fetches only from the site's own host, so a sitemap or redirect cannot point it at the network it runs in. What it cannot see:

- a firewall that turns crawlers away, unless it also turns Lupa away. Pretending to be Googlebot would prove nothing, since firewalls check who is asking;
- text that only appears once scripts have run.

**The numbers** come from the Search Console and Bing Webmaster APIs, and are held in memory for 10 minutes. Google names only some of the searches, so the listed ones add up to less than the total. Bing gives searches and pages by the week.

**What Lupa can change:** it sends sitemaps to Google and Bing, and announces pages through [IndexNow](https://www.indexnow.org), which needs a small key file on the site and does not reach Google. Google takes single pages through an API only for job adverts and live streams. No API sets a site's place in the results.

## Screens

The dashboard compares pages and screens in one table, much like Google Analytics' "Pages and screens" report, with a picture beside the numbers. It shows the 12 with the most users, for all devices or one kind. A row opens to show the page on each kind of device, with its clicks and what people do on it.

- **Kind of device** is the layout on the web and iOS (`layouts.ts`), and the platform elsewhere: computer, watch or TV. Events from before SDK 0.3.0 carry no window size, so there the browser or model decides, and a narrow window on a computer counts as a computer.
- **People** are counted once per page, once per kind of device, and once overall, so the kinds can add up to more than the whole. Views do add up.
- **Changes** are against the period before, up to the same time of day.
- **Typical time** is the median from opening a page to opening the next one in the same session. The last page of a session, and gaps of more than half an hour, do not count, because nothing says when someone left. Google Analytics reports an average of the time in the foreground, which Lupa does not measure, so the two differ.
- **Clicks** have no change to compare with, and exist only where [they are turned on](#clicks).

A picture belongs to an app, a platform, a layout (phone, tablet or desktop, on the web and iOS) and the name sent as `page`, so it goes missing when a screen is renamed. The browser shrinks it to a JPEG before sending it.

A `track` event without a `page` counts for the last screen shown before it in the same session.

### Pictures of websites

For an app with a `site`, Lupa takes the pictures itself. The first time the dashboard shows a page without one, it asks the service, which asks the camera (`camera/`): a browser that opens the page as a new visitor, on the same kind of device, and answers with a JPEG.

- **A service of its own.** A browser opens whatever a page asks for, so it runs without access to ClickHouse, secrets or anything else in the project. It also keeps the main service free of dependencies.
- **Only the app's own website.** Page names come in with events, so anyone can make one up. The service adds the name to `site` and never asks for another host.
- **Not counted.** The camera blocks its own visits from reaching the collector.
- **What it cannot picture:** pages behind a sign-in, names such as `/invite/:token` that stand for many addresses, and native apps. If a page leads elsewhere or answers with an error, no picture is stored, and Lupa does not try again by itself. A page that shows its sign-in at the same address does get pictured that way.
- **Leaving a page out:** remove its picture. Lupa takes no new one until someone asks.

### Pictures from a project

What the camera cannot see, a project can picture itself: it runs on a developer's computer with made-up data, and sends the result. The setup prompt tells a coding agent how.

| Request | What it does |
|---|---|
| `GET /v1/pictures` | Lists the screens seen in the last 90 days, with when each picture was stored |
| `PUT /v1/pictures?platform=web&layout=phone&page=%2Fhome` | Stores a JPEG of up to 2 MB as that screen's picture |

Both take `Authorization: Bearer lp_…`, the app's picture key. It is not the write key: that one is in every page and app, so anyone could replace the pictures. The picture key is a secret and can do nothing else. It is made from `SESSION_KEY`, so there is nothing to set up. Replacing `SESSION_KEY` replaces every picture key, and signs everyone out.

### Clicks

With `data-clicks` or `recordsTaps`, the SDKs also send a `Tap` with an id, a time, the page, `x` and `y`, where `x` and `y` are parts of the page's width and height. The dashboard draws them over the picture.

- **Off unless asked for**, because it is one more thing for an app's privacy policy to mention.
- **No person, session or minute.** Taps have a table of their own, `taps`, with only the hour. In order, the taps on a number pad would spell out a PIN. They are deleted after 100 days.
- **By the size of the window.** `window` says how large it was, in CSS pixels or points. `service/src/layouts.ts` turns the width into the layout, so a narrow window on a computer counts as a phone. Within phones (small, standard, large) and computers (standard, wide) each size has its own heatmap, once at least two sizes have 20 clicks on that page. The camera then also pictures those sizes, and the card shows only the clicks of the size it pictures. An SDK that does not send `window` leaves the layout to the kind of device.
- **As exact as the pages are alike.** With all sizes together, a page with a centred column spreads a click a little across window widths, and a page that grows moves the older clicks.

## Privacy

- The IP address is never stored; it is held in memory for a few minutes to [limit floods](#limits). The country comes from the `CF-IPCountry` header that Cloudflare adds (`LUPA_COUNTRY_HEADER` names another; the Worker in `infra/cloudflare` sends `X-Visitor-Country`), so without a proxy in front there is no country, and a client could make one up. The host's own request logs may still hold IP addresses for a while: Cloud Run's do.
- The web SDK sends the path of a page, never its query string, and only the host of the page that linked to it.
- Browser and system are stored as families ("Safari", "iOS"), not as the full user agent.
- The SDKs keep a random id on the device but set no cookies. In the EU and UK that id needs consent just as a cookie does: use `requireConsent`, or `persistence: "memory"` on the web.
- The pictures of websites show what any visitor sees. Take the ones you add yourself with made-up data: everyone who can sign in to the dashboard sees them.
- Both SDKs have `optOut()`, which also deletes what is on the device.

## Next

1. Archive to Cloud Storage as Parquet: today the disk snapshots are the only other copy.
2. Connectors for App Store Connect and Google Play, into a `metric_observations` table.
3. Funnels and retention.
