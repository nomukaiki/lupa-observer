// The app's pages and screens: a table to compare them in, for all devices or one
// kind, where each opens to show how it does on every kind of device, with a
// picture and where people click on it. Lupa takes the pictures of a website's pages itself, once,
// when it finds one without. The others are added here by whoever runs the app;
// the SDKs never take any.
import { compact, el } from "/chart.js";
import { clicksNear, heatmap } from "/heat.js";
import { morph } from "/morph.js";

/** Enough to read a phone screenshot, or a website's page from top to bottom. */
const MAX_WIDTH = 1280;
const MAX_HEIGHT = 10_000;
/** The server's own limit is 2 MB. */
const MAX_BYTES = 1_900_000;
/** In the order they are always shown. The first three are the layouts too. */
const DEVICES = { phone: "Phone", tablet: "Tablet", desktop: "Computer", watch: "Watch", tv: "TV", other: "Other" };
/** As many as the server finds for each kind of device. */
const MOST = 12;
const COLUMNS = {
  users: { title: "Users", value: (p) => p.users },
  views: { title: "Views", value: (p) => p.views },
  each: { title: "Views per user", short: "Per user", value: (p) => p.views / p.users },
  seconds: { title: "Typical time", short: "Time", value: (p) => p.seconds ?? -1 },
  clicks: { title: "Clicks", value: (p) => p.clicks },
};
/** Within a layout, by the width of the window: SMALL, LARGE and WIDE in the service's layouts.ts. */
const SIZES = {
  phone: { small: "Small, up to 380", standard: "Standard", large: "Large, from 414" },
  desktop: { standard: "Standard", wide: "Wide, from 1536" },
};
/** From here on a picture is a whole page, and a card shows only its top. */
const LONG = 2.4;

/** The pictures Lupa is taking, by address, and why the last try of one failed. They outlive a refresh of the page's content. */
const underWay = new Set();
/** Asked for once already: data loaded a moment before its picture was stored still says there is none. */
const tried = new Set();
const problems = new Map();
/** What came of adding several at once, and for which app. */
let added = {};
const queue = [];
const AT_ONCE = 2;
let running = 0;

/** What the person chose: a kind of device ("" is all), what to sort by, and the pages that are open. */
let device = "";
let sort = "users";
const opened = new Set();
/** What the section was last drawn from, to draw it again after a choice. */
let last;

function photograph(url, refresh) {
  if (underWay.has(url)) return;
  underWay.add(url);
  tried.add(url);
  problems.delete(url);
  queue.push([url, refresh]);
  void work();
}

async function work() {
  if (running === AT_ONCE || queue.length === 0) return;
  running++;
  const [url, refresh] = queue.shift();
  try {
    await send(url, { method: "POST" });
  } catch (reason) {
    problems.set(url, reason.message);
  }
  underWay.delete(url);
  running--;
  void work();
  // Not when another view has been opened in the meantime.
  if (document.getElementById("screens-title")) await refresh();
}

function choose(change) {
  change();
  morph(document.querySelector(".screens"), pageTable(...last));
}

/** `refresh` loads the data again after a picture has changed. */
export function pageTable({ id: app, camera }, { devices, pages }, platforms, period, refresh) {
  last = [{ id: app, camera }, { devices, pages }, platforms, period, refresh];
  const kinds = Object.keys(DEVICES).filter((kind) => devices.some((d) => d.device === kind && d.views > 0));
  // Another app, or another period, may not have the kind chosen.
  const only = kinds.length > 1 && kinds.includes(device) ? device : "";
  const all = devices.find((d) => d.device === only);
  const rows = pages
    .map((page) => (only ? { ...page.screens.find((s) => s.device === only), screens: page.screens.filter((s) => s.device === only) } : page))
    .filter(({ screens }) => screens.length > 0)
    .map((page) => ({ ...page, id: `${app} ${page.platform} ${page.page}`, clicks: page.screens.reduce((sum, s) => sum + s.clicks, 0) }))
    .slice(0, only ? undefined : MOST);
  if (only) {
    rows.sort((a, b) => b.users - a.users || b.views - a.views);
    rows.splice(MOST);
  }
  const columns = Object.entries(COLUMNS).filter(([id]) => id !== "clicks" || rows.some((r) => r.clicks > 0));
  const by = columns.some(([id]) => id === sort) ? sort : "users";
  // Sorting keeps the order of equals, which is by users.
  rows.sort((a, b) => COLUMNS[by].value(b) - COLUMNS[by].value(a));
  const screens = rows.flatMap((r) => r.screens).sort((a, b) => b.users - a.users);

  // The server decides; this only keeps from offering what it would refuse.
  const reachable = (s) => camera && s.platform === "web" && s.page.startsWith("/") && !s.page.includes("/:");
  // The standard size is the layout's own picture, which is in the list already.
  const wanted = screens.filter(reachable).flatMap((s) => [s, ...s.sizes.filter(({ size }) => size !== "standard").map((size) => ({ ...s, ...size }))]);
  for (const each of wanted) {
    const url = address(app, each);
    if (!each.picture && !each.leftOut && !tried.has(url)) photograph(url, refresh);
  }
  const left = wanted.filter((s) => underWay.has(address(app, s))).length;
  const result = el("p", { class: "muted", id: "screens-result", role: "status" }, left > 0 ? `Lupa is taking screenshots of the website: ${left} to go.` : added.app === app ? added.text : "");
  const addAll = async (files) => {
    const failed = [];
    for (const file of files) {
      const screen = screenFor(file.name, screens);
      try {
        if (!screen) throw new Error("no page here has that name");
        await send(address(app, screen), { method: "PUT", body: await shrink(file) });
      } catch (reason) {
        failed.push(`${file.name}: ${reason.message}.`);
      }
    }
    added = { app, text: [`Added ${files.length - failed.length} of ${files.length}.`, ...failed].join(" ") };
    const status = document.getElementById("screens-result");
    if (status) status.textContent = added.text;
    if (failed.length < files.length) await refresh();
  };
  // Handlers find their elements from the event: a refresh keeps the elements on the page and gives them new handlers.
  const input = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: (e) => pick(e.target, addAll) });

  const everyOpen = rows.every((r) => opened.has(r.id));
  const most = Math.max(...rows.map((r) => r.views));
  const several = new Set(pages.map((p) => p.platform)).size > 1;
  const row = (page, i) => {
    const open = opened.has(page.id);
    const place = several || page.platform !== "web" ? platforms[page.platform] ?? page.platform : "";
    const first = page.screens.find((s) => s.picture);
    const toggle = () => choose(() => (open ? opened.delete(page.id) : opened.add(page.id)));
    const summary = el("tr", { role: "row", class: open ? "page open" : "page" },
      el("td", { role: "cell", class: "thumb" }, first
        ? el("button", { id: `page-${i}-picture`, type: "button", "aria-label": `Enlarge the screenshot of ${page.page}`, onclick: () => enlarge(app, first, `${page.page} on ${describe(first, platforms)}`, `${address(app, first)}&v=${first.picture}`) },
          el("img", { src: `${address(app, first)}&v=${first.picture}`, alt: "" }))
        : el("button", { id: `page-${i}-picture`, type: "button", class: "none", "aria-label": `Open ${page.page} to add a screenshot`, onclick: toggle })),
      el("td", { role: "cell", class: "title" },
        el("button", { id: `page-${i}`, type: "button", "aria-expanded": String(open), onclick: toggle }, el("span", {}, page.page)),
        ...(place ? [el("span", { class: "muted" }, place)] : [])),
      ...columns.map(([id, { title, short = title }]) => el("td", { role: "cell", class: "num", "data-label": short }, ...cell(id, page, all))),
      el("td", { role: "cell", class: "split" }, ...split(page, most, Boolean(only))));
    summary.key = page.id;
    if (!open) return [summary];
    const detail = el("tr", { role: "row", class: "detail" }, el("td", { role: "cell", colspan: columns.length + 3 },
      el("div", { class: "cards" }, ...page.screens.toSorted((a, b) => inOrder(a) - inOrder(b)).map((screen) => card(app, screen, `screen-${i}-${screen.device}`, describe(screen, platforms), refresh, addAll, reachable(screen))))));
    detail.key = `${page.id} detail`;
    return [summary, detail];
  };

  return el("section", { class: "screens", "aria-labelledby": "screens-title" },
    el("div", { class: "heading" },
      el("h2", { id: "screens-title" }, "Pages and screens"),
      el("button", { id: "screens-open", type: "button", onclick: () => choose(() => rows.forEach((r) => (everyOpen ? opened.delete(r.id) : opened.add(r.id)))) }, everyOpen ? "Close all" : "Open all"),
      el("button", { id: "screens-add", type: "button", title: "Each file goes to the page it is named after, such as Trips.png", onclick: (e) => e.currentTarget.closest("section").querySelector("input").click() }, "Add several screenshots")),
    input, result,
    ...(kinds.length > 1 ? [el("div", { class: "devices", role: "group", "aria-label": "Kind of device" }, ...["", ...kinds].map((kind) => deviceButton(kind, only, devices, period)))] : []),
    el("div", { class: "card" }, el("table", { class: "ranking", role: "table" },
      el("thead", { role: "rowgroup" }, el("tr", { role: "row" },
        el("th", { scope: "col", role: "columnheader", colspan: 2 }, "Page or screen"),
        ...columns.map(([id, { title }]) => el("th", { scope: "col", role: "columnheader", class: "num", "aria-sort": id === by && "descending" },
          el("button", { id: `sort-${id}`, type: "button", title: `Sort by ${title.toLowerCase()}`, onclick: () => choose(() => { sort = id; }) }, title))),
        el("th", { scope: "col", role: "columnheader", class: "split" }, only ? "Views" : "Views by device"))),
      el("tbody", { role: "rowgroup" }, ...rows.flatMap(row)))),
    el("p", { class: "muted" }, `${rows.length === MOST ? `The ${MOST} with the most users${only ? ` on this kind of device` : ""}. ` : ""}Changes are against the ${period} before. Typical time is the median from opening a page to opening the next one, so the last page of a visit does not count.`));
}

const inOrder = ({ device }) => Object.keys(DEVICES).indexOf(device);

/** How one kind of device does overall. Pressing it shows the pages for that kind only. */
function deviceButton(kind, only, devices, period) {
  const use = devices.find((d) => d.device === kind);
  const total = devices.find((d) => d.device === "").views;
  return el("button", { id: `device-${kind || "all"}`, class: "card", type: "button", "aria-pressed": String(kind === only), onclick: () => choose(() => { device = kind; }) },
    el("span", { class: "label" }, ...(kind ? [el("span", { class: `swatch ${kind}` })] : []), kind ? DEVICES[kind] : "All devices"),
    el("strong", {}, compact(use.users), el("span", { class: "muted" }, use.users === 1 ? " user" : " users")),
    el("span", { class: "more muted" }, against(use.users, use.before.users, `Against the ${period} before`), el("span", {}, kind ? `${percent(use.views, total)} of views` : `${compact(use.views)} views`)));
}

/** One number of a page, with what makes it easy to judge. */
function cell(id, page, all) {
  if (id === "users") return [strong(compact(page.users)), against(page.users, page.before.users)];
  if (id === "views") return [strong(compact(page.views)), el("span", { class: "muted" }, `${percent(page.views, all.views)} of all`)];
  if (id === "each") return [strong((page.views / page.users).toLocaleString("en", { maximumFractionDigits: 1 }))];
  if (id === "seconds") return [strong(duration(page.seconds))];
  return [strong(compact(page.clicks))];
}

const strong = (text) => el("strong", {}, text);

/** Up or down against the period before. */
function against(value, before, title) {
  if (before === 0) return el("span", { class: "delta muted", title }, "New");
  const percent = Math.round(((value - before) / before) * 100);
  const [kind, sign] = percent > 0 ? ["up", "▲ "] : percent < 0 ? ["down", "▼ "] : ["", ""];
  return el("span", { class: "delta", title }, el("span", { class: kind }, `${sign}${Math.abs(percent)}%`));
}

function percent(part, whole) {
  const share = (part / whole) * 100;
  return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
}

function duration(seconds) {
  if (seconds === null) return "–";
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} m ${whole % 60} s`;
}

/** A bar as long as the page's views, against the page with the most, divided by kind of device. */
function split({ screens, views }, most, single) {
  const parts = screens.toSorted((a, b) => inOrder(a) - inOrder(b));
  const bar = el("span", { class: "bar", "aria-hidden": "true" }, ...parts.map((s) => {
    const part = el("span", { class: s.device, title: `${DEVICES[s.device]}: ${s.views.toLocaleString("en")} views` });
    part.style.flexGrow = s.views;
    return part;
  }));
  bar.style.width = `${(views / most) * 100}%`;
  return single ? [bar] : [bar, el("span", { class: "muted" }, parts.map((s) => `${DEVICES[s.device]} ${percent(s.views, views)}`).join(", "))];
}

/** Hands over the chosen files, and forgets them so that the same ones can be chosen again. */
function pick(input, take) {
  const files = [...input.files];
  input.value = "";
  if (files.length > 0) take(files);
}

function describe(screen, platforms) {
  const platform = platforms[screen.platform] ?? screen.platform;
  return screen.layout ? `${platform}, ${DEVICES[screen.layout].toLowerCase()}` : platform;
}

/** With a `size`, the address of that size's own picture. */
function address(app, { platform, layout, page, size = "standard" }) {
  return `/api/picture?${new URLSearchParams({ app, platform, layout: size === "standard" ? layout : `${layout}-${size}`, page })}`;
}

/** "Trips.png" is the screen Trips; "%2Fabout.phone.jpg" is /about on phones, "Trips.phone-large.png" on large ones. */
function screenFor(file, screens) {
  const [, name, layout, size] = /^(.*?)(?:\.(phone|tablet|desktop)(?:-(small|large|wide))?)?\.\w+$/.exec(file) ?? [];
  let page = name;
  try {
    page = decodeURIComponent(name);
  } catch {
    // A plain name with a % in it.
  }
  const screen = screens.find((s) => s.page === page && (!layout || s.layout === layout));
  return screen && size ? { ...screen, size } : screen;
}

async function send(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Error ${response.status}`);
}

/** `id`: where the card is, for the ids of its buttons. */
function card(app, screen, id, device, refresh, addAll, reachable) {
  const { page, users, views, before, seconds, clicks, actions, picture } = screen;
  const url = address(app, screen);
  const name = `${page} on ${device}`;
  const taking = underWay.has(url);
  const problem = problems.get(url);
  const error = el("p", { class: "error", role: "alert", hidden: !problem }, problem ? `${problem}.` : "");
  const take = () => { photograph(url, refresh); void refresh(); };

  const change = async (node, options) => {
    const error = node.querySelector(".error");
    problems.delete(url);
    error.hidden = true;
    node.setAttribute("aria-busy", "true");
    try {
      await send(url, await options());
      await refresh();
    } catch (reason) {
      problems.set(url, reason.message);
      error.textContent = `${reason.message}.`;
      error.hidden = false;
    } finally {
      node.removeAttribute("aria-busy");
    }
  };
  const upload = (node, file) => file && change(node, async () => ({ method: "PUT", body: await shrink(file) }));

  const input = el("input", { type: "file", accept: "image/*", hidden: true, onchange: (e) => pick(e.target, ([file]) => upload(e.target.closest("article"), file)) });
  const browse = (e) => e.currentTarget.closest("article").querySelector("input").click();
  const placeholder = () => {
    if (taking) return el("div", { class: "add muted" }, "Taking a screenshot…");
    if (reachable) {
      return el("button", { class: "add", id: `${id}-take`, type: "button", "aria-label": `Take a screenshot of ${name}`, onclick: take },
        "Take a screenshot", el("span", { class: "muted" }, "or drop one here"));
    }
    return el("button", { class: "add", id: `${id}-add`, type: "button", "aria-label": `Add a screenshot of ${name}`, onclick: browse },
      "Add a screenshot", el("span", { class: "muted" }, clicks > 0 ? "to see where people click" : "or drop one here"));
  };
  const source = `${url}&v=${picture}`;
  const shown = picture
    ? el("button", { class: "shot", id: `${id}-open`, type: "button", "aria-label": `Enlarge ${name}`, onclick: () => enlarge(app, screen, name, source) }, pictureWithHeat({ ...screen, ...standard(screen) }, name, source))
    : placeholder();

  const node = el("article", {
    class: "card screen",
    ondragover: (event) => { event.preventDefault(); event.currentTarget.classList.add("over"); },
    ondragleave: (event) => event.currentTarget.classList.remove("over"),
    ondrop: (event) => {
      event.preventDefault();
      event.currentTarget.classList.remove("over");
      const files = [...event.dataTransfer.files];
      if (files.length > 1) addAll(files);
      else upload(event.currentTarget, files[0]);
    },
  },
    el("h3", {}, el("span", { class: `swatch ${screen.device}` }), device),
    shown, input, error,
    el("div", { class: "figures" }, figure("Users", compact(users), against(users, before.users)), figure("Views", compact(views)), figure("Typical time", duration(seconds)), ...(clicks > 0 ? [figure("Clicks", compact(clicks))] : [])));
  node.key = url;
  if (actions.length > 0) {
    node.append(el("table", {},
      el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Done here"), el("th", { scope: "col", class: "num" }, "Users"))),
      el("tbody", {}, ...actions.map((a) => el("tr", {}, el("td", { title: a.name }, a.name), el("td", { class: "num" }, compact(a.users)))))));
  }
  if (picture) {
    node.append(el("div", { class: "actions" },
      ...(reachable ? [el("button", { id: `${id}-again`, type: "button", disabled: taking, "aria-label": `Retake the screenshot of ${name}`, onclick: take }, taking ? "Taking…" : "Retake")] : []),
      el("button", { id: `${id}-replace`, type: "button", "aria-label": `Replace the screenshot of ${name}`, onclick: browse }, "Replace"),
      el("button", { id: `${id}-remove`, type: "button", "aria-label": `Remove the screenshot of ${name}`, onclick: (e) => change(e.currentTarget.closest("article"), async () => ({ method: "DELETE" })) }, "Remove")));
  }
  return node;
}

function figure(label, value, ...more) {
  return el("div", {}, el("span", { class: "muted" }, label), strong(value), ...more);
}

function pictureWithHeat({ layout, clicks, heat }, name, source) {
  const box = el("span", { class: clicks > 0 ? "picture warm" : "picture" });
  const image = el("img", {
    src: source,
    alt: `Screenshot of ${name}${clicks > 0 ? `, with its ${clicks.toLocaleString("en")} clicks` : ""}`,
    onload: () => box.draw(),
  });
  box.append(image);
  box.source = source;
  box.clicks = { clicks, heat };
  box.draw = () => {
    const ratio = image.naturalHeight / image.naturalWidth;
    box.classList.toggle("long", ratio > LONG);
    box.querySelector(".heat")?.remove();
    if (box.clicks.clicks > 0) box.append(heatmap(box.clicks.heat, ratio, layout));
  };
  /** Keeps a picture that is still the same, which would flash if it were loaded again. */
  box.morph = (next) => {
    if (next.source !== box.source) return box.replaceWith(next);
    if (JSON.stringify(next.clicks) === JSON.stringify(box.clicks)) return;
    box.clicks = next.clicks;
    box.classList.toggle("warm", next.clicks.clicks > 0);
    image.alt = next.querySelector("img").alt;
    if (image.complete && image.naturalWidth > 0) box.draw();
  };
  return box;
}

/** The clicks that belong on the layout's own picture, once the sizes are told apart. */
const standard = ({ sizes }) => sizes.find(({ size }) => size === "standard");

/** The picture large enough to read, with the clicks to switch on and off, to count by pointing, and to see for one size of window. */
function enlarge(app, screen, name, source) {
  const { layout, clicks, sizes } = screen;
  const first = standard(screen);
  const close = el("button", { type: "button", onclick: () => dialog.close() }, "Close");
  const bar = el("div", { class: "bar" }, el("h2", {}, name));
  const scroll = el("div", { class: "scroll", tabindex: 0, role: "group", "aria-label": "Screenshot" });
  const dialog = el("dialog", { class: "enlarged", "aria-label": name, onclose: () => dialog.remove(), onclick: (event) => event.target === dialog && dialog.close() }, bar);
  const toggle = el("input", { type: "checkbox", checked: true, onchange: () => scroll.firstChild.classList.toggle("warm", toggle.checked) });
  const count = el("span");
  const note = el("p", { class: "muted note", role: "status", hidden: true });

  const show = (size) => {
    // A size without a picture of its own is drawn on the layout's.
    const own = size?.picture && size.size !== "standard" ? `${address(app, { ...screen, ...size })}&v=${size.picture}` : undefined;
    const shown = { ...screen, ...(size && { clicks: size.clicks, heat: size.heat }) };
    const box = pictureWithHeat(shown, name, own ?? source);
    if (layout === "phone") box.classList.add("narrow");
    if (!toggle.checked) box.classList.remove("warm");
    if (shown.clicks > 0) countByPointing(box, shown, toggle);
    count.textContent = ` ${shown.clicks.toLocaleString("en")} clicks`;
    note.hidden = sizes.length === 0 || size?.size === "standard" || Boolean(own);
    note.textContent = size
      ? "There is no screenshot of this size yet, so its clicks are on the standard one and may be a little off."
      : "The clicks from other sizes may be a little off on this screenshot.";
    scroll.replaceChildren(box);
  };

  if (clicks > 0) {
    bar.append(el("label", {}, toggle, count), el("span", { class: "legend muted" }, "Fewer", el("span", { class: "ramp" }), "More"));
  } else {
    bar.append(el("span", { class: "muted" }, "No clicks recorded in this period"));
  }
  bar.append(close);
  if (sizes.length > 0) {
    const pick = (size, label) => el("button", { type: "button", "aria-pressed": String(size === first), onclick: (e) => {
      for (const other of e.currentTarget.parentElement.children) other.setAttribute("aria-pressed", String(other === e.currentTarget));
      show(size);
    } }, label);
    dialog.append(el("div", { class: "sizes" },
      el("div", { class: "segments", role: "group", "aria-label": "Size of the window" }, ...sizes.map((s) => pick(s, SIZES[layout][s.size])), pick(undefined, "All sizes")), note));
  }
  dialog.append(scroll);
  show(first);
  document.body.append(dialog);
  dialog.showModal();
}

function countByPointing(box, { heat, layout }, toggle) {
  const tooltip = el("div", { class: "tooltip", hidden: true });
  box.append(tooltip);
  box.addEventListener("pointermove", (event) => {
    const area = box.getBoundingClientRect();
    const [x, y] = [(event.clientX - area.left) / area.width, (event.clientY - area.top) / area.height];
    const near = clicksNear(heat, x, y, area.height / area.width, layout);
    tooltip.hidden = near === 0 || !toggle.checked;
    tooltip.replaceChildren(el("strong", {}, near.toLocaleString("en")), `${near === 1 ? "click" : "clicks"} around here`);
    tooltip.style.top = `${y * 100}%`;
    tooltip.style[x < 0.5 ? "left" : "right"] = `calc(${(x < 0.5 ? x : 1 - x) * 100}% + 14px)`;
    tooltip.style[x < 0.5 ? "right" : "left"] = "auto";
  });
  box.addEventListener("pointerleave", () => { tooltip.hidden = true; });
}

/** Draws the picture again as a JPEG, which also leaves behind the place and device a photo file can carry. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That file is not a picture this browser can open"); });
  const scale = Math.min(1, MAX_WIDTH / bitmap.width, MAX_HEIGHT / bitmap.height);
  const canvas = el("canvas", { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.6, 0.35]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new Error("The picture is too large");
}
