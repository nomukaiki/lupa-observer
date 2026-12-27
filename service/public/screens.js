// The app's screens and pages, each with a picture of it beside its numbers.
// The pictures are added here by whoever runs the app; the SDKs never take any.
import { compact, el } from "/chart.js";

/** Enough to read a phone screenshot, and about 200 KB. */
const LONGEST_SIDE = 1600;

/** `refresh` loads the data again after a picture has changed. */
export function screenCards(app, screens, platforms, refresh) {
  return el("section", { class: "screens", "aria-labelledby": "screens-title" },
    el("h2", { id: "screens-title" }, "Screens and what people do on them"),
    el("div", {}, ...screens.map((screen, i) => card(app, screen, i, platforms[screen.platform] ?? screen.platform, refresh))));
}

function card(app, screen, i, platform, refresh) {
  const { page, users, views, actions, picture } = screen;
  const address = `/api/picture?${new URLSearchParams({ app, platform: screen.platform, page })}`;
  const name = `${page} on ${platform}`;
  const error = el("p", { class: "error", role: "alert", hidden: true });

  const change = async (options) => {
    error.hidden = true;
    node.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(address, await options());
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Error ${response.status}`);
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
  const shown = picture
    ? el("a", { class: "shot", href: `${address}&v=${picture}`, target: "_blank" }, el("img", { src: `${address}&v=${picture}`, alt: `Screenshot of ${name}` }))
    : el("button", { class: "add", id: `screen-${i}-add`, type: "button", "aria-label": `Add a screenshot of ${name}`, onclick: choose },
        "Add a screenshot", el("span", { class: "muted" }, "or drop one here"));

  const node = el("article", {
    class: "card screen",
    ondragover: (event) => { event.preventDefault(); node.classList.add("over"); },
    ondragleave: () => node.classList.remove("over"),
    ondrop: (event) => { event.preventDefault(); node.classList.remove("over"); upload(event.dataTransfer.files[0]); },
  },
    el("div", {}, el("h3", {}, page), el("span", { class: "muted" }, platform)),
    shown, input, error,
    el("div", { class: "figures" }, figure("Users", users), figure("Views", views)));
  if (actions.length > 0) {
    node.append(el("table", {},
      el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Done here"), el("th", { scope: "col", class: "num" }, "Users"))),
      el("tbody", {}, ...actions.map((a) => el("tr", {}, el("td", { title: a.name }, a.name), el("td", { class: "num" }, compact(a.users)))))));
  }
  if (picture) {
    node.append(el("div", { class: "actions" },
      el("button", { id: `screen-${i}-replace`, type: "button", "aria-label": `Replace the screenshot of ${name}`, onclick: choose }, "Replace"),
      el("button", { id: `screen-${i}-remove`, type: "button", "aria-label": `Remove the screenshot of ${name}`, onclick: () => change(async () => ({ method: "DELETE" })) }, "Remove")));
  }
  return node;
}

function figure(label, value) {
  return el("div", {}, el("strong", {}, compact(value)), el("span", { class: "muted" }, label));
}

/** Draws the picture again as a JPEG, which also leaves behind the place and device a photo file can carry. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That file is not a picture this browser can open"); });
  const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = el("canvas", { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be converted"))), "image/jpeg", 0.85);
  });
}
