/** Parts of the EU and its neighbours with the same rule whose time zones do not start with "Europe/". */
const ALSO = ["Atlantic/Azores", "Atlantic/Madeira", "Atlantic/Canary", "Atlantic/Reykjavik", "Atlantic/Faroe", "Africa/Ceuta", "Asia/Nicosia", "Asia/Famagusta", "Arctic/Longyearbyen"];

/**
 * Whether to ask before keeping an id: in Europe outside the UK, and where it is
 * unknown. By the time zone, which is there without a request and says no more
 * than roughly where someone is. It is not stored or sent.
 */
export function mustAsk(zone: string | undefined = timeZone()): boolean {
  if (!zone || !zone.includes("/") || zone.startsWith("Etc/")) return true;
  return (zone.startsWith("Europe/") && zone !== "Europe/London") || ALSO.includes(zone);
}

function timeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}
