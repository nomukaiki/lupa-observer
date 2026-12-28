# Lupa

Lupa is an analytics platform that collects usage data from applications and services and turns it into clear, useful information.

Website: [lupa.observer](https://lupa.observer)

| Folder | What it is |
|--------|------------|
| [`proto/`](proto) | The contract between the SDKs and the service, in protobuf |
| [`service/`](service) | The collector, the event store's schema, the query API and the dashboard: one Node 22 service on ClickHouse |
| [`camera/`](camera) | Takes the pictures of websites for the dashboard: a browser, in a service of its own |
| [`sdk/js/`](sdk/js) | SDK for websites: a 3 KB script, or an npm package |
| [`sdk/swift/`](sdk/swift) | SDK for iPhone, Watch, Mac, TV and Vision apps, as a Swift package |
| [`infra/`](infra) | Terraform for Google Cloud: Cloud Run, and ClickHouse on a small VM |
| [`docs/architecture.md`](docs/architecture.md) | How it fits together, and why |

Not built yet: the connectors that pull App Store, Google Play and GA4 data, and funnels and retention.

## Run it

You need Node 22.18 or later and Docker.

```bash
npm install
npm run build
docker compose -f service/compose.yaml up -d
cp service/.env.example service/.env
npm run dev -w service
```

Open http://localhost:8080 and sign in with the password in `service/.env`. [infra/README.md](infra/README.md#sign-in-with-google) says how to sign in with Google instead. To fill it with invented visits:

```bash
npm run seed -w service
```

## Test it

```bash
npm run typecheck
npm test
npm run test:clickhouse -w service   # needs the ClickHouse from compose.yaml
(cd camera && npm run typecheck && npm test)
swift test                           # on a Mac, or in the swift:6.2 Docker image
```

After a change in `proto/`, run `npm run generate` and `npm run lint:proto`. [Changing the contract](docs/architecture.md#an-events-way-in) says what is allowed.

The browser tests need Playwright's Chromium once: `npx playwright install chromium-headless-shell`.

## Versions

Lupa has one [semantic version](https://semver.org), in the root `package.json`. The dashboard shows it at the bottom with the commit it was built from, and `/health` answers with both. Raise it in every pull request that changes what runs; a check asks for it. `npm version minor --no-git-tag-version` does it, or `patch`:

- **patch** (0.2.0 → 0.2.1): a fix;
- **minor** (0.2.1 → 0.3.0): something new;
- **major**: something that worked stops working, such as a setting, the collector's API or an SDK call. Before 1.0.0 that is a minor.

Once a new version is live, GitHub gets a tag and a [release](https://github.com/nomukaiki/lupa-observer/releases) for it. The SDKs also have a number of their own, sent with their events. Raise it when the SDK changes: in `package.json` and `src/version.ts` in `sdk/js/`, and in `Event.swift`.

## Add an app

Press **Add an app** in the dashboard and give it a name and, if it has one, its website. It works from that moment: it has its own write key, and its page shows the setup prompt. These apps are stored in ClickHouse.

Apps can also be listed in the `LUPA_APPS` setting, as JSON, which takes a deploy to change. Lupa needs at least one there:

```json
[
  { "id": "example.com", "name": "example.com", "writeKey": "lw_…", "origins": ["https://example.com"] },
  { "id": "my-app", "name": "My App", "writeKey": "lw_…" }
]
```

- `writeKey` is any unique text of 8 characters or more, for example `lw_$(openssl rand -hex 12)`. It ends up in the page or the app, so it names the app and is not a secret.
- `origins` limits a website's key to that website. Leave it out for native apps. Apps added in the dashboard have no such limit.
- `site` is the app's website, for the screenshots of its pages and the Search view: whether crawlers may read it, what its pages say about themselves, and its searches in Google and Bing. It is the first of `origins` unless you set it. [infra/README.md](infra/README.md#search-engines) says how to connect Google and Bing.
- One product with several applications, such as a website, a web app and an iPhone app, shares one entry and one key. "Applications" in the dashboard says which ones there are; [docs/architecture.md](docs/architecture.md#applications) says how they are told apart.

Open the app in the dashboard, tick what it consists of under "Applications", and copy its setup prompt. Pasted into a coding agent, such as Claude Code, in the app's project, it adds Lupa to the websites and Apple apps there, with the write key filled in. An app that already sends events has it under "Setup prompt". When the SDKs or their settings change, [`service/public/prompt.js`](service/public/prompt.js) has to change too.

Once an app has sent views, its dashboard lists its screens. Lupa takes the screenshots of a website's public pages itself, from `site`. For everything else, drop a screenshot on each screen, or add several at once: a file goes to the screen it is named after. Remove one, and Lupa takes no new one until you ask. A project can also [send its own](docs/architecture.md#pictures-from-a-project), taken with made-up data: the setup prompt covers it.

On your own computer that needs the camera running too, and `LUPA_CAMERA_URL` in `service/.env`:

```bash
npx playwright install chromium-headless-shell   # once
PORT=8090 npm start --prefix camera
```

To see where people click, turn clicks on: `data-clicks` in a website's script tag, or `recordsTaps: true` in an app.
