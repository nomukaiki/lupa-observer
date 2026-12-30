// Hands out the setup prompt: on the page of an app without data, and in a dialog
// for the others, whose website or second platform may still be missing.
import { applicationName } from "/applications.js";
import { el } from "/chart.js";
import { hasApple, hasWeb, namesOf, promptTypes, screenshotPrompt, setupPrompt } from "/prompt.js";

/** Remembered here, for the next time the prompt is shown. */
const chosen = { clicks: false, pictures: true, only: false };

/** `part`: the application the prompt is for, "" for all of them. `prefix` keeps the ids apart when the page and the dialog both show it. `open`: for an app that sends events already. */
function setup(app, part, prefix, open = false) {
  const about = { ...app, types: promptTypes(app, part) };
  const text = el("code");
  // A wide window has room for it beside the choices.
  const details = el("details", { class: "read", open: open || matchMedia("(min-width: 1600px)").matches }, el("summary", {}, "Read the prompt"), el("pre", {}, text));
  const status = el("span", { role: "status", class: "muted" });
  const write = () => {
    text.textContent = open && chosen.only ? screenshotPrompt(about, location.origin) : setupPrompt(about, location.origin, chosen);
    for (const label of extras) label.hidden = open && chosen.only;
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
  const extras = options.slice(-2);
  const secret = el("p", { class: "muted" }, `With screenshots, the prompt holds a secret key for the pictures of ${app.name}. Paste it only into your own project.`);
  write();
  return el("div", { class: "prompt" },
    el("p", {}, `Paste this prompt into a coding agent, such as Claude Code, in the project of ${app.name}. ${about.types.length > 0
      ? `It is written for ${namesOf(about.types)}.`
      : "It adds Lupa to the websites and Apple apps it finds there. Say under Applications what there is, and it becomes more specific."} The write key is already filled in.`),
    ...options, secret,
    el("div", { class: "copy" }, el("button", { id: `${prefix}-copy`, class: "primary", type: "button", onclick: copy }, "Copy the prompt"), status),
    details);
}

/** Instead of numbers, for an app that has not sent any yet. */
export function waiting(app, part = "") {
  const types = promptTypes(app, part);
  const snippet = `<script defer src="${location.origin}/lupa.js" data-write-key="${app.writeKey}"></script>`;
  const section = el("section", { class: "card message waiting" },
    el("h2", {}, part ? `Nothing from the ${applicationName(part)} of ${app.name} yet` : `Nothing from ${app.name} yet`),
    setup(app, part, "waiting"),
    el("details", {}, el("summary", {}, "Add it by hand"),
      ...(hasWeb(types) ? [
        el("p", {}, "On the web, add this before </head>. Events show up here within seconds."),
        el("pre", {}, el("code", {}, snippet))] : []),
      ...(hasApple(types) ? [el("p", {}, "In an iPhone, Watch, Mac, TV or Vision app, add the Lupa Swift package.")] : []),
      el("p", {}, "The repository's sdk folder says more.")));
  // Nothing in it changes until the first event replaces it, or its owner says what the app consists of.
  section.key = `${app.id} ${types}`;
  section.morph = () => {};
  return section;
}

export function openSetup(app, part = "") {
  const dialog = el("dialog", { class: "enlarged setup-dialog", "aria-labelledby": "setup-title", onclose: () => dialog.remove(), onclick: (event) => event.target === dialog && dialog.close() },
    el("div", { class: "bar" }, el("h2", { id: "setup-title" }, `Add Lupa to ${app.name}`), el("button", { type: "button", onclick: () => dialog.close() }, "Close")),
    el("div", { class: "scroll" }, setup(app, part, "dialog", true)));
  document.body.append(dialog);
  dialog.showModal();
}
