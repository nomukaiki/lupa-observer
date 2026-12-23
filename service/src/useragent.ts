export interface ClientInfo {
  browser: string;
  os: string;
  device: string;
}

// CUBOT is a phone maker.
const BOT = /(?<!cu)bot\b|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl\/|wget\/|python-|go-http-client/i;

export function isBot(userAgent: string): boolean {
  return BOT.test(userAgent);
}

/**
 * Browser family, OS family and device class. No versions or models: enough
 * to compare audiences, too coarse to recognise a person.
 */
export function parseUserAgent(ua: string): ClientInfo {
  return { browser: browser(ua), os: os(ua), device: device(ua) };
}

function browser(ua: string): string {
  // Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
  if (/Edg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "";
}

function os(ua: string): string {
  if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/.test(ua)) return "macOS";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Linux/.test(ua)) return "Linux";
  return "";
}

function device(ua: string): string {
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return "Tablet";
  if (/Mobi|iPhone|iPod/.test(ua)) return "Phone";
  return ua ? "Desktop" : "";
}
