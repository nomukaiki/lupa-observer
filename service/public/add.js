// The window in which a new app is added. It works from then on: the app has its
// write key, and its page shows the setup prompt until the first event arrives.
import { el } from "/chart.js";

/** `added` gets the new app's id. */
export function openAdd(added) {
  const name = el("input", { id: "new-name", type: "text", required: true, maxlength: 60, autocomplete: "off", "aria-describedby": "new-name-hint" });
  const site = el("input", { id: "new-site", type: "text", inputmode: "url", autocomplete: "off", autocapitalize: "none", spellcheck: "false", placeholder: "example.com", "aria-describedby": "new-site-hint" });
  const save = async (event) => {
    event.preventDefault();
    button.disabled = true;
    problem.textContent = "";
    try {
      const response = await fetch("/api/apps", { method: "POST", body: JSON.stringify({ name: name.value, site: site.value }) });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.error ?? `Error ${response.status}`);
      dialog.close();
      added(answer.id);
    } catch (error) {
      problem.textContent = `Not added: ${error.message}.`;
    } finally {
      button.disabled = false;
    }
  };
  const button = el("button", { class: "primary", type: "submit" }, "Add app");
  const problem = el("span", { role: "alert" });
  const dialog = el("dialog", { class: "enlarged add-dialog", "aria-labelledby": "add-title", onclose: () => dialog.remove(), onclick: (event) => event.target === dialog && dialog.close() },
    el("div", { class: "bar" }, el("h2", { id: "add-title" }, "Add an app"), el("button", { type: "button", onclick: () => dialog.close() }, "Close")),
    el("form", { class: "scroll", onsubmit: save },
      el("label", { for: "new-name" }, "Name"),
      name,
      el("p", { id: "new-name-hint", class: "muted" }, "One entry for the whole product. If it has a website, a web app and an iPhone app, add it once: they are told apart inside it."),
      el("label", { for: "new-site" }, "Website (optional)"),
      site,
      el("p", { id: "new-site-hint", class: "muted" }, "For the screenshots of its public pages and the Search view."),
      el("div", { class: "copy" }, button, problem)));
  document.body.append(dialog);
  dialog.showModal();
  name.focus();
}
