// The app's screens and pages, each with a picture of it, where people click on
// it, and its numbers. Lupa takes the pictures of a website's pages itself, once,
// when it finds one without. The others are added here by whoever runs the app;
// the SDKs never take any.
import { compact, el } from "/chart.js";
import { clicksNear, heatmap } from "/heat.js";

/** Enough to read a phone screenshot, or a website's page from top to bottom. */
const MAX_WIDTH = 1280;
const MAX_HEIGHT = 10_000;
/** The server's own limit is 2 MB. */
const MAX_BYTES = 1_900_000;
const LAYOUTS = { phone: "phone", tablet: "tablet", desktop: "computer" };
/** From here on a picture is a whole page, and a card shows only its top. */
const LONG = 2.4;

/** The pictures Lupa is taking, by address, and why the last try of one failed. They outlive a refresh of the page's content. */
const underWay = new Set();
/** Asked for once already: data loaded a moment before its picture was stored still says there is none. */
const tried = new Set();
const problems = new Map();
const queue = [];
const AT_ONCE = 2;
let running = 0;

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

/** `refresh` loads the data again after a picture has changed. */
export function screenCards({ id: app, camera }, screens, platforms, refresh) {
  // The server decides; this only keeps from offering what it would refuse.
  const reachable = (s) => camera && s.platform === "web" && s.page.startsWith("/") && !s.page.includes("/:");
  for (const screen of screens) {
    const url = address(app, screen);
    if (reachable(screen) && !screen.picture && !screen.leftOut && !tried.has(url)) photograph(url, refresh);
  }
  const left = screens.filter((s) => underWay.has(address(app, s))).length;
  const result = el("p", { class: "muted", role: "status" }, left > 0 ? `Lupa is taking screenshots of the website: ${left} to go.` : "");
  const addAll = async (files) => {
    const failed = [];
    for (const file of files) {
      const screen = screenFor(file.name, screens);
      try {
        if (!screen) throw new Error("no screen here has that name");
        await send(address(app, screen), { method: "PUT", body: await shrink(file) });
      } catch (reason) {
        failed.push(`${file.name}: ${reason.message}.`);
      }
    }
    if (failed.length < files.length) await refresh();
    // The refresh has replaced this section with a new one.
    const status = document.getElementById("screens-result") ?? result;
    status.textContent = [`Added ${files.length - failed.length} of ${files.length}.`, ...failed].join(" ");
  };
  result.id = "screens-result";
  const input = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: () => input.files.length > 0 && addAll([...input.files]) });
  return el("section", { class: "screens", "aria-labelledby": "screens-title" },
    el("div", { class: "heading" },
      el("h2", { id: "screens-title" }, "Screens and what people do on them"),
      el("button", { id: "screens-add", type: "button", title: "Each file goes to the screen it is named after, such as Trips.png", onclick: () => input.click() }, "Add several screenshots")),
    input, result,
    el("div", { class: "cards" }, ...screens.map((screen, i) => card(app, screen, i, describe(screen, platforms), refresh, addAll, reachable(screen)))));
}

function describe(screen, platforms) {
  const platform = platforms[screen.platform] ?? screen.platform;
  return screen.layout ? `${platform}, ${LAYOUTS[screen.layout]}` : platform;
}

function address(app, { platform, layout, page }) {
  return `/api/picture?${new URLSearchParams({ app, platform, layout, page })}`;
}

/** "Trips.png" is the screen Trips; "%2Fabout.phone.jpg" is /about on phones. */
function screenFor(file, screens) {
  const [, name, layout] = /^(.*?)(?:\.(phone|tablet|desktop))?\.\w+$/.exec(file) ?? [];
  let page = name;
  try {
    page = decodeURIComponent(name);
  } catch {
    // A plain name with a % in it.
  }
  return screens.find((s) => s.page === page && (!layout || s.layout === layout));
}

async function send(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Error ${response.status}`);
}

function card(app, screen, i, device, refresh, addAll, reachable) {
  const { page, users, views, clicks, actions, picture } = screen;
  const url = address(app, screen);
  const name = `${page} on ${device}`;
  const taking = underWay.has(url);
  const problem = problems.get(url);
  const error = el("p", { class: "error", role: "alert", hidden: !problem }, problem ? `${problem}.` : "");
  const take = () => { photograph(url, refresh); void refresh(); };

  const change = async (options) => {
    error.hidden = true;
    node.setAttribute("aria-busy", "true");
    try {
      await send(url, await options());
      await refresh();
    } catch (reason) {
      error.textContent = `${reason.message}.`;
      error.hidden = false;
    } finally {
      node.removeAttribute("aria-busy");
    }
  };
  const upload = (file) => file && change(async () => ({ method: "PUT", body: await shrink(file) }));

  const input = el("input", { type: "file", accept: "image/*", hidden: true, onchange: () => upload(input.files[0]) });
  const choose = () => input.click();
  const placeholder = () => {
    if (taking) return el("div", { class: "add muted" }, "Taking a screenshot…");
    if (reachable) {
      return el("button", { class: "add", id: `screen-${i}-take`, type: "button", "aria-label": `Take a screenshot of ${name}`, onclick: take },
        "Take a screenshot", el("span", { class: "muted" }, "or drop one here"));
    }
    return el("button", { class: "add", id: `screen-${i}-add`, type: "button", "aria-label": `Add a screenshot of ${name}`, onclick: choose },
      "Add a screenshot", el("span", { class: "muted" }, clicks > 0 ? "to see where people click" : "or drop one here"));
  };
  const source = `${url}&v=${picture}`;
  const shown = picture
    ? el("button", { class: "shot", id: `screen-${i}-open`, type: "button", "aria-label": `Enlarge ${name}`, onclick: () => enlarge(screen, name, source) }, pictureWithHeat(screen, name, source))
    : placeholder();

  const node = el("article", {
    class: "card screen",
    ondragover: (event) => { event.preventDefault(); node.classList.add("over"); },
    ondragleave: () => node.classList.remove("over"),
    ondrop: (event) => {
      event.preventDefault();
      node.classList.remove("over");
      const files = [...event.dataTransfer.files];
      if (files.length > 1) addAll(files);
      else upload(files[0]);
    },
  },
    el("div", {}, el("h3", {}, page), el("span", { class: "muted" }, device)),
    shown, input, error,
    el("div", { class: "figures" }, figure("Users", users), figure("Views", views), ...(clicks > 0 ? [figure("Clicks", clicks)] : [])));
  if (actions.length > 0) {
    node.append(el("table", {},
      el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Done here"), el("th", { scope: "col", class: "num" }, "Users"))),
      el("tbody", {}, ...actions.map((a) => el("tr", {}, el("td", { title: a.name }, a.name), el("td", { class: "num" }, compact(a.users)))))));
  }
  if (picture) {
    node.append(el("div", { class: "actions" },
      ...(reachable ? [el("button", { id: `screen-${i}-again`, type: "button", disabled: taking, "aria-label": `Retake the screenshot of ${name}`, onclick: take }, taking ? "Taking…" : "Retake")] : []),
      el("button", { id: `screen-${i}-replace`, type: "button", "aria-label": `Replace the screenshot of ${name}`, onclick: choose }, "Replace"),
      el("button", { id: `screen-${i}-remove`, type: "button", "aria-label": `Remove the screenshot of ${name}`, onclick: () => change(async () => ({ method: "DELETE" })) }, "Remove")));
  }
  return node;
}

function figure(label, value) {
  return el("div", {}, el("strong", {}, compact(value)), el("span", { class: "muted" }, label));
}

function pictureWithHeat({ layout, clicks, heat }, name, source) {
  const box = el("span", { class: clicks > 0 ? "picture warm" : "picture" });
  const image = el("img", {
    src: source,
    alt: `Screenshot of ${name}${clicks > 0 ? `, with its ${clicks.toLocaleString("en")} clicks` : ""}`,
    onload: () => {
      const ratio = image.naturalHeight / image.naturalWidth;
      box.classList.toggle("long", ratio > LONG);
      if (clicks > 0) box.append(heatmap(heat, ratio, layout));
    },
  });
  box.append(image);
  return box;
}

/** The picture large enough to read, with the clicks to switch on and off and to count by pointing. */
function enlarge(screen, name, source) {
  const { layout, clicks, heat } = screen;
  const box = pictureWithHeat(screen, name, source);
  if (layout === "phone") box.classList.add("narrow");
  const close = el("button", { type: "button", onclick: () => dialog.close() }, "Close");
  const bar = el("div", { class: "bar" }, el("h2", {}, name));
  const dialog = el("dialog", { class: "enlarged", "aria-label": name, onclose: () => dialog.remove(), onclick: (event) => event.target === dialog && dialog.close() },
    bar, el("div", { class: "scroll", tabindex: 0, role: "group", "aria-label": "Screenshot" }, box));
  if (clicks > 0) {
    const toggle = el("input", { type: "checkbox", checked: true, onchange: () => box.classList.toggle("warm", toggle.checked) });
    bar.append(
      el("label", {}, toggle, ` ${clicks.toLocaleString("en")} clicks`),
      el("span", { class: "legend muted" }, "Fewer", el("span", { class: "ramp" }), "More"));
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
  } else {
    bar.append(el("span", { class: "muted" }, "No clicks recorded in this period"));
  }
  bar.append(close);
  document.body.append(dialog);
  dialog.showModal();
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
