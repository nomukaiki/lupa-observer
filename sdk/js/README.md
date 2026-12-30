# Lupa for the web

```html
<script defer src="https://lupa.observer/lupa.js" data-write-key="lw_…"></script>
```

That counts page views, also in single-page apps, and visitors, sessions, referrers and campaigns (`utm_*`). For anything else a visitor does:

```js
window.lupa?.track("contact_clicked", { place: "footer" });
```

The `?.` matters: ad blockers stop scripts like this one, and your page should not notice.

| Call | What it does |
|------|--------------|
| `track(name, properties)` | Records an event |
| `page(path, properties)` | Records a page view, with `data-auto-page-views="false"` |
| `identify(userId)` | Ties this browser to a signed-in person. An internal id, never an email address |
| `remember()`, `forget()` | The visitor's answer to being recognised on a later visit, remembered. `forget()` deletes the id and goes on counting page loads |
| `remembered` | That answer: `true`, `false`, or `undefined` while there is none |
| `shouldAsk` | With `region`: whether this visitor still has to be asked |
| `reset()` | Forgets the person. Call it on sign-out |
| `optOut()`, `optIn()` | The visitor's choice, remembered |
| `flush()` | Sends now instead of within 3 seconds |

| Attribute | Option in npm | Default |
|-----------|---------------|---------|
| `data-write-key` | `writeKey` | required |
| `data-endpoint` | `endpoint` | where the script came from |
| `data-app-version` | `appVersion` | none |
| `data-auto-page-views` | `autoPageViews` | `true` |
| `data-persistence` | `persistence` | `local`: a random id in localStorage. `memory` stores nothing, so each page load counts as a new visitor and session, and the dashboard shows them as not recognised. `region` is `memory` in Europe outside the UK until the visitor agrees, and `local` elsewhere. The visitor's own answer comes first |
| `data-clicks` | `clicks` | `false`. When on, records where people click, for the heatmaps: the position, the page and the size of the window, never the element, its text or the visitor |
| `data-require-consent` | `requireConsent` | `false`. When on, nothing is stored or sent until `optIn()` |

## Recognising visitors who come back

With `local`, a random id stays in the browser for 13 months at most. The UK allows that for statistics about your own site if visitors are told and can easily refuse; most EU countries want consent first. With `data-persistence="region"` Lupa keeps the id where that is allowed, going by the browser's time zone, and says when to ask:

```js
if (window.lupa?.shouldAsk) showQuestion();
yes.onclick = () => window.lupa?.remember();
no.onclick = () => window.lupa?.forget();
```

Until there is a yes, visits still count, without anything stored except a no. Everywhere, say on the privacy page what is kept, and offer a switch there that calls `forget()` and `remember()`. This is how Lupa reads the rules, not legal advice.

A site with a Content Security Policy needs the Lupa address in `script-src` and `connect-src`.

With a bundler, use the package (not on npm yet; `npm run build` makes `dist/`):

```ts
import { init } from "@lupa-observer/web";
const lupa = init({ writeKey: "lw_…", endpoint: "https://lupa.observer" });
```
