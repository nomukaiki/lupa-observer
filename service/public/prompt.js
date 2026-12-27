// The text people paste into a coding agent, such as Claude Code, to add Lupa to
// a project. It stands alone: the agent sees the project, but not Lupa's code.

const REPOSITORY = "https://github.com/nomukaiki/lupa-observer";

/** `clicks`: also record where people click, for the heatmaps. */
export function setupPrompt({ name, writeKey, origins }, endpoint, clicks = false) {
  const tag = (extra = "") => `<script defer src="${endpoint}/lupa.js" data-write-key="${writeKey}"${clicks ? " data-clicks" : ""}${extra}></script>`;
  const only = origins.length > 0
    ? `Lupa accepts website events for this key only from ${origins.join(", ")}. If the site is also served from another address, tell me: that address has to be added to Lupa's settings. From localhost they are refused, which is fine.`
    : "Load the script on the live site only, not on localhost or in previews, so that our own work stays out of the numbers.";

  return `Add Lupa, our own usage analytics, to this project. It is called "${name}" in Lupa.

- Lupa's address: ${endpoint}
- Write key: ${writeKey} (it ends up in the page or the app, so it is not a secret and can be committed)
- Full reference: ${REPOSITORY}/blob/main/sdk/js/README.md for websites, ${REPOSITORY}/blob/main/sdk/swift/README.md for Apple apps

Do all of the steps below without asking me about each one.

## 1. Look at the project first

- Find every website and every app in this repository. An app often has a website too, such as a landing page, support pages or a web version, and it is easy to miss. Cover all of them, with the same write key.
- If a website or app belongs to this product but its code is elsewhere, name it in your report.
- If Lupa is already here, do not add it a second time. Check it against these steps, fix what is missing, and keep the names already in use unless they are built from data.
- Lupa has SDKs for websites and for Apple platforms only. For anything else, such as Android, say so in your report and do not write a client of your own.

## 2. Websites

Put this in the <head> of every page, in the shared layout if there is one:

${tag()}

- It counts page views by itself, also in single-page apps. ${only}
- If the site sends a Content-Security-Policy (look in headers, <meta> tags, server and hosting settings), add ${endpoint} to both script-src and connect-src. Without that the browser blocks Lupa. Do not loosen anything else.
- Do not add an integrity attribute: the script gets updates.
- Pages are named after their path. That is right for fixed public pages, such as /about. If a path can hold a private code, a token, an id or a name, such as /invite/abc123, the real path must never be sent. Then switch automatic page views off for the whole site and name every page yourself, at load and at each route change:

  ${tag(' data-auto-page-views="false"')}
  window.lupa?.page("/invite/:code");

  Keep the real path as the name of fixed public pages. For the others, put a colon and a word in place of the part that changes. Call page() before any track() on that page, because until then track() sends the real path. The script is deferred, so call it once the script has loaded.
- Always write window.lupa?. with the question mark, because ad blockers can stop the script and the site must work without it.
- If the site asks visitors for consent to analytics, add data-require-consent to the tag, and call window.lupa?.optIn() or window.lupa?.optOut() with their answer.

## 3. iPhone, iPad, Mac, Watch, TV and Vision apps

Add the Swift package ${REPOSITORY} (branch main, product Lupa) to each app target, the way this project manages its packages. Start it once, when the app starts:

import Lupa

#if !DEBUG
Lupa.start(writeKey: "${writeKey}", endpoint: URL(string: "${endpoint}")!${clicks ? ", recordsTaps: true" : ""})
#endif

- Put .lupaScreen("Trips") on every screen, sheets and tabs included, with that screen's own name. In UIKit or AppKit, call Lupa.screen("Trips") when the screen appears.
- Do not add it to widgets or other extensions: each would count as another person.
- A sandboxed Mac app needs the outgoing network connections entitlement (com.apple.security.network.client).

## 4. Names

- Lupa ties numbers, screenshots and heatmaps to the exact name of a screen or page. Names must be short, fixed and readable, such as "Trips" or "Trip details". Never build them from data, a title or a translation, and do not rename them later.
- Give two different screens two different names.

## 5. What people do

- Record the few actions that say whether this product is useful, about 3 to 10, where they succeed: window.lupa?.track("trip_added", { stops: 3 }) on the web, Lupa.track("trip_added", ["stops": 3]) in Swift. Use snake_case names in the past tense, the same on every platform.
- Never send names, email addresses, places, search text, anything a person typed, or addresses with private codes in them.
- Do not call identify(). If people can sign in here, mention in your report that it exists.
${clicks
    ? "- Recording where people click and tap is on in the code above. It sends only the position and the name of the page or screen."
    : "- Leave recording of clicks and taps off (data-clicks, recordsTaps), unless this project already has it on."}

## 6. Privacy

- Update the privacy policy, and any other text about tracking or analytics, in every language it exists in, so that it says what is now collected: pages or screens viewed, the actions you recorded, ${clicks ? "where people click or tap, " : ""}the site or campaign a visitor came from, device type, system, browser, app version, language and country, with a random id kept on the device. Lupa is our own and does not store IP addresses.
- If a text promises that there are no analytics or no tracking, correct it and point it out in your report.
- For App Store apps, the App Privacy answers in App Store Connect must change before the next release: Product Interaction and User ID, linked to the person, used for analytics, not for tracking. You cannot do that from here, so put it in your report. If the project keeps those answers in a file, update it.

## 7. Keep it working

Add a short "Lupa analytics" section to CLAUDE.md or AGENTS.md, whichever is here (or create the one you read yourself), so that later changes do not lose the tracking. Say where Lupa is started, that each new page or screen needs a fixed name and each important new action a track() call, that names must not change, what must never be sent, that a security policy has to keep allowing ${endpoint}, and that the privacy texts have to match.

## 8. Check and report

- Run the project's build and tests. For a website, also check that the built pages hold the script tag. Do not send made-up events to Lupa: they would count as real use.
- Work on a branch and open a pull request if this project uses them. Do not deploy or release anything.
- Then tell me: which websites and apps now have Lupa, the names of the screens and actions, what you changed in the privacy texts, and what is left for me to do. Once it is live, events show up at ${endpoint} within seconds.
`;
}
