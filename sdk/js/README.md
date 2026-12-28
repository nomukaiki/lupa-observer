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
| `reset()` | Forgets the person. Call it on sign-out |
| `optOut()`, `optIn()` | The visitor's choice, remembered |
| `flush()` | Sends now instead of within 3 seconds |

| Attribute | Option in npm | Default |
|-----------|---------------|---------|
| `data-write-key` | `writeKey` | required |
| `data-endpoint` | `endpoint` | where the script came from |
| `data-app-version` | `appVersion` | none |
| `data-auto-page-views` | `autoPageViews` | `true` |
| `data-persistence` | `persistence` | `local`: a random id in localStorage. `memory` stores nothing, so each page load counts as a new visitor and session |
| `data-clicks` | `clicks` | `false`. When on, records where people click, for the heatmaps: the position, the page and the size of the window, never the element, its text or the visitor |
| `data-require-consent` | `requireConsent` | `false`. When on, nothing is stored or sent until `optIn()` |

A site with a Content Security Policy needs the Lupa address in `script-src` and `connect-src`.

With a bundler, use the package (not on npm yet; `npm run build` makes `dist/`):

```ts
import { init } from "@lupa-observer/web";
const lupa = init({ writeKey: "lw_…", endpoint: "https://lupa.observer" });
```
