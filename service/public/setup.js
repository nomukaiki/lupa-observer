// Hands out the setup prompt: on the page of an app without data, and in a dialog
// for the others, whose website or second platform may still be missing.
import { el } from "/chart.js";
import { screenshotPrompt, setupPrompt } from "/prompt.js";

/** Remembered here, for the next time the prompt is shown. */
const chosen = { clicks: false, pictures: true, only: false };

/** `prefix` keeps the ids apart when the page and the dialog both show it. `open`: for an app that sends events already. */
function setup(app, prefix, open = false) {
  const text = el("code");
  const details = el("details", { open }, el("summary", {}, "Read the prompt"), el("pre", {}, text));
  const status = el("span", { role: "status", class: "muted" });
  const write = () => {
    text.textContent = open && chosen.only ? screenshotPrompt(app, location.origin) : setupPrompt(app, location.origin, chosen);
    for (const box of extras) box.disabled = open && chosen.only;
    secret.hidden = !chosen.pictures && !(open && chosen.only);
    status.textContent = "";
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text.textContent);
      status.textContent = "Copied. Paste it into your coding agent.";
    } catch {
      // The browser said no. Selected, it is one key press away.
      details.open = true;
      getSelection().selectAllChildren(text);
      status.textContent = "Your browser did not allow copying. The prompt is selected: copy it from here.";
    }
  };
  const option = (id, label) => el("label", {}, el("input", { id: `${prefix}-${id}`, type: "checkbox", checked: chosen[id], onchange: (e) => { chosen[id] = e.target.checked; write(); } }), ` ${label}`);
  const options = [
    ...(open ? [option("only", "Lupa is already in the project: only take and send screenshots")] : []),
    option("clicks", "Also record where people click and tap, for the heatmaps"),
    option("pictures", "Also take screenshots with made-up data, for the screens Lupa cannot open itself"),
  ];
  const extras = options.slice(-2).map((label) => label.querySelector("input"));
  const secret = el("p", { class: "muted" }, `With screenshots, the prompt holds a secret key for the pictures of ${app.name}. Paste it only into your own project.`);
  write();
  return el("div", { class: "prompt" },
    el("p", {}, `Paste this prompt into a coding agent, such as Claude Code, in the project of ${app.name}. It adds Lupa to the websites and Apple apps it finds there. The write key is already filled in.`),
    ...options, secret,
    el("div", { class: "copy" }, el("button", { id: `${prefix}-copy`, class: "primary", type: "button", onclick: copy }, "Copy the prompt"), status),
    details);
}

/** Instead of numbers, for an app that has not sent any yet. */
export function waiting(app) {
  const snippet = `<script defer src="${location.origin}/lupa.js" data-write-key="${app.writeKey}"></script>`;
  const section = el("section", { class: "card message" },
    el("h2", {}, `Nothing from ${app.name} yet`),
    setup(app, "waiting"),
    el("details", {}, el("summary", {}, "Add it by hand"),
      el("p", {}, "On a website, add this before </head>. Events show up here within seconds."),
      el("pre", {}, el("code", {}, snippet)),
      el("p", {}, "For an iPhone, Watch or Mac app, add the Lupa Swift package. Both are described in the repository's sdk folder.")));
  section.morph = () => {}; // Nothing in it changes until the first event replaces it.
  return section;
}

export function openSetup(app) {
  const dialog = el("dialog", { class: "enlarged setup-dialog", "aria-labelledby": "setup-title", onclose: () => dialog.remove(), onclick: (event) => event.target === dialog && dialog.close() },
    el("div", { class: "bar" }, el("h2", { id: "setup-title" }, `Add Lupa to ${app.name}`), el("button", { type: "button", onclick: () => dialog.close() }, "Close")),
    el("div", { class: "scroll" }, setup(app, "dialog", true)));
  document.body.append(dialog);
  dialog.showModal();
}
