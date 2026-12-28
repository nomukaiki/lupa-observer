// The applications of an app, such as its website and its iPhone app: their
// names, and the window in which its owner says which ones there are.
import { compact, el } from "/chart.js";

/** In the order they are listed. "web" is the web until its owner has said which of the two it is. */
const NAMES = {
  web: "Web", website: "Website", "web-app": "Web app", ios: "iOS app", macos: "Mac app", watchos: "Watch app",
  tvos: "TV app", visionos: "Vision app", android: "Android app",
};
const CHOICES = [
  ["website", "Website", "public pages"],
  ["web-app", "Web app", "used in the browser, usually after signing in"],
  ["ios", "iOS app", "iPhone and iPad"],
  ["macos", "Mac app"],
  ["watchos", "Watch app"],
  ["tvos", "TV app"],
  ["visionos", "Vision app"],
];
const ORDER = Object.keys(NAMES);

export const applicationName = (id) => NAMES[id] ?? id;

/** Sorts what has an application's `id` into the order above, unknown ones last. */
export function inOrder(items) {
  const place = ({ id }) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  return [...items].sort((a, b) => place(a) - place(b));
}

/** The same as in applicationOf in applications.ts. */
const covers = (line, page) => (line.endsWith("*") ? page.startsWith(line.slice(0, -1)) : page === line);

/** `refresh` loads the page again once the choice is saved. */
export async function openApplications(app, get, refresh) {
  const { types, website, seen } = await get("/api/applications", { app: app.id });
  const sent = app.parts.map((p) => p.id);
  // Not said yet: start from what has come in.
  const likely = types.length > 0 ? types : [...sent, ...(app.site || sent.includes("web") ? ["website"] : [])];
  const choices = CHOICES.map(([id]) => el("input", { type: "checkbox", id: `type-${id}`, checked: likely.includes(id), onchange: () => show() }));
  const chosen = () => CHOICES.map(([id]) => id).filter((_, i) => choices[i].checked);

  const lines = () => field.value.split("\n").map((line) => line.trim()).filter(Boolean);
  const boxes = seen.map(({ page }) => el("input", { type: "checkbox", "data-page": page, onchange: (e) => tick(page, e.target.checked) }));
  const tick = (page, on) => {
    field.value = (on ? [...lines(), page] : lines().filter((line) => line !== page)).join("\n");
    show();
  };
  const field = el("textarea", { id: "website-pages", rows: 4, spellcheck: "false", oninput: () => show() });
  field.value = website.join("\n");
  const count = el("p", { id: "website-count", class: "muted", role: "status" });
  const pages = el("div", {},
    el("h3", {}, "Which pages are the website?"),
    el("p", {}, "Tick the public ones. All others, also new ones, count as the web app."),
    ...(seen.length === 0 ? [] : [el("div", { class: "pick", role: "group", "aria-label": "Pages opened in the last 90 days" },
      ...seen.map(({ page, views }, i) => el("label", {}, boxes[i], el("span", { class: "name" }, page), el("span", { class: "muted" }, `${compact(views)} ${views === 1 ? "view" : "views"}`))))]),
    count,
    el("label", { for: "website-pages" }, "Or list them, one on each line"),
    el("p", { class: "muted" }, "Also for pages nobody has opened yet. /blog/* stands for every page that starts with /blog/."),
    field);

  const show = () => {
    const now = lines();
    seen.forEach(({ page }, i) => {
      boxes[i].checked = now.some((line) => covers(line, page));
      // One box cannot take a page out of "/blog/*".
      boxes[i].disabled = now.some((line) => line !== page && covers(line, page));
    });
    const ticked = boxes.filter((box) => box.checked).length;
    count.textContent = seen.length === 0 ? "" : `Website: ${ticked}. Web app: ${seen.length - ticked}.`;
    pages.hidden = !(chosen().includes("website") && chosen().includes("web-app"));
  };

  const save = async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      const response = await fetch(`/api/applications?${new URLSearchParams({ app: app.id })}`, { method: "PUT", body: JSON.stringify({ types: chosen(), website: lines() }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `Error ${response.status}`);
      dialog.close();
      await refresh();
    } catch (error) {
      problem.textContent = `Not saved: ${error.message}.`;
    } finally {
      button.disabled = false;
    }
  };
  const button = el("button", { class: "primary", type: "submit" }, "Save");
  const problem = el("span", { role: "alert" });
  const dialog = el("dialog", { class: "enlarged applications-dialog", "aria-labelledby": "applications-title", onclose: () => dialog.remove(), onclick: (event) => event.target === dialog && dialog.close() },
    el("div", { class: "bar" }, el("h2", { id: "applications-title" }, `Applications of ${app.name}`), el("button", { type: "button", onclick: () => dialog.close() }, "Close")),
    el("form", { class: "scroll", onsubmit: save },
      el("p", {}, `What does ${app.name} consist of? Each application gets its own numbers, also from what has come in already, and the setup prompt is written for the ones you tick.`),
      el("div", { class: "types", role: "group", "aria-labelledby": "applications-title" },
        ...CHOICES.map(([, name, hint], i) => el("label", {}, choices[i], ` ${name}`, ...(hint ? [el("span", { class: "muted" }, ` ${hint}`)] : [])))),
      pages,
      el("div", { class: "copy" }, button, problem)));
  show();
  document.body.append(dialog);
  dialog.showModal();
}
