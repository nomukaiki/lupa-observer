// The text people paste into a coding agent, such as Claude Code, to add Lupa to
// a project. It stands alone: the agent sees the project, but not Lupa's code.

const REPOSITORY = "https://github.com/nomukaiki/lupa-observer";

/** Only the part about screenshots, for a project that has Lupa already. */
export function screenshotPrompt(app, endpoint) {
  return `Send Lupa, our own usage analytics, pictures of this project's screens, taken on this computer with made-up data. The project is called "${app.name}" in Lupa.

Do all of the steps below without asking me about each one. Work on a branch and open a pull request if this project uses them. Do not deploy or release anything.

${screenshots(app, endpoint)}
- Then tell me: which pictures you sent, which screens still have none and why, and the command that takes them again.
`;
}

function screenshots({ camera, pictureKey }, endpoint) {
  return `Lupa shows a picture of every page and screen beside its numbers, with the clicks drawn on it. ${camera
    ? "It takes the pictures of public website pages by itself, as a visitor who is not signed in, so leave those out. It cannot see pages behind a sign-in, addresses with a private code in them, or apps: take those here."
    : "It cannot take them by itself for this project, so take them here."}

**The key.** Sending pictures needs this picture key: ${pictureKey}

- Unlike the write key it is a secret: whoever has it can replace the pictures. Keep it in the variable LUPA_PICTURE_KEY, in a local file that git ignores (check that it does). Never commit it, print it, or put it into the website or the app.

**Which screens.** This lists every page and screen people saw in the last 90 days, with its platform, its layout, how wide its window should be, and when its picture was stored (null: it has none):

curl --fail-with-body -H "Authorization: Bearer $LUPA_PICTURE_KEY" "${endpoint}/v1/pictures"

- Lupa finds a picture by its exact page, platform and layout, so use them as listed. If the list is still short or empty, use the names in the code.
- layout is phone, tablet or desktop for web, and phone or tablet for ios. Leave it out for macos, watchos, tvos and visionos.
- Some screens are listed for more sizes, such as phone-large or desktop-wide. Take each at the width listed: in CSS pixels in a browser, or in points on the simulator that comes closest.
- "/invite/:code" stands for every address of that kind. Picture one with a made-up code, and send it under the name with the colon.

**Taking them.**

- Run the project on this computer only, with made-up data. Never use the live system, a copy of its data, or anyone's real account: everyone who can open Lupa sees these pictures. Use the seed data, fixtures or demo mode this project has. If it has none, add a small one that can never run in production.
- Fill the screens as they look in everyday use, with invented names, places and drawings instead of real photos.
- Lupa must not count this run: a local run must not start it, or it must not reach ${endpoint}.
- Website: use Playwright, or what the project tests with. Sign in with a made-up local user and picture the full page, 1280 x 800 for desktop and an iPhone profile for phone. Wait until fonts, pictures and data are there.
- Apple app: use the Simulator with a launch argument or UI test that opens each screen, then xcrun simctl io booted screenshot --type=jpeg trips.jpg
- Save them as JPEG, at most 2 MB and 10,000 pixels high.
- Look at every picture before sending it. Leave out any that is empty, still loading, an error, a sign-in form, or shows anything real.

**Sending one.** It replaces the picture Lupa had. Write the name in the address with its special characters encoded, so /home becomes %2Fhome:

curl --fail-with-body -X PUT -H "Authorization: Bearer $LUPA_PICTURE_KEY" -H "Content-Type: image/jpeg" --data-binary @home.phone.jpg "${endpoint}/v1/pictures?platform=web&layout=phone&page=%2Fhome"

**Keeping it.**

- Put all of this into one script in the project, with taking and sending as separate steps, so that it can run again when the screens change. Keep the pictures themselves out of git.
- Say in CLAUDE.md or AGENTS.md how to run it, that it only ever uses made-up data, and that it should run again after a change to how a screen looks.`;
}

/** `clicks`: also record where people click, for the heatmaps. `pictures`: also take screenshots with made-up data and send them. */
export function setupPrompt(app, endpoint, { clicks = false, pictures = false } = {}) {
  const { name, writeKey, origins } = app;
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

${pictures ? `## 8. Screenshots with made-up data\n\n${screenshots(app, endpoint)}\n\n` : ""}## ${pictures ? 9 : 8}. Check and report

- Run the project's build and tests. For a website, also check that the built pages hold the script tag. Do not send made-up events to Lupa: they would count as real use.
- Work on a branch and open a pull request if this project uses them. Do not deploy or release anything.
- Then tell me: which websites and apps now have Lupa, the names of the screens and actions, what you changed in the privacy texts, ${pictures ? "which pictures you sent and which screens still have none, " : ""}and what is left for me to do. Once it is live, events show up at ${endpoint} within seconds.
`;
}
