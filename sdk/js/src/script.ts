// The script-tag build: reads its settings from its own tag and sets window.lupa.
//   <script defer src="https://lupa.observer/lupa.js" data-write-key="lw_..."></script>
import type { Options } from "./client.ts";
import { init } from "./index.ts";

const script = document.currentScript as HTMLScriptElement | null;
const { writeKey, endpoint, appVersion, persistence, requireConsent, autoPageViews, clicks } = script?.dataset ?? {};
if (script && writeKey) {
  (window as Window & { lupa?: unknown }).lupa = init({
    writeKey,
    endpoint: endpoint ?? new URL(script.src).origin,
    appVersion,
    persistence: persistence as Options["persistence"],
    requireConsent: requireConsent !== undefined && requireConsent !== "false",
    autoPageViews: autoPageViews !== "false",
    clicks: clicks !== undefined && clicks !== "false",
  });
} else {
  console.warn("Lupa: the script tag needs a data-write-key");
}
