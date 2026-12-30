import { openAdd } from "/add.js";
import { applicationName, inOrder, openApplications } from "/applications.js";
import { compact, el, lineChart } from "/chart.js";
import { morphChildren } from "/morph.js";
import { SEARCH_RANGES, searchView } from "/search.js";
import { screenCards } from "/screens.js";
import { openSetup, waiting } from "/setup.js";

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
/** How often to ask whether anything is new. Only a yes loads the numbers again. */
const CHECK_MS = 5_000;
/** Without anything new they still change: people stop being active, and days end. */
const DRAW_MS = 60_000;
/** For each second a refresh took, wait this many before the next, so that a busy app cannot keep the database busy. */
const REST = 10;

const main = document.getElementById("main");
const nav = document.getElementById("nav");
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
  // Nobody sees a tab in the background, so it waits, and catches up as soon as it is looked at.
  document.addEventListener("visibilitychange", check);
  window.addEventListener("online", check);
  setInterval(tick, 1_000);
  await render();
  setInterval(check, CHECK_MS);
}

let seen = {};
let drawnAt = 0;
let restUntil = 0;
let checking = false;
/** The last attempt to load what is on the page failed. */
let broken = false;
let failures = 0;
/** Why the numbers have stopped changing: "", "offline" or "signed out". */
let trouble = "";

/** Asks whether anything is new and, if so, brings what is on the page up to date. */
async function check() {
  if (checking || document.visibilityState !== "visible" || main.classList.contains("loading")) return;
  checking = true;
  try {
    const now = await get("/api/changes", {}, "GET", true);
    const { app, tab } = view();
    const some = JSON.stringify(now) !== JSON.stringify(seen);
    const due = Date.now() - drawnAt >= DRAW_MS;
    // Replacing something between press and release would lose the click.
    if ((some || due || broken) && Date.now() >= restUntil && !document.querySelector("main :active, nav :active")) {
      const started = Date.now();
      // The Search view counts in days, and is loaded when it is opened.
      const here = broken || (!tab && (!app || now[app] !== seen[app] || due));
      if (here) await render({ quiet: true });
      else await refreshNav();
      seen = now;
      restUntil = Date.now() + (Date.now() - started) * REST;
    }
    failures = 0;
    trouble = "";
  } catch (error) {
    // One failure can be a hiccup, such as a new version taking over.
    if (error instanceof SignedOut) trouble = "signed out";
    else if (++failures > 1) trouble = "offline";
  } finally {
    checking = false;
    tick();
  }
}

/** Keeps "12 s ago" true between refreshes. */
function tick() {
  showFreshness();
  for (const node of document.querySelectorAll("[data-ago]")) {
    const text = ago(Number(node.dataset.ago));
    if (node.textContent !== text) node.textContent = text;
  }
}

function view() {
  const q = new URLSearchParams(location.search);
  const range = q.get("range");
  return { app: q.get("app") ?? "", range: Object.hasOwn(RANGES, range ?? "") ? range : "7d", part: q.get("part") ?? "", tab: q.get("tab") === "search" ? "search" : "" };
}

/** The application to show of an app: "" for all of them together, which is also what one with a single application has. */
function partOf(known) {
  const { part } = view();
  return known && known.parts.length > 1 && known.parts.some((p) => p.id === part) ? part : "";
}

/** Search engines only have public pages, so a web app or an iPhone app has no Search view. */
function searchable(known) {
  const isPublic = known.types.length === 0 || known.types.includes("website");
  return Boolean(known.site && isPublic && ["", "web", "website"].includes(partOf(known)));
}

const fullName = (known) => [known.name, ...(partOf(known) ? [applicationName(partOf(known))] : [])].join(" · ");

function go(change) {
  history.pushState(null, "", address(change));
  render();
}

function address(change) {
  return `?${new URLSearchParams(Object.entries({ ...view(), ...change }).filter(([, value]) => value))}`;
}

class SignedOut extends Error {}

/** `quiet`: nobody asked for this, so it must not take them to another page, nor wait forever. */
async function get(path, params = {}, method = "GET", quiet = false) {
  const response = await fetch(`${path}?${new URLSearchParams(params)}`, { method, ...(quiet && { signal: AbortSignal.timeout(30_000) }) });
  if (response.status === 401) {
    if (quiet) throw new SignedOut();
    location.assign("/login");
    return new Promise(() => {}); // The page is on its way out.
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Error ${response.status}`);
  return response.json();
}

let latest = 0;
/** `quiet`: a refresh nobody asked for. It does not dim the page, and throws instead of putting an error in place of the numbers. */
async function render({ quiet = false } = {}) {
  const turn = ++latest;
  const { app, range, tab } = view();
  if (!quiet) main.classList.add("loading");
  drawNav(); // Shows the choice at once; the numbers follow.
  try {
    const load = (path, params) => get(path, params, "GET", quiet);
    const apps = await load("/api/apps");
    if (turn === latest) drawNav(apps);
    const known = apps.find((a) => a.id === app);
    const part = partOf(known);
    let content;
    let last;
    if (!known) {
      content = home(apps);
    } else if (tab && searchable(known)) {
      content = [filters(known), ...(await searchView({ app, range: searchRange(range), get, when, ago, refresh: render }))];
    } else {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const [data, live, screens] = await Promise.all([
        load("/api/overview", { app, range, part, tz }),
        load("/api/live", { app, part }),
        load("/api/screens", { app, range, part, tz }),
      ]);
      const { lastEventAt } = part ? known.parts.find((p) => p.id === part) : known;
      content = lastEventAt ? product(known, data, live, screens) : [filters(known), waiting(known, part)];
      last = live.lastEventAt;
    }
    // A slower answer to an older question must not replace a newer one.
    if (turn !== latest) return;
    lastEventAt = last;
    showFreshness();
    drawnAt = Date.now();
    broken = false;
    document.title = known ? `${fullName(known)} · Lupa` : "Lupa";
    replace(content);
  } catch (error) {
    if (turn !== latest) return;
    broken = true;
    if (quiet) throw error;
    lastEventAt = undefined;
    replace([el("section", { class: "card message", role: "alert" }, el("h2", {}, "The data could not be loaded"), el("p", {}, `${error.message}. Lupa keeps trying.`))]);
  } finally {
    if (turn === latest) main.classList.remove("loading");
  }
}

/** After a change on the page. Its own failure is not worth more than the note at the top. */
const refresh = () => render({ quiet: !main.classList.contains("loading") }).catch(() => check());

/** Shows the content. The usage and the list of apps are changed in place; the Search view is swapped, and keeps keyboard focus and what was opened. */
function replace(content) {
  const { app, tab } = view();
  const shown = `${app} ${tab}`;
  if (!tab && main.dataset.shown === shown) {
    const focused = document.activeElement;
    morphChildren(main, content);
    // Moving an element takes the focus from it.
    const again = main.contains(focused) ? focused : focused?.id && document.getElementById(focused.id);
    if (again) again.focus({ preventScroll: true });
    return;
  }
  const focused = document.activeElement?.id;
  const open = main.dataset.shown === shown ? [...main.querySelectorAll("details")].map((d) => d.open) : [];
  main.dataset.shown = shown;
  main.replaceChildren(...content);
  main.querySelectorAll("details").forEach((d, i) => { d.open = open[i] ?? d.open; });
  if (focused) document.getElementById(focused)?.focus();
}

let listed = [];
let shown;
/** The list of apps, beside the page or, on a narrow screen, in a row above it. */
function drawNav(apps = listed) {
  listed = apps;
  if (apps.length === 0) return;
  const known = apps.find((a) => a.id === view().app);
  const part = partOf(known);
  morphChildren(nav, [el("ul", {},
    el("li", {}, navLink("", "", "All apps", 0, !known)),
    ...apps.map((a) => el("li", { class: a === known && "open" }, navLink(a.id, "", a.name, a.activeNow, a === known && !part), ...(a === known ? partLinks(a, part) : []))),
    el("li", {}, addButton("nav-add")))]);
  const now = `${known?.id} ${part}`;
  if (shown === now) return;
  shown = now;
  // Only the list scrolls: scrollIntoView would move the page as well.
  const box = nav.getBoundingClientRect();
  const link = nav.querySelector("[aria-current]").getBoundingClientRect();
  if (link.left < box.left || link.right > box.right) nav.scrollLeft += link.left - box.left - (box.width - link.width) / 2;
  if (link.top < box.top || link.bottom > box.bottom) nav.scrollTop += link.top - box.top - (box.height - link.height) / 2;
}

const addButton = (id) => el("button", { id, class: "add-app", type: "button", onclick: () => openAdd((app) => go({ app, part: "", tab: "" })) }, "Add an app");

/** The applications of the app that is open. A single one would only repeat it. */
function partLinks(app, part) {
  if (app.parts.length < 2) return [];
  return [el("ul", { "aria-label": `Applications of ${app.name}` },
    ...inOrder(app.parts).map((p) => el("li", {}, navLink(app.id, p.id, applicationName(p.id), p.activeNow, p.id === part))))];
}

function follow(event, change) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // A new tab or window.
  event.preventDefault();
  go(change);
  window.scrollTo(0, 0);
}

function navLink(id, part, name, activeNow, current) {
  const change = { app: id, part, ...(id ? {} : { tab: "" }) };
  return el("a", {
    id: `nav-${id}${part && `/${part}`}`,
    href: address(change),
    title: name,
    "aria-current": current && "page",
    onclick: (e) => follow(e, change),
  }, el("span", { class: "name" }, name),
  ...(activeNow > 0 ? [el("span", { class: "active", title: "Active in last 5 minutes" }, compact(activeNow), el("span", { class: "unseen" }, " active now"))] : []));
}

async function refreshNav() {
  const turn = latest;
  const apps = await get("/api/apps", {}, "GET", true);
  if (turn !== latest) return;
  drawNav(apps);
  if (view().tab) drawnAt = Date.now();
}

/** Of the app on the page: null if it has not sent any, undefined where there is no single app. */
let lastEventAt;
function showFreshness() {
  const text = {
    // In a new tab, so that this one stays as it is and carries on.
    "signed out": ["You are signed out, so nothing new shows. ", el("a", { href: "/login", target: "_blank" }, "Sign in")],
    offline: ["Not up to date: no answer from Lupa. Trying again."],
  }[trouble] ?? [lastEventAt ? `Last event ${ago(lastEventAt)}` : lastEventAt === null ? "No events yet" : ""];
  freshness.classList.toggle("stale", trouble !== "");
  morphChildren(freshness, text.map((part) => (typeof part === "string" ? document.createTextNode(part) : part)));
}

function home(apps) {
  const head = ["App", "Active now", "Users, 7 days", "Events, 7 days", "Last event"];
  const rows = apps.map((a) =>
    el("tr", { role: "row" },
      el("td", { role: "cell" }, el("a", { href: `?app=${encodeURIComponent(a.id)}` }, a.name)),
      ...[a.activeNow, a.users, a.events].map((n, i) => el("td", { class: "num", role: "cell", "data-label": head[i + 1] }, compact(n))),
      el("td", { class: "num", role: "cell", "data-label": head[4], "data-ago": a.lastEventAt ?? undefined }, a.lastEventAt ? ago(a.lastEventAt) : "Never")));
  return [
    el("div", { class: "filters" }, el("h1", {}, "All apps"), addButton("home-add")),
    // A wide window shows each row as a card, which would otherwise stop it from being a table to a screen reader.
    el("section", { class: "card scroll apps" }, el("table", { role: "table" },
      el("thead", { role: "rowgroup" }, el("tr", { role: "row" }, ...head.map((h, i) => el("th", { scope: "col", role: "columnheader", class: i ? "num" : "" }, h)))),
      el("tbody", { role: "rowgroup" }, ...rows))),
  ];
}

/** Search engines count in days, a few of them behind. */
const searchRange = (range) => (Object.hasOwn(SEARCH_RANGES, range) ? range : "30d");

/** The app's name and what to show of it. */
function filters(known) {
  const searching = Boolean(view().tab && searchable(known));
  const range = searching ? searchRange(view().range) : view().range;
  const segments = (label, entries, selected, prefix, change) => el("div", { class: "segments", role: "group", "aria-label": label },
    ...entries.map(([id, text]) => el("button", { id: `${prefix}-${id || "usage"}`, type: "button", "aria-pressed": String(id === selected), onclick: () => go(change(id)) }, text)));
  const row = el("div", { class: "filters" },
    el("h1", {}, fullName(known)),
    ...(searchable(known) ? [segments("View", [["", "Usage"], ["search", "Search"]], searching ? "search" : "", "tab", (id) => ({ tab: id }))] : []),
    segments("Period", Object.entries(searching ? SEARCH_RANGES : RANGES), range, "range", (id) => ({ range: id })));
  if (!searching) {
    row.append(el("button", { id: "applications", type: "button", title: `Say which applications ${known.name} consists of`, onclick: () => openApplications(known, get, refresh) }, "Applications"));
  }
  // An app without data has the prompt on its page.
  const part = partOf(known);
  if (part ? known.parts.some((p) => p.id === part && p.lastEventAt) : known.lastEventAt) row.append(el("button", { id: "setup", type: "button", onclick: () => openSetup(known, part) }, "Setup prompt"));
  return row;
}

function product(known, data, live, screens) {
  const { range } = view();
  const { current, previous, recognition, series, breakdowns } = data;
  const points = (key) => series.map((p) => ({ label: when(p.t), value: p[key] }));
  return [
    filters(known),
    el("div", { class: "tiles" },
      liveTile(live),
      tile("Active users", current.users, previous.users, range),
      tile("Sessions", current.sessions, previous.sessions, range),
      tile("Page and screen views", current.views, previous.views, range),
      tile("Events", current.events, previous.events, range)),
    el("div", { class: "charts" },
      ...(!partOf(known) && known.parts.length > 1 ? [comparison(known, data.parts)] : []),
      ...(current.users > 0 ? [returningUsers(recognition, range)] : []),
      lineChart("Active users", "Users", points("users")),
      lineChart("Page and screen views", "Views", points("views"))),
    ...(screens.length > 0 ? [screenCards(known, screens, PLATFORMS, refresh)] : []),
    el("div", { class: "lists" }, ...LISTS.filter(([id]) => breakdowns[id].length > 0).map(([id, title]) => list(id, title, breakdowns[id]))),
  ];
}

/** How many people each application has, side by side. */
function comparison(app, parts) {
  const none = { users: 0, sessions: 0, views: 0, events: 0 };
  const rows = inOrder(app.parts).map(({ id }) => ({ ...none, ...parts.find((p) => p.id === id), id })).sort((a, b) => b.users - a.users);
  const top = Math.max(1, ...rows.map((r) => r.users));
  const card = el("section", { class: "card bars comparison" }, el("h2", {}, "Users by application"),
    el("div", { class: "scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Application"), ...["Users", "Sessions", "Views", "Events"].map((h) => el("th", { scope: "col", class: "num" }, h)))),
      el("tbody", {}, ...rows.map((r) => el("tr", {},
        el("td", {}, el("a", { href: address({ part: r.id }), onclick: (e) => follow(e, { part: r.id }) }, applicationName(r.id)), el("progress", { max: top, value: r.users, "aria-hidden": "true" })),
        ...[r.users, r.sessions, r.views, r.events].map((n) => el("td", { class: "num" }, compact(n)))))))),
    el("p", { class: "muted" }, "Someone who uses two of these counts in both."));
  card.key = "comparison";
  return card;
}

/** How many of the users were here before. */
function returningUsers({ fresh, returning, unrecognised }, range) {
  const total = Math.max(1, fresh + returning + unrecognised);
  const rows = [["Returning", returning], ["New", fresh], ...(unrecognised > 0 ? [["Not recognised", unrecognised]] : [])];
  const card = el("section", { class: "card bars returning" }, el("h2", {}, "New and returning users"),
    el("table", {},
      el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Users"), ...["Number", "Share"].map((h) => el("th", { scope: "col", class: "num" }, h)))),
      el("tbody", {}, ...rows.map(([name, n]) => el("tr", {},
        el("td", {}, el("span", {}, name), el("progress", { max: total, value: n, "aria-hidden": "true" })),
        el("td", { class: "num" }, compact(n)),
        el("td", { class: "num" }, `${Math.round((n / total) * 100)}%`))))),
    el("p", { class: "muted" }, `Returning users were also here before these ${RANGES[range]}.${unrecognised > 0
      ? " Those not recognised are on a website that keeps no ID in the browser: each page load counts as a new user, so there are fewer people than it seems." : ""}`));
  card.key = "returning";
  return card;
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
