// The Search view: what search engines know about a site, and what the site tells them.
import { compact, el, lineChart } from "/chart.js";

export const SEARCH_RANGES = { "7d": "7 days", "30d": "30 days", "90d": "90 days" };
const LEVELS = { problem: "Problem", warning: "Warning", note: "Note" };
const PURPOSES = {
  search: ["Search engines", "They should all get in."],
  assistant: ["AI assistants", "They answer people and link to their sources."],
  training: ["AI training", "Your choice: this does not change where the site shows up."],
};

/** `get` asks Lupa's API; `refresh` draws the page again. */
export async function searchView({ app, range, get, when, ago, refresh }) {
  const [numbers, report] = await Promise.all([get("/api/search", { app, range }), get("/api/search/check", { app })]);
  const pages = el("div");
  if (report.reached) {
    pages.append(pageTable(report, []));
    // Google takes some seconds to look all pages up, so this comes later.
    if (numbers.google.state === "ok") {
      get("/api/search/index", { app }).then((index) => index.length > 0 && pages.replaceChildren(pageTable(report, index, ago)), () => {});
    }
  }
  const again = el("button", { type: "button", id: "check-again" }, "Check again");
  again.addEventListener("click", async () => {
    again.disabled = true;
    again.textContent = "Checking…";
    await get("/api/search/check", { app, fresh: 1 }).catch(() => {});
    refresh();
  });
  return [
    el("div", { class: "heading" }, el("h2", {}, `Can search engines read ${new URL(report.site).host}?`), el("span", { class: "muted" }, `Checked ${ago(report.checkedAt)}`), again),
    findings(report.findings),
    ...engine("Google", numbers.google, range, when),
    ...engine("Bing", numbers.bing, range, when),
    ...(report.reached ? [crawlers(report), sending(app, report, numbers, get), pages] : []),
    setup(numbers),
  ].filter(Boolean);
}

// --- Numbers ----------------------------------------------------------------

function engine(name, data, range, when) {
  if (data.state === "failed") {
    return [el("section", { class: "card message", role: "alert" }, el("h2", {}, `${name}'s numbers could not be loaded`), el("p", {}, data.message))];
  }
  if (data.state !== "ok") return [];
  const { current, previous, series } = data;
  const rate = (t) => (t.impressions > 0 ? t.clicks / t.impressions : null);
  const percent = (n) => `${(n * 100).toFixed(1)}%`;
  const place = (n) => n.toFixed(1);
  const points = (key) => series.map((p) => ({ label: when(p.t), value: p[key] }));
  return [
    el("div", { class: "heading" }, el("h2", {}, name), el("span", { class: "muted" }, "Up to yesterday. The last few days can still go up.")),
    el("div", { class: "tiles" },
      tile("Clicks", current.clicks, previous.clicks, range, compact),
      tile("Times shown", current.impressions, previous.impressions, range, compact),
      tile("Clicked when shown", rate(current), rate(previous), range, percent),
      ...(current.position === null && previous.position === null ? [] : [tile("Average position", current.position, previous.position, range, place, true)])),
    el("div", { class: "engine" },
      el("div", { class: "charts" }, lineChart(`Clicks from ${name}`, "Clicks", points("clicks")), lineChart(`Times shown in ${name}`, "Times shown", points("impressions"))),
      el("div", { class: "lists" }, top("Searches", data.queries, (n) => n), top("Pages in results", data.pages, pathOf))),
  ];
}

function tile(label, value, before, range, format, lowerIsBetter = false) {
  const delta = el("div", { class: "delta" });
  if (!before || value === null) {
    delta.append(`None in the ${SEARCH_RANGES[range]} before`);
    if (value === null) delta.textContent = "No searches yet";
  } else {
    const change = Math.round(((value - before) / before) * 100);
    const good = lowerIsBetter ? change < 0 : change > 0;
    delta.append(el("span", { class: change === 0 ? "" : good ? "up" : "down" }, `${change > 0 ? "▲ " : change < 0 ? "▼ " : ""}${Math.abs(change)}%`), ` vs ${SEARCH_RANGES[range]} before`);
  }
  return el("section", { class: "card tile" }, el("div", { class: "label" }, label), el("div", { class: "value" }, value === null ? "–" : format(value)), delta);
}

function top(title, rows, name) {
  if (rows.length === 0) return el("section", { class: "card" }, el("h2", {}, title), el("p", { class: "muted" }, "Nothing in this period."));
  const most = Math.max(1, ...rows.map((r) => r.clicks));
  return el("section", { class: "card bars" }, el("h2", {}, title), el("table", {},
    head(["Name", "Clicks", "Shown", "Position"]),
    el("tbody", {}, ...rows.map((r) => el("tr", {},
      el("td", {}, el("span", { title: r.name }, name(r.name)), el("progress", { max: most, value: r.clicks, "aria-hidden": "true" })),
      ...[compact(r.clicks), compact(r.impressions), r.position > 0 ? r.position.toFixed(1) : "–"].map((n) => el("td", { class: "num" }, n)))))));
}

// --- The check --------------------------------------------------------------

function findings(list) {
  if (list.length === 0) return el("section", { class: "card" }, el("p", { class: "clear" }, "Nothing to fix. Crawlers can find and read the pages checked."));
  return el("section", { class: "card" }, el("ul", { class: "findings" }, ...list.map((f) =>
    el("li", {},
      el("span", { class: `level ${f.level}` }, LEVELS[f.level]),
      el("div", {},
        el("strong", {}, f.title),
        el("p", {}, f.detail),
        ...(f.pages ? [el("p", { class: "muted where" }, f.pages.map(pathOf).join(", ") + (f.count > f.pages.length ? ` and ${f.count - f.pages.length} more` : ""))] : []))))));
}

function crawlers(report) {
  const total = report.pages.length;
  const access = (c) => {
    if (c.allowed === total) return ["yes", "Gets in"];
    return c.allowed === 0 ? ["no", "Kept out"] : ["some", `${c.allowed} of ${total} pages`];
  };
  const groups = Object.entries(PURPOSES).map(([purpose, [title, note]]) =>
    el("section", { class: "card" }, el("h2", {}, title), el("p", { class: "muted" }, note), el("table", {},
      el("tbody", {}, ...report.crawlers.filter((c) => c.purpose === purpose).map((c) => {
        const [verdict, text] = access(c);
        const kind = purpose === "training" ? "" : verdict;
        return el("tr", {}, el("td", {}, c.name, el("div", { class: "muted" }, c.what)), el("td", { class: "num" }, el("span", { class: `access ${kind}` }, text)));
      })))));
  return el("div", {},
    el("div", { class: "heading" }, el("h2", {}, "Who robots.txt lets in"), el("span", { class: "muted" }, "Rules, not locks: a firewall can still turn a crawler away, and a rude one can ignore them.")),
    el("div", { class: "lists" }, ...groups),
    report.robots.text ? el("details", {}, el("summary", {}, "Show robots.txt"), el("pre", {}, report.robots.text)) : "");
}

function pageTable(report, index, ago) {
  const byUrl = new Map(index.map((i) => [i.url, i]));
  const more = report.listed.length > report.pages.length ? `The first ${report.pages.length} of ${report.listed.length} pages` : `${report.pages.length} ${report.pages.length === 1 ? "page" : "pages"}`;
  const inGoogle = (url) => {
    const i = byUrl.get(url);
    if (!i) return el("td", {}, "–");
    return el("td", {}, el("span", { class: `access ${i.indexed ? "yes" : "no"}` }, i.indexed ? "Yes" : "No"),
      el("div", { class: "muted" }, i.indexed && i.crawledAt ? `Read ${ago(i.crawledAt)}` : i.coverage));
  };
  return el("section", { class: "card pages" }, el("h2", {}, "Pages"), el("p", { class: "muted" }, more), el("div", { class: "scroll" }, el("table", {},
    el("thead", {}, el("tr", {}, ...["Page", "Title and description", "To improve", ...(index.length > 0 ? ["In Google"] : [])].map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, ...report.pages.map((p) => el("tr", {},
      el("td", {}, el("a", { href: p.url, target: "_blank", rel: "noreferrer" }, pathOf(p.url))),
      el("td", {}, p.title || "–", el("div", { class: "muted" }, p.description)),
      el("td", {}, p.issues.join(", ") || "–"),
      ...(index.length > 0 ? [inGoogle(p.url)] : [])))))));
}

// --- Actions ----------------------------------------------------------------

function sending(app, report, numbers, get) {
  const outcome = el("p", { role: "status", class: "outcome" });
  const button = (label, path, done) => {
    const node = el("button", { type: "button" }, label);
    node.addEventListener("click", async () => {
      node.disabled = true;
      outcome.textContent = "Sending…";
      try {
        const sent = await get(path, { app }, "POST");
        outcome.textContent = sent.map((s) => (s.error ? `${s.to}: ${s.error}.` : `${s.to}: ${done}.`)).join(" ");
      } catch (error) {
        outcome.textContent = `Not sent: ${error.message}.`;
      }
      node.disabled = false;
    });
    return node;
  };
  const engines = [["Google", numbers.google], ["Bing", numbers.bing]].filter(([, data]) => data.state === "ok").map(([name]) => name);
  const found = report.sitemaps.length > 0;
  const { file, key, ready } = report.indexNow;
  return el("section", { class: "card actions" }, el("h2", {}, "Tell search engines"),
    el("p", {}, found
      ? `Sitemap: ${report.sitemaps.map((s) => `${pathOf(s.url)} (${s.pages} ${s.pages === 1 ? "page" : "pages"})`).join(", ")}.`
      : "There is no sitemap to send yet."),
    ...(found && engines.length > 0 ? [button(`Send the sitemap to ${engines.join(" and ")}`, "/api/search/sitemaps", "sitemap sent")] : []),
    ...(found && ready ? [button("Announce the pages with IndexNow", "/api/search/announce", "pages announced")] : []),
    ready
      ? el("p", { class: "muted" }, "IndexNow reaches Bing, Yandex and others, not Google. Use it when pages are new or changed.")
      : el("p", { class: "muted" }, "To announce new pages to Bing, Yandex and others at once, put a text file at ", el("code", {}, file), " with this inside: ", el("code", {}, key)),
    outcome);
}

function setup({ google, bing }) {
  const steps = [];
  if (google.state === "off") steps.push("Google: turn Search Console on in Lupa's settings to see searches, clicks and positions here.");
  if (google.state === "no_access") steps.push(`Google: in Search Console, open the site's Settings, Users and permissions, and add ${google.account} as a Full user. If the site is not in Search Console yet, add it there first.`);
  if (bing.state === "off") steps.push("Bing: add an API key from Bing Webmaster Tools to Lupa's settings.");
  if (bing.state === "no_access") steps.push("Bing: add the site in Bing Webmaster Tools and verify it. It can import sites from Search Console.");
  if (steps.length === 0) return null;
  return el("section", { class: "card setup" }, el("h2", {}, "See more here"), el("ul", {}, ...steps.map((s) => el("li", {}, s))));
}

const head = (names) => el("thead", {}, el("tr", {}, ...names.map((n, i) => el("th", { scope: "col", class: i ? "num" : "" }, n))));

function pathOf(address) {
  if (!URL.canParse(address)) return address;
  const { pathname, search } = new URL(address);
  try {
    return decodeURI(pathname + search);
  } catch {
    return pathname + search;
  }
}
