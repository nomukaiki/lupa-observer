import { compact, el, lineChart } from "/chart.js";
import { SEARCH_RANGES, searchView } from "/search.js";
import { screenCards } from "/screens.js";

const RANGES = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days" };
const PLATFORMS = { web: "Web", ios: "iOS", macos: "macOS", watchos: "watchOS", tvos: "tvOS", visionos: "visionOS", android: "Android" };
const LISTS = [
  ["event", "Events"],
  ["page", "Pages and screens"],
  ["referrer", "Referrers"],
  ["country", "Countries"],
  ["os", "Operating systems"],
  ["browser", "Browsers"],
  ["device", "Devices"],
  ["app_version", "App versions"],
];
const LIVE_MS = 10_000;
const OVERVIEW_MS = 60_000;

const main = document.getElementById("main");
const freshness = document.getElementById("freshness");

const LOGIN_ERRORS = {
  wrong: "That password isn't right.",
  too_many: "Too many attempts. Wait a minute and try again.",
  not_allowed: "That Google account doesn't have access to this dashboard. Try another one.",
  cancelled: "Sign-in was cancelled.",
  failed: "Signing in with Google didn't work. Try again.",
};

function showLoginError() {
  const error = new URLSearchParams(location.search).get("error") ?? "";
  const box = document.getElementById("login-error");
  if (!box || !Object.hasOwn(LOGIN_ERRORS, error)) return;
  box.textContent = LOGIN_ERRORS[error];
  box.hidden = false;
}

async function start() {
  window.addEventListener("popstate", render);
  await render();
  setInterval(() => document.visibilityState === "visible" && refreshLive(), LIVE_MS);
  setInterval(() => document.visibilityState === "visible" && !view().tab && render(), OVERVIEW_MS);
}

function view() {
  const q = new URLSearchParams(location.search);
  const range = q.get("range");
  return { app: q.get("app") ?? "", range: Object.hasOwn(RANGES, range ?? "") ? range : "7d", platform: q.get("platform") ?? "", tab: q.get("tab") === "search" ? "search" : "" };
}

function go(change) {
  const next = Object.entries({ ...view(), ...change }).filter(([, value]) => value);
  history.pushState(null, "", `?${new URLSearchParams(next)}`);
  render();
}

async function get(path, params = {}, method = "GET") {
  const response = await fetch(`${path}?${new URLSearchParams(params)}`, { method });
  if (response.status === 401) {
    location.assign("/login");
    return new Promise(() => {}); // The page is on its way out.
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Error ${response.status}`);
  return response.json();
}

let latest = 0;
async function render() {
  const turn = ++latest;
  const { app, range, platform, tab } = view();
  main.classList.add("loading");
  try {
    const apps = await get("/api/apps");
    const known = apps.find((a) => a.id === app);
    let content;
    if (!known) {
      content = home(apps);
    } else if (tab && known.site) {
      content = [filters(apps, []), ...(await searchView({ app, range: searchRange(range), get, when, ago, refresh: render }))];
      if (turn === latest) freshness.textContent = "";
    } else {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const [data, live, screens] = await Promise.all([
        get("/api/overview", { app, range, platform, tz }),
        get("/api/live", { app, platform }),
        get("/api/screens", { app, range, platform, tz }),
      ]);
      content = known.lastEventAt ? product(known, apps, data, live, screens) : [filters(apps, []), waiting(known)];
      if (turn === latest) showFreshness(live.lastEventAt);
    }
    // A slower answer to an older question must not replace a newer one.
    if (turn !== latest) return;
    if (!known) freshness.textContent = "";
    document.title = known ? `${known.name} · Lupa` : "Lupa";
    replace(content);
  } catch (error) {
    if (turn !== latest) return;
    replace([el("section", { class: "card message", role: "alert" }, el("h2", {}, "The data could not be loaded"), el("p", {}, `${error.message}. Lupa tries again every minute.`))]);
  } finally {
    if (turn === latest) main.classList.remove("loading");
  }
}

/** Swaps the content and keeps keyboard focus and opened tables across a refresh. */
function replace(content) {
  const focused = document.activeElement?.id;
  const open = [...main.querySelectorAll("details")].map((d) => d.open);
  main.replaceChildren(...content);
  main.querySelectorAll("details").forEach((d, i) => { d.open = open[i] ?? false; });
  if (focused) document.getElementById(focused)?.focus();
}

async function refreshLive() {
  const { app, platform } = view();
  const tile = document.getElementById("live");
  if (!app || !tile) return;
  try {
    const live = await get("/api/live", { app, platform });
    if (view().app !== app || view().platform !== platform) return;
    document.getElementById("live")?.replaceWith(liveTile(live));
    showFreshness(live.lastEventAt);
  } catch {
    // The next full refresh reports it.
  }
}

function showFreshness(lastEventAt) {
  freshness.textContent = lastEventAt ? `Last event ${ago(lastEventAt)}` : "No events yet";
}

function home(apps) {
  const rows = apps.map((a) =>
    el("tr", {},
      el("td", {}, el("a", { href: `?app=${encodeURIComponent(a.id)}` }, a.name)),
      ...[a.activeNow, a.users, a.events].map((n) => el("td", { class: "num" }, compact(n))),
      el("td", { class: "num" }, a.lastEventAt ? ago(a.lastEventAt) : "Never")));
  const head = ["App", "Active now", "Users, 7 days", "Events, 7 days", "Last event"];
  return [
    el("h1", { class: "filters" }, "Your apps"),
    el("section", { class: "card scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, ...head.map((h, i) => el("th", { scope: "col", class: i ? "num" : "" }, h)))),
      el("tbody", {}, ...rows))),
  ];
}

/** Search engines count in days, a few of them behind. */
const searchRange = (range) => (Object.hasOwn(SEARCH_RANGES, range) ? range : "30d");

function filters(apps, platforms) {
  const { app, platform, tab } = view();
  const searching = Boolean(tab && apps.find((a) => a.id === app)?.site);
  const range = searching ? searchRange(view().range) : view().range;
  const segments = (label, entries, selected, prefix, change) => el("div", { class: "segments", role: "group", "aria-label": label },
    ...entries.map(([id, text]) => el("button", { id: `${prefix}-${id || "usage"}`, type: "button", "aria-pressed": String(id === selected), onclick: () => go(change(id)) }, text)));
  const options = (entries, selected) => entries.map(([value, label]) => el("option", { value, selected: value === selected }, label));
  const row = el("div", { class: "filters" },
    el("select", { id: "app", "aria-label": "App", onchange: (e) => go({ app: e.target.value, platform: "" }) }, ...options(apps.map((a) => [a.id, a.name]), app)),
    ...(apps.find((a) => a.id === app)?.site ? [segments("View", [["", "Usage"], ["search", "Search"]], searching ? "search" : "", "tab", (id) => ({ tab: id }))] : []),
    segments("Period", Object.entries(searching ? SEARCH_RANGES : RANGES), range, "range", (id) => ({ range: id })));
  if (platforms.length > 1) {
    row.append(el("select", { id: "platform", "aria-label": "Platform", onchange: (e) => go({ platform: e.target.value }) },
      ...options([["", "All platforms"], ...platforms.map((p) => [p, PLATFORMS[p] ?? p])], platform)));
  }
  return row;
}

function product(known, apps, data, live, screens) {
  const { app, range } = view();
  const { current, previous, series, breakdowns } = data;
  const points = (key) => series.map((p) => ({ label: when(p.t), value: p[key] }));
  return [
    filters(apps, data.platforms),
    el("div", { class: "tiles" },
      liveTile(live),
      tile("Active users", current.users, previous.users, range),
      tile("Sessions", current.sessions, previous.sessions, range),
      tile("Page and screen views", current.views, previous.views, range),
      tile("Events", current.events, previous.events, range)),
    el("div", { class: "charts" },
      lineChart("Active users", "Users", points("users")),
      lineChart("Page and screen views", "Views", points("views"))),
    ...(screens.length > 0 ? [screenCards(known, screens, PLATFORMS, render)] : []),
    el("div", { class: "lists" }, ...LISTS.filter(([id]) => breakdowns[id].length > 0).map(([id, title]) => list(id, title, breakdowns[id]))),
  ];
}

function tile(label, value, before, range) {
  const delta = el("div", { class: "delta" });
  if (before === 0) {
    delta.append(`None in the ${RANGES[range]} before`);
  } else {
    const change = Math.round(((value - before) / before) * 100);
    const [kind, sign] = change > 0 ? ["up", "▲ "] : change < 0 ? ["down", "▼ "] : ["", ""];
    delta.append(el("span", { class: kind }, `${sign}${Math.abs(change)}%`), ` vs ${RANGES[range]} before`);
  }
  return el("section", { class: "card tile" }, el("div", { class: "label" }, label), el("div", { class: "value" }, compact(value)), delta);
}

function liveTile(live) {
  const top = Math.max(1, ...live.minutes);
  const total = live.minutes.reduce((a, b) => a + b, 0);
  const bars = live.minutes.map((n, i) => {
    const bar = el("span", { title: `${n} ${n === 1 ? "event" : "events"}, ${29 - i} min ago`, "data-empty": n === 0 });
    bar.style.height = `${(n / top) * 100}%`;
    return bar;
  });
  return el("section", { class: "card tile", id: "live" },
    el("div", { class: "label" }, "Active in last 5 minutes"),
    el("div", { class: "value" }, compact(live.activeUsers)),
    el("div", { class: "minutes", role: "img", "aria-label": `${total} events in the last 30 minutes` }, ...bars));
}

function list(id, title, rows) {
  const top = Math.max(...rows.map((r) => r.users));
  return el("section", { class: "card bars" }, el("h2", {}, title), el("table", {},
    el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Name"), el("th", { scope: "col", class: "num" }, "Users"), el("th", { scope: "col", class: "num" }, id === "page" ? "Views" : "Events"))),
    el("tbody", {}, ...rows.map((r) => {
      const name = label(id, r.name);
      return el("tr", {},
        el("td", {}, el("span", { title: name }, name), el("progress", { max: top, value: r.users, "aria-hidden": "true" })),
        el("td", { class: "num" }, compact(r.users)),
        el("td", { class: "num" }, compact(r.events)));
    }))));
}

function waiting(app) {
  const snippet = `<script defer src="${location.origin}/lupa.js" data-write-key="YOUR_WRITE_KEY"></script>`;
  return el("section", { class: "card message" },
    el("h2", {}, `Nothing from ${app.name} yet`),
    el("p", {}, "On a website, add this before </head> with the app's write key. Events show up here within seconds."),
    el("pre", {}, el("code", {}, snippet)),
    el("p", {}, "For an iPhone, Watch or Mac app, add the Lupa Swift package. Both are described in the repository's sdk folder."));
}

function label(dimension, name) {
  if (dimension !== "country") return name;
  try {
    return new Intl.DisplayNames("en", { type: "region" }).of(name) ?? name;
  } catch {
    return name;
  }
}

/** Days come as "2026-12-23", hours as unix seconds. */
function when(t) {
  if (typeof t === "number") return new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return new Date(`${t}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function ago(unixSeconds) {
  const seconds = Math.max(0, Math.round(Date.now() / 1000 - unixSeconds));
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} d ago`;
}

if (main) start();
else showLoginError();
